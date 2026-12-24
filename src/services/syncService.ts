import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  getStoredSupabaseCredentials,
  isSupabaseConfigured,
  type SupabaseCredentials,
} from '../config/supabaseConfig';
import type {
  CharOverride,
  HskLevel,
  MasteryStatus,
  ProfileId,
  ProfileProgressState,
  ProfilesStore,
  SkillAxis,
  SkillStat,
  StudyNoteCard,
  WordProgress,
} from '../types/learning';
import { createEmptyProfileState, mergeProfileStates } from './progressionEngine';
import { KNOWN_QUESTION_KINDS, SKILL_AXES } from './skillAxes';

const KNOWN_KIND_SET = new Set<string>(KNOWN_QUESTION_KINDS);

const STORE_KEY = 'learn_chinese_profiles_v1';
const ACTIVE_PROFILE_KEY = 'learn_chinese_active_profile_v1';
const DIRTY_KEY = 'learn_chinese_sync_dirty_v1';
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;
const MAX_SRS_HORIZON_MS = 90 * 24 * 60 * 60 * 1000;
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export type SyncStateStatus = 'local' | 'syncing' | 'synced' | 'offline' | 'error';

function clampTimestamp(value: unknown, now: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return 0;
  }
  return Math.min(Math.floor(value), now + MAX_FUTURE_SKEW_MS);
}

function clampFutureReviewTimestamp(value: unknown, now: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.min(Math.floor(value), now + MAX_SRS_HORIZON_MS);
}

function clampNonNegInt(value: unknown, max = 1_000_000): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return 0;
  }
  return Math.min(Math.floor(value), max);
}

function normalizeStatus(value: unknown): MasteryStatus | null {
  if (value === 0 || value === 1 || value === 2 || value === 3) {
    return value;
  }
  return null;
}

/**
 * Nettoie et valide strictement tout état provenant du localStorage,
 * du Cloud Supabase ou d'un fichier JSON importé (protection contre pollution
 * d'objet, statuts invalides et empoisonnement par timestamp futur).
 */
