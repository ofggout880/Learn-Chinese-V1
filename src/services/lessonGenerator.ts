import type {
  HskChar,
  HskDialogue,
  HskSentence,
  HskUnit,
  HskWord,
  ProfileId,
  ProfileProgressState,
  SkillAxis,
} from '../types/learning';
import {
  HSK_SENTENCES,
  HSK_UNITS,
  HSK_WORDS,
  categoriesById,
  dialoguesByWordId,
  getRelatedWordsForChar,
  getSentenceForWord,
  getWordChars,
  loadLastUnitId,
  sentencesByWordId,
  unitsById,
} from './hskCatalog';
import {
  getActiveErrorWordIds,
  getWordProgress,
  getWordStatus,
  isWordDueForReview,
} from './progressionEngine';
import {
  buildQuestionByKind,
  pickDistractors,
  type QuestionKind,
  type QuizQuestion,
} from './quizGenerator';

export const RED_BACKLOG_VALVE_THRESHOLD = 12;
export const LESSON_EXERCISE_COUNT = 15;
export const CHECKPOINT_EVERY_LESSONS = 5;
export const CHECKPOINT_QUESTION_COUNT = 30;
const LESSON_CHECKPOINT_KEY_PREFIX = 'carnet_hsk_lesson_checkpoint_v1_';

export interface LessonCheckpointState {
  completedLessons: number;
  lessonsSinceCheckpoint: number;
  recentWordIds: number[];
  recentUnitIds: string[];
  checkpointsCompleted: number;
  lastCheckpointAt?: number;
}

export function createDefaultLessonCheckpointState(): LessonCheckpointState {
  return {
    completedLessons: 0,
    lessonsSinceCheckpoint: 0,
    recentWordIds: [],
    recentUnitIds: [],
    checkpointsCompleted: 0,
  };
}

export function loadLessonCheckpointState(profileId: ProfileId): LessonCheckpointState {
  try {
    const raw = window.localStorage.getItem(`${LESSON_CHECKPOINT_KEY_PREFIX}${profileId}`);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LessonCheckpointState>;
      if (parsed && typeof parsed === 'object') {
        return {
          completedLessons:
            typeof parsed.completedLessons === 'number' && parsed.completedLessons >= 0
              ? Math.floor(parsed.completedLessons)
              : 0,
          lessonsSinceCheckpoint:
            typeof parsed.lessonsSinceCheckpoint === 'number' && parsed.lessonsSinceCheckpoint >= 0
              ? Math.floor(parsed.lessonsSinceCheckpoint)
              : 0,
          recentWordIds: Array.isArray(parsed.recentWordIds)
            ? parsed.recentWordIds.filter((id): id is number => typeof id === 'number')
            : [],
          recentUnitIds: Array.isArray(parsed.recentUnitIds)
            ? parsed.recentUnitIds.filter((id): id is string => typeof id === 'string')
            : [],
          checkpointsCompleted:
            typeof parsed.checkpointsCompleted === 'number' && parsed.checkpointsCompleted >= 0
              ? Math.floor(parsed.checkpointsCompleted)
              : 0,
          lastCheckpointAt:
            typeof parsed.lastCheckpointAt === 'number' ? parsed.lastCheckpointAt : undefined,
        };
      }
    }
  } catch {
    // ignore storage errors
  }
  return createDefaultLessonCheckpointState();
}

function saveLessonCheckpointState(profileId: ProfileId, state: LessonCheckpointState): void {
  try {
    window.localStorage.setItem(
      `${LESSON_CHECKPOINT_KEY_PREFIX}${profileId}`,
      JSON.stringify(state)
    );
  } catch {
    // ignore storage quota errors
  }
}

export function recordCompletedLessonInCheckpoint(
  profileId: ProfileId,
  wordIds: number[],
  unitId: string
): LessonCheckpointState {
  const prev = loadLessonCheckpointState(profileId);
  const mergedWords = Array.from(new Set([...prev.recentWordIds, ...wordIds]));
  const mergedUnits = Array.from(new Set([...prev.recentUnitIds, unitId]));
  const next: LessonCheckpointState = {
    ...prev,
    completedLessons: prev.completedLessons + 1,
    lessonsSinceCheckpoint: prev.lessonsSinceCheckpoint + 1,
    recentWordIds: mergedWords,
    recentUnitIds: mergedUnits,
  };
  saveLessonCheckpointState(profileId, next);
  return next;
}

