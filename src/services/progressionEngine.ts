import type {
  AttemptTelemetryInput,
  CharOverride,
  HskChar,
  HskLevel,
  HskWord,
  MasteryStatus,
  ProfileId,
  ProfileProgressState,
  SkillAxis,
  SkillStat,
  StudyNoteCard,
  WordProgress,
} from '../types/learning';
import { evaluateResponseTiming } from './adaptiveLearner';
import { SKILL_AXES, getSkillForKind } from './skillAxes';

export function createEmptyProfileState(profileId: ProfileId): ProfileProgressState {
  return {
    profileId,
    words: {},
    charOverrides: {},
    notes: {},
    sessionsCompleted: 0,
    totalAnswers: 0,
    totalCorrect: 0,
    lastActiveAt: 0,
  };
}

export function getWordProgress(state: ProfileProgressState, wordId: number): WordProgress {
  return (
    state.words[String(wordId)] || {
      status: 0,
      streak: 0,
      correct: 0,
      wrong: 0,
      updatedAt: 0,
    }
  );
}

export function getWordStatus(state: ProfileProgressState, wordId: number): MasteryStatus {
  return state.words[String(wordId)]?.status ?? 0;
}

/**
 * Statut d'un caractère unique sur la Map :
 * - Si l'utilisateur a cliqué/marqué manuellement ce caractère, utilise charOverrides[char].
 * - Sinon, dérive le statut à partir des mots HSK qui contiennent ce caractère :
 *   - Si le caractère existe en tant que mot à 1 caractère, prend son statut s'il est > 0.
 *   - Sinon, prend le statut le plus avancé parmi les mots contenant ce caractère.
 */
export function getCharStatus(
  state: ProfileProgressState,
  charEntry: HskChar,
  wordsById: Map<number, HskWord>
): MasteryStatus {
  const override = state.charOverrides[charEntry.char];
  if (override) {
    return override.status;
  }

  let singleWordStatus: MasteryStatus | null = null;
  let maxDerived: MasteryStatus = 0;

  for (const wid of charEntry.wordIds) {
    const w = wordsById.get(wid);
    const st = getWordStatus(state, wid);
    if (w && w.hanzi === charEntry.char) {
      singleWordStatus = st;
    }
    if (st > maxDerived) {
      maxDerived = st;
    }
  }

  if (singleWordStatus !== null && singleWordStatus > 0) {
    return singleWordStatus;
  }
  return maxDerived;
}

/**
 * Découverte d'une fiche (ex. dans le Parcours) :
 * Blanc (0) -> Rouge (1). Si déjà >= 1, ne régresse pas.
 */
export function markWordDiscovered(
  state: ProfileProgressState,
  wordId: number,
  now = Date.now()
): ProfileProgressState {
  const key = String(wordId);
  const prev = getWordProgress(state, wordId);
  if (prev.status >= 1) {
    return state;
  }
  return {
    ...state,
    lastActiveAt: now,
    words: {
      ...state.words,
      [key]: {
        ...prev,
        status: 1,
        updatedAt: now,
        manual: false,
      },
    },
  };
}

/**
 * Marquage manuel depuis la Map interactive ou la Fiche du mot :
 * Applique directement 0 (Blanc), 1 (Rouge), 2 (Orange) ou 3 (Vert).
 */
export function setWordStatusManual(
  state: ProfileProgressState,
  wordId: number,
  status: MasteryStatus,
  now = Date.now()
): ProfileProgressState {
  const key = String(wordId);
  const prev = getWordProgress(state, wordId);
  const nextWord: WordProgress =
    status === 0
      ? {
          status: 0,
          streak: 0,
          correct: 0,
          wrong: 0,
          updatedAt: now,
          manual: true,
        }
      : {
          ...prev,
          status,
          streak: status === 3 ? Math.max(prev.streak, 4) : status === 2 ? Math.max(prev.streak, 2) : Math.max(prev.streak, 0),
          updatedAt: now,
          manual: true,
          ...(status === 3 && prev.lastErrorAt ? { resolvedErrorAt: now } : {}),
          ...(status === 3 ? { greenErrors: 0 } : {}),
          ...(status === 3 && !prev.nextReviewAt
            ? { nextReviewAt: now + computeNextReviewIntervalMs(4, prev.easeFactor) }
            : {}),
        };

  return {
    ...state,
    lastActiveAt: now,
    words: {
      ...state.words,
      [key]: nextWord,
    },
  };
}