export function sanitizeProfileState(
  raw: unknown,
  profileId: ProfileId,
  now = Date.now()
): ProfileProgressState {
  const base = createEmptyProfileState(profileId);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return base;
  }

  const obj = raw as Record<string, unknown>;
  const safeWords: Record<string, WordProgress> = {};

  if (obj.words && typeof obj.words === 'object' && !Array.isArray(obj.words)) {
    for (const [key, val] of Object.entries(obj.words as Record<string, unknown>)) {
      if (DANGEROUS_KEYS.has(key) || !/^\d{1,4}$/.test(key)) continue;
      const numId = Number(key);
      if (numId < 1 || numId > 1000) continue;
      if (!val || typeof val !== 'object' || Array.isArray(val)) continue;

      const w = val as Record<string, unknown>;
      const status = normalizeStatus(w.status);
      if (status === null) continue;

      const entry: WordProgress = {
        status,
        streak: clampNonNegInt(w.streak, 10_000),
        correct: clampNonNegInt(w.correct, 100_000),
        wrong: clampNonNegInt(w.wrong, 100_000),
        updatedAt: clampTimestamp(w.updatedAt, now),
        manual: Boolean(w.manual),
      };

      const nextRev = clampFutureReviewTimestamp(w.nextReviewAt, now);
      if (nextRev > 0) entry.nextReviewAt = nextRev;
      const lastErr = clampTimestamp(w.lastErrorAt, now);
      if (lastErr > 0) entry.lastErrorAt = lastErr;
      const resolvedErr = clampTimestamp(w.resolvedErrorAt, now);
      if (resolvedErr > 0) entry.resolvedErrorAt = resolvedErr;
      const greenErrors = clampNonNegInt(w.greenErrors, 2);
      if (greenErrors > 0) entry.greenErrors = greenErrors;

      if (w.skills && typeof w.skills === 'object' && !Array.isArray(w.skills)) {
        const rawSkills = w.skills as Record<string, unknown>;
        const safeSkills: Partial<Record<SkillAxis, SkillStat>> = {};
        for (const axis of SKILL_AXES) {
          if (!Object.prototype.hasOwnProperty.call(rawSkills, axis)) continue;
          const axVal = rawSkills[axis];
          if (!axVal || typeof axVal !== 'object' || Array.isArray(axVal)) continue;
          const sObj = axVal as Record<string, unknown>;
          safeSkills[axis] = {
            ok: clampNonNegInt(sObj.ok, 100_000),
            ko: clampNonNegInt(sObj.ko, 100_000),
            streak: clampNonNegInt(sObj.streak, 10_000),
          };
        }
        if (Object.keys(safeSkills).length > 0) {
          entry.skills = safeSkills;
        }
      }

      if (Array.isArray(w.recentKinds)) {
        const safeRecent = w.recentKinds
          .filter((item): item is string => typeof item === 'string' && KNOWN_KIND_SET.has(item))
          .slice(-3);
        if (safeRecent.length > 0) {
          entry.recentKinds = safeRecent;
        }
      }

      if (typeof w.easeFactor === 'number' && Number.isFinite(w.easeFactor)) {
        entry.easeFactor = Math.min(3.5, Math.max(1.3, Math.round(w.easeFactor * 100) / 100));
      }
      if (typeof w.confidenceScore === 'number' && Number.isFinite(w.confidenceScore)) {
        entry.confidenceScore = Math.min(100, Math.max(0, Math.round(w.confidenceScore)));
      }
      if (typeof w.intervalDays === 'number' && Number.isFinite(w.intervalDays)) {
        entry.intervalDays = Math.min(365, Math.max(0, Math.round(w.intervalDays * 100) / 100));
      }
      if (typeof w.lastErrorAxis === 'string' && SKILL_AXES.includes(w.lastErrorAxis as SkillAxis)) {
        entry.lastErrorAxis = w.lastErrorAxis as SkillAxis;
      }
      if (typeof w.avgResponseMs === 'number' && Number.isFinite(w.avgResponseMs) && w.avgResponseMs >= 100) {
        entry.avgResponseMs = Math.min(60_000, Math.round(w.avgResponseMs));
      }
      if (typeof w.lastResponseMs === 'number' && Number.isFinite(w.lastResponseMs) && w.lastResponseMs >= 100) {
        entry.lastResponseMs = Math.min(60_000, Math.round(w.lastResponseMs));
      }
      if (
        typeof w.relativeLatencyEma === 'number' &&
        Number.isFinite(w.relativeLatencyEma) &&
        w.relativeLatencyEma >= 0.1
      ) {
        entry.relativeLatencyEma = Math.min(5, Math.round(w.relativeLatencyEma * 1000) / 1000);
      }
      if (typeof w.validTimeCount === 'number' && w.validTimeCount > 0) {
        entry.validTimeCount = clampNonNegInt(w.validTimeCount, 100_000);
      }
      if (typeof w.outlierTimeCount === 'number' && w.outlierTimeCount > 0) {
        entry.outlierTimeCount = clampNonNegInt(w.outlierTimeCount, 100_000);
      }
      if (typeof w.hintCount === 'number' && w.hintCount > 0) {
        entry.hintCount = clampNonNegInt(w.hintCount, 100_000);
      }

      safeWords[String(numId)] = entry;
    }
  }

  const safeChars: Record<string, CharOverride> = {};
  if (obj.charOverrides && typeof obj.charOverrides === 'object' && !Array.isArray(obj.charOverrides)) {
    for (const [ch, val] of Object.entries(obj.charOverrides as Record<string, unknown>)) {
      if (DANGEROUS_KEYS.has(ch) || Array.from(ch).length !== 1) continue;
      if (!val || typeof val !== 'object' || Array.isArray(val)) continue;

      const c = val as Record<string, unknown>;
      const status = normalizeStatus(c.status);
      if (status === null) continue;

      safeChars[ch] = {
        status,
        updatedAt: clampTimestamp(c.updatedAt, now),
      };
    }
  }

  const safeNotes: Record<string, StudyNoteCard> = {};
  if (obj.notes && typeof obj.notes === 'object' && !Array.isArray(obj.notes)) {
    let count = 0;
    for (const [nid, val] of Object.entries(obj.notes as Record<string, unknown>)) {
      if (count >= 200) break;
      if (DANGEROUS_KEYS.has(nid) || !/^[a-zA-Z0-9_-]{1,48}$/.test(nid)) continue;
      if (!val || typeof val !== 'object' || Array.isArray(val)) continue;
      const n = val as Record<string, unknown>;
      const title = typeof n.title === 'string' ? n.title.slice(0, 120) : '';
      const content = typeof n.content === 'string' ? n.content.slice(0, 12_000) : '';
      const categoryId = typeof n.categoryId === 'string' ? n.categoryId.slice(0, 48) : 'general';
      const lvl: HskLevel | 'all' =
        n.level === 1 || n.level === 2 || n.level === 3 || n.level === 'all' ? n.level : 'all';

      safeNotes[nid] = {
        id: nid,
        title,
        content,
        categoryId,
        level: lvl,
        pinned: Boolean(n.pinned),
        deleted: Boolean(n.deleted),
        updatedAt: clampTimestamp(n.updatedAt, now),
      };
      count += 1;
    }
  }

  return {
    profileId,
    words: safeWords,
    charOverrides: safeChars,
    notes: safeNotes,
    sessionsCompleted: clampNonNegInt(obj.sessionsCompleted, 100_000),
    totalAnswers: clampNonNegInt(obj.totalAnswers, 1_000_000),
    totalCorrect: clampNonNegInt(obj.totalCorrect, 1_000_000),
    lastActiveAt: clampTimestamp(obj.lastActiveAt, now),
  };
}

