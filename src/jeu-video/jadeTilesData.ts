import { HSK_WORDS, sentencesById } from '../services/hskCatalog';
import {
  bootstrapAdaptiveModelFromProgress,
  extractWordAxisFeatures,
  predictRecallProbability,
} from '../services/adaptiveLearner';
import { getWordProgress, isWordDueForReview } from '../services/progressionEngine';
import type { ProfileId, ProfileProgressState, ProfilesStore } from '../types/learning';
import type {
  HskRangeKey,
  JadeGameMode,
  JadeHighScoresByMode,
  JadeProfileScoreRecord,
  JadeTensionMode,
  JadeTileVocabItem,
  SessionWordModelEntry,
} from './jadeTilesTypes';

export const HSK_RANGE_OPTIONS: { key: HskRangeKey; label: string; levels: number[] }[] = [
  { key: 'all', label: 'Tous', levels: [1, 2, 3] },
  { key: '1', label: 'HSK 1', levels: [1] },
  { key: '2', label: 'HSK 2', levels: [2] },
  { key: '3', label: 'HSK 3', levels: [3] },
  { key: '1-2', label: 'HSK 1–2', levels: [1, 2] },
  { key: '2-3', label: 'HSK 2–3', levels: [2, 3] },
  { key: '1-3', label: 'HSK 1–3', levels: [1, 2, 3] },
];

export const PRIMARY_HSK_SELECTOR_OPTIONS = HSK_RANGE_OPTIONS.filter((o) =>
  ['all', '1', '2', '3'].includes(o.key)
);

const HIGH_SCORES_STORAGE_KEY = 'jade_tiles_hsk_scores_v1';
export const TETRA_SCORE_NOTE_ID = '__sys_tetra_hsk_v1';
const MIN_PLAYABLE_WORDS = 16;
const TOPUP_TARGET_WORDS = 24;

/**
 * Transforme le catalogue HSK de l'application en items modulaires pour Jade Tiles.
 * Connecté en lecture seule à `progressionEngine` :
 * - Lorsque `progress` est fourni, ne retient que les mots déjà découverts/en cours/connus (`status > 0`)
 *   avec un filet de sécurité à 24 mots si le profil débute ce niveau.
 * - Calcule `baseWeight` à partir du statut, des erreurs actives, du taux d'erreur et de l'échéance SRS.
 */