/**
 * Marquage manuel en lot sur la Map (ex. tout un filtre ou tout un palier).
 */
export function setWordsStatusBatch(
  state: ProfileProgressState,
  wordIds: number[],
  status: MasteryStatus,
  now = Date.now()
): ProfileProgressState {
  const nextWords = { ...state.words };
  for (const wid of wordIds) {
    const key = String(wid);
    const prev = getWordProgress(state, wid);
    nextWords[key] =
      status === 0
        ? { status: 0, streak: 0, correct: 0, wrong: 0, updatedAt: now, manual: true }
        : {
            ...prev,
            status,
            streak: status === 3 ? Math.max(prev.streak, 4) : status === 2 ? Math.max(prev.streak, 2) : prev.streak,
            updatedAt: now,
            manual: true,
          };
  }
  return {
    ...state,
    lastActiveAt: now,
    words: nextWords,
  };
}

/**
 * Marquage manuel d'un caractère unique en vue Caractères sur la Map.
 * Met également à jour le mot à 1 caractère correspondant s'il existe dans le HSK.
 */
export function setCharStatusManual(
  state: ProfileProgressState,
  charEntry: HskChar,
  status: MasteryStatus,
  wordsById: Map<number, HskWord>,
  now = Date.now()
): ProfileProgressState {
  let next: ProfileProgressState = {
    ...state,
    lastActiveAt: now,
    charOverrides: {
      ...state.charOverrides,
      [charEntry.char]: { status, updatedAt: now } satisfies CharOverride,
    },
  };

  for (const wid of charEntry.wordIds) {
    const w = wordsById.get(wid);
    if (w && w.hanzi === charEntry.char) {
      next = setWordStatusManual(next, wid, status, now);
    }
  }
  return next;
}

export function computeNextReviewIntervalMs(streak: number, easeFactor?: number): number {
  if (streak <= 0) return 0;
  let baseMs = 0;
  if (streak === 1) baseMs = 4 * 3600_000;
  else if (streak === 2) baseMs = 16 * 3600_000;
  else if (streak === 3) baseMs = 2 * 86400_000;
  else if (streak === 4) baseMs = 5 * 86400_000;
  else if (streak === 5) baseMs = 12 * 86400_000;
  else baseMs = 25 * 86400_000;

  if (typeof easeFactor === 'number') {
    return Math.round(baseMs * (easeFactor / 2.5));
  }
  return baseMs;
}

/**
 * Confiance effective à l'instant `now` :
 * Le temps qui passe érode progressivement la fraîcheur mémorielle sans jamais changer
 * le statut du mot ni l'envoyer dans « Erreurs passées » — cela sert uniquement à
 * faire remonter les mots anciens dans « À réviser ».
 */
export function getEffectiveConfidenceScore(wp: WordProgress, now = Date.now()): number {
  const base =
    typeof wp.confidenceScore === 'number'
      ? wp.confidenceScore
      : wp.status === 3
        ? 90
        : wp.status === 2
          ? 70
          : 50;

  if (!wp.updatedAt || now <= wp.updatedAt) {
    return base;
  }

  const fallbackInterval = computeNextReviewIntervalMs(
    Math.max(1, wp.streak || (wp.status === 3 ? 4 : 2)),
    wp.easeFactor
  );
  const intervalMs =
    typeof wp.nextReviewAt === 'number' && wp.nextReviewAt > wp.updatedAt
      ? wp.nextReviewAt - wp.updatedAt
      : fallbackInterval;

  if (intervalMs <= 0) return base;

  const elapsedMs = now - wp.updatedAt;
  if (elapsedMs <= intervalMs) {
    // Légère baisse jusqu'à -20% à l'approche de l'échéance SRS
    return Math.max(10, Math.round(base * (1 - 0.2 * (elapsedMs / intervalMs))));
  }

  // Au-delà de l'échéance : décroissance exponentielle douce
  const overdueRatio = (elapsedMs - intervalMs) / Math.max(intervalMs, 86400_000);
  return Math.max(10, Math.round(base * 0.8 * Math.exp(-0.35 * overdueRatio)));
}