export function markCheckpointQuizCompleted(
  profileId: ProfileId,
  now = Date.now()
): LessonCheckpointState {
  const prev = loadLessonCheckpointState(profileId);
  const next: LessonCheckpointState = {
    ...prev,
    lessonsSinceCheckpoint: 0,
    recentWordIds: [],
    recentUnitIds: [],
    checkpointsCompleted: prev.checkpointsCompleted + 1,
    lastCheckpointAt: now,
  };
  saveLessonCheckpointState(profileId, next);
  return next;
}

export type PinyinPolicy = 'visible' | 'hint' | 'hidden';
export type LessonPhase = 1 | 2 | 3;

export interface LessonWordSelection {
  unit: HskUnit;
  targetWords: HskWord[];
  reviewWords: HskWord[];
  allLessonWords: HskWord[];
  startedUnseenIds: Set<number>;
  redValveActive: boolean;
  totalHsk1Red: number;
}

export interface LessonTeachStep {
  type: 'teach';
  uid: string;
  word: HskWord;
  chars: HskChar[];
  relatedWords: HskWord[];
  sentence: HskSentence | null;
  usageTip: string;
}

export interface LessonExerciseStep {
  type: 'exercise';
  uid: string;
  exerciseIndex: number; // 1..15
  totalExercises: number; // 15
  phase: LessonPhase;
  pinyinPolicy: PinyinPolicy;
  question: QuizQuestion;
}

export type LessonStep = LessonTeachStep | LessonExerciseStep;

export interface GeneratedLesson {
  selection: LessonWordSelection;
  startedUnseenIds: Set<number>;
  steps: LessonStep[];
  isCheckpoint?: boolean;
  totalExercises?: number;
  checkpointLabel?: string;
}

const HSK1_WORDS: HskWord[] = HSK_WORDS.filter((w) => w.level === 1);
const HSK1_UNITS: HskUnit[] = HSK_UNITS.filter((u) => u.level === 1);
const HSK1_SENTENCES: HskSentence[] = HSK_SENTENCES.filter((s) => s.level === 1);

function getHsk1OrderedWords(unit: HskUnit): HskWord[] {
  const unitSet = new Set(unit.wordIds);
  const inUnit = HSK1_WORDS.filter((w) => unitSet.has(w.id));
  const rest = HSK1_WORDS.filter((w) => !unitSet.has(w.id));
  return [...inUnit, ...rest];
}

export function pickRecommendedHsk1Unit(
  progress: ProfileProgressState,
  profileId?: ProfileId
): HskUnit {
  if (profileId) {
    const lastId = loadLastUnitId(profileId);
    if (lastId) {
      const lastUnit = unitsById.get(lastId);
      if (lastUnit && lastUnit.level === 1) {
        const hasUnseen = lastUnit.wordIds.some((id) => getWordStatus(progress, id) === 0);
        if (hasUnseen) return lastUnit;
      }
    }
  }

  for (const u of HSK1_UNITS) {
    if (u.wordIds.some((id) => getWordStatus(progress, id) === 0)) {
      return u;
    }
  }
  for (const u of HSK1_UNITS) {
    if (u.wordIds.some((id) => getWordStatus(progress, id) === 1)) {
      return u;
    }
  }
  for (const u of HSK1_UNITS) {
    if (u.wordIds.some((id) => getWordStatus(progress, id) === 2)) {
      return u;
    }
  }
  return HSK1_UNITS[0];
}

