import type { MasteryStatus, ProfileId } from '../types/learning';

export type JadeGameMode = 'calm' | 'pressure';

export type JadeTheme = 'jade-night' | 'jade-day';

export type HskRangeKey = 'all' | '1' | '2' | '3' | '1-2' | '2-3' | '1-3';

export type JadeTileKind = 'hanzi' | 'meaning';

export type JadeTensionMode = 'challenge' | 'neutral' | 'relief';

export interface SessionWordModelEntry {
  multiplier: number;
  cooldownUntilStep: number;
  mistakesInSession: number;
}

/**
 * Structure modulaire d'un mot pour le jeu Jade Tiles HSK.
 * Facilement connectable à n'importe quelle base HSK (1–9) et au moteur SRS.
 */
export interface JadeTileVocabItem {
  id: number;
  hskLevel: number;
  hanzi: string;
  pinyin: string;
  meaning: string;
  partOfSpeech: string;
  exampleHanzi: string;
  examplePinyin: string;
  exampleMeaning: string;
  status: MasteryStatus;
  isDifficult: boolean;
  baseWeight: number;
  isDueReview?: boolean;
  /** Probabilité de rappel prédite par le modèle ML local (0..1) */
  mlRecallProb?: number;
  audio: string;
  chars: string[];
  frAlt: string[];
}

export interface JadeTile {
  uid: string;
  vocabId: number;
  kind: JadeTileKind;
  vocab: JadeTileVocabItem;
  /** Colonne (0..3) utilisée en mode Pressure */
  col: number;
  /** Indique si la tuile vient d'apparaître pour animer son entrée */
  isNew?: boolean;
  /** Horodatage d'apparition pour mesurer la latence de résolution */
  spawnedAtMs?: number;
  /** Numéro de séquence de chute (pour détecter les paires tombées d'affilée) */
  dropSeq?: number;
  /** Tuile hanzi difficile : affiche uniquement le caractère chinois sans pinyin */
  isHard?: boolean;
}

export interface JadeWordEncounter {
  vocab: JadeTileVocabItem;
  matchedCount: number;
  mistakeCount: number;
  hintedCount: number;
  isStagnant?: boolean;
  stagnantSec?: number;
}

export interface JadeProfileScoreRecord {
  lastScore: number;
  highScore: number;
  updatedAt: number;
}

export type JadeHighScoresByMode = Record<
  JadeGameMode,
  Record<ProfileId, JadeProfileScoreRecord>
>;

export interface JadeGameSummary {
  mode: JadeGameMode;
  hskRange: HskRangeKey;
  score: number;
  wave: number;
  maxCombo: number;
  pairsMatched: number;
  mistakes: number;
  hintsUsed: number;
  durationSec: number;
  endReason: 'timeout' | 'overflow' | 'manual';
  encounters: JadeWordEncounter[];
}