function areWordSkillsEqual(
  a?: Partial<Record<SkillAxis, SkillStat>>,
  b?: Partial<Record<SkillAxis, SkillStat>>
): boolean {
  for (const axis of SKILL_AXES) {
    const sa = a?.[axis];
    const sb = b?.[axis];
    if (!sa && !sb) continue;
    if (!sa || !sb) return false;
    if (sa.ok !== sb.ok || sa.ko !== sb.ko || sa.streak !== sb.streak) return false;
  }
  return true;
}

export function areProfileStatesEqual(a: ProfileProgressState, b: ProfileProgressState): boolean {
  if (
    a.profileId !== b.profileId ||
    a.sessionsCompleted !== b.sessionsCompleted ||
    a.totalAnswers !== b.totalAnswers ||
    a.totalCorrect !== b.totalCorrect ||
    a.lastActiveAt !== b.lastActiveAt
  ) {
    return false;
  }

  const aWordKeys = Object.keys(a.words);
  const bWordKeys = Object.keys(b.words);
  if (aWordKeys.length !== bWordKeys.length) return false;

  for (const k of aWordKeys) {
    const aw = a.words[k];
    const bw = b.words[k];
    if (
      !bw ||
      aw.status !== bw.status ||
      aw.streak !== bw.streak ||
      aw.correct !== bw.correct ||
      aw.wrong !== bw.wrong ||
      aw.updatedAt !== bw.updatedAt ||
      (aw.nextReviewAt || 0) !== (bw.nextReviewAt || 0) ||
      (aw.lastErrorAt || 0) !== (bw.lastErrorAt || 0) ||
      (aw.resolvedErrorAt || 0) !== (bw.resolvedErrorAt || 0) ||
      aw.lastErrorAxis !== bw.lastErrorAxis ||
      (aw.confidenceScore ?? -1) !== (bw.confidenceScore ?? -1) ||
      (aw.avgResponseMs ?? 0) !== (bw.avgResponseMs ?? 0) ||
      (aw.validTimeCount ?? 0) !== (bw.validTimeCount ?? 0) ||
      (aw.outlierTimeCount ?? 0) !== (bw.outlierTimeCount ?? 0) ||
      (aw.hintCount ?? 0) !== (bw.hintCount ?? 0) ||
      (aw.greenErrors || 0) !== (bw.greenErrors || 0) ||
      Boolean(aw.manual) !== Boolean(bw.manual) ||
      !areWordSkillsEqual(aw.skills, bw.skills) ||
      JSON.stringify(aw.recentKinds || []) !== JSON.stringify(bw.recentKinds || [])
    ) {
      return false;
    }
  }

  const aCharKeys = Object.keys(a.charOverrides);
  const bCharKeys = Object.keys(b.charOverrides);
  if (aCharKeys.length !== bCharKeys.length) return false;

  for (const k of aCharKeys) {
    const ac = a.charOverrides[k];
    const bc = b.charOverrides[k];
    if (!bc || ac.status !== bc.status || ac.updatedAt !== bc.updatedAt) {
      return false;
    }
  }

  const aNotes = a.notes || {};
  const bNotes = b.notes || {};
  const aNoteKeys = Object.keys(aNotes);
  const bNoteKeys = Object.keys(bNotes);
  if (aNoteKeys.length !== bNoteKeys.length) return false;

  for (const k of aNoteKeys) {
    const an = aNotes[k];
    const bn = bNotes[k];
    if (
      !bn ||
      an.title !== bn.title ||
      an.content !== bn.content ||
      an.categoryId !== bn.categoryId ||
      an.level !== bn.level ||
      Boolean(an.pinned) !== Boolean(bn.pinned) ||
      Boolean(an.deleted) !== Boolean(bn.deleted) ||
      an.updatedAt !== bn.updatedAt
    ) {
      return false;
    }
  }

  return true;
}