export function selectLessonWords(params: {
  progress: ProfileProgressState;
  unitId?: string;
  profileId?: ProfileId;
  now?: number;
}): LessonWordSelection {
  const { progress, unitId, profileId, now = Date.now() } = params;
  const requested = unitId ? unitsById.get(unitId) : undefined;
  const unit =
    requested && requested.level === 1
      ? requested
      : pickRecommendedHsk1Unit(progress, profileId);

  const ordered = getHsk1OrderedWords(unit);
  const errorSet = new Set(getActiveErrorWordIds(progress));

  const unseen = ordered.filter((w) => getWordStatus(progress, w.id) === 0);
  const redWords = ordered
    .filter((w) => getWordStatus(progress, w.id) === 1)
    .sort((a, b) => {
      const errDiff = Number(errorSet.has(b.id)) - Number(errorSet.has(a.id));
      if (errDiff !== 0) return errDiff;
      const ca = getWordProgress(progress, a.id).confidenceScore ?? 0;
      const cb = getWordProgress(progress, b.id).confidenceScore ?? 0;
      return ca - cb;
    });
  const orangeWords = ordered
    .filter((w) => getWordStatus(progress, w.id) === 2)
    .sort((a, b) => {
      const dueDiff =
        Number(isWordDueForReview(progress, b.id, now)) -
        Number(isWordDueForReview(progress, a.id, now));
      if (dueDiff !== 0) return dueDiff;
      return getWordProgress(progress, a.id).streak - getWordProgress(progress, b.id).streak;
    });
  const greenWords = ordered
    .filter((w) => getWordStatus(progress, w.id) === 3)
    .sort((a, b) => {
      const na = getWordProgress(progress, a.id).nextReviewAt || 0;
      const nb = getWordProgress(progress, b.id).nextReviewAt || 0;
      if (na !== nb) return na - nb;
      const ca = getWordProgress(progress, a.id).confidenceScore ?? 100;
      const cb = getWordProgress(progress, b.id).confidenceScore ?? 100;
      return ca - cb;
    });

  const totalHsk1Red = redWords.length;
  const redValveActive = totalHsk1Red > RED_BACKLOG_VALVE_THRESHOLD;
  const hasAnySeen = redWords.length + orangeWords.length + greenWords.length > 0;

  let primaryQuota = 3;
  let reviewQuota = 2;
  if (!hasAnySeen) {
    primaryQuota = 4;
    reviewQuota = 0;
  } else if (redValveActive) {
    primaryQuota = 2;
    reviewQuota = 3;
  }

  const usedIds = new Set<number>();
  const takeFrom = (list: HskWord[], dest: HskWord[], limit: number) => {
    for (const w of list) {
      if (dest.length >= limit) break;
      if (usedIds.has(w.id)) continue;
      usedIds.add(w.id);
      dest.push(w);
    }
  };

  const targetWords: HskWord[] = [];
  takeFrom(unseen, targetWords, primaryQuota);
  takeFrom(redWords, targetWords, primaryQuota);
  takeFrom(orangeWords, targetWords, primaryQuota);
  takeFrom(greenWords, targetWords, primaryQuota);

  const reviewWords: HskWord[] = [];
  if (reviewQuota > 0) {
    takeFrom(redWords, reviewWords, reviewQuota);
    takeFrom(orangeWords, reviewWords, reviewQuota);
    takeFrom(greenWords, reviewWords, reviewQuota);
  }

  // Garantit au moins 4 mots dans la leçon si possible
  const combinedCount = () => targetWords.length + reviewWords.length;
  if (combinedCount() < 4) {
    takeFrom(unseen, targetWords, 4 - reviewWords.length);
  }

  const allLessonWords = [...targetWords, ...reviewWords];
  const startedUnseenIds = new Set(
    allLessonWords.filter((w) => getWordStatus(progress, w.id) === 0).map((w) => w.id)
  );

  return {
    unit,
    targetWords,
    reviewWords,
    allLessonWords,
    startedUnseenIds,
    redValveActive,
    totalHsk1Red,
  };
}

function pickBestHsk1Sentence(word: HskWord): HskSentence | null {
  const direct = getSentenceForWord(word);
  if (direct && direct.level === 1) return direct;
  const candidates = sentencesByWordId.get(word.id) || [];
  const hsk1 = candidates.find((s) => s.level === 1);
  return hsk1 || direct || candidates[0] || null;
}

function buildUsageTip(word: HskWord, sentence: HskSentence | null): string {
  const catLabel = categoriesById.get(word.categoryId)?.label;
  const dialogue = (dialoguesByWordId.get(word.id) || []).find((d) => d.level === 1);
  const posLower = word.pos.toLowerCase();

  let posHint = 'S’emploie directement dans une phrase simple HSK 1';
  if (posLower.includes('v')) {
    posHint = 'Verbe d’action ou d’état : se place juste après le sujet (Sujet + Verbe + Objet)';
  } else if (posLower.includes('pron')) {
    posHint = 'Pronom : remplace un nom en position de sujet ou de complément';
  } else if (posLower.includes('n')) {
    posHint = 'Nom : s’utilise comme sujet ou complément, souvent précédé d’un classificateur (ex. 个)';
  } else if (posLower.includes('adv')) {
    posHint = 'Adverbe : se place toujours avant le verbe ou l’adjectif qu’il modifie';
  } else if (posLower.includes('adj')) {
    posHint = 'Adjectif : souvent précédé de 很 (hěn) lorsqu’il sert de prédicat';
  } else if (posLower.includes('part')) {
    posHint = 'Particule grammaticale : se place en fin de phrase ou après le mot modifié';
  } else if (posLower.includes('num') || posLower.includes('m')) {
    posHint = 'Nombre ou classificateur : sert à compter ou préciser une quantité';
  }

  const parts = [posHint];
  if (dialogue?.contextFr) {
    parts.push(`Situation fréquente : ${dialogue.contextFr.toLowerCase()}.`);
  } else if (catLabel) {
    parts.push(`Thème : ${catLabel}.`);
  }
  if (sentence) {
    parts.push(`Exemple : « ${sentence.hanzi} » (${sentence.fr}).`);
  }
  return parts.join(' ');
}