export type ShieldEvent = 'cracked' | 'broken';

/**
 * Enregistre le résultat d'un exercice sur un mot (Algorithme AlgoBoost SM-2 + Bouclier Vert + Multi-axes) :
 * - Bonne réponse :
 *   - streak + 1, correct + 1, répare le bouclier Vert (greenErrors = 0)
 *   - Calcul de easeFactor, confidenceScore (0-100) et intervalDays
 *   - streak >= 4 (ou confidenceScore >= 90) + validation multi-axes -> Vert (3)
 *   - streak >= 2 -> Orange (2)
 *   - sinon -> Rouge (1)
 * - Mauvaise réponse (Bouclier Vert 2 erreurs + Régression Douce) :
 *   - 1re erreur sur Vert (3) : le bouclier absorbe (reste Vert, greenErrors = 1, shieldEvent = 'cracked'),
 *     planifié dans « À réviser » (nextReviewAt = now) sans polluer « Erreurs passées »
 *   - 2e erreur sur Vert (3) : le bouclier se brise (redescend en Orange 2, greenErrors = 0, shieldEvent = 'broken')
 *     et entre dans « Erreurs passées » (lastErrorAt = now)
 *   - Erreur sur Blanc/Rouge/Orange : entre dans « Erreurs passées » (lastErrorAt = now)
 */
export interface RecordAnswerOptions {
  capAtLearning?: boolean;
  telemetry?: AttemptTelemetryInput;
}