export function loadLocalProfilesStore(): ProfilesStore {
  try {
    const raw = window.localStorage.getItem(STORE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ProfilesStore>;
      return {
        matthieu: sanitizeProfileState(parsed.matthieu, 'matthieu'),
        agathe: sanitizeProfileState(parsed.agathe, 'agathe'),
      };
    }
  } catch {
    // Fallback below
  }
  return {
    matthieu: createEmptyProfileState('matthieu'),
    agathe: createEmptyProfileState('agathe'),
  };
}

export function saveLocalProfilesStore(store: ProfilesStore): void {
  try {
    window.localStorage.setItem(STORE_KEY, JSON.stringify(store));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadActiveProfileId(): ProfileId {
  try {
    const raw = window.localStorage.getItem(ACTIVE_PROFILE_KEY);
    if (raw === 'agathe' || raw === 'matthieu') {
      return raw;
    }
  } catch {
    // Ignore
  }
  return 'matthieu';
}

export function saveActiveProfileId(profileId: ProfileId): void {
  try {
    window.localStorage.setItem(ACTIVE_PROFILE_KEY, profileId);
  } catch {
    // Ignore
  }
}

export function getDirtyProfiles(): Record<ProfileId, boolean> {
  try {
    const raw = window.localStorage.getItem(DIRTY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Record<ProfileId, boolean>>;
      return { matthieu: Boolean(parsed.matthieu), agathe: Boolean(parsed.agathe) };
    }
  } catch {
    // Ignore
  }
  return { matthieu: false, agathe: false };
}

export function setProfileDirty(profileId: ProfileId, dirty: boolean): void {
  const curr = getDirtyProfiles();
  curr[profileId] = dirty;
  try {
    window.localStorage.setItem(DIRTY_KEY, JSON.stringify(curr));
  } catch {
    // Ignore
  }
}

let cachedClientKey = '';
let cachedClient: SupabaseClient | null = null;

function getClient(creds: SupabaseCredentials): SupabaseClient {
  const cacheKey = `${creds.url}|${creds.anonKey}`;
  if (cachedClient && cachedClientKey === cacheKey) {
    return cachedClient;
  }
  cachedClientKey = cacheKey;
  cachedClient = createClient(creds.url, creds.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return cachedClient;
}

export interface SyncResult {
  status: SyncStateStatus;
  mergedState?: ProfileProgressState;
  message?: string;
}

function mapRpcErrorCode(code: string): string {
  if (code === 'RATE_LIMITED') {
    return 'Trop de tentatives erronées. Accès bloqué 15 minutes par sécurité.';
  }
  if (code === 'SECRET_NOT_INITIALIZED') {
    return 'Mot de passe non encore initialisé dans Supabase SQL Editor (voir Paramètres avancés).';
  }
  if (code === 'INVALID_SECRET') {
    return 'Mot de passe commun incorrect.';
  }
  if (code === 'INVALID_PAYLOAD') {
    return 'Données refusées par le pare-feu de la base (format invalide).';
  }
  return `Erreur de synchronisation (${code}).`;
}

export interface RpcEnvelope {
  ok: boolean;
  code?: string;
  state_json?: unknown;
  updated_at?: string | null;
}

export function parsePullRpcPayload(data: unknown): RpcEnvelope {
  if (data && typeof data === 'object' && !Array.isArray(data) && 'ok' in data) {
    return data as RpcEnvelope;
  }
  // Compatibilité descendante avec l'ancien schéma V1 (tableau de lignes)
  if (Array.isArray(data)) {
    const row = data.length > 0 ? (data[0] as { state_json?: unknown; updated_at?: string | null }) : null;
    return {
      ok: true,
      state_json: row?.state_json ?? {},
      updated_at: row?.updated_at ?? null,
    };
  }
  return { ok: true, state_json: {}, updated_at: null };
}

export async function syncProfileWithSupabase(
  profileId: ProfileId,
  localState: ProfileProgressState,
  credsOverride?: SupabaseCredentials,
  clientOverride?: SupabaseClient
): Promise<SyncResult> {
  const creds = credsOverride || getStoredSupabaseCredentials();
  if (!isSupabaseConfigured(creds)) {
    return { status: 'local' };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    setProfileDirty(profileId, true);
    return { status: 'offline', message: 'Mode hors-ligne : vos progrès sont enregistrés localement.' };
  }

  try {
    const client = clientOverride || getClient(creds);

    // 1. Pull distant
    const { data: pullData, error: pullErr } = await client.rpc('pull_learner_progress', {
      p_secret: creds.secret,
      p_profile_id: profileId,
    });

    if (pullErr) {
      const msg = pullErr.message || '';
      if (msg.includes('INVALID_SECRET')) {
        return { status: 'error', message: 'Mot de passe commun incorrect.' };
      }
      return { status: 'error', message: `Erreur Supabase : ${msg}` };
    }

    const envelope = parsePullRpcPayload(pullData);
    if (!envelope.ok) {
      return { status: 'error', message: mapRpcErrorCode(envelope.code || 'UNKNOWN') };
    }

    const remoteState = sanitizeProfileState(envelope.state_json, profileId);
    const safeLocal = sanitizeProfileState(localState, profileId);
    const merged = mergeProfileStates(safeLocal, remoteState);

    // 2. Push si l'état fusionné diffère du distant ou si aucune ligne distante n'existe encore
    const remoteEmpty = envelope.updated_at === null || envelope.updated_at === undefined;
    if (remoteEmpty || !areProfileStatesEqual(merged, remoteState)) {
      const { data: pushData, error: pushErr } = await client.rpc('push_learner_progress', {
        p_secret: creds.secret,
        p_profile_id: profileId,
        p_state: merged,
      });

      if (pushErr) {
        setProfileDirty(profileId, true);
        return {
          status: 'error',
          mergedState: merged,
          message: `Envoi Cloud impossible : ${pushErr.message}`,
        };
      }

      if (pushData && typeof pushData === 'object' && !Array.isArray(pushData) && 'ok' in pushData) {
        const pushEnv = pushData as RpcEnvelope;
        if (!pushEnv.ok) {
          // Compatibilité si la base distante a encore le pare-feu SQL V2 (sans 'notes')
          if (pushEnv.code === 'INVALID_PAYLOAD' && Object.keys(merged.notes || {}).length > 0) {
            const { notes: _omitNotes, ...withoutNotes } = merged;
            await client.rpc('push_learner_progress', {
              p_secret: creds.secret,
              p_profile_id: profileId,
              p_state: withoutNotes,
            });
            setProfileDirty(profileId, true);
            return {
              status: 'error',
              mergedState: merged,
              message:
                'Mots synchronisés. Exécutez la mise à jour SQL (Sync Cloud > Paramètres avancés) pour activer aussi la synchro Cloud des fiches de notes.',
            };
          }

          setProfileDirty(profileId, true);
          return {
            status: 'error',
            mergedState: merged,
            message: mapRpcErrorCode(pushEnv.code || 'PUSH_FAILED'),
          };
        }
      }
    }

    setProfileDirty(profileId, false);
    return { status: 'synced', mergedState: merged };
  } catch (err) {
    setProfileDirty(profileId, true);
    const msg = err instanceof Error ? err.message : 'Erreur réseau';
    return { status: 'offline', message: `Hors-ligne (${msg})` };
  }
}

export function exportProfileBackup(store: ProfilesStore): string {
  return JSON.stringify(
    {
      app: 'learn-chinese-hsk',
      version: 1,
      exportedAt: new Date().toISOString(),
      profiles: store,
    },
    null,
    2
  );
}

export function parseProfileBackup(jsonText: string): ProfilesStore {
  const parsed = JSON.parse(jsonText) as { profiles?: Partial<ProfilesStore> };
  const src = parsed.profiles || (parsed as unknown as Partial<ProfilesStore>);
  if (!src || (typeof src.matthieu !== 'object' && typeof src.agathe !== 'object')) {
    throw new Error('Fichier de sauvegarde invalide.');
  }
  return {
    matthieu: sanitizeProfileState(src.matthieu, 'matthieu'),
    agathe: sanitizeProfileState(src.agathe, 'agathe'),
  };
}