function getErrorWeakestAxis(progress: ProfileProgressState, word: HskWord): SkillAxis | null {
  const wp = progress.words[String(word.id)];
  if (!wp) return null;

  let worstAxis: SkillAxis | null = null;
  let worstScore = -1;
  if (wp.skills) {
    for (const axis of ['listen', 'prod', 'comp', 'ctx'] as SkillAxis[]) {
      const st = wp.skills[axis];
      if (!st || st.ko <= 0) continue;
      const errRate = st.ko / (st.ok + st.ko);
      const score = st.ko * 0.5 + errRate * 2;
      if (score > worstScore) {
        worstScore = score;
        worstAxis = axis;
      }
    }
  }
  if (worstAxis) return worstAxis;
  if (wp.lastErrorAxis) return wp.lastErrorAxis;
  return null;
}

function getPreferredKindsForErrorAxis(axis: SkillAxis | null, fallback: QuestionKind[]): QuestionKind[] {
  if (!axis) return fallback;
  const byAxis: Record<SkillAxis, QuestionKind[]> = {
    listen: ['tone-pick', 'audio-to-hanzi', 'audio-to-fr'],
    prod: ['fr-to-hanzi', 'char-build', 'hanzi-to-pinyin'],
    comp: ['hanzi-to-fr', 'hanzi-to-pinyin', 'true-false'],
    ctx: ['usage-context', 'sentence-cloze', 'dialogue'],
  };
  const prioritized = byAxis[axis];
  const merged: QuestionKind[] = [];
  for (const k of [...prioritized, ...fallback]) {
    if (!merged.includes(k)) merged.push(k);
  }
  return merged;
}

function buildTeachStep(word: HskWord, idx: number, progress: ProfileProgressState): LessonTeachStep {
  const chars = getWordChars(word);
  const candidates: HskWord[] = [];
  const seenIds = new Set<number>();
  for (const ch of chars) {
    for (const rw of getRelatedWordsForChar(ch)) {
      if (rw.level === 1 && rw.id !== word.id && !seenIds.has(rw.id)) {
        seenIds.add(rw.id);
        candidates.push(rw);
      }
    }
  }
  // L-C : privilégier les mots déjà connus / pratiqués pour l'ancrage mémoriel
  candidates.sort((a, b) => {
    const sa = getWordStatus(progress, a.id);
    const sb = getWordStatus(progress, b.id);
    if (sb !== sa) return sb - sa;
    const ca = getWordProgress(progress, a.id).correct;
    const cb = getWordProgress(progress, b.id).correct;
    return cb - ca;
  });
  const relatedWords = candidates.slice(0, 2);
  const sentence = pickBestHsk1Sentence(word);
  return {
    type: 'teach',
    uid: `teach-${word.id}-${idx}`,
    word,
    chars,
    relatedWords,
    sentence,
    usageTip: buildUsageTip(word, sentence),
  };
}

function containsHanzi(text: string): boolean {
  return /[\u4e00-\u9fff]/.test(text);
}

export function applyPinyinPolicy(q: QuizQuestion, policy: PinyinPolicy): QuizQuestion {
  if (policy === 'visible') {
    const revealedSub =
      q.kind !== 'hanzi-to-pinyin' && !q.promptSub && q.hintPinyin ? q.hintPinyin : q.promptSub;
    return {
      ...q,
      promptSub: revealedSub,
      hintPinyin: undefined,
    };
  }

  if (policy === 'hint') {
    const isHanziPrompt =
      q.kind === 'hanzi-to-fr' ||
      q.kind === 'usage-context' ||
      q.kind === 'true-false' ||
      q.kind === 'sentence-cloze' ||
      q.kind === 'dialogue';
    const nextHint =
      isHanziPrompt && !q.hintPinyin && q.promptSub && !containsHanzi(q.promptSub)
        ? q.promptSub
        : q.hintPinyin;
    return {
      ...q,
      promptSub: isHanziPrompt ? undefined : q.promptSub,
      hintPinyin: nextHint,
      options: q.options?.map((opt) =>
        containsHanzi(opt.label) ? { ...opt, sublabel: undefined } : opt
      ),
    };
  }

  // policy === 'hidden' : aucun pinyin pendant la question
  // Attention : sur hanzi-to-pinyin, promptSub contient word.fr (à conserver !).
  const keepPromptSub =
    q.kind === 'hanzi-to-pinyin' || q.kind === 'sentence-order';
  return {
    ...q,
    promptSub: keepPromptSub ? q.promptSub : undefined,
    hintPinyin: undefined,
    options: q.options?.map((opt) =>
      containsHanzi(opt.label) ? { ...opt, sublabel: undefined, pinyin: undefined } : opt
    ),
  };
}