export function recordExerciseAnswer(
  state: ProfileProgressState,
  wordId: number,
  isCorrect: boolean,
  now = Date.now(),
  kind?: string,
  telemetryOrOptions?: AttemptTelemetryInput | RecordAnswerOptions,
  extraOptions?: { capAtLearning?: boolean }
): {
  nextState: ProfileProgressState;
  prevStatus: MasteryStatus;
  nextStatus: MasteryStatus;
  shieldEvent?: ShieldEvent;
} {
  const isTelemetryArg =
    Boolean(telemetryOrOptions) &&
    typeof telemetryOrOptions === 'object' &&
    'activeResponseMs' in telemetryOrOptions;
  const telemetry: AttemptTelemetryInput | undefined = isTelemetryArg
    ? (telemetryOrOptions as AttemptTelemetryInput)
    : (telemetryOrOptions as RecordAnswerOptions | undefined)?.telemetry;
  const options: { capAtLearning?: boolean } | undefined = isTelemetryArg
    ? extraOptions
    : (telemetryOrOptions as RecordAnswerOptions | undefined);
  const key = String(wordId);
  const prev = getWordProgress(state, wordId);
  const prevStatus = prev.status;
  const prevEase = prev.easeFactor ?? 2.5;
  const timing = telemetry ? evaluateResponseTiming(kind, telemetry) : null;

  const telemetryPatch: Partial<WordProgress> = {};
  if (timing) {
    if (timing.isTimeValid) {
      const prevValid = prev.validTimeCount ?? 0;
      telemetryPatch.lastResponseMs = timing.activeMs;
      telemetryPatch.avgResponseMs =
        prevValid > 0 && prev.avgResponseMs
          ? Math.round(prev.avgResponseMs * 0.7 + timing.activeMs * 0.3)
          : timing.activeMs;
      telemetryPatch.relativeLatencyEma =
        prevValid > 0 && typeof prev.relativeLatencyEma === 'number'
          ? Math.round((prev.relativeLatencyEma * 0.7 + timing.relativeLatency * 0.3) * 1000) / 1000
          : Math.round(timing.relativeLatency * 1000) / 1000;
      telemetryPatch.validTimeCount = prevValid + 1;
    } else if (timing.category === 'distracted_outlier') {
      telemetryPatch.outlierTimeCount = (prev.outlierTimeCount ?? 0) + 1;
    }
  }
  if (telemetry && (telemetry.usedHint || telemetry.audioReplays >= 2)) {
    telemetryPatch.hintCount = (prev.hintCount ?? 0) + 1;
  }

  const axis = kind ? getSkillForKind(kind) : null;
  let nextSkills: Partial<Record<SkillAxis, SkillStat>> | undefined = prev.skills;
  let nextRecentKinds: string[] | undefined = prev.recentKinds;

  if (kind && axis) {
    const prevAxis = prev.skills?.[axis] || { ok: 0, ko: 0, streak: 0 };
    const updatedAxis: SkillStat = isCorrect
      ? { ok: prevAxis.ok + 1, ko: prevAxis.ko, streak: prevAxis.streak + 1 }
      : { ok: prevAxis.ok, ko: prevAxis.ko + 1, streak: 0 };
    nextSkills = {
      ...(prev.skills || {}),
      [axis]: updatedAxis,
    };
    nextRecentKinds = [...(prev.recentKinds || []), kind].slice(-3);
  }

  let nextWord: WordProgress;
  let shieldEvent: ShieldEvent | undefined;

  if (isCorrect) {
    const nextStreak = prev.streak + 1;
    const nextCorrect = prev.correct + 1;
    const nextWrong = prev.wrong;
    const totalAttempts = nextCorrect + nextWrong;
    const ratio = totalAttempts > 0 ? nextCorrect / totalAttempts : 1;
    const hasEffort = Boolean(telemetry?.usedHint) || timing?.category === 'hesitant';
    const nextEase = prev.easeFactor
      ? hasEffort
        ? prevEase
        : Math.min(3.2, Math.round((prevEase + 0.1) * 100) / 100)
      : 2.5;

    // Score de confiance AlgoBoost (0-100) combinant ratio historique (60%) et streak (40%)
    const confidenceScore = Math.min(
      100,
      Math.round(ratio * 60 + Math.min(4, nextStreak) * 10)
    );

    let nextStatus: MasteryStatus = prevStatus;

    if (prevStatus === 3) {
      nextStatus = 3;
    } else if (nextStreak >= 4 || confidenceScore >= 90) {
      if (axis && nextSkills) {
        const axesWithOk = SKILL_AXES.filter((ax) => (nextSkills?.[ax]?.ok ?? 0) >= 1).length;
        nextStatus = axesWithOk >= 2 ? 3 : (Math.max(prevStatus, 2) as MasteryStatus);
      } else {
        nextStatus = 3;
      }
    } else if (nextStreak >= 2) {
      nextStatus = Math.max(prevStatus, 2) as MasteryStatus;
    } else {
      nextStatus = Math.max(prevStatus, 1) as MasteryStatus;
    }

    const resolvedErrorAt =
      prev.lastErrorAt && nextStreak >= 2 && (!prev.resolvedErrorAt || prev.resolvedErrorAt < prev.lastErrorAt)
        ? now
        : prev.resolvedErrorAt;

    if (options?.capAtLearning && prevStatus !== 3 && nextStatus === 3) {
      nextStatus = 2;
    }

    const rawIntervalMs = computeNextReviewIntervalMs(nextStreak, nextEase);
    const intervalMs =
      options?.capAtLearning && prevStatus !== 3
        ? Math.min(rawIntervalMs, 24 * 3600 * 1000)
        : rawIntervalMs;
    const intervalDays = Math.round((intervalMs / (86400 * 1000)) * 100) / 100;

    nextWord = {
      ...prev,
      status: nextStatus,
      streak: nextStreak,
      correct: nextCorrect,
      updatedAt: now,
      nextReviewAt: now + intervalMs,
      resolvedErrorAt,
      manual: false,
      easeFactor: nextEase,
      confidenceScore,
      intervalDays,
      ...telemetryPatch,
      greenErrors: 0,
      ...(nextSkills ? { skills: nextSkills } : {}),
      ...(nextRecentKinds ? { recentKinds: nextRecentKinds } : {}),
    };
  } else {
    const nextWrong = prev.wrong + 1;
    const totalAttempts = prev.correct + nextWrong;
    const ratio = totalAttempts > 0 ? prev.correct / totalAttempts : 0;
    const nextEase = Math.max(1.3, Math.round((prevEase - 0.2) * 100) / 100);

    // Soft streak decay : si la streak était >= 4, conserve la moitié, sinon retombe à 0
    const nextStreak = prev.streak >= 4 ? Math.floor(prev.streak / 2) : 0;
    const confidenceScore = Math.min(
      100,
      Math.max(0, Math.round(ratio * 60 + Math.min(4, nextStreak) * 10))
    );

    const prevGreenErrors = prev.greenErrors ?? 0;
    const isShieldAbsorbed = prevStatus === 3 && prevGreenErrors < 1;

    if (isShieldAbsorbed) {
      // 1re erreur sur un mot Vert : bouclier fissuré, reste Vert et passe dans « À réviser »
      shieldEvent = 'cracked';
      nextWord = {
        ...prev,
        status: 3,
        streak: nextStreak,
        wrong: nextWrong,
        updatedAt: now,
        nextReviewAt: now,
        manual: false,
        easeFactor: nextEase,
        confidenceScore,
        intervalDays: 0,
        greenErrors: 1,
        ...telemetryPatch,
        ...(axis ? { lastErrorAxis: axis } : {}),
        ...(nextSkills ? { skills: nextSkills } : {}),
        ...(nextRecentKinds ? { recentKinds: nextRecentKinds } : {}),
      };
    } else {
      // 2e erreur sur Vert -> bouclier brisé (Vert -> Orange) ; sinon reste Rouge/Orange
      if (prevStatus === 3) {
        shieldEvent = 'broken';
      }
      const nextStatus: MasteryStatus =
        prevStatus === 3 ? 2 : prevStatus === 0 ? 1 : prevStatus;

      nextWord = {
        ...prev,
        status: nextStatus,
        streak: nextStreak,
        wrong: nextWrong,
        lastErrorAt: now,
        updatedAt: now,
        nextReviewAt: now,
        manual: false,
        easeFactor: nextEase,
        confidenceScore,
        intervalDays: 0,
        greenErrors: 0,
        ...telemetryPatch,
        ...(axis ? { lastErrorAxis: axis } : {}),
        ...(nextSkills ? { skills: nextSkills } : {}),
        ...(nextRecentKinds ? { recentKinds: nextRecentKinds } : {}),
      };
    }
  }

  return {
    prevStatus,
    nextStatus: nextWord.status,
    ...(shieldEvent ? { shieldEvent } : {}),
    nextState: {
      ...state,
      totalAnswers: state.totalAnswers + 1,
      totalCorrect: state.totalCorrect + (isCorrect ? 1 : 0),
      lastActiveAt: now,
      words: {
        ...state.words,
        [key]: nextWord,
      },
    },
  };
}

