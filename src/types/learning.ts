export type HskLevel = 1 | 2 | 3;

export type MasteryStatus = 0 | 1 | 2 | 3;
// 0 = Blanc (Non appris)
// 1 = Rouge (Découvert)
// 2 = Orange (En cours d'apprentissage)
// 3 = Vert (Connu à 100 %)

export type ProfileId = 'matthieu' | 'agathe';

export type AppTab = 'dashboard' | 'lecon' | 'parcours' | 'exercices' | 'map';

export interface HskWord {
  id: number;
  level: HskLevel;
  hanzi: string;
  pinyin: string;
  pos: string;
  fr: string;
  frAlt: string[];
  categoryId: string;
  unitId: string;
  audio: string;
  sentenceId: string | null;
  chars: string[];
}

export interface HskChar {
  char: string;
  hex: string;
  level: HskLevel;
  pinyin: string;
  fr: string;
  audio: string;
  wordIds: number[];
}

export interface SentenceToken {
  word: string;
  pinyin: string;
  fr: string;
}

export interface HskSentence {
  id: string;
  level: HskLevel;
  hanzi: string;
  pinyin: string;
  fr: string;
  audio: string;
  tokens: SentenceToken[];
}

export interface HskUnit {
  id: string;
  order: number;
  level: HskLevel;
  categoryId: string;
  title: string;
  wordIds: number[];
}

export interface HskDialogueTurn {
  label: string;
  hanzi: string;
  pinyin: string;
  fr: string;
}

export interface HskDialogueDistractor {
  hanzi: string;
  pinyin: string;
  fr: string;
}

export interface HskDialogue {
  id: string;
  level: HskLevel;
  categoryId: string;
  contextFr: string;
  speakerA: HskDialogueTurn;
  speakerB: HskDialogueTurn;
  missingTurn: 'A' | 'B';
  distractors: [HskDialogueDistractor, HskDialogueDistractor, HskDialogueDistractor];
  wordIds: number[];
}

export type SkillAxis = 'comp' | 'listen' | 'prod' | 'ctx';

export interface SkillStat {
  ok: number;
  ko: number;
  streak: number;
}

export type ResponseTimingCategory =
  | 'impulsive'
  | 'fast'
  | 'normal'
  | 'hesitant'
  | 'distracted_outlier';

export interface AttemptTelemetryInput {
  activeResponseMs: number;
  rawElapsedMs: number;
  wasInterrupted: boolean;
  interruptionCount: number;
  usedHint: boolean;
  audioReplays: number;
  hesitationActions: number;
}

export interface WordProgress {
  status: MasteryStatus;
  streak: number;
  correct: number;
  wrong: number;
  updatedAt: number;
  nextReviewAt?: number;
  lastErrorAt?: number;
  resolvedErrorAt?: number;
  lastErrorAxis?: SkillAxis;
  manual?: boolean;
  skills?: Partial<Record<SkillAxis, SkillStat>>;
  recentKinds?: string[];
  easeFactor?: number;
  confidenceScore?: number;
  intervalDays?: number;
  avgResponseMs?: number;
  lastResponseMs?: number;
  relativeLatencyEma?: number;
  validTimeCount?: number;
  outlierTimeCount?: number;
  hintCount?: number;
  greenErrors?: number;
}

export interface CharOverride {
  status: MasteryStatus;
  updatedAt: number;
}

export interface StudyNoteCard {
  id: string;
  title: string;
  content: string;
  categoryId: string;
  level: HskLevel | 'all';
  pinned?: boolean;
  deleted?: boolean;
  updatedAt: number;
}

export interface ProfileProgressState {
  profileId: ProfileId;
  words: Record<string, WordProgress>;
  charOverrides: Record<string, CharOverride>;
  notes: Record<string, StudyNoteCard>;
  sessionsCompleted: number;
  totalAnswers: number;
  totalCorrect: number;
  lastActiveAt: number;
}

export interface ProfilesStore {
  matthieu: ProfileProgressState;
  agathe: ProfileProgressState;
}