function buildUsageContextQuestion(
  uid: string,
  word: HskWord,
  pool: HskWord[],
  pinyinPolicy: PinyinPolicy
): QuizQuestion {
  const sent = pickBestHsk1Sentence(word);
  if (sent) {
    const distractors = HSK1_SENTENCES.filter(
      (s) => s.id !== sent.id && s.hanzi !== sent.hanzi && !s.hanzi.includes(word.hanzi)
    ).slice(0, 3);
    if (distractors.length === 3) {
      const rawOptions = [
        {
          id: sent.id,
          label: sent.hanzi,
          sublabel: pinyinPolicy === 'visible' ? sent.pinyin : undefined,
          isCorrect: true,
        },
        ...distractors.map((d) => ({
          id: d.id,
          label: d.hanzi,
          sublabel: pinyinPolicy === 'visible' ? d.pinyin : undefined,
          isCorrect: false,
        })),
      ];
      // Mélange déterministe léger basé sur l'id du mot pour varier la position
      const shift = word.id % rawOptions.length;
      const rotated = [...rawOptions.slice(shift), ...rawOptions.slice(0, shift)];
      return {
        uid,
        kind: 'usage-context',
        word,
        promptTitle: 'Quelle phrase exprime correctement cette situation ?',
        promptMain: `« ${sent.fr} »`,
        audioPath: sent.audio,
        sentence: sent,
        options: rotated,
      };
    }
  }

  const distractors = pickDistractors(word, pool, HSK1_WORDS, 3, {
    distinctField: 'fr',
    excludeSamePinyin: true,
  });
  const formatUsageOption = (w: HskWord) => {
    const cat = categoriesById.get(w.categoryId)?.short || 'HSK 1';
    return `${cat} — pour exprimer « ${w.fr} »`;
  };
  const rawOptions = [
    { id: String(word.id), label: formatUsageOption(word), isCorrect: true },
    ...distractors.map((d) => ({
      id: String(d.id),
      label: formatUsageOption(d),
      isCorrect: false,
    })),
  ];
  const shift = word.id % rawOptions.length;
  return {
    uid,
    kind: 'usage-context',
    word,
    promptTitle: 'Dans quel contexte utilise-t-on ce mot ?',
    promptMain: word.hanzi,
    promptSub: pinyinPolicy === 'visible' ? word.pinyin : undefined,
    ...(pinyinPolicy === 'hint' ? { hintPinyin: word.pinyin } : {}),
    audioPath: word.audio,
    options: [...rawOptions.slice(shift), ...rawOptions.slice(0, shift)],
  };
}

function buildLessonQuestion(params: {
  uid: string;
  word: HskWord;
  preferredKinds: QuestionKind[];
  pool: HskWord[];
  pinyinPolicy: PinyinPolicy;
}): QuizQuestion {
  const { uid, word, preferredKinds, pool, pinyinPolicy } = params;
  const hsk1Sent = pickBestHsk1Sentence(word) ?? undefined;
  const hsk1Dialogue: HskDialogue | undefined = (dialoguesByWordId.get(word.id) || []).find(
    (d) => d.level === 1
  );

  for (const kind of preferredKinds) {
    if (kind === 'usage-context') {
      return applyPinyinPolicy(
        buildUsageContextQuestion(uid, word, pool, pinyinPolicy),
        pinyinPolicy
      );
    }
    const built = buildQuestionByKind(
      kind,
      uid,
      word,
      hsk1Sent,
      pool,
      HSK1_WORDS,
      pinyinPolicy !== 'visible',
      hsk1Dialogue
    );
    if (built) {
      return applyPinyinPolicy(built, pinyinPolicy);
    }
  }

  // Fallback garanti
  const fallback = buildQuestionByKind(
    'hanzi-to-fr',
    uid,
    word,
    hsk1Sent,
    pool,
    HSK1_WORDS,
    pinyinPolicy !== 'visible',
    hsk1Dialogue
  )!;
  return applyPinyinPolicy(fallback, pinyinPolicy);
}

export interface RetryVariantStepResult {
  step: LessonExerciseStep;
  angleLabel: string;
}