export function incrementCompletedSessions(
  state: ProfileProgressState,
  now = Date.now()
): ProfileProgressState {
  return {
    ...state,
    sessionsCompleted: state.sessionsCompleted + 1,
    lastActiveAt: now,
  };
}

/**
 * Retourne les IDs des mots ayant une erreur non encore résolue par 2 bonnes réponses consécutives.
 */
export function getActiveErrorWordIds(state: ProfileProgressState): number[] {
  const result: Array<{ id: number; ts: number }> = [];
  for (const [idStr, wp] of Object.entries(state.words)) {
    if (wp.lastErrorAt && (!wp.resolvedErrorAt || wp.resolvedErrorAt < wp.lastErrorAt)) {
      result.push({ id: Number(idStr), ts: wp.lastErrorAt });
    }
  }
  result.sort((a, b) => b.ts - a.ts);
  return result.map((r) => r.id);
}

function hasActiveError(wp: WordProgress): boolean {
  return Boolean(wp.lastErrorAt && (!wp.resolvedErrorAt || wp.resolvedErrorAt < wp.lastErrorAt));
}

/**
 * « À réviser » (SRS / Anti-oubli) :
 * Réservé aux mots connus ou en cours de consolidation (Orange 2 ou Vert 3)
 * qui n'ont PAS d'erreur active (zéro doublon avec « Erreurs passées »).
 * Sont dus :
 * - un mot Vert avec bouclier fissuré (1re erreur isolée à revérifier)
 * - un mot dont l'échéance SRS est dépassée (nextReviewAt <= now)
 * - un mot dont la confiance effective s'est érodée sous 70% avec le temps
 */
