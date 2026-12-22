import type {
  AttemptTelemetryInput,
  HskWord,
  ProfileId,
  ProfileProgressState,
  ResponseTimingCategory,
  SkillAxis,
} from '../types/learning';
import { SKILL_AXES, SKILL_LABELS, getSkillForKind } from './skillAxes';

const MODEL_KEY_PREFIX = 'carnet_hsk_ml_model_v1_';
const EVENTS_KEY_PREFIX = 'carnet_hsk_ml_events_v1_';
const MAX_STORED_EVENTS = 500;

export interface TimingEvaluation {
  isTimeValid: boolean;
  category: ResponseTimingCategory;
  activeMs: number;
  baselineMs: number;
  relativeLatency: number;
}

const KIND_BASELINES: Record<string, { baselineMs: number; maxCredibleMs: number }> = {
  'hanzi-to-fr': { baselineMs: 3500, maxCredibleMs: 14_000 },
  'fr-to-hanzi': { baselineMs: 3500, maxCredibleMs: 14_000 },
  'hanzi-to-pinyin': { baselineMs: 3500, maxCredibleMs: 14_000 },
  'true-false': { baselineMs: 3500, maxCredibleMs: 14_000 },
  'audio-to-hanzi': { baselineMs: 4500, maxCredibleMs: 18_000 },
  'audio-to-pinyin': { baselineMs: 4500, maxCredibleMs: 18_000 },
  'audio-to-fr': { baselineMs: 4500, maxCredibleMs: 18_000 },
  'tone-pick': { baselineMs: 6500, maxCredibleMs: 22_000 },
  'char-build': { baselineMs: 6500, maxCredibleMs: 22_000 },
  'usage-context': { baselineMs: 6500, maxCredibleMs: 22_000 },
  'pair-match': { baselineMs: 10_000, maxCredibleMs: 32_000 },
  'sentence-cloze': { baselineMs: 10_000, maxCredibleMs: 32_000 },
  'sentence-order': { baselineMs: 10_000, maxCredibleMs: 32_000 },
  dialogue: { baselineMs: 10_000, maxCredibleMs: 32_000 },
};

/**
 * Évalue la crédibilité du temps de réponse actif et filtre les distractions / clics impulsifs.
 */
export function evaluateResponseTiming(
  kind?: string,
  telemetry?: AttemptTelemetryInput
): TimingEvaluation {
  const cfg = (kind && KIND_BASELINES[kind]) || { baselineMs: 4500, maxCredibleMs: 18_000 };
  if (!telemetry || !Number.isFinite(telemetry.activeResponseMs)) {
    return {
      isTimeValid: false,
      category: 'normal',
      activeMs: 0,
      baselineMs: cfg.baselineMs,
      relativeLatency: 1,
    };
  }

  const activeMs = Math.max(0, Math.round(telemetry.activeResponseMs));
  const relativeLatency = activeMs / cfg.baselineMs;

  if (activeMs < 350) {
    return {
      isTimeValid: false,
      category: 'impulsive',
      activeMs,
      baselineMs: cfg.baselineMs,
      relativeLatency,
    };
  }

  if (
    activeMs > cfg.maxCredibleMs ||
    (telemetry.wasInterrupted && activeMs > cfg.baselineMs * 1.8)
  ) {
    return {
      isTimeValid: false,
      category: 'distracted_outlier',
      activeMs,
      baselineMs: cfg.baselineMs,
      relativeLatency,
    };
  }

  const category: ResponseTimingCategory =
    relativeLatency <= 0.85 ? 'fast' : relativeLatency <= 1.35 ? 'normal' : 'hesitant';

  return {
    isTimeValid: true,
    category,
    activeMs,
    baselineMs: cfg.baselineMs,
    relativeLatency,
  };
}

/**
 * Poids a priori de la régression logistique en ligne (14 features).
 * Permet un démarrage à froid pertinent dès la 1ère question (warm-start).
 */