/**
 * L-B : Génère une variante différente pour un mot raté en leçon,
 * en alternant entre caractère caché (pinyin + audio), connexion hanzi<->pinyin
 * et pinyin caché (lecture pure).
 */
export function buildRetryVariantStep(params: {
  word: HskWord;
  pool: HskWord[];
  previousKinds: QuestionKind[];
  previousPolicies: PinyinPolicy[];
  forceHiddenPinyin?: boolean;
  uidSuffix: string;
}): RetryVariantStepResult {
  const { word, pool, previousKinds, previousPolicies, forceHiddenPinyin = false, uidSuffix } = params;
  const lastKind = previousKinds[previousKinds.length - 1];
  const lastPolicy = previousPolicies[previousPolicies.length - 1];
  const usedKindSet = new Set(previousKinds);

  type AngleSpec = {
    label: string;
    policy: PinyinPolicy;
    kinds: QuestionKind[];
    injectPinyinOnlyPrompt?: boolean;
  };

  const angleHiddenPinyin: AngleSpec = {
    label: 'Sans pinyin · Lecture pure',
    policy: 'hidden',
    kinds: ['hanzi-to-fr', 'fr-to-hanzi', 'usage-context', 'true-false'],
  };
  const angleHiddenHanzi: AngleSpec = {
    label: 'Caractère caché · Pinyin & audio',
    policy: 'visible',
    kinds: ['audio-to-fr', 'audio-to-pinyin'],
    injectPinyinOnlyPrompt: true,
  };
  const angleBridge: AngleSpec = {
    label: 'Connexion Caractère ↔ Pinyin',
    policy: 'hint',
    kinds: ['hanzi-to-pinyin', 'tone-pick', 'char-build'],
  };

  let angleOrder: AngleSpec[];
  if (forceHiddenPinyin) {
    angleOrder = [angleHiddenPinyin, angleBridge, angleHiddenHanzi];
  } else if (lastPolicy === 'hidden') {
    angleOrder = [angleHiddenHanzi, angleBridge, angleHiddenPinyin];
  } else if (lastPolicy === 'visible') {
    angleOrder = [angleHiddenPinyin, angleBridge, angleHiddenHanzi];
  } else {
    angleOrder = [angleHiddenHanzi, angleHiddenPinyin, angleBridge];
  }

  for (const angle of angleOrder) {
    const orderedKinds = [
      ...angle.kinds.filter((k) => !usedKindSet.has(k)),
      ...angle.kinds.filter((k) => usedKindSet.has(k) && k !== lastKind),
    ];
    for (const k of orderedKinds) {
      let question = buildLessonQuestion({
        uid: `lretry-${word.id}-${uidSuffix}-${k}`,
        word,
        preferredKinds: [k],
        pool,
        pinyinPolicy: angle.policy,
      });
      if (question.kind !== k) continue;
      if (angle.injectPinyinOnlyPrompt && k === 'audio-to-fr') {
        question = {
          ...question,
          promptTitle: 'Écoute et lis le pinyin pour retrouver le sens (caractère caché)',
          promptSub: word.pinyin,
        };
      }
      return {
        angleLabel: angle.label,
        step: {
          type: 'exercise',
          uid: `lesson-retry-${word.id}-${uidSuffix}`,
          exerciseIndex: LESSON_EXERCISE_COUNT,
          totalExercises: LESSON_EXERCISE_COUNT,
          phase: angle.policy === 'hidden' ? 3 : angle.policy === 'hint' ? 2 : 1,
          pinyinPolicy: angle.policy,
          question,
        },
      };
    }
  }

  const fallbackPolicy: PinyinPolicy = forceHiddenPinyin ? 'hidden' : 'visible';
  const fallbackQ = buildLessonQuestion({
    uid: `lretry-fb-${word.id}-${uidSuffix}`,
    word,
    preferredKinds: fallbackPolicy === 'hidden' ? ['fr-to-hanzi', 'hanzi-to-fr'] : ['audio-to-fr'],
    pool,
    pinyinPolicy: fallbackPolicy,
  });
  return {
    angleLabel:
      fallbackPolicy === 'hidden' ? 'Sans pinyin · Lecture pure' : 'Caractère caché · Pinyin & audio',
    step: {
      type: 'exercise',
      uid: `lesson-retry-fb-${word.id}-${uidSuffix}`,
      exerciseIndex: LESSON_EXERCISE_COUNT,
      totalExercises: LESSON_EXERCISE_COUNT,
      phase: fallbackPolicy === 'hidden' ? 3 : 1,
      pinyinPolicy: fallbackPolicy,
      question: fallbackQ,
    },
  };
}