export function buildJadeVocabPool(
  range: HskRangeKey,
  progress?: ProfileProgressState | null
): JadeTileVocabItem[] {
  const option = HSK_RANGE_OPTIONS.find((o) => o.key === range) ?? HSK_RANGE_OPTIONS[0];
  const allowedLevels = new Set(option.levels);
  const now = Date.now();

  const learnedOrStarted: JadeTileVocabItem[] = [];
  const unseen: JadeTileVocabItem[] = [];
  const model = progress ? bootstrapAdaptiveModelFromProgress(progress, HSK_WORDS, false, now) : null;
  const knownChars = new Set<string>();
  if (progress) {
    for (const w of HSK_WORDS) {
      if ((progress.words[String(w.id)]?.status ?? 0) >= 2) {
        for (const ch of Array.from(w.hanzi)) knownChars.add(ch);
      }
    }
  }

  for (const w of HSK_WORDS) {
    if (!allowedLevels.has(w.level)) continue;
    const sentence = w.sentenceId ? sentencesById.get(w.sentenceId) : undefined;
    const wp = progress ? getWordProgress(progress, w.id) : undefined;
    const status = wp?.status ?? 0;
    const wrong = wp?.wrong ?? 0;
    const correct = wp?.correct ?? 0;
    const hasActiveError = Boolean(
      wp?.lastErrorAt && (!wp.resolvedErrorAt || wp.lastErrorAt > wp.resolvedErrorAt)
    );
    const isDifficult = hasActiveError || wrong > correct;
    const isDueReview = progress ? isWordDueForReview(progress, w.id, now) : false;

    let baseWeight = status === 1 ? 2.2 : status === 2 ? 1.9 : status === 3 ? 0.75 : 1.0;
    if (hasActiveError) baseWeight += 2.0;
    if (wrong > 0 && correct + wrong > 0) {
      baseWeight += Math.min(1.5, (wrong / (correct + wrong)) * 1.8);
    }
    if (isDueReview) baseWeight += 0.9;
    // Signaux AlgoBoost (confidenceScore 0..100 & easeFactor 1.3..2.8)
    if (typeof wp?.confidenceScore === 'number' && Number.isFinite(wp.confidenceScore)) {
      const clampedConf = Math.max(0, Math.min(100, wp.confidenceScore));
      baseWeight += ((100 - clampedConf) / 100) * 1.8;
    }
    if (typeof wp?.easeFactor === 'number' && Number.isFinite(wp.easeFactor)) {
      baseWeight += Math.max(0, (2.5 - wp.easeFactor) * 1.1);
    }

    // T1 : Signal ML local (probabilité de rappel + lenteur relative)
    let mlRecallProb: number | undefined;
    if (progress && model) {
      const fComp = extractWordAxisFeatures(w, 'comp', progress, knownChars, now);
      mlRecallProb = predictRecallProbability(model.weights, fComp);
      baseWeight += (1 - mlRecallProb) * 2.2;
      if ((wp?.relativeLatencyEma ?? 1) > 1.2) {
        baseWeight += 0.7;
      }
    }

    const item: JadeTileVocabItem = {
      id: w.id,
      hskLevel: w.level,
      hanzi: w.hanzi,
      pinyin: w.pinyin,
      meaning: w.fr,
      partOfSpeech: w.pos,
      exampleHanzi: sentence?.hanzi ?? '',
      examplePinyin: sentence?.pinyin ?? '',
      exampleMeaning: sentence?.fr ?? '',
      status,
      isDifficult,
      baseWeight,
      isDueReview,
      ...(mlRecallProb !== undefined ? { mlRecallProb } : {}),
      audio: w.audio,
      chars: w.chars,
      frAlt: w.frAlt,
    };

    if (progress) {
      if (status > 0) {
        learnedOrStarted.push(item);
      } else {
        unseen.push(item);
      }
    } else {
      unseen.push(item);
    }
  }

  if (!progress) {
    return unseen;
  }

  if (learnedOrStarted.length >= MIN_PLAYABLE_WORDS) {
    return learnedOrStarted;
  }

  const needed = Math.max(0, TOPUP_TARGET_WORDS - learnedOrStarted.length);
  // Top-up intelligent : privilégier les mots neufs contenant des caractères déjà connus
  unseen.sort((a, b) => {
    const ratioA =
      a.chars.length > 0 ? a.chars.filter((c) => knownChars.has(c)).length / a.chars.length : 0;
    const ratioB =
      b.chars.length > 0 ? b.chars.filter((c) => knownChars.has(c)).length / b.chars.length : 0;
    return ratioB - ratioA;
  });
  return [...learnedOrStarted, ...unseen.slice(0, needed)];
}

/**
 * Mélange de Fisher-Yates.
 */