export function isWordDueForReview(
  state: ProfileProgressState,
  wordId: number,
  now = Date.now()
): boolean {
  const wp = state.words[String(wordId)];
  if (!wp || wp.status < 2) return false;
  if (hasActiveError(wp)) return false;
  if ((wp.greenErrors ?? 0) > 0) return true;
  if (typeof wp.nextReviewAt === 'number' && wp.nextReviewAt > 0) {
    return wp.nextReviewAt <= now;
  }
  return getEffectiveConfidenceScore(wp, now) < 70;
}

export function getDueReviewWordIds(state: ProfileProgressState, now = Date.now()): number[] {
  const due: Array<{ id: number; cracked: boolean; conf: number; dueTs: number }> = [];
  for (const [idStr, wp] of Object.entries(state.words)) {
    const wid = Number(idStr);
    if (!isWordDueForReview(state, wid, now)) continue;
    due.push({
      id: wid,
      cracked: (wp.greenErrors ?? 0) > 0,
      conf: getEffectiveConfidenceScore(wp, now),
      dueTs: wp.nextReviewAt ?? 0,
    });
  }
  due.sort((a, b) => {
    if (a.cracked !== b.cracked) return a.cracked ? -1 : 1;
    if (a.conf !== b.conf) return a.conf - b.conf;
    return a.dueTs - b.dueTs;
  });
  return due.map((item) => item.id);
}

/**
 * Fusion Offline-First / Cloud :
 * Pour chaque mot et chaque caractère surchargé, garde l'entrée ayant le updatedAt le plus récent.
 */
function mergeSysTetraNote(lNote: StudyNoteCard, rNote: StudyNoteCard): StudyNoteCard {
  if (lNote.content === rNote.content && lNote.updatedAt === rNote.updatedAt) {
    return rNote;
  }
  try {
    const lObj = JSON.parse(lNote.content || '{}') as Record<
      string,
      { lastScore?: number; highScore?: number; updatedAt?: number }
    >;
    const rObj = JSON.parse(rNote.content || '{}') as Record<
      string,
      { lastScore?: number; highScore?: number; updatedAt?: number }
    >;
    const mergeMode = (mode: 'calm' | 'pressure') => {
      const lm = lObj[mode] || {};
      const rm = rObj[mode] || {};
      const lu = typeof lm.updatedAt === 'number' ? lm.updatedAt : 0;
      const ru = typeof rm.updatedAt === 'number' ? rm.updatedAt : 0;
      const lh = typeof lm.highScore === 'number' ? lm.highScore : 0;
      const rh = typeof rm.highScore === 'number' ? rm.highScore : 0;
      const ll = typeof lm.lastScore === 'number' ? lm.lastScore : 0;
      const rl = typeof rm.lastScore === 'number' ? rm.lastScore : 0;
      return {
        lastScore: lu >= ru ? ll : rl,
        highScore: Math.max(lh, rh, ll, rl),
        updatedAt: Math.max(lu, ru),
      };
    };
    const mergedContent = JSON.stringify({
      calm: mergeMode('calm'),
      pressure: mergeMode('pressure'),
    });
    const maxTs = Math.max(lNote.updatedAt, rNote.updatedAt);
    if (mergedContent === rNote.content && maxTs === rNote.updatedAt) {
      return rNote;
    }
    return {
      ...(lNote.updatedAt >= rNote.updatedAt ? lNote : rNote),
      content: mergedContent,
      deleted: true,
      updatedAt: maxTs,
    };
  } catch {
    return lNote.updatedAt >= rNote.updatedAt ? lNote : rNote;
  }
}