export const PRIOR_WEIGHTS: number[] = [
  0.1,   // 0: bias
  1.15,  // 1: masteryNorm (status / 3)
  0.85,  // 2: streakNorm
  1.2,   // 3: historicalAccuracy
  0.75,  // 4: forgettingDecay (négatif quand oubli probable)
  0.65,  // 5: fluencySpeedSignal (positif si rapide, négatif si hésitant, 0 si outlier/absent)
  0.55,  // 6: hintDependency (négatif si beaucoup d'indices)
  0.75,  // 7: knownCharsRatio (caractères déjà connus dans le mot)
  0.45,  // 8: wordComplexity (négatif pour mots longs/HSK 2-3)
  0.0,   // 9: axisListen
  0.05,  // 10: axisRead
  0.05,  // 11: axisComp
  -0.1,  // 12: axisCtx
  0.35,  // 13: toneComplexity (négatif si tons 2 ou 3)
];

export interface AdaptiveModelState {
  profileId: ProfileId;
  weights: number[];
  sampleCount: number;
  updatedAt: number;
  historicalSampleCount?: number;
  liveSampleCount?: number;
  bootstrappedAt?: number;
  bootstrappedWordAnswers?: number;
}

export interface AdaptiveWeightDiagnostic {
  index: number;
  key: string;
  labelFr: string;
  weight: number;
  priorWeight: number;
  delta: number;
}

export interface AdaptiveAxisDiagnostic {
  axis: SkillAxis;
  label: string;
  avgPredictedRecall: number | null;
  observedAccuracy: number | null;
  attempts: number;
  modelWeight: number;
}

export interface AdaptiveWordPrediction {
  word: HskWord;
  status: number;
  minP: number;
  weakestAxis: SkillAxis;
  avgResponseMs?: number;
  correct: number;
  wrong: number;
  bucket?: 'Consolidation' | 'Déblocage' | 'Fluidité';
}

export interface AdaptiveDiagnostics {
  dataStats: {
    wordsPracticed: number;
    historicalAnswers: number;
    historicalCorrect: number;
    liveSampleCount: number;
    validTimedWords: number;
    avgValidResponseMs: number | null;
    outlierFilteredCount: number;
    hintCountTotal: number;
    knownCharsCount: number;
  };
  trainingStats: {
    algorithm: string;
    featureCount: number;
    sampleCount: number;
    historicalSampleCount: number;
    liveSampleCount: number;
    bootstrappedAt: number | null;
    updatedAt: number;
    weights: AdaptiveWeightDiagnostic[];
  };
  predictions: {
    avgPredictedRecall: number | null;
    focusAxis: SkillAxis;
    focusAxisLabel: string;
    axisBreakdown: AdaptiveAxisDiagnostic[];
    fragileWords: AdaptiveWordPrediction[];
    recommendedNext: AdaptiveWordPrediction[];
  };
}

export interface AdaptiveLearningEvent {
  ts: number;
  wordId: number;
  axis: SkillAxis;
  kind: string;
  isCorrect: boolean;
  targetY: number;
  timingCategory: ResponseTimingCategory;
  activeMs: number;
}