export function shuffleArray<T>(list: T[]): T[] {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * Sélectionne N mots distincts en évitant les doublons de traduction ou de hanzi visibles en même temps.
 */
export function pickDistinctVocab(
  pool: JadeTileVocabItem[],
  count: number,
  excludeIds: Set<number> = new Set(),
  prioritizeFocus = false
): JadeTileVocabItem[] {
  let candidates = pool.filter((item) => !excludeIds.has(item.id));
  if (candidates.length < count) {
    candidates = [...pool];
  }

  let ordered: JadeTileVocabItem[];
  if (prioritizeFocus) {
    const difficult = shuffleArray(candidates.filter((c) => c.isDifficult || c.status === 1 || c.status === 2));
    const others = shuffleArray(candidates.filter((c) => !c.isDifficult && c.status !== 1 && c.status !== 2));
    ordered = [...difficult, ...others];
  } else {
    ordered = shuffleArray(candidates);
  }

  const picked: JadeTileVocabItem[] = [];
  const usedMeanings = new Set<string>();
  const usedHanzi = new Set<string>();

  for (const item of ordered) {
    if (picked.length >= count) break;
    const normMeaning = item.meaning.trim().toLowerCase();
    if (usedMeanings.has(normMeaning) || usedHanzi.has(item.hanzi)) continue;
    usedMeanings.add(normMeaning);
    usedHanzi.add(item.hanzi);
    picked.push(item);
  }

  return picked;
}

export interface PickAdaptiveVocabParams {
  pool: JadeTileVocabItem[];
  count: number;
  excludeIds?: Set<number>;
  excludeHanzi?: Set<string>;
  excludeMeanings?: Set<string>;
  sessionModel?: Map<number, SessionWordModelEntry>;
  currentStep?: number;
  tensionMode?: JadeTensionMode;
}

/**
 * Tirage pondéré sans remise :
 * - Exclut strictement les mots déjà visibles ou en attente (id, hanzi, traduction).
 * - Respecte le cooldown de session (relâché automatiquement si trop peu de candidats).
 * - Ajuste l'exposant des poids selon le mode de tension DDA (challenge / neutral / relief).
 */
export function pickAdaptiveVocab({
  pool,
  count,
  excludeIds = new Set(),
  excludeHanzi = new Set(),
  excludeMeanings = new Set(),
  sessionModel,
  currentStep = 0,
  tensionMode = 'neutral',
}: PickAdaptiveVocabParams): JadeTileVocabItem[] {
  const baseEligible = pool.filter(
    (item) =>
      !excludeIds.has(item.id) &&
      !excludeHanzi.has(item.hanzi) &&
      !excludeMeanings.has(item.meaning.trim().toLowerCase())
  );

  let candidates = baseEligible.filter((item) => {
    const entry = sessionModel?.get(item.id);
    return !entry || entry.cooldownUntilStep <= currentStep;
  });

  if (candidates.length < count) {
    candidates = baseEligible.length >= count ? baseEligible : [...pool];
  }

  const exponent =
    tensionMode === 'challenge' ? 1.25 : tensionMode === 'relief' ? 0.45 : 1.0;

  const weighted = candidates.map((item) => {
    const mult = sessionModel?.get(item.id)?.multiplier ?? 1;
    const raw = Math.max(0.05, (item.baseWeight || 1) * mult);
    return { item, weight: Math.pow(raw, exponent) };
  });

  const picked: JadeTileVocabItem[] = [];
  const usedMeanings = new Set<string>(excludeMeanings);
  const usedHanzi = new Set<string>(excludeHanzi);
  const remaining = [...weighted];

  while (picked.length < count && remaining.length > 0) {
    let totalWeight = 0;
    for (const entry of remaining) totalWeight += entry.weight;

    let r = Math.random() * (totalWeight || 1);
    let chosenIdx = remaining.length - 1;
    for (let i = 0; i < remaining.length; i++) {
      r -= remaining[i].weight;
      if (r <= 0) {
        chosenIdx = i;
        break;
      }
    }

    const [chosen] = remaining.splice(chosenIdx, 1);
    const normMeaning = chosen.item.meaning.trim().toLowerCase();
    if (usedMeanings.has(normMeaning) || usedHanzi.has(chosen.item.hanzi)) {
      continue;
    }
    usedMeanings.add(normMeaning);
    usedHanzi.add(chosen.item.hanzi);
    picked.push(chosen.item);
  }

  return picked;
}

/**
 * Régulateur DDA en boucle fermée pour Classic · Pressure :
 * - Cible ~50 % de remplissage (14 / 28 tuiles) sur une courbe de 5 minutes (300 s).
 * - Accélère si le puits est trop vide (< 40 %), ralentit légèrement près du haut (> 75 %),
 *   et accélère après 5 minutes pour garantir une fin de partie naturelle.
 */
export function computeNextPressureDropDelayMs(
  tileCount: number,
  elapsedSec: number,
  maxTiles = 28
): { minMs: number; maxMs: number; delayMs: number } {
  const timeRatio = Math.min(1, Math.max(0, elapsedSec) / 300);
  const baseMin = 2900 - timeRatio * 1100; // 2.9s -> 1.8s
  const baseMax = 3800 - timeRatio * 1300; // 3.8s -> 2.5s

  const fillRatio = maxTiles > 0 ? tileCount / maxTiles : 0.5;
  let fillMultiplier = 1.0;
  if (tileCount <= 10 && elapsedSec <= 90) {
    // <= 2 rangées + moitié de la 3e pendant les 90 premières secondes : accélération nette
    fillMultiplier = 0.22;
  } else if (fillRatio <= 0.4) {
    fillMultiplier = 0.38;
  } else if (fillRatio <= 0.5) {
    fillMultiplier = 0.68;
  } else if (fillRatio <= 0.65) {
    fillMultiplier = 1.0;
  } else if (fillRatio <= 0.78) {
    fillMultiplier = 1.22 - 0.2 * timeRatio;
  } else {
    fillMultiplier = 1.4 - 0.35 * timeRatio;
  }

  const overtimeFactor =
    elapsedSec > 300 ? Math.max(0.45, 1 - (elapsedSec - 300) / 90) : 1.0;

  const minMs = Math.round(baseMin * fillMultiplier * overtimeFactor);
  const maxMs = Math.round(baseMax * fillMultiplier * overtimeFactor);
  const delayMs = Math.round(minMs + Math.random() * Math.max(0, maxMs - minMs));
  return { minMs, maxMs, delayMs };
}

function createDefaultHighScores(): JadeHighScoresByMode {
  return {
    calm: {
      matthieu: { lastScore: 0, highScore: 0, updatedAt: 0 },
      agathe: { lastScore: 0, highScore: 0, updatedAt: 0 },
    },
    pressure: {
      matthieu: { lastScore: 0, highScore: 0, updatedAt: 0 },
      agathe: { lastScore: 0, highScore: 0, updatedAt: 0 },
    },
  };
}

export function loadJadeHighScores(): JadeHighScoresByMode {
  try {
    const raw = window.localStorage.getItem(HIGH_SCORES_STORAGE_KEY);
    if (!raw) return createDefaultHighScores();
    const parsed = JSON.parse(raw) as Partial<JadeHighScoresByMode>;
    const defaults = createDefaultHighScores();
    return {
      calm: {
        matthieu: parsed.calm?.matthieu ?? defaults.calm.matthieu,
        agathe: parsed.calm?.agathe ?? defaults.calm.agathe,
      },
      pressure: {
        matthieu: parsed.pressure?.matthieu ?? defaults.pressure.matthieu,
        agathe: parsed.pressure?.agathe ?? defaults.pressure.agathe,
      },
    };
  } catch {
    return createDefaultHighScores();
  }
}

export function recordJadeScore(
  mode: JadeGameMode,
  profileId: ProfileId,
  score: number
): JadeHighScoresByMode {
  const current = loadJadeHighScores();
  const prev = current[mode][profileId];
  const next: JadeHighScoresByMode = {
    ...current,
    [mode]: {
      ...current[mode],
      [profileId]: {
        lastScore: score,
        highScore: Math.max(prev.highScore, score),
        updatedAt: Date.now(),
      },
    },
  };
  try {
    window.localStorage.setItem(HIGH_SCORES_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
  return next;
}

function sanitizeScoreRecord(raw: unknown): JadeProfileScoreRecord {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { lastScore: 0, highScore: 0, updatedAt: 0 };
  }
  const obj = raw as Record<string, unknown>;
  const lastScore =
    typeof obj.lastScore === 'number' && Number.isFinite(obj.lastScore) && obj.lastScore >= 0
      ? Math.floor(obj.lastScore)
      : 0;
  const highScore =
    typeof obj.highScore === 'number' && Number.isFinite(obj.highScore) && obj.highScore >= 0
      ? Math.floor(obj.highScore)
      : 0;
  const updatedAt =
    typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) && obj.updatedAt >= 0
      ? Math.floor(obj.updatedAt)
      : 0;
  return { lastScore, highScore: Math.max(highScore, lastScore), updatedAt };
}

export function extractProfileTetraScores(
  state?: ProfileProgressState | null
): Record<JadeGameMode, JadeProfileScoreRecord> {
  const empty = {
    calm: { lastScore: 0, highScore: 0, updatedAt: 0 },
    pressure: { lastScore: 0, highScore: 0, updatedAt: 0 },
  };
  const card = state?.notes?.[TETRA_SCORE_NOTE_ID];
  if (!card || !card.content) return empty;
  try {
    const parsed = JSON.parse(card.content) as Record<string, unknown>;
    return {
      calm: sanitizeScoreRecord(parsed.calm),
      pressure: sanitizeScoreRecord(parsed.pressure),
    };
  } catch {
    return empty;
  }
}

function mergeTwoScoreRecords(
  a: JadeProfileScoreRecord,
  b: JadeProfileScoreRecord
): JadeProfileScoreRecord {
  const newer = a.updatedAt >= b.updatedAt ? a : b;
  return {
    lastScore: newer.lastScore,
    highScore: Math.max(a.highScore, b.highScore),
    updatedAt: Math.max(a.updatedAt, b.updatedAt),
  };
}

export function buildSyncedHighScores(store?: ProfilesStore | null): JadeHighScoresByMode {
  const local = loadJadeHighScores();
  if (!store) return local;

  const mCloud = extractProfileTetraScores(store.matthieu);
  const aCloud = extractProfileTetraScores(store.agathe);

  return {
    calm: {
      matthieu: mergeTwoScoreRecords(local.calm.matthieu, mCloud.calm),
      agathe: mergeTwoScoreRecords(local.calm.agathe, aCloud.calm),
    },
    pressure: {
      matthieu: mergeTwoScoreRecords(local.pressure.matthieu, mCloud.pressure),
      agathe: mergeTwoScoreRecords(local.pressure.agathe, aCloud.pressure),
    },
  };
}

/**
 * Enregistre le score Tetra HSK dans `state.notes[TETRA_SCORE_NOTE_ID]` (deleted: true) :
 * - Compatible à 100 % avec le pare-feu SQL `_validate_progress_json` de Supabase sans migration SQL
 * - Masqué des fiches de notes utilisateur (`getActiveStudyNotes`)
 * - Ne modifie aucun mot (`words`) ni caractère (`charOverrides`)
 */
export function recordTetraScoreInProfile(
  state: ProfileProgressState,
  mode: JadeGameMode,
  score: number,
  now = Date.now()
): ProfileProgressState {
  const current = extractProfileTetraScores(state);
  const local = loadJadeHighScores()[mode][state.profileId];
  const prevHigh = Math.max(current[mode].highScore, local.highScore);
  const safeScore = Math.max(0, Math.floor(score));

  const nextPayload: Record<JadeGameMode, JadeProfileScoreRecord> = {
    ...current,
    [mode]: {
      lastScore: safeScore,
      highScore: Math.max(prevHigh, safeScore),
      updatedAt: now,
    },
  };

  return {
    ...state,
    lastActiveAt: now,
    notes: {
      ...(state.notes || {}),
      [TETRA_SCORE_NOTE_ID]: {
        id: TETRA_SCORE_NOTE_ID,
        title: 'Tetra HSK',
        content: JSON.stringify(nextPayload),
        categoryId: 'general',
        level: 'all',
        pinned: false,
        deleted: true,
        updatedAt: now,
      },
    },
  };
}

export const HARD_TILE_MIN_PROB = 0.25;
export const HARD_TILE_MAX_PROB = 0.4;
export const BASE_MATCH_POINTS = 10;
export const HARD_MATCH_POINTS = 15;

/**
 * Probabilité évolutive (20 % -> 30 %) qu'une tuile hanzi apparaisse sans pinyin :
 * - En mode `pressure` : rampe linéaire de 20 % à 30 % sur 300 s (même horizon que le DDA).
 * - En mode `calm` : rampe linéaire de 20 % à 30 % sur 120 s (CALM_DURATION_SEC).
 */
export function computeHardTileProbability(
  elapsedSec: number,
  mode: JadeGameMode = 'pressure'
): number {
  const rampDurationSec = mode === 'calm' ? 120 : 300;
  const timeRatio = Math.min(1, Math.max(0, elapsedSec) / rampDurationSec);
  return HARD_TILE_MIN_PROB + (HARD_TILE_MAX_PROB - HARD_TILE_MIN_PROB) * timeRatio;
}

export function rollIsHardTile(
  elapsedSec: number,
  mode: JadeGameMode = 'pressure',
  rng: () => number = Math.random
): boolean {
  return rng() < computeHardTileProbability(elapsedSec, mode);
}

/**
 * T2 : Tuile Hard intelligente qui conserve la moyenne globale (25 % -> 40 %)
 * tout en ciblant les mots solides (P_ML >= 0.72) et en protégeant les mots fragiles (P_ML < 0.50).
 */
export function rollIsHardTileForWord(
  elapsedSec: number,
  mode: JadeGameMode = 'pressure',
  mlRecallProb?: number,
  rng: () => number = Math.random
): boolean {
  const base = computeHardTileProbability(elapsedSec, mode);
  if (typeof mlRecallProb !== 'number' || !Number.isFinite(mlRecallProb)) {
    return rng() < base;
  }
  const adjusted =
    mlRecallProb >= 0.72
      ? Math.min(0.85, base * 1.45)
      : mlRecallProb < 0.5
        ? Math.max(0.08, base * 0.45)
        : base;
  return rng() < adjusted;
}

export const STAGNANT_MIN_SEC = 35;
export const STAGNANT_MIN_BYPASSED_PAIRS = 4;

/**
 * Détecte une paire complète restée bloquée/évitée quasiment toute la partie.
 */
export function isPairStagnant(params: {
  pairCompleteElapsedSec: number;
  bypassedPairs: number;
  sessionDurationSec: number;
}): boolean {
  const { pairCompleteElapsedSec, bypassedPairs, sessionDurationSec } = params;
  if (bypassedPairs < STAGNANT_MIN_BYPASSED_PAIRS) return false;
  if (pairCompleteElapsedSec >= STAGNANT_MIN_SEC) return true;
  if (sessionDurationSec >= 45 && pairCompleteElapsedSec >= sessionDurationSec * 0.55) {
    return true;
  }
  return false;
}

export function computeMatchScore(comboValue: number, isHardPair = false): number {
  return (isHardPair ? HARD_MATCH_POINTS : BASE_MATCH_POINTS) * comboValue;
}