export function generateHsk1Lesson(params: {
  progress: ProfileProgressState;
  unitId?: string;
  profileId?: ProfileId;
  now?: number;
}): GeneratedLesson {
  const selection = selectLessonWords(params);
  const { targetWords, reviewWords, allLessonWords, startedUnseenIds } = selection;

  const teachCandidates = allLessonWords.filter((w) => {
    const st = getWordStatus(params.progress, w.id);
    return st === 0 || st === 1;
  });
  const teachWords =
    teachCandidates.length > 0 ? teachCandidates : targetWords.slice(0, Math.min(2, targetWords.length));

  const steps: LessonStep[] = [];
  const firstBatchTeach = teachWords.slice(0, 2);
  const secondBatchTeach = teachWords.slice(2);

  firstBatchTeach.forEach((w, idx) => {
    steps.push(buildTeachStep(w, idx, params.progress));
  });

  const wordAt = (list: HskWord[], idx: number): HskWord =>
    list[idx % list.length] || allLessonWords[0];

  let exNum = 0;
  const pushExercise = (
    phase: LessonPhase,
    pinyinPolicy: PinyinPolicy,
    word: HskWord,
    preferredKinds: QuestionKind[],
    useErrorAxisBias = false
  ) => {
    exNum += 1;
    const finalKinds = useErrorAxisBias
      ? getPreferredKindsForErrorAxis(getErrorWeakestAxis(params.progress, word), preferredKinds)
      : preferredKinds;
    steps.push({
      type: 'exercise',
      uid: `lesson-ex-${exNum}-${word.id}`,
      exerciseIndex: exNum,
      totalExercises: LESSON_EXERCISE_COUNT,
      phase,
      pinyinPolicy,
      question: buildLessonQuestion({
        uid: `lq-${exNum}-${word.id}`,
        word,
        preferredKinds: finalKinds,
        pool: allLessonWords,
        pinyinPolicy,
      }),
    });
  };

  // Phase 1 (Exos 1-5) : Ancrage immédiat — Pinyin visible
  const phase1Plans: Array<[HskWord, QuestionKind[]]> = [
    [wordAt(firstBatchTeach.length > 0 ? firstBatchTeach : targetWords, 0), ['audio-to-hanzi', 'hanzi-to-fr']],
    [wordAt(firstBatchTeach.length > 0 ? firstBatchTeach : targetWords, 1), ['hanzi-to-fr', 'audio-to-fr']],
    [wordAt(targetWords, 0), ['char-build', 'hanzi-to-pinyin']],
    [wordAt(targetWords, 1), ['tone-pick', 'audio-to-pinyin']],
    [wordAt(targetWords, 0), ['hanzi-to-fr', 'true-false']],
  ];
  for (const [w, kinds] of phase1Plans) {
    pushExercise(1, 'visible', w, kinds, false);
  }

  secondBatchTeach.forEach((w, idx) => {
    steps.push(buildTeachStep(w, idx + firstBatchTeach.length, params.progress));
  });

  // Phase 2 (Exos 6-10) : Contexte & Usage — Pinyin masqué avec bouton indice (L-A biaisé uniquement par les erreurs passées)
  const phase2Pool = targetWords.length > 0 ? targetWords : allLessonWords;
  const phase2Review = reviewWords.length > 0 ? reviewWords[0] : wordAt(phase2Pool, 2);
  const phase2Plans: Array<[HskWord, QuestionKind[]]> = [
    [wordAt(phase2Pool, 0), ['usage-context', 'sentence-cloze']],
    [wordAt(phase2Pool, 1), ['sentence-cloze', 'usage-context']],
    [wordAt(phase2Pool, 2), ['dialogue', 'usage-context']],
    [phase2Review, ['audio-to-fr', 'hanzi-to-fr']],
    [wordAt(phase2Pool, 2), ['sentence-cloze', 'true-false', 'usage-context']],
  ];
  for (const [w, kinds] of phase2Plans) {
    pushExercise(2, 'hint', w, kinds, true);
  }

  // Phase 3 (Exos 11-15) : Production active & Lecture sans pinyin (L-A biaisé uniquement par les erreurs passées)
  const mixPool = reviewWords.length > 0 ? [...targetWords, ...reviewWords] : allLessonWords;
  const phase3Plans: Array<[HskWord, QuestionKind[]]> = [
    [wordAt(mixPool, 0), ['sentence-order', 'fr-to-hanzi']],
    [wordAt(mixPool, 1), ['fr-to-hanzi', 'hanzi-to-fr']],
    [wordAt(mixPool, 2), ['hanzi-to-fr', 'usage-context']],
    [wordAt(mixPool, 3), ['usage-context', 'fr-to-hanzi']],
    [wordAt(mixPool, 0), ['pair-match', 'fr-to-hanzi']],
  ];
  for (const [w, kinds] of phase3Plans) {
    pushExercise(3, 'hidden', w, kinds, true);
  }

  return {
    selection,
    startedUnseenIds,
    steps,
    isCheckpoint: false,
    totalExercises: LESSON_EXERCISE_COUNT,
  };
}