export interface AdaptiveProfileSummary {
  sampleCount: number;
  avgValidResponseMs: number | null;
  outlierFilteredCount: number;
  focusAxis: SkillAxis;
  focusAxisLabel: string;
  focusReasonFr: string;
  hesitantWordsCount: number;
  readyNewWordsCount: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function sigmoid(z: number): number {
  const safeZ = clamp(z, -15, 15);
  return 1 / (1 + Math.exp(-safeZ));
}

export function loadAdaptiveModelState(profileId: ProfileId): AdaptiveModelState {
  try {
    const raw = window.localStorage.getItem(`${MODEL_KEY_PREFIX}${profileId}`);
    if (raw) {
      const parsed = JSON.parse(raw) as AdaptiveModelState;
      if (
        parsed &&
        Array.isArray(parsed.weights) &&
        parsed.weights.length === PRIOR_WEIGHTS.length &&
        parsed.weights.every((n) => typeof n === 'number' && Number.isFinite(n))
      ) {
        return parsed;
      }
    }
  } catch {
    // ignore storage errors
  }
  return {
    profileId,
    weights: [...PRIOR_WEIGHTS],
    sampleCount: 0,
    updatedAt: 0,
  };
}

function saveAdaptiveModelState(state: AdaptiveModelState): void {
  try {
    window.localStorage.setItem(`${MODEL_KEY_PREFIX}${state.profileId}`, JSON.stringify(state));
  } catch {
    // ignore storage quota errors
  }
}

export function loadAdaptiveEvents(profileId: ProfileId): AdaptiveLearningEvent[] {
  try {
    const raw = window.localStorage.getItem(`${EVENTS_KEY_PREFIX}${profileId}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // ignore
  }
  return [];
}

function saveAdaptiveEvents(profileId: ProfileId, events: AdaptiveLearningEvent[]): void {
  try {
    window.localStorage.setItem(
      `${EVENTS_KEY_PREFIX}${profileId}`,
      JSON.stringify(events.slice(-MAX_STORED_EVENTS))
    );
  } catch {
    // ignore
  }
}

function buildKnownCharsSet(allWords: HskWord[], progress: ProfileProgressState): Set<string> {
  const known = new Set<string>();
  for (const w of allWords) {
    const st = progress.words[String(w.id)]?.status ?? 0;
    if (st >= 2) {
      for (const ch of Array.from(w.hanzi)) {
        known.add(ch);
      }
    }
  }
  return known;
}

function hasTone2Or3(pinyin: string): boolean {
  return /[áéíóúǘǎěǐǒǔǚ]/i.test(pinyin);
}

export function extractWordAxisFeatures(
  word: HskWord,
  axis: SkillAxis,
  progress: ProfileProgressState,
  knownChars: Set<string>,
  now = Date.now()
): number[] {
  const wp = progress.words[String(word.id)];
  const status = wp?.status ?? 0;
  const streak = wp?.streak ?? 0;
  const correct = wp?.correct ?? 0;
  const wrong = wp?.wrong ?? 0;
  const updatedAt = wp?.updatedAt ?? 0;

  const masteryNorm = status / 3;
  const streakNorm = Math.min(streak, 6) / 6;
  const historicalAccuracy = (correct + 1) / (correct + wrong + 2);

  let forgettingDecay = -0.6;
  if (updatedAt > 0 && now >= updatedAt) {
    const hours = (now - updatedAt) / 3600_000;
    forgettingDecay = -Math.log1p(hours) / Math.log1p(720);
  }

  let fluencySpeedSignal = 0;
  if ((wp?.validTimeCount ?? 0) > 0 && typeof wp?.relativeLatencyEma === 'number') {
    fluencySpeedSignal = clamp(1 - wp.relativeLatencyEma, -1, 0.6);
  }

  const totalAttempts = Math.max(1, correct + wrong);
  const hintDependency = -Math.min(1, (wp?.hintCount ?? 0) / totalAttempts);

  const chars = Array.from(word.hanzi);
  const knownCount = chars.filter((c) => knownChars.has(c)).length;
  const knownCharsRatio = chars.length > 0 ? knownCount / chars.length : 0;

  const wordComplexity = -((chars.length - 1) * 0.25 + (word.level - 1) * 0.3);
  const toneComplexity = hasTone2Or3(word.pinyin) ? -0.35 : 0;

  return [
    1,
    masteryNorm,
    streakNorm,
    historicalAccuracy,
    forgettingDecay,
    fluencySpeedSignal,
    hintDependency,
    knownCharsRatio,
    wordComplexity,
    axis === 'listen' ? 1 : 0,
    axis === 'prod' ? 1 : 0,
    axis === 'comp' ? 1 : 0,
    axis === 'ctx' ? 1 : 0,
    toneComplexity,
  ];
}

export function predictRecallProbability(weights: number[], features: number[]): number {
  let z = 0;
  for (let i = 0; i < features.length; i += 1) {
    z += (weights[i] ?? 0) * features[i];
  }
  return sigmoid(z);
}

const FEATURE_META: Array<{ key: string; labelFr: string }> = [
  { key: 'bias', labelFr: 'Biais global' },
  { key: 'masteryNorm', labelFr: 'Niveau de maîtrise (statut)' },
  { key: 'streakNorm', labelFr: 'Série de réussites' },
  { key: 'historicalAccuracy', labelFr: 'Taux de réussite historique' },
  { key: 'forgettingDecay', labelFr: 'Décroissance d’oubli (temps)' },
  { key: 'fluencySpeedSignal', labelFr: 'Fluidité / vitesse active' },
  { key: 'hintDependency', labelFr: 'Dépendance aux indices' },
  { key: 'knownCharsRatio', labelFr: 'Caractères déjà connus' },
  { key: 'wordComplexity', labelFr: 'Complexité (longueur & HSK)' },
  { key: 'axisListen', labelFr: 'Axe Écoute' },
  { key: 'axisProd', labelFr: 'Axe Production' },
  { key: 'axisComp', labelFr: 'Axe Compréhension' },
  { key: 'axisCtx', labelFr: 'Axe Contexte' },
  { key: 'toneComplexity', labelFr: 'Complexité tonale (tons 2/3)' },
];

function countTotalHistoricalAnswers(progress: ProfileProgressState): number {
  let total = 0;
  for (const wp of Object.values(progress.words)) {
    total += (wp.correct ?? 0) + (wp.wrong ?? 0);
  }
  return total;
}

/**
 * Pré-entraîne (bootstrap) le modèle ML local à partir de l'historique Supabase déjà présent
 * dans le profil (compteurs ok/ko par mot et par axe), sans écraser les données live déjà apprises.
 */
export function bootstrapAdaptiveModelFromProgress(
  progress: ProfileProgressState,
  allWords: HskWord[],
  force = false,
  now = Date.now()
): AdaptiveModelState {
  const current = loadAdaptiveModelState(progress.profileId);
  const totalHistoricalAnswers = countTotalHistoricalAnswers(progress);

  if (!force) {
    if (current.bootstrappedAt && (current.liveSampleCount ?? 0) > 0) {
      return current;
    }
    if (current.bootstrappedAt && current.bootstrappedWordAnswers === totalHistoricalAnswers) {
      return current;
    }
    if (totalHistoricalAnswers === 0) {
      return current;
    }
  }

  const knownChars = buildKnownCharsSet(allWords, progress);
  const samples: Array<{ word: HskWord; axis: SkillAxis; isCorrect: boolean }> = [];

  for (const word of allWords) {
    const wp = progress.words[String(word.id)];
    if (!wp) continue;
    const totalWord = (wp.correct ?? 0) + (wp.wrong ?? 0);
    if (totalWord <= 0) continue;

    let accounted = 0;
    if (wp.skills) {
      for (const axis of SKILL_AXES) {
        const st = wp.skills[axis];
        if (!st) continue;
        const sumAx = st.ok + st.ko;
        if (sumAx <= 0) continue;
        accounted += sumAx;
        const capped = Math.min(8, sumAx);
        const okCount = Math.round((st.ok / sumAx) * capped);
        const koCount = Math.max(0, capped - okCount);
        for (let i = 0; i < okCount; i += 1) samples.push({ word, axis, isCorrect: true });
        for (let i = 0; i < koCount; i += 1) samples.push({ word, axis, isCorrect: false });
      }
    }

    const remaining = totalWord - accounted;
    if (remaining > 0) {
      const ratio = (wp.correct ?? 0) / totalWord;
      const capped = Math.min(6, remaining);
      const okCount = Math.round(ratio * capped);
      const koCount = Math.max(0, capped - okCount);
      for (let i = 0; i < okCount; i += 1) samples.push({ word, axis: 'comp', isCorrect: true });
      for (let i = 0; i < koCount; i += 1) samples.push({ word, axis: 'comp', isCorrect: false });
    }
  }

  // Entrelacer de manière déterministe pour éviter de grouper tous les mots par ordre d'ID
  samples.sort((a, b) => ((a.word.id * 2654435761) % 997) - ((b.word.id * 2654435761) % 997));

  let weights = [...PRIOR_WEIGHTS];
  const l2Lambda = 0.02;

  for (let step = 0; step < samples.length; step += 1) {
    const s = samples[step];
    const features = extractWordAxisFeatures(s.word, s.axis, progress, knownChars, now);
    const pred = predictRecallProbability(weights, features);
    const targetY = s.isCorrect ? 1.0 : 0.0;
    const lr = 0.06 / (1 + step * 0.004);
    const error = pred - targetY;
    weights = weights.map((w, i) => {
      const grad = error * features[i] + l2Lambda * (w - PRIOR_WEIGHTS[i]);
      return clamp(w - lr * grad, -4, 4);
    });
  }

  // Si recalibration manuelle et événements live déjà enregistrés, on les rejoue par-dessus
  let liveCount = 0;
  if (force) {
    const events = loadAdaptiveEvents(progress.profileId);
    const wordMap = new Map(allWords.map((w) => [w.id, w]));
    for (const ev of events) {
      const w = wordMap.get(ev.wordId);
      if (!w) continue;
      const features = extractWordAxisFeatures(w, ev.axis, progress, knownChars, ev.ts || now);
      const pred = predictRecallProbability(weights, features);
      const lr = 0.12 / (1 + (samples.length + liveCount) * 0.003);
      const error = pred - ev.targetY;
      weights = weights.map((wt, i) => {
        const grad = error * features[i] + 0.015 * (wt - PRIOR_WEIGHTS[i]);
        return clamp(wt - lr * grad, -4, 4);
      });
      liveCount += 1;
    }
  } else {
    liveCount = current.liveSampleCount ?? 0;
  }

  const nextModel: AdaptiveModelState = {
    profileId: progress.profileId,
    weights,
    sampleCount: samples.length + liveCount,
    updatedAt: now,
    historicalSampleCount: samples.length,
    liveSampleCount: liveCount,
    bootstrappedAt: now,
    bootstrappedWordAnswers: totalHistoricalAnswers,
  };
  saveAdaptiveModelState(nextModel);
  return nextModel;
}

/**
 * Met à jour les poids du modèle ML local (SGD en ligne + régularisation L2 vers PRIOR_WEIGHTS).
 */
export function recordAndTrainAdaptiveModel(
  profileId: ProfileId,
  word: HskWord | undefined,
  isCorrect: boolean,
  kind: string | undefined,
  telemetry: AttemptTelemetryInput | undefined,
  progressBefore: ProfileProgressState,
  allWords: HskWord[],
  now = Date.now()
): AdaptiveModelState {
  const model = bootstrapAdaptiveModelFromProgress(progressBefore, allWords, false, now);
  if (!word) return model;

  const axis: SkillAxis = (kind && getSkillForKind(kind)) || 'comp';
  const timing = evaluateResponseTiming(kind, telemetry);
  const knownChars = buildKnownCharsSet(allWords, progressBefore);
  const features = extractWordAxisFeatures(word, axis, progressBefore, knownChars, now);
  const pred = predictRecallProbability(model.weights, features);

  const hasEffort =
    Boolean(telemetry?.usedHint) ||
    (telemetry?.hesitationActions ?? 0) > 0 ||
    timing.category === 'hesitant';
  const targetY = !isCorrect ? 0 : hasEffort ? 0.72 : 1.0;

  const lr = 0.12 / (1 + model.sampleCount * 0.003);
  const l2Lambda = 0.015;
  const error = pred - targetY;

  const nextWeights = model.weights.map((w, i) => {
    const grad = error * features[i] + l2Lambda * (w - PRIOR_WEIGHTS[i]);
    return clamp(w - lr * grad, -4, 4);
  });

  const nextModel: AdaptiveModelState = {
    ...model,
    profileId,
    weights: nextWeights,
    sampleCount: model.sampleCount + 1,
    liveSampleCount: (model.liveSampleCount ?? 0) + 1,
    updatedAt: now,
  };
  saveAdaptiveModelState(nextModel);

  const events = loadAdaptiveEvents(profileId);
  events.push({
    ts: now,
    wordId: word.id,
    axis,
    kind: kind || 'hanzi-to-fr',
    isCorrect,
    targetY,
    timingCategory: timing.category,
    activeMs: timing.activeMs,
  });
  saveAdaptiveEvents(profileId, events);

  return nextModel;
}

export function getAdaptiveRecommendedAxis(
  word: HskWord,
  progress: ProfileProgressState,
  allWords: HskWord[],
  now = Date.now()
): SkillAxis {
  const model = loadAdaptiveModelState(progress.profileId);
  const knownChars = buildKnownCharsSet(allWords, progress);
  let weakestAxis: SkillAxis = 'comp';
  let minProb = 2;

  for (const axis of SKILL_AXES) {
    const features = extractWordAxisFeatures(word, axis, progress, knownChars, now);
    const p = predictRecallProbability(model.weights, features);
    if (p < minProb) {
      minProb = p;
      weakestAxis = axis;
    }
  }
  return weakestAxis;
}

/**
 * Sélectionne une session 100 % personnalisée :
 * - ~50 % consolidation & mots hésitants (Zone Proximale de Développement P ~ 0.62)
 * - ~35 % nouveaux mots débloquables (caractères déjà connus)
 * - ~15 % vérification de fluidité sur mots connus par cœur
 */
export function selectAdaptiveParcoursWords(
  allWords: HskWord[],
  progress: ProfileProgressState,
  count = 14,
  now = Date.now()
): HskWord[] {
  const model = loadAdaptiveModelState(progress.profileId);
  const knownChars = buildKnownCharsSet(allWords, progress);

  const consolidation: Array<{ word: HskWord; score: number }> = [];
  const discovery: Array<{ word: HskWord; score: number }> = [];
  const masteryCheck: Array<{ word: HskWord; score: number }> = [];

  for (const word of allWords) {
    const wp = progress.words[String(word.id)];
    const status = wp?.status ?? 0;

    let minP = 1;
    for (const axis of SKILL_AXES) {
      const f = extractWordAxisFeatures(word, axis, progress, knownChars, now);
      const p = predictRecallProbability(model.weights, f);
      if (p < minP) minP = p;
    }

    if (status === 0) {
      const chars = Array.from(word.hanzi);
      const knownRatio = chars.length > 0 ? chars.filter((c) => knownChars.has(c)).length / chars.length : 0;
      const levelBias = word.level === 1 ? 0.6 : word.level === 2 ? 0.25 : 0;
      const score = knownRatio * 2.0 + levelBias + minP * 0.4;
      discovery.push({ word, score });
    } else if (status === 3) {
      const isSlow = (wp?.relativeLatencyEma ?? 1) > 1.15;
      const isDue = Boolean(wp?.nextReviewAt && wp.nextReviewAt <= now);
      const ageDays = wp?.updatedAt ? (now - wp.updatedAt) / 86400_000 : 0;
      const score = (isDue ? 2.0 : 0) + (isSlow ? 1.5 : 0) + Math.min(1.5, ageDays * 0.1) + (1 - minP);
      masteryCheck.push({ word, score });
    } else {
      const zpdScore = 1 - Math.abs(minP - 0.62);
      const slowBonus = (wp?.relativeLatencyEma ?? 1) > 1.25 ? 0.9 : 0;
      const hasErrBonus =
        wp?.lastErrorAt && (!wp.resolvedErrorAt || wp.resolvedErrorAt < wp.lastErrorAt) ? 1.1 : 0;
      const isDueBonus = !wp?.nextReviewAt || wp.nextReviewAt <= now ? 0.5 : 0;
      const score = zpdScore * 1.6 + slowBonus + hasErrBonus + isDueBonus;
      consolidation.push({ word, score });
    }
  }

  consolidation.sort((a, b) => b.score - a.score);
  discovery.sort((a, b) => b.score - a.score);
  masteryCheck.sort((a, b) => b.score - a.score);

  const selected: HskWord[] = [];
  const usedIds = new Set<number>();
  const pushFrom = (bucket: Array<{ word: HskWord }>, limit: number) => {
    let added = 0;
    for (const item of bucket) {
      if (added >= limit || selected.length >= count) break;
      if (usedIds.has(item.word.id)) continue;
      usedIds.add(item.word.id);
      selected.push(item.word);
      added += 1;
    }
  };

  pushFrom(consolidation, Math.ceil(count * 0.5));
  pushFrom(discovery, Math.ceil(count * 0.35));
  pushFrom(masteryCheck, Math.max(2, count - selected.length));
  pushFrom(consolidation, count - selected.length);
  pushFrom(discovery, count - selected.length);

  return selected;
}

export function getAdaptiveProfileSummary(
  progress: ProfileProgressState,
  allWords: HskWord[]
): AdaptiveProfileSummary {
  const model = bootstrapAdaptiveModelFromProgress(progress, allWords);
  const knownChars = buildKnownCharsSet(allWords, progress);

  let validTimeSum = 0;
  let validWords = 0;
  let outlierFilteredCount = 0;
  let hesitantWordsCount = 0;
  let readyNewWordsCount = 0;

  for (const w of allWords) {
    const wp = progress.words[String(w.id)];
    if (!wp || wp.status === 0) {
      const chars = Array.from(w.hanzi);
      if (chars.some((c) => knownChars.has(c)) && w.level === 1) {
        readyNewWordsCount += 1;
      }
      continue;
    }
    if ((wp.validTimeCount ?? 0) > 0 && wp.avgResponseMs) {
      validTimeSum += wp.avgResponseMs;
      validWords += 1;
    }
    outlierFilteredCount += wp.outlierTimeCount ?? 0;
    if ((wp.relativeLatencyEma ?? 1) > 1.25) {
      hesitantWordsCount += 1;
    }
  }

  // Identifier l'axe le plus faible selon les poids du modèle
  let focusAxis: SkillAxis = 'listen';
  let minAxisWeight = Infinity;
  const axisIndices: Record<SkillAxis, number> = {
    listen: 9,
    prod: 10,
    comp: 11,
    ctx: 12,
  };
  for (const ax of SKILL_AXES) {
    const w = model.weights[axisIndices[ax]] ?? 0;
    if (w < minAxisWeight) {
      minAxisWeight = w;
      focusAxis = ax;
    }
  }

  const focusAxisLabel = SKILL_LABELS[focusAxis].label;
  const focusReasonFr =
    hesitantWordsCount > 0
      ? `${hesitantWordsCount} mot${hesitantWordsCount > 1 ? 's' : ''} hésitant${hesitantWordsCount > 1 ? 's' : ''} détecté${hesitantWordsCount > 1 ? 's' : ''} · priorité ${focusAxisLabel}`
      : `Priorité ${focusAxisLabel} · ${readyNewWordsCount} mots HSK 1 accessibles`;

  return {
    sampleCount: model.sampleCount,
    avgValidResponseMs: validWords > 0 ? Math.round(validTimeSum / validWords) : null,
    outlierFilteredCount,
    focusAxis,
    focusAxisLabel,
    focusReasonFr,
    hesitantWordsCount,
    readyNewWordsCount,
  };
}

export function getAdaptiveDiagnostics(
  progress: ProfileProgressState,
  allWords: HskWord[],
  now = Date.now()
): AdaptiveDiagnostics {
  const model = bootstrapAdaptiveModelFromProgress(progress, allWords, false, now);
  const summary = getAdaptiveProfileSummary(progress, allWords);
  const knownChars = buildKnownCharsSet(allWords, progress);

  let wordsPracticed = 0;
  let historicalAnswers = 0;
  let historicalCorrect = 0;
  let validTimedWords = 0;
  let hintCountTotal = 0;

  const axisPredSum: Record<SkillAxis, number> = { comp: 0, listen: 0, prod: 0, ctx: 0 };
  const axisPredCount: Record<SkillAxis, number> = { comp: 0, listen: 0, prod: 0, ctx: 0 };
  const axisObsOk: Record<SkillAxis, number> = { comp: 0, listen: 0, prod: 0, ctx: 0 };
  const axisObsKo: Record<SkillAxis, number> = { comp: 0, listen: 0, prod: 0, ctx: 0 };

  let recallSum = 0;
  let recallCount = 0;
  const practicedPredictions: AdaptiveWordPrediction[] = [];

  for (const word of allWords) {
    const wp = progress.words[String(word.id)];
    if (!wp) continue;

    const c = wp.correct ?? 0;
    const w = wp.wrong ?? 0;
    const isPracticed = wp.status > 0 || c + w > 0;
    if (!isPracticed) continue;

    wordsPracticed += 1;
    historicalAnswers += c + w;
    historicalCorrect += c;
    if ((wp.validTimeCount ?? 0) > 0) validTimedWords += 1;
    hintCountTotal += wp.hintCount ?? 0;

    let minP = 1;
    let weakestAxis: SkillAxis = 'comp';
    for (const axis of SKILL_AXES) {
      const f = extractWordAxisFeatures(word, axis, progress, knownChars, now);
      const p = predictRecallProbability(model.weights, f);
      axisPredSum[axis] += p;
      axisPredCount[axis] += 1;
      if (p < minP) {
        minP = p;
        weakestAxis = axis;
      }
      const sk = wp.skills?.[axis];
      if (sk) {
        axisObsOk[axis] += sk.ok;
        axisObsKo[axis] += sk.ko;
      }
    }

    recallSum += minP;
    recallCount += 1;

    if (c + w > 0 || wp.status === 1 || wp.status === 2) {
      practicedPredictions.push({
        word,
        status: wp.status,
        minP,
        weakestAxis,
        avgResponseMs: wp.avgResponseMs,
        correct: c,
        wrong: w,
      });
    }
  }

  practicedPredictions.sort((a, b) => a.minP - b.minP);
  const fragileWords = practicedPredictions.slice(0, 5);

  const recommendedWords = selectAdaptiveParcoursWords(allWords, progress, 5, now);
  const recommendedNext: AdaptiveWordPrediction[] = recommendedWords.map((word) => {
    const wp = progress.words[String(word.id)];
    const status = wp?.status ?? 0;
    let minP = 1;
    let weakestAxis: SkillAxis = 'comp';
    for (const axis of SKILL_AXES) {
      const f = extractWordAxisFeatures(word, axis, progress, knownChars, now);
      const p = predictRecallProbability(model.weights, f);
      if (p < minP) {
        minP = p;
        weakestAxis = axis;
      }
    }
    const bucket: 'Consolidation' | 'Déblocage' | 'Fluidité' =
      status === 0 ? 'Déblocage' : status === 3 ? 'Fluidité' : 'Consolidation';
    return {
      word,
      status,
      minP,
      weakestAxis,
      avgResponseMs: wp?.avgResponseMs,
      correct: wp?.correct ?? 0,
      wrong: wp?.wrong ?? 0,
      bucket,
    };
  });

  const axisIndices: Record<SkillAxis, number> = {
    listen: 9,
    prod: 10,
    comp: 11,
    ctx: 12,
  };

  const axisBreakdown: AdaptiveAxisDiagnostic[] = SKILL_AXES.map((axis) => {
    const attempts = axisObsOk[axis] + axisObsKo[axis];
    return {
      axis,
      label: SKILL_LABELS[axis].label,
      avgPredictedRecall: axisPredCount[axis] > 0 ? axisPredSum[axis] / axisPredCount[axis] : null,
      observedAccuracy: attempts > 0 ? axisObsOk[axis] / attempts : null,
      attempts,
      modelWeight: model.weights[axisIndices[axis]] ?? 0,
    };
  });

  const weights: AdaptiveWeightDiagnostic[] = FEATURE_META.map((meta, index) => {
    const weight = model.weights[index] ?? 0;
    const priorWeight = PRIOR_WEIGHTS[index] ?? 0;
    return {
      index,
      key: meta.key,
      labelFr: meta.labelFr,
      weight,
      priorWeight,
      delta: weight - priorWeight,
    };
  });

  return {
    dataStats: {
      wordsPracticed,
      historicalAnswers,
      historicalCorrect,
      liveSampleCount: model.liveSampleCount ?? 0,
      validTimedWords,
      avgValidResponseMs: summary.avgValidResponseMs,
      outlierFilteredCount: summary.outlierFilteredCount,
      hintCountTotal,
      knownCharsCount: knownChars.size,
    },
    trainingStats: {
      algorithm: 'Régression logistique en ligne (SGD + régularisation L2)',
      featureCount: PRIOR_WEIGHTS.length,
      sampleCount: model.sampleCount,
      historicalSampleCount: model.historicalSampleCount ?? 0,
      liveSampleCount: model.liveSampleCount ?? 0,
      bootstrappedAt: model.bootstrappedAt ?? null,
      updatedAt: model.updatedAt,
      weights,
    },
    predictions: {
      avgPredictedRecall: recallCount > 0 ? recallSum / recallCount : null,
      focusAxis: summary.focusAxis,
      focusAxisLabel: summary.focusAxisLabel,
      axisBreakdown,
      fragileWords,
      recommendedNext,
    },
  };
}