export function mergeProfileStates(
  local: ProfileProgressState,
  remote: ProfileProgressState
): ProfileProgressState {
  const mergedWords: Record<string, WordProgress> = { ...remote.words };
  for (const [wid, lWord] of Object.entries(local.words)) {
    const rWord = mergedWords[wid];
    if (!rWord || lWord.updatedAt >= rWord.updatedAt) {
      mergedWords[wid] = lWord;
    }
  }

  const mergedChars: Record<string, CharOverride> = { ...remote.charOverrides };
  for (const [ch, lChar] of Object.entries(local.charOverrides)) {
    const rChar = mergedChars[ch];
    if (!rChar || lChar.updatedAt >= rChar.updatedAt) {
      mergedChars[ch] = lChar;
    }
  }

  const mergedNotes: Record<string, StudyNoteCard> = { ...(remote.notes || {}) };
  for (const [nid, lNote] of Object.entries(local.notes || {})) {
    const rNote = mergedNotes[nid];
    if (!rNote) {
      mergedNotes[nid] = lNote;
    } else if (nid === '__sys_tetra_hsk_v1') {
      mergedNotes[nid] = mergeSysTetraNote(lNote, rNote);
    } else if (lNote.updatedAt >= rNote.updatedAt) {
      mergedNotes[nid] = lNote;
    }
  }

  return {
    profileId: local.profileId,
    words: mergedWords,
    charOverrides: mergedChars,
    notes: mergedNotes,
    sessionsCompleted: Math.max(local.sessionsCompleted, remote.sessionsCompleted),
    totalAnswers: Math.max(local.totalAnswers, remote.totalAnswers),
    totalCorrect: Math.max(local.totalCorrect, remote.totalCorrect),
    lastActiveAt: Math.max(local.lastActiveAt, remote.lastActiveAt),
  };
}

export function upsertStudyNote(
  state: ProfileProgressState,
  input: {
    id: string;
    title: string;
    content: string;
    categoryId: string;
    level: HskLevel | 'all';
    pinned?: boolean;
  },
  now = Date.now()
): ProfileProgressState {
  const safeId = input.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || `note_${now}`;
  const card: StudyNoteCard = {
    id: safeId,
    title: input.title.slice(0, 120),
    content: input.content.slice(0, 12_000),
    categoryId: input.categoryId || 'general',
    level: input.level,
    pinned: Boolean(input.pinned),
    deleted: false,
    updatedAt: now,
  };
  return {
    ...state,
    lastActiveAt: now,
    notes: {
      ...(state.notes || {}),
      [safeId]: card,
    },
  };
}

export function deleteStudyNote(
  state: ProfileProgressState,
  noteId: string,
  now = Date.now()
): ProfileProgressState {
  const existing = (state.notes || {})[noteId];
  if (!existing) return state;
  return {
    ...state,
    lastActiveAt: now,
    notes: {
      ...(state.notes || {}),
      [noteId]: {
        id: noteId,
        title: '',
        content: '',
        categoryId: 'general',
        level: 'all',
        pinned: false,
        deleted: true,
        updatedAt: now,
      },
    },
  };
}

export function getActiveStudyNotes(state: ProfileProgressState): StudyNoteCard[] {
  return Object.values(state.notes || {})
    .filter((n) => !n.deleted && !n.id.startsWith('__sys_'))
    .sort((a, b) => {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) {
        return a.pinned ? -1 : 1;
      }
      return b.updatedAt - a.updatedAt;
    });
}

export interface SkillCoverage {
  pct: number;
  validated: number;
  started: number;
  total: number;
}

export function computeSkillCoverage(
  words: HskWord[],
  state: ProfileProgressState
): Record<SkillAxis, SkillCoverage> {
  const total = words.length;
  const result = {} as Record<SkillAxis, SkillCoverage>;

  for (const axis of SKILL_AXES) {
    let scoreSum = 0;
    let validated = 0;
    let started = 0;

    for (const w of words) {
      const stat = state.words[String(w.id)]?.skills?.[axis];
      if (!stat) continue;
      scoreSum += Math.min(stat.streak, 2) / 2;
      if (stat.streak >= 2) validated += 1;
      if (stat.ok + stat.ko > 0) started += 1;
    }

    result[axis] = {
      pct: total > 0 ? Math.round((100 * scoreSum) / total) : 0,
      validated,
      started,
      total,
    };
  }

  return result;
}

export interface StatusCounts {
  0: number;
  1: number;
  2: number;
  3: number;
  total: number;
}

export function countWordStatuses(words: HskWord[], state: ProfileProgressState): StatusCounts {
  const counts: StatusCounts = { 0: 0, 1: 0, 2: 0, 3: 0, total: words.length };
  for (const w of words) {
    const st = getWordStatus(state, w.id);
    counts[st] += 1;
  }
  return counts;
}