/**
 * Génère le Grand Quiz Bilan de 30 questions déclenché dans l'onglet Leçon
 * toutes les 5 leçons terminées, couvrant tous les mots travaillés sur ce cycle.
 */
export function generateLessonCheckpointQuiz(params: {
  progress: ProfileProgressState;
  profileId: ProfileId;
  wordIds?: number[];
  questionCount?: number;
}): GeneratedLesson {
  const { progress, profileId, questionCount = CHECKPOINT_QUESTION_COUNT } = params;
  const cpState = loadLessonCheckpointState(profileId);
  const targetIdSet = new Set<number>(params.wordIds ?? cpState.recentWordIds);

  const poolWords: HskWord[] = HSK1_WORDS.filter((w) => targetIdSet.has(w.id));
  const usedIds = new Set<number>(poolWords.map((w) => w.id));

  // Complète avec les mots HSK 1 déjà pratiqués si moins de 15 mots uniques sur les 5 leçons
  if (poolWords.length < 15) {
    const practiced = HSK1_WORDS.filter(
      (w) => !usedIds.has(w.id) && getWordStatus(progress, w.id) > 0
    );
    for (const w of practiced) {
      if (poolWords.length >= 20) break;
      poolWords.push(w);
      usedIds.add(w.id);
    }
  }
  if (poolWords.length < 10) {
    for (const w of HSK1_WORDS) {
      if (poolWords.length >= 20) break;
      if (usedIds.has(w.id)) continue;
      poolWords.push(w);
      usedIds.add(w.id);
    }
  }

  const warmKinds: QuestionKind[] = ['audio-to-hanzi', 'hanzi-to-fr', 'tone-pick', 'char-build'];
  const ctxKinds: QuestionKind[] = ['usage-context', 'sentence-cloze', 'dialogue', 'audio-to-fr', 'true-false'];
  const prodKinds: QuestionKind[] = [
    'fr-to-hanzi',
    'hanzi-to-fr',
    'sentence-order',
    'usage-context',
    'pair-match',
    'hanzi-to-pinyin',
  ];

  const steps: LessonStep[] = [];
  for (let i = 0; i < questionCount; i += 1) {
    const exNum = i + 1;
    const word = poolWords[i % poolWords.length];
    let phase: LessonPhase;
    let pinyinPolicy: PinyinPolicy;
    let baseKinds: QuestionKind[];

    if (exNum <= 8) {
      phase = 1;
      pinyinPolicy = 'visible';
      baseKinds = [warmKinds[i % warmKinds.length], 'hanzi-to-fr'];
    } else if (exNum <= 18) {
      phase = 2;
      pinyinPolicy = 'hint';
      baseKinds = [ctxKinds[i % ctxKinds.length], 'usage-context', 'hanzi-to-fr'];
    } else {
      phase = 3;
      pinyinPolicy = 'hidden';
      baseKinds = [prodKinds[i % prodKinds.length], 'fr-to-hanzi', 'hanzi-to-fr'];
    }

    const finalKinds =
      phase >= 2
        ? getPreferredKindsForErrorAxis(getErrorWeakestAxis(progress, word), baseKinds)
        : baseKinds;

    steps.push({
      type: 'exercise',
      uid: `checkpoint-ex-${exNum}-${word.id}`,
      exerciseIndex: exNum,
      totalExercises: questionCount,
      phase,
      pinyinPolicy,
      question: buildLessonQuestion({
        uid: `cpq-${exNum}-${word.id}`,
        word,
        preferredKinds: finalKinds,
        pool: poolWords,
        pinyinPolicy,
      }),
    });
  }

  const unit = HSK1_UNITS[0];
  return {
    isCheckpoint: true,
    totalExercises: questionCount,
    checkpointLabel: `Grand Quiz Bilan · ${CHECKPOINT_EVERY_LESSONS} leçons`,
    startedUnseenIds: new Set<number>(),
    selection: {
      unit,
      targetWords: poolWords,
      reviewWords: [],
      allLessonWords: poolWords,
      startedUnseenIds: new Set<number>(),
      redValveActive: false,
      totalHsk1Red: 0,
    },
    steps,
  };
}
