import { HSK_DIALOGUES } from '../data/hskDialogues';
import unitsRaw from '../data/hskUnits.json';
import type {
  HskDialogue,
  HskLevel,
  HskSentence,
  HskUnit,
  HskWord,
  ProfileProgressState,
} from '../types/learning';
import {
  getActiveErrorWordIds,
  getDueReviewWordIds,
  getWordProgress,
  getWordStatus,
} from './progressionEngine';
import { SKILL_BY_KIND } from './skillAxes';
import { isCjkChar } from './charGlossary';

export type QuizSource =
  | { type: 'unit'; unitId: string; interleave?: boolean }
  | { type: 'series'; level: HskLevel; categoryId: string }
  | { type: 'category'; categoryId: string; level: HskLevel | 'all' }
  | { type: 'level'; level: HskLevel | 'all'; categoryIds?: string[] }
  | { type: 'due' }
  | { type: 'errors' }
  | { type: 'review' };

export type QuizFormatFilter = 'mix' | 'images' | 'audio' | 'vocab' | 'sentences';

export type QuestionKind =
  | 'image-to-hanzi'
  | 'hanzi-to-image'
  | 'audio-to-hanzi'
  | 'audio-to-pinyin'
  | 'audio-to-fr'
  | 'hanzi-to-fr'
  | 'fr-to-hanzi'
  | 'hanzi-to-pinyin'
  | 'sentence-cloze'
  | 'sentence-order'
  | 'pair-match'
  | 'char-build'
  | 'tone-pick'
  | 'true-false'
  | 'dialogue';

export type SelectableExerciseId =
  | 'audio-to-pinyin'
  | 'audio-to-hanzi'
  | 'audio-to-fr'
  | 'sentence-cloze'
  | 'sentence-order'
  | 'hanzi-to-pinyin'
  | 'hanzi-to-fr'
  | 'fr-to-hanzi'
  | 'images'
  | 'pair-match'
  | 'char-build'
  | 'tone-pick'
  | 'true-false'
  | 'dialogue';

export interface SelectableExerciseMeta {
  id: SelectableExerciseId;
  label: string;
  desc: string;
  kinds: QuestionKind[];
}

export const EXERCISE_TYPE_CATALOG: SelectableExerciseMeta[] = [
  {
    id: 'audio-to-pinyin',
    label: 'Audio vers Pinyin',
    desc: 'Écouter le MP3 et retrouver le pinyin',
    kinds: ['audio-to-pinyin'],
  },
  {
    id: 'audio-to-hanzi',
    label: 'Audio vers Symbole',
    desc: 'Écouter le MP3 et retrouver le caractère',
    kinds: ['audio-to-hanzi'],
  },
  {
    id: 'audio-to-fr',
    label: 'Audio vers Français',
    desc: 'Écouter le MP3 et retrouver le sens',
    kinds: ['audio-to-fr'],
  },
  {
    id: 'sentence-cloze',
    label: 'Phrases à trous',
    desc: 'Compléter la phrase avec le mot manquant',
    kinds: ['sentence-cloze'],
  },
  {
    id: 'sentence-order',
    label: 'Ordre de la phrase',
    desc: 'Remettre les mots de la phrase dans l’ordre',
    kinds: ['sentence-order'],
  },
  {
    id: 'hanzi-to-pinyin',
    label: 'Symbole vers Pinyin',
    desc: 'Lire le caractère et trouver le pinyin',
    kinds: ['hanzi-to-pinyin'],
  },
  {
    id: 'hanzi-to-fr',
    label: 'Symbole vers Français',
    desc: 'Lire le caractère et trouver la traduction',
    kinds: ['hanzi-to-fr'],
  },
  {
    id: 'fr-to-hanzi',
    label: 'Français vers Symbole',
    desc: 'Trouver l’écriture chinoise depuis le français',
    kinds: ['fr-to-hanzi'],
  },
  {
    id: 'images',
    label: 'Images & Symboles',
    desc: 'Associer l’illustration et le mot chinois',
    kinds: ['image-to-hanzi', 'hanzi-to-image'],
  },
  {
    id: 'pair-match',
    label: 'Paires à relier',
    desc: 'Associer 4 mots chinois et leurs traductions',
    kinds: ['pair-match'],
  },
  {
    id: 'char-build',
    label: 'Assemblage de caractères',
    desc: 'Recomposer un mot de plusieurs caractères dans l’ordre',
    kinds: ['char-build'],
  },
  {
    id: 'tone-pick',
    label: 'Défi des tons',
    desc: 'Trouver le ton exact (1 à 4 ou neutre) de chaque syllabe',
    kinds: ['tone-pick'],
  },
  {
    id: 'true-false',
    label: 'Vrai ou Faux',
    desc: 'Vérifier rapidement une traduction ou un pinyin proposé',
    kinds: ['true-false'],
  },
  {
    id: 'dialogue',
    label: 'Mini-dialogues',
    desc: 'Choisir la bonne réplique dans un échange du quotidien',
    kinds: ['dialogue'],
  },
];

export const ALL_SELECTABLE_EXERCISES: SelectableExerciseId[] = EXERCISE_TYPE_CATALOG.map((item) => item.id);

export function expandSelectableExercises(ids: SelectableExerciseId[]): QuestionKind[] {
  const catalogById = new Map(EXERCISE_TYPE_CATALOG.map((item) => [item.id, item]));
  const result: QuestionKind[] = [];
  for (const id of ids) {
    const entry = catalogById.get(id);
    if (!entry) continue;
    for (const k of entry.kinds) {
      if (!result.includes(k)) result.push(k);
    }
  }
  return result;
}

export interface QuizOption {
  id: string;
  label: string;
  pinyin?: string;
  sublabel?: string;
  illustration?: string;
  isCorrect: boolean;
}

export interface MatchPairItem {
  wordId: number;
  hanzi: string;
  pinyin: string;
  fr: string;
  audio: string;
}

export interface ToneSyllable {
  hanziSegment: string;
  base: string;
  correctTone: 0 | 1 | 2 | 3 | 4;
  raw: string;
}

export interface QuizQuestion {
  uid: string;
  kind: QuestionKind;
  word: HskWord;
  promptTitle: string;
  promptMain: string;
  promptSub?: string;
  hintPinyin?: string;
  audioPath?: string;
  illustrationPath?: string;
  options?: QuizOption[];
  // For sentence-order & char-build
  sentence?: HskSentence;
  orderedTokens?: string[];
  shuffledTokens?: string[];
  // For pair-match
  matchPairs?: {
    leftOrder: MatchPairItem[];
    rightOrder: MatchPairItem[];
  };
  // For tone-pick
  toneSyllables?: ToneSyllable[];
  // For true-false
  tfStatement?: {
    mode: 'fr' | 'pinyin';
    proposed: string;
    isTrue: boolean;
  };
  // For dialogue
  dialogue?: HskDialogue;
}

const TONE_VOWEL_GROUPS: string[][] = [
  ['a', 'ā', 'á', 'ǎ', 'à'],
  ['e', 'ē', 'é', 'ě', 'è'],
  ['i', 'ī', 'í', 'ǐ', 'ì'],
  ['o', 'ō', 'ó', 'ǒ', 'ò'],
  ['u', 'ū', 'ú', 'ǔ', 'ù'],
  ['ü', 'ǖ', 'ǘ', 'ǚ', 'ǜ'],
];

const TONE_CHAR_TO_GROUP = new Map<string, string[]>();
const TONE_CHAR_INFO = new Map<string, { tone: 1 | 2 | 3 | 4; base: string }>();
for (const group of TONE_VOWEL_GROUPS) {
  for (let i = 1; i < group.length; i += 1) {
    TONE_CHAR_TO_GROUP.set(group[i], group);
    TONE_CHAR_INFO.set(group[i], { tone: i as 1 | 2 | 3 | 4, base: group[0] });
  }
}

const PINYIN_INITIALS = [
  'zh', 'ch', 'sh', 'b', 'p', 'm', 'f', 'd', 't', 'n', 'l',
  'g', 'k', 'h', 'j', 'q', 'x', 'r', 'z', 'c', 's', 'y', 'w', '',
];
const PINYIN_FINALS = [
  'uang', 'iong', 'iang', 'eng', 'ing', 'ong', 'ang', 'iao', 'ian', 'uai', 'uan', 'üan',
  'ai', 'ei', 'ui', 'ao', 'ou', 'iu', 'ie', 'üe', 'ue', 'er',
  'an', 'en', 'in', 'un', 'ün', 'ia', 'ua', 'uo',
  'a', 'o', 'e', 'i', 'u', 'ü',
];
const VALID_PINYIN_SYLLABLES = new Set<string>();
for (const ini of PINYIN_INITIALS) {
  for (const fin of PINYIN_FINALS) {
    const syll = ini + fin;
    if (syll) {
      VALID_PINYIN_SYLLABLES.add(syll);
      VALID_PINYIN_SYLLABLES.add(`${syll}r`);
    }
  }
}

function stripToneFromSyllable(syll: string): { base: string; tone: 0 | 1 | 2 | 3 | 4 } {
  let tone: 0 | 1 | 2 | 3 | 4 = 0;
  let base = '';
  for (const ch of syll) {
    const lower = ch.toLowerCase();
    const info = TONE_CHAR_INFO.get(lower);
    if (info) {
      tone = info.tone;
      base += ch === lower ? info.base : info.base.toUpperCase();
    } else {
      base += ch;
    }
  }
  return { base, tone };
}

function splitPinyinChunk(chunk: string, expectedLen: number): string[] | null {
  const n = chunk.length;
  const results: string[][] = [];

  const dfs = (pos: number, acc: string[]) => {
    if (pos === n) {
      results.push([...acc]);
      return;
    }
    for (let end = n; end > pos; end -= 1) {
      const sub = chunk.slice(pos, end);
      let toneCount = 0;
      for (const ch of sub) {
        if (TONE_CHAR_INFO.has(ch.toLowerCase())) toneCount += 1;
      }
      if (toneCount > 1) continue;
      const { base } = stripToneFromSyllable(sub);
      if (VALID_PINYIN_SYLLABLES.has(base.toLowerCase())) {
        acc.push(sub);
        dfs(end, acc);
        acc.pop();
      }
    }
  };

  dfs(0, []);
  if (results.length === 0) return null;
  if (expectedLen > 0) {
    const exact = results.find((r) => r.length === expectedLen);
    if (exact) return exact;
  }
  results.sort((a, b) => a.length - b.length);
  return results[0];
}

export function parsePinyinSyllables(word: HskWord): ToneSyllable[] | null {
  if (!word.pinyin || word.pinyin.includes('/')) return null;

  const hanziChars = Array.from(word.hanzi);
  const lowerPy = word.pinyin.toLowerCase();
  const isErhua =
    hanziChars.length >= 2 &&
    hanziChars[hanziChars.length - 1] === '儿' &&
    lowerPy.endsWith('r') &&
    !lowerPy.endsWith('er') &&
    !lowerPy.endsWith('’ér') &&
    !lowerPy.endsWith("'ér") &&
    !lowerPy.endsWith('ér');
  const expectedCount = hanziChars.length - (isErhua ? 1 : 0);
  if (expectedCount <= 0) return null;

  const parts = word.pinyin.split(/[\s'’\-]+/).filter(Boolean);
  let sylls: string[] = [];

  if (parts.length === expectedCount) {
    sylls = parts;
  } else if (parts.length === 1) {
    const split = splitPinyinChunk(parts[0], expectedCount);
    if (!split) return null;
    sylls = split;
  } else {
    for (const part of parts) {
      const split = splitPinyinChunk(part, -1);
      if (!split) return null;
      sylls.push(...split);
    }
  }

  if (sylls.length !== expectedCount) return null;

  return sylls.map((raw, idx) => {
    const { base, tone } = stripToneFromSyllable(raw);
    return {
      hanziSegment:
        isErhua && idx === expectedCount - 1 ? hanziChars.slice(idx).join('') : hanziChars[idx],
      base: base.toLowerCase(),
      correctTone: tone,
      raw,
    };
  });
}

export function generateToneVariants(pinyin: string): string[] {
  if (!pinyin || pinyin.includes('/')) return [];
  const chars = Array.from(pinyin);
  const baseLower = pinyin.toLowerCase();
  const variants = new Set<string>();

  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    const group = TONE_CHAR_TO_GROUP.get(ch);
    if (!group) continue;
    for (const replacement of group) {
      if (replacement === ch) continue;
      const next = chars.slice(0, i).join('') + replacement + chars.slice(i + 1).join('');
      if (next.toLowerCase() !== baseLower) {
        variants.add(next);
      }
    }
  }

  return shuffle(Array.from(variants));
}

function normalizePinyinForMatch(pinyin: string): string {
  return pinyin
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ü/gi, 'u')
    .replace(/[\s'’\-]/g, '')
    .toLowerCase();
}

export function maskWordInSentence(sentence: HskSentence, wordHanzi: string): string | null {
  let cursor = 0;
  for (const tok of sentence.tokens) {
    if (!tok.word) continue;
    const idx = sentence.hanzi.indexOf(tok.word, cursor);
    if (idx < 0) break;
    if (tok.word === wordHanzi) {
      return sentence.hanzi.slice(0, idx) + '____' + sentence.hanzi.slice(idx + tok.word.length);
    }
    cursor = idx + tok.word.length;
  }

  if (Array.from(wordHanzi).length >= 2 && sentence.hanzi.includes(wordHanzi)) {
    const idx = sentence.hanzi.indexOf(wordHanzi);
    return sentence.hanzi.slice(0, idx) + '____' + sentence.hanzi.slice(idx + wordHanzi.length);
  }
  return null;
}

export function buildWordSentenceIndex(
  words: HskWord[],
  sentences: HskSentence[]
): Map<number, HskSentence[]> {
  const sentencesById = new Map<string, HskSentence>(sentences.map((s) => [s.id, s]));
  const index = new Map<number, HskSentence[]>();

  for (const word of words) {
    const list: HskSentence[] = [];
    const seen = new Set<string>();

    if (word.sentenceId) {
      const primary = sentencesById.get(word.sentenceId);
      if (primary) {
        list.push(primary);
        seen.add(primary.id);
      }
    }

    const wordCharLen = Array.from(word.hanzi).length;
    for (const s of sentences) {
      if (seen.has(s.id)) continue;
      if (s.level > word.level) continue;
      const hasToken = s.tokens.some((t) => t.word === word.hanzi);
      const hasSub = wordCharLen >= 2 && s.hanzi.includes(word.hanzi);
      if (hasToken || hasSub) {
        list.push(s);
        seen.add(s.id);
      }
    }

    index.set(word.id, list);
  }

  return index;
}

function shuffle<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function pickDistractors(
  target: HskWord,
  pool: HskWord[],
  allWords: HskWord[],
  count: number,
  options: {
    requireIllustration?: boolean;
    uniqueSvg?: boolean;
    distinctField?: 'fr' | 'hanzi' | 'pinyin';
    excludeSamePinyin?: boolean;
  }
): HskWord[] {
  const poolIds = new Set<number>(pool.map((w) => w.id));
  const uniqueMap = new Map<number, HskWord>();
  for (const w of pool) {
    if (w.id !== target.id) uniqueMap.set(w.id, w);
  }
  for (const w of allWords) {
    if (w.id !== target.id && !uniqueMap.has(w.id)) uniqueMap.set(w.id, w);
  }

  const targetChars = new Set<string>(
    target.chars && target.chars.length > 0 ? target.chars : Array.from(target.hanzi)
  );
  const targetNormPy = normalizePinyinForMatch(target.pinyin);

  const near: HskWord[] = [];
  const theme: HskWord[] = [];
  const level: HskWord[] = [];
  const rest: HskWord[] = [];

  for (const cand of uniqueMap.values()) {
    const candChars = cand.chars && cand.chars.length > 0 ? cand.chars : Array.from(cand.hanzi);
    const sharesChar = candChars.some((ch) => targetChars.has(ch));
    const sameBasePy = normalizePinyinForMatch(cand.pinyin) === targetNormPy;
    if (sharesChar || sameBasePy) {
      near.push(cand);
    } else if ((cand.categoryId === target.categoryId && cand.level === target.level) || poolIds.has(cand.id)) {
      theme.push(cand);
    } else if (cand.level === target.level) {
      level.push(cand);
    } else {
      rest.push(cand);
    }
  }

  const chosen: HskWord[] = [];
  const usedIds = new Set<number>([target.id]);
  const usedHanzi = new Set<string>([target.hanzi]);
  const usedFr = new Set<string>([target.fr.toLowerCase()]);
  const usedPy = new Set<string>([target.pinyin.toLowerCase()]);
  const usedSvg = new Set<string>(target.illustration ? [target.illustration] : []);

  const tryAccept = (cand: HskWord): boolean => {
    if (chosen.length >= count) return false;
    if (usedIds.has(cand.id) || usedHanzi.has(cand.hanzi)) return false;
    if (options.requireIllustration && !cand.illustration) return false;
    if (options.uniqueSvg && cand.illustration && usedSvg.has(cand.illustration)) return false;
    if (options.distinctField === 'fr' && usedFr.has(cand.fr.toLowerCase())) return false;
    if ((options.distinctField === 'pinyin' || options.excludeSamePinyin) && usedPy.has(cand.pinyin.toLowerCase())) {
      return false;
    }
    if (usedFr.has(cand.fr.toLowerCase())) return false;

    usedIds.add(cand.id);
    usedHanzi.add(cand.hanzi);
    usedFr.add(cand.fr.toLowerCase());
    usedPy.add(cand.pinyin.toLowerCase());
    if (cand.illustration) usedSvg.add(cand.illustration);
    chosen.push(cand);
    return true;
  };

  const nearShuffled = shuffle(near);
  const remainingNear: HskWord[] = [];
  let pickedNear = false;
  for (const cand of nearShuffled) {
    if (!pickedNear && tryAccept(cand)) {
      pickedNear = true;
    } else {
      remainingNear.push(cand);
    }
  }

  for (const group of [shuffle(theme), shuffle(level), shuffle(rest), remainingNear]) {
    for (const cand of group) {
      if (chosen.length >= count) break;
      tryAccept(cand);
    }
    if (chosen.length >= count) break;
  }

  return chosen;
}

function buildClozeQuestion(
  uid: string,
  word: HskWord,
  sentence: HskSentence,
  pool: HskWord[],
  allWords: HskWord[]
): QuizQuestion | null {
  const masked = maskWordInSentence(sentence, word.hanzi);
  if (!masked) return null;
  const distractors = pickDistractors(word, pool, allWords, 3, {
    distinctField: 'fr',
    excludeSamePinyin: true,
  });
  if (distractors.length < 3) return null;

  const options = shuffle([
    { id: String(word.id), label: word.hanzi, sublabel: word.pinyin, isCorrect: true },
    ...distractors.map((d) => ({ id: String(d.id), label: d.hanzi, sublabel: d.pinyin, isCorrect: false })),
  ]);

  return {
    uid,
    kind: 'sentence-cloze',
    word,
    promptTitle: 'Compléter la phrase avec le bon mot',
    promptMain: masked,
    promptSub: sentence.fr,
    audioPath: sentence.audio,
    sentence,
    options,
  };
}

function buildSentenceOrderQuestion(
  uid: string,
  word: HskWord,
  sentence: HskSentence
): QuizQuestion | null {
  const cleanTokens = sentence.tokens.map((t) => t.word).filter((t) => t.trim().length > 0);
  if (cleanTokens.length < 2 || cleanTokens.length > 14) return null;
  let shuffled = shuffle(cleanTokens);
  if (shuffled.join('') === cleanTokens.join('') && cleanTokens.length >= 2) {
    shuffled = [cleanTokens[cleanTokens.length - 1], ...cleanTokens.slice(0, -1)];
  }
  return {
    uid,
    kind: 'sentence-order',
    word,
    promptTitle: 'Remettre les mots dans l’ordre',
    promptMain: sentence.fr,
    promptSub: sentence.pinyin,
    audioPath: sentence.audio,
    sentence,
    orderedTokens: cleanTokens,
    shuffledTokens: shuffled,
  };
}

export function selectSourceWords(
  source: QuizSource,
  allWords: HskWord[],
  progress: ProfileProgressState,
  now = Date.now()
): HskWord[] {
  if (source.type === 'unit') {
    return allWords.filter((w) => w.unitId === source.unitId);
  }
  if (source.type === 'series') {
    return allWords.filter((w) => w.level === source.level && w.categoryId === source.categoryId);
  }
  if (source.type === 'category') {
    return allWords.filter(
      (w) => w.categoryId === source.categoryId && (source.level === 'all' || w.level === source.level)
    );
  }
  if (source.type === 'level') {
    const byLevel = source.level === 'all' ? allWords : allWords.filter((w) => w.level === source.level);
    if (source.categoryIds && source.categoryIds.length > 0) {
      const catSet = new Set(source.categoryIds);
      return byLevel.filter((w) => catSet.has(w.categoryId));
    }
    return byLevel;
  }
  if (source.type === 'due') {
    const dueIds = new Set(getDueReviewWordIds(progress, now));
    return allWords.filter((w) => dueIds.has(w.id));
  }
  if (source.type === 'errors') {
    const errIds = new Set(getActiveErrorWordIds(progress));
    return allWords.filter((w) => errIds.has(w.id));
  }
  // review: words in Orange (2) or Green (3) or Red (1)
  const active = allWords.filter((w) => getWordStatus(progress, w.id) >= 1);
  return active.length > 0 ? active : allWords.filter((w) => w.level === 1);
}

export function selectPreviousUnitWords(
  unitId: string,
  allWords: HskWord[],
  allUnits?: HskUnit[]
): { sameTheme: HskWord[]; otherEarlier: HskWord[] } {
  const units = allUnits || (unitsRaw as HskUnit[]);
  const targetUnit = units.find((u) => u.id === unitId);
  if (!targetUnit || targetUnit.order <= 1) {
    return { sameTheme: [], otherEarlier: [] };
  }

  const earlierUnits = units.filter((u) => u.order < targetUnit.order);
  const earlierIds = new Set(earlierUnits.map((u) => u.id));
  const sameThemeIds = new Set(
    earlierUnits.filter((u) => u.categoryId === targetUnit.categoryId).map((u) => u.id)
  );

  const sameTheme: HskWord[] = [];
  const otherEarlier: HskWord[] = [];
  for (const w of allWords) {
    if (sameThemeIds.has(w.unitId)) {
      sameTheme.push(w);
    } else if (earlierIds.has(w.unitId)) {
      otherEarlier.push(w);
    }
  }
  return { sameTheme, otherEarlier };
}

export function buildWordDialogueIndex(
  words: HskWord[],
  dialogues: HskDialogue[]
): Map<number, HskDialogue[]> {
  const index = new Map<number, HskDialogue[]>();

  for (const word of words) {
    const list: HskDialogue[] = [];
    const seen = new Set<string>();
    const wordCharLen = Array.from(word.hanzi).length;

    for (const d of dialogues) {
      if (seen.has(d.id)) continue;
      const matchesId = d.wordIds.includes(word.id);
      const missingText = d.missingTurn === 'A' ? d.speakerA.hanzi : d.speakerB.hanzi;
      const matchesMissing =
        d.level <= word.level && wordCharLen >= 2 && missingText.includes(word.hanzi);
      if (matchesId || matchesMissing) {
        list.push(d);
        seen.add(d.id);
      }
    }

    index.set(word.id, list);
  }

  return index;
}

const defaultDialogueIndexCache = new WeakMap<HskWord[], Map<number, HskDialogue[]>>();

function isSentenceOrderEligible(sent: HskSentence): boolean {
  const nonEmptyCount = sent.tokens.filter((t) => t.word.trim().length > 0).length;
  return nonEmptyCount >= 2 && nonEmptyCount <= 12;
}

function isKindApplicableToWord(
  kind: QuestionKind,
  word: HskWord,
  sentences: HskSentence[],
  dialogues: HskDialogue[] = []
): boolean {
  if (kind === 'image-to-hanzi' || kind === 'hanzi-to-image') {
    return Boolean(word.illustration);
  }
  if (kind === 'sentence-cloze') {
    return sentences.some((s) => maskWordInSentence(s, word.hanzi) !== null);
  }
  if (kind === 'sentence-order') {
    return sentences.some((s) => isSentenceOrderEligible(s));
  }
  if (kind === 'char-build') {
    return Array.from(word.hanzi).length >= 2;
  }
  if (kind === 'tone-pick') {
    return parsePinyinSyllables(word) !== null;
  }
  if (kind === 'dialogue') {
    return dialogues.length > 0;
  }
  return true;
}

function buildDialogueQuestion(
  uid: string,
  word: HskWord,
  dialogue: HskDialogue,
  hidePinyin: boolean
): QuizQuestion {
  const givenTurn = dialogue.missingTurn === 'A' ? dialogue.speakerB : dialogue.speakerA;
  const targetTurn = dialogue.missingTurn === 'A' ? dialogue.speakerA : dialogue.speakerB;

  const options: QuizOption[] = shuffle([
    {
      id: `${dialogue.id}-ok`,
      label: targetTurn.hanzi,
      pinyin: targetTurn.pinyin,
      sublabel: `${targetTurn.pinyin} — ${targetTurn.fr}`,
      isCorrect: true,
    },
    ...dialogue.distractors.map((d, idx) => ({
      id: `${dialogue.id}-d${idx}`,
      label: d.hanzi,
      pinyin: d.pinyin,
      sublabel: `${d.pinyin} — ${d.fr}`,
      isCorrect: false,
    })),
  ]);

  return {
    uid,
    kind: 'dialogue',
    word,
    promptTitle:
      dialogue.missingTurn === 'B'
        ? 'Choisis la meilleure réponse dans ce dialogue'
        : 'Choisis la réplique qui amorce cet échange',
    promptMain: givenTurn.hanzi,
    ...(hidePinyin ? { hintPinyin: givenTurn.pinyin } : { promptSub: givenTurn.pinyin }),
    dialogue,
    options,
  };
}

function buildPairMatchQuestion(
  uid: string,
  word: HskWord,
  pool: HskWord[],
  allWords: HskWord[]
): QuizQuestion | null {
  const distractors = pickDistractors(word, pool, allWords, 3, {
    distinctField: 'fr',
    excludeSamePinyin: true,
  });
  if (distractors.length < 3) return null;

  const items: MatchPairItem[] = [word, ...distractors].map((w) => ({
    wordId: w.id,
    hanzi: w.hanzi,
    pinyin: w.pinyin,
    fr: w.fr,
    audio: w.audio,
  }));

  const leftOrder = shuffle(items);
  let rightOrder = shuffle(items);
  if (rightOrder.every((it, idx) => it.wordId === leftOrder[idx].wordId)) {
    rightOrder = [...rightOrder.slice(1), rightOrder[0]];
  }

  return {
    uid,
    kind: 'pair-match',
    word,
    promptTitle: 'Relie chaque mot chinois à sa traduction (sans erreur pour valider)',
    promptMain: 'Paires à relier',
    matchPairs: { leftOrder, rightOrder },
  };
}

function buildCharBuildQuestion(
  uid: string,
  word: HskWord,
  pool: HskWord[],
  allWords: HskWord[]
): QuizQuestion | null {
  const targetChars = Array.from(word.hanzi);
  if (targetChars.length < 2) return null;

  const bankSize = Math.max(6, targetChars.length + 3);
  const needed = bankSize - targetChars.length;
  const targetSet = new Set(targetChars);
  const distractorChars: string[] = [];
  const used = new Set<string>();

  const collectFrom = (list: HskWord[]) => {
    for (const cand of shuffle(list)) {
      if (distractorChars.length >= needed) break;
      for (const ch of Array.from(cand.hanzi)) {
        if (targetSet.has(ch) || used.has(ch)) continue;
        used.add(ch);
        distractorChars.push(ch);
        if (distractorChars.length >= needed) break;
      }
    }
  };

  collectFrom(pool);
  if (distractorChars.length < needed) {
    collectFrom(allWords.filter((w) => w.level === word.level));
  }
  if (distractorChars.length < needed) {
    collectFrom(allWords);
  }

  if (distractorChars.length < 2) return null;

  return {
    uid,
    kind: 'char-build',
    word,
    promptTitle: 'Clique sur les caractères dans l’ordre pour écrire ce mot',
    promptMain: word.fr,
    hintPinyin: word.pinyin,
    audioPath: word.audio,
    orderedTokens: targetChars,
    shuffledTokens: shuffle([...targetChars, ...distractorChars]),
  };
}

function buildTonePickQuestion(uid: string, word: HskWord): QuizQuestion | null {
  const toneSyllables = parsePinyinSyllables(word);
  if (!toneSyllables || toneSyllables.length === 0) return null;

  return {
    uid,
    kind: 'tone-pick',
    word,
    promptTitle:
      toneSyllables.length === 1
        ? 'Choisis le ton exact de cette syllabe'
        : 'Choisis le ton exact de chaque syllabe du mot',
    promptMain: word.hanzi,
    promptSub: word.fr,
    audioPath: word.audio,
    toneSyllables,
  };
}

function buildTrueFalseQuestion(
  uid: string,
  word: HskWord,
  pool: HskWord[],
  allWords: HskWord[],
  hidePinyin: boolean
): QuizQuestion | null {
  const toneVars = generateToneVariants(word.pinyin);
  const mode: 'fr' | 'pinyin' = toneVars.length > 0 && Math.random() < 0.4 ? 'pinyin' : 'fr';
  const isTrue = Math.random() < 0.5;

  let proposed: string;
  if (mode === 'fr') {
    if (isTrue) {
      proposed = word.fr;
    } else {
      const dist = pickDistractors(word, pool, allWords, 1, { distinctField: 'fr' });
      if (dist.length === 0) return null;
      proposed = dist[0].fr;
    }
  } else {
    proposed = isTrue ? word.pinyin : toneVars[0];
  }

  return {
    uid,
    kind: 'true-false',
    word,
    promptTitle:
      mode === 'fr'
        ? 'Cette traduction correspond-elle à ce mot ?'
        : 'Ce pinyin (avec ses tons) est-il exact pour ce mot ?',
    promptMain: word.hanzi,
    promptSub: mode === 'fr' ? (hidePinyin ? undefined : word.pinyin) : word.fr,
    ...(mode === 'fr' && hidePinyin ? { hintPinyin: word.pinyin } : {}),
    audioPath: word.audio,
    tfStatement: { mode, proposed, isTrue },
    options: [
      { id: 'tf-true', label: 'Vrai', isCorrect: isTrue },
      { id: 'tf-false', label: 'Faux', isCorrect: !isTrue },
    ],
  };
}

function buildPinyinOptions(
  word: HskWord,
  pool: HskWord[],
  allWords: HskWord[],
  includeMeaningSublabel: boolean
): QuizOption[] {
  const rawVariants = generateToneVariants(word.pinyin).filter(
    (v) => v.toLowerCase() !== word.pinyin.toLowerCase()
  );
  const usedLabels = new Set<string>([word.pinyin.toLowerCase()]);
  const wrongOptions: QuizOption[] = [];

  for (let i = 0; i < rawVariants.length && wrongOptions.length < 2; i += 1) {
    const label = rawVariants[i];
    if (usedLabels.has(label.toLowerCase())) continue;
    usedLabels.add(label.toLowerCase());
    wrongOptions.push({
      id: `tone-${wrongOptions.length}`,
      label,
      ...(includeMeaningSublabel ? { sublabel: 'variante de ton' } : {}),
      isCorrect: false,
    });
  }

  const needed = 3 - wrongOptions.length;
  if (needed > 0) {
    const distractors = pickDistractors(word, pool, allWords, needed + 4, {
      distinctField: 'pinyin',
    });
    for (const d of distractors) {
      if (wrongOptions.length >= 3) break;
      if (usedLabels.has(d.pinyin.toLowerCase())) continue;
      usedLabels.add(d.pinyin.toLowerCase());
      wrongOptions.push({
        id: String(d.id),
        label: d.pinyin,
        ...(includeMeaningSublabel ? { sublabel: `${d.hanzi} (${d.fr})` } : {}),
        isCorrect: false,
      });
    }
  }

  return shuffle([
    {
      id: String(word.id),
      label: word.pinyin,
      ...(includeMeaningSublabel ? { sublabel: `${word.hanzi} (${word.fr})` } : {}),
      isCorrect: true,
    },
    ...wrongOptions,
  ]);
}

function buildQuestionByKind(
  kind: QuestionKind,
  uid: string,
  word: HskWord,
  sent: HskSentence | undefined,
  pool: HskWord[],
  allWords: HskWord[],
  hidePinyin: boolean,
  dialogue?: HskDialogue
): QuizQuestion | null {
  if (kind === 'sentence-cloze' && sent) {
    return buildClozeQuestion(uid, word, sent, pool, allWords);
  }
  if (kind === 'sentence-order' && sent) {
    return buildSentenceOrderQuestion(uid, word, sent);
  }
  if (kind === 'dialogue' && dialogue) {
    return buildDialogueQuestion(uid, word, dialogue, hidePinyin);
  }
  if (kind === 'pair-match') {
    return buildPairMatchQuestion(uid, word, pool, allWords);
  }
  if (kind === 'char-build') {
    return buildCharBuildQuestion(uid, word, pool, allWords);
  }
  if (kind === 'tone-pick') {
    return buildTonePickQuestion(uid, word);
  }
  if (kind === 'true-false') {
    return buildTrueFalseQuestion(uid, word, pool, allWords, hidePinyin);
  }
  if (kind === 'image-to-hanzi' && word.illustration) {
    const distractors = pickDistractors(word, pool, allWords, 3, {
      requireIllustration: true,
      uniqueSvg: true,
    });
    if (distractors.length < 3) return null;
    return {
      uid,
      kind,
      word,
      promptTitle: 'Quel mot chinois correspond à cette image ?',
      promptMain: word.fr,
      illustrationPath: word.illustration,
      options: shuffle([
        { id: String(word.id), label: word.hanzi, sublabel: word.pinyin, isCorrect: true },
        ...distractors.map((d) => ({
          id: String(d.id),
          label: d.hanzi,
          sublabel: d.pinyin,
          isCorrect: false,
        })),
      ]),
    };
  }
  if (kind === 'hanzi-to-image' && word.illustration) {
    const distractors = pickDistractors(word, pool, allWords, 3, {
      requireIllustration: true,
      uniqueSvg: true,
    });
    if (distractors.length < 3) return null;
    return {
      uid,
      kind,
      word,
      promptTitle: 'Choisis l’illustration qui correspond à ce mot',
      promptMain: word.hanzi,
      promptSub: hidePinyin ? undefined : word.pinyin,
      ...(hidePinyin ? { hintPinyin: word.pinyin } : {}),
      audioPath: word.audio,
      options: shuffle([
        {
          id: String(word.id),
          label: word.fr,
          illustration: word.illustration,
          isCorrect: true,
        },
        ...distractors.map((d) => ({
          id: String(d.id),
          label: d.fr,
          illustration: d.illustration || undefined,
          isCorrect: false,
        })),
      ]),
    };
  }
  if (kind === 'audio-to-hanzi') {
    const distractors = pickDistractors(word, pool, allWords, 3, {
      distinctField: 'hanzi',
      excludeSamePinyin: true,
    });
    return {
      uid,
      kind,
      word,
      promptTitle: 'Écoute la piste MP3 et choisis le bon caractère',
      promptMain: 'Écoute audio',
      audioPath: word.audio,
      options: shuffle([
        { id: String(word.id), label: word.hanzi, sublabel: word.pinyin, isCorrect: true },
        ...distractors.map((d) => ({
          id: String(d.id),
          label: d.hanzi,
          sublabel: d.pinyin,
          isCorrect: false,
        })),
      ]),
    };
  }
  if (kind === 'audio-to-pinyin') {
    return {
      uid,
      kind,
      word,
      promptTitle: 'Écoute la piste MP3 et choisis le bon pinyin',
      promptMain: 'Écoute audio',
      audioPath: word.audio,
      options: buildPinyinOptions(word, pool, allWords, true),
    };
  }
  if (kind === 'audio-to-fr') {
    const distractors = pickDistractors(word, pool, allWords, 3, {
    distinctField: 'fr',
    excludeSamePinyin: true,
  });
    return {
      uid,
      kind,
      word,
      promptTitle: 'Écoute la piste MP3 et trouve la traduction en français',
      promptMain: 'Écoute audio',
      audioPath: word.audio,
      options: shuffle([
        { id: String(word.id), label: word.fr, isCorrect: true },
        ...distractors.map((d) => ({ id: String(d.id), label: d.fr, isCorrect: false })),
      ]),
    };
  }
  if (kind === 'hanzi-to-pinyin') {
    return {
      uid,
      kind,
      word,
      promptTitle: 'Quel est le pinyin exact de ce mot ?',
      promptMain: word.hanzi,
      promptSub: word.fr,
      audioPath: word.audio,
      options: buildPinyinOptions(word, pool, allWords, false),
    };
  }
  if (kind === 'fr-to-hanzi') {
    const distractors = pickDistractors(word, pool, allWords, 3, { distinctField: 'hanzi' });
    return {
      uid,
      kind,
      word,
      promptTitle: 'Comment écrit-on ce mot en chinois ?',
      promptMain: word.fr,
      options: shuffle([
        { id: String(word.id), label: word.hanzi, sublabel: word.pinyin, isCorrect: true },
        ...distractors.map((d) => ({
          id: String(d.id),
          label: d.hanzi,
          sublabel: d.pinyin,
          isCorrect: false,
        })),
      ]),
    };
  }
  if (kind === 'hanzi-to-fr') {
    const distractors = pickDistractors(word, pool, allWords, 3, {
    distinctField: 'fr',
    excludeSamePinyin: true,
  });
    return {
      uid,
      kind: 'hanzi-to-fr',
      word,
      promptTitle: 'Que signifie ce mot chinois ?',
      promptMain: word.hanzi,
      promptSub: hidePinyin ? undefined : word.pinyin,
      ...(hidePinyin ? { hintPinyin: word.pinyin } : {}),
      audioPath: word.audio,
      options: shuffle([
        { id: String(word.id), label: word.fr, isCorrect: true },
        ...distractors.map((d) => ({ id: String(d.id), label: d.fr, isCorrect: false })),
      ]),
    };
  }
  return null;
}

export function generateQuizSession(params: {
  source: QuizSource;
  format?: QuizFormatFilter;
  enabledKinds?: QuestionKind[];
  count: number;
  allWords: HskWord[];
  sentencesById: Map<string, HskSentence>;
  sentencesByWordId?: Map<number, HskSentence[]>;
  dialoguesByWordId?: Map<number, HskDialogue[]>;
  progress: ProfileProgressState;
  now?: number;
}): QuizQuestion[] {
  const {
    source,
    format = 'mix',
    enabledKinds,
    count,
    allWords,
    sentencesById,
    sentencesByWordId,
    dialoguesByWordId,
    progress,
    now = Date.now(),
  } = params;
  let pool = selectSourceWords(source, allWords, progress, now);
  if (pool.length === 0) return [];

  let resolvedDialoguesMap = dialoguesByWordId;
  if (!resolvedDialoguesMap) {
    resolvedDialoguesMap = defaultDialogueIndexCache.get(allWords);
    if (!resolvedDialoguesMap) {
      resolvedDialoguesMap = buildWordDialogueIndex(allWords, HSK_DIALOGUES);
      defaultDialogueIndexCache.set(allWords, resolvedDialoguesMap);
    }
  }

  const getCandidateSentences = (word: HskWord): HskSentence[] => {
    const indexed = sentencesByWordId?.get(word.id);
    if (indexed && indexed.length > 0) return indexed;
    if (word.sentenceId) {
      const primary = sentencesById.get(word.sentenceId);
      if (primary) return [primary];
    }
    return [];
  };

  const getCandidateDialogues = (word: HskWord): HskDialogue[] => {
    return resolvedDialoguesMap?.get(word.id) || [];
  };

  const hasCustomKinds = Boolean(enabledKinds && enabledKinds.length > 0);
  const onlyDialogue = hasCustomKinds && enabledKinds!.every((k) => k === 'dialogue');
  const onlySentenceOrder = hasCustomKinds && enabledKinds!.every((k) => k === 'sentence-order');
  const customOnlyImages =
    hasCustomKinds &&
    enabledKinds!.every((k) => k === 'image-to-hanzi' || k === 'hanzi-to-image');

  const filterCompatible = (list: HskWord[], strictImages: boolean): HskWord[] => {
    let filtered = list;
    if (format === 'images' || customOnlyImages) {
      const imgList = filtered.filter((w) => Boolean(w.illustration));
      if (imgList.length > 0) filtered = imgList;
      else if (strictImages || customOnlyImages) return [];
    }
    if (hasCustomKinds) {
      filtered = filtered.filter((w) =>
        enabledKinds!.some((k) =>
          isKindApplicableToWord(k, w, getCandidateSentences(w), getCandidateDialogues(w))
        )
      );
    }
    return filtered;
  };

  pool = filterCompatible(pool, customOnlyImages);
  if (pool.length === 0) return [];

  const cooldownMs = 20 * 60 * 1000;
  const getSrsRank = (w: HskWord) => {
    const p = getWordProgress(progress, w.id);
    const s = p.status;
    const isDue = !p.nextReviewAt || p.nextReviewAt <= now;
    let tier = 2;
    if (s === 1 || s === 2) {
      tier = isDue ? 0 : 3;
    } else if (s === 3) {
      tier = p.nextReviewAt && p.nextReviewAt <= now ? 1 : 4;
    }
    const cool = p.updatedAt > 0 && now - p.updatedAt < cooldownMs ? 1 : 0;
    return { tier, cool, nextRev: p.nextReviewAt || 0, conf: p.confidenceScore ?? 50 };
  };

  const sortByPriority = (list: HskWord[]) =>
    shuffle(list).sort((a, b) => {
      const ra = getSrsRank(a);
      const rb = getSrsRank(b);
      if (ra.tier !== rb.tier) return ra.tier - rb.tier;
      if (ra.cool !== rb.cool) return ra.cool - rb.cool;
      if (ra.conf !== rb.conf) return ra.conf - rb.conf;
      if (ra.tier >= 3 && ra.nextRev !== rb.nextRev) return ra.nextRev - rb.nextRev;
      return 0;
    });

  let sortedPool: HskWord[];
  if (source.type === 'series') {
    // Répartition round-robin équilibrée entre tous les paliers P1..Pn de la série
    const byUnit = new Map<string, HskWord[]>();
    for (const w of pool) {
      const bucket = byUnit.get(w.unitId) || [];
      bucket.push(w);
      byUnit.set(w.unitId, bucket);
    }
    const buckets = Array.from(byUnit.keys())
      .sort()
      .map((uidKey) => sortByPriority(byUnit.get(uidKey)!));
    sortedPool = [];
    let idxInBucket = 0;
    while (sortedPool.length < pool.length) {
      let pushed = false;
      for (const b of buckets) {
        if (idxInBucket < b.length) {
          sortedPool.push(b[idxInBucket]);
          pushed = true;
        }
      }
      if (!pushed) break;
      idxInBucket += 1;
    }
  } else {
    sortedPool = sortByPriority(pool);
  }

  const chosenWords: HskWord[] = [];
  let repeatPool = pool;

  if (source.type === 'unit' && source.interleave) {
    const { sameTheme, otherEarlier } = selectPreviousUnitWords(source.unitId, allWords);
    const compatSame = filterCompatible(sameTheme, format === 'images' || customOnlyImages);
    const compatOther = filterCompatible(otherEarlier, format === 'images' || customOnlyImages);
    const reviewCandidates = [
      ...sortByPriority(compatSame),
      ...sortByPriority(compatOther.filter((w) => getWordStatus(progress, w.id) >= 1)),
      ...sortByPriority(compatOther.filter((w) => getWordStatus(progress, w.id) === 0)),
    ];

    if (reviewCandidates.length > 0) {
      const baseReviewQuota = Math.min(
        reviewCandidates.length,
        Math.max(1, Math.round(count * 0.3))
      );
      const reviewQuota =
        sortedPool.length < count
          ? Math.min(reviewCandidates.length, Math.max(baseReviewQuota, count - sortedPool.length))
          : baseReviewQuota;
      const primaryQuota = Math.max(1, count - reviewQuota);
      const primarySlice = sortedPool.slice(0, primaryQuota);
      const reviewSlice = reviewCandidates.slice(0, reviewQuota);
      const mixedTail = shuffle([...primarySlice.slice(1), ...reviewSlice]);

      if (primarySlice.length > 0) {
        chosenWords.push(primarySlice[0], ...mixedTail);
      } else {
        chosenWords.push(...mixedTail);
      }
      repeatPool = [...pool, ...reviewSlice];
    }
  }

  if (chosenWords.length === 0) {
    for (let i = 0; i < sortedPool.length && chosenWords.length < count; i += 1) {
      chosenWords.push(sortedPool[i]);
    }
  }

  while (chosenWords.length < count && repeatPool.length > 0) {
    const round = shuffle(repeatPool);
    if (
      round.length >= 2 &&
      chosenWords.length > 0 &&
      round[0].id === chosenWords[chosenWords.length - 1].id
    ) {
      const swapIdx = 1 + Math.floor(Math.random() * (round.length - 1));
      [round[0], round[swapIdx]] = [round[swapIdx], round[0]];
    }
    for (let i = 0; i < round.length && chosenWords.length < count; i += 1) {
      chosenWords.push(round[i]);
    }
  }

  const questions: QuizQuestion[] = [];
  const kindCountInSession = new Map<QuestionKind, number>();
  const usedPairs = new Set<string>();
  const usedSentenceIds = new Set<string>();
  const usedDialogueIds = new Set<string>();
  let prevKind: QuestionKind | null = null;

  const levelCharsCache = new Map<number, Set<string>>();
  const getLevelChars = (maxLevel: number): Set<string> => {
    let cached = levelCharsCache.get(maxLevel);
    if (!cached) {
      cached = new Set<string>();
      for (const w of allWords) {
        if (w.level <= maxLevel) {
          for (const ch of Array.from(w.hanzi)) {
            if (isCjkChar(ch)) cached.add(ch);
          }
        }
      }
      levelCharsCache.set(maxLevel, cached);
    }
    return cached;
  };

  const userKnownChars = new Set<string>();
  for (const w of pool) {
    for (const ch of Array.from(w.hanzi)) {
      if (isCjkChar(ch)) userKnownChars.add(ch);
    }
  }
  for (const w of allWords) {
    if (getWordStatus(progress, w.id) >= 1) {
      for (const ch of Array.from(w.hanzi)) {
        if (isCjkChar(ch)) userKnownChars.add(ch);
      }
    }
  }

  const scoreTexts = (texts: string[], wordLevel: number) => {
    const levelChars = getLevelChars(wordLevel);
    const distinct = new Set<string>();
    for (const t of texts) {
      for (const ch of Array.from(t)) {
        if (isCjkChar(ch)) distinct.add(ch);
      }
    }
    if (distinct.size === 0) return { outOfLevelCount: 0, knownRatio: 1 };
    let outOfLevelCount = 0;
    let knownCount = 0;
    for (const ch of distinct) {
      if (!levelChars.has(ch)) outOfLevelCount += 1;
      if (userKnownChars.has(ch)) knownCount += 1;
    }
    return {
      outOfLevelCount,
      knownRatio: knownCount / distinct.size,
    };
  };

  const getDialogueTexts = (d: HskDialogue): string[] => [
    d.speakerA.hanzi,
    d.speakerB.hanzi,
    ...d.distractors.map((x) => x.hanzi),
  ];

  const pickBestByFamiliarity = <T,>(items: T[], getTexts: (item: T) => string[], wordLevel: number): T => {
    const scored = items.map((item) => ({
      item,
      ...scoreTexts(getTexts(item), wordLevel),
    }));
    scored.sort((a, b) => {
      if (a.outOfLevelCount !== b.outOfLevelCount) return a.outOfLevelCount - b.outOfLevelCount;
      return b.knownRatio - a.knownRatio;
    });
    const best = scored[0];
    const ties = scored.filter(
      (s) => s.outOfLevelCount === best.outOfLevelCount && Math.abs(s.knownRatio - best.knownRatio) < 0.05
    );
    return ties[Math.floor(Math.random() * ties.length)].item;
  };

  const pickSentenceForKind = (
    kind: QuestionKind,
    word: HskWord,
    candidates: HskSentence[]
  ): HskSentence | undefined => {
    if (kind === 'sentence-cloze') {
      const eligible = candidates.filter((s) => maskWordInSentence(s, word.hanzi) !== null);
      if (eligible.length === 0) return undefined;
      const unused = eligible.filter((s) => !usedSentenceIds.has(s.id));
      const list = unused.length > 0 ? unused : eligible;
      return pickBestByFamiliarity(list, (s) => [s.hanzi], word.level);
    }
    if (kind === 'sentence-order') {
      const eligible = candidates.filter((s) => isSentenceOrderEligible(s));
      if (eligible.length === 0) return undefined;
      const unused = eligible.filter((s) => !usedSentenceIds.has(s.id));
      const list = unused.length > 0 ? unused : eligible;
      return pickBestByFamiliarity(list, (s) => [s.hanzi], word.level);
    }
    return (word.sentenceId ? sentencesById.get(word.sentenceId) : undefined) || candidates[0];
  };

  const pickDialogueForWord = (word: HskWord, dialogues: HskDialogue[]): HskDialogue | undefined => {
    if (dialogues.length === 0) return undefined;
    const unused = dialogues.filter((d) => !usedDialogueIds.has(d.id));
    if (unused.length > 0) {
      return pickBestByFamiliarity(unused, getDialogueTexts, word.level);
    }
    const anyUnused = HSK_DIALOGUES.filter(
      (d) => !usedDialogueIds.has(d.id) && d.level <= word.level
    );
    if (anyUnused.length > 0) {
      return pickBestByFamiliarity(anyUnused, getDialogueTexts, word.level);
    }
    return pickBestByFamiliarity(dialogues, getDialogueTexts, word.level);
  };

  for (let i = 0; i < chosenWords.length; i += 1) {
    const word = chosenWords[i];
    const uid = `q-${i}-${word.id}-${Math.random().toString(36).slice(2, 7)}`;
    const candidates = getCandidateSentences(word);
    const learnedSentenceOrderCandidates = candidates.filter((s) => {
      if (!isSentenceOrderEligible(s)) return false;
      const sc = scoreTexts([s.hanzi], word.level);
      return sc.outOfLevelCount === 0 && sc.knownRatio === 1;
    });
    let sentenceOrderCandidates = onlySentenceOrder ? candidates : learnedSentenceOrderCandidates;
    const rawDialogueCandidates = getCandidateDialogues(word);
    const levelDialogueCandidates = rawDialogueCandidates.filter((d) => {
      const s = scoreTexts(getDialogueTexts(d), word.level);
      return s.outOfLevelCount === 0 && s.knownRatio >= 0.65;
    });
    let dialogueCandidates = onlyDialogue ? rawDialogueCandidates : levelDialogueCandidates;
    const hidePinyin = getWordStatus(progress, word.id) >= 2;

    let allowedKinds: QuestionKind[] = [];
    if (hasCustomKinds) {
      allowedKinds = enabledKinds!.filter((k) =>
        isKindApplicableToWord(
          k,
          word,
          k === 'sentence-order' ? sentenceOrderCandidates : candidates,
          dialogueCandidates
        )
      );
      if (allowedKinds.length === 0) {
        sentenceOrderCandidates = candidates;
        dialogueCandidates = rawDialogueCandidates;
        allowedKinds = enabledKinds!.filter((k) =>
          isKindApplicableToWord(k, word, candidates, rawDialogueCandidates)
        );
      }
    } else if (format === 'images') {
      if (word.illustration) allowedKinds.push('image-to-hanzi', 'hanzi-to-image');
      else allowedKinds.push('hanzi-to-fr', 'fr-to-hanzi');
    } else if (format === 'audio') {
      allowedKinds.push('audio-to-hanzi', 'audio-to-pinyin', 'audio-to-fr');
    } else if (format === 'vocab') {
      allowedKinds.push('hanzi-to-fr', 'fr-to-hanzi', 'hanzi-to-pinyin', 'pair-match', 'true-false');
      if (isKindApplicableToWord('char-build', word, candidates)) allowedKinds.push('char-build');
      if (isKindApplicableToWord('tone-pick', word, candidates)) allowedKinds.push('tone-pick');
    } else if (format === 'sentences') {
      if (candidates.some((s) => maskWordInSentence(s, word.hanzi) !== null)) {
        allowedKinds.push('sentence-cloze');
      }
      if (sentenceOrderCandidates.some((s) => isSentenceOrderEligible(s))) {
        allowedKinds.push('sentence-order');
      }
      if (dialogueCandidates.length > 0) {
        allowedKinds.push('dialogue');
      }
      if (allowedKinds.length === 0) allowedKinds.push('hanzi-to-fr');
    } else {
      // Mix intelligent
      if (word.illustration) allowedKinds.push('image-to-hanzi', 'hanzi-to-image');
      allowedKinds.push(
        'audio-to-hanzi',
        'audio-to-pinyin',
        'audio-to-fr',
        'hanzi-to-fr',
        'fr-to-hanzi',
        'hanzi-to-pinyin',
        'pair-match',
        'true-false'
      );
      if (isKindApplicableToWord('char-build', word, candidates)) allowedKinds.push('char-build');
      if (isKindApplicableToWord('tone-pick', word, candidates)) allowedKinds.push('tone-pick');
      if (candidates.some((s) => maskWordInSentence(s, word.hanzi) !== null)) {
        allowedKinds.push('sentence-cloze');
      }
      if (sentenceOrderCandidates.some((s) => isSentenceOrderEligible(s))) {
        allowedKinds.push('sentence-order');
      }
      if (dialogueCandidates.length > 0) {
        allowedKinds.push('dialogue');
      }
    }

    const wordProg = progress.words[String(word.id)];
    const recent = wordProg?.recentKinds || [];
    const lastRecent = recent.length > 0 ? recent[recent.length - 1] : null;

    const rankedKinds = allowedKinds
      .map((kind) => {
        let score = Math.random();
        if (lastRecent === kind) {
          score -= 20;
        } else if (recent.includes(kind)) {
          score -= 10;
        }
        if (usedPairs.has(`${word.id}|${kind}`)) {
          score -= 8;
        }
        if (prevKind === kind) {
          score -= 2;
        }
        const usedCount = kindCountInSession.get(kind) || 0;
        score -=
          kind === 'pair-match' && allowedKinds.length > 1
            ? Math.min(6, 1.8 * usedCount)
            : Math.min(4, 0.4 * usedCount);
        const axis = SKILL_BY_KIND[kind];
        if (!wordProg?.skills?.[axis]?.ok) {
          score += 1.5;
        }
        const hasActiveErr = Boolean(
          wordProg?.lastErrorAt && (!wordProg.resolvedErrorAt || wordProg.resolvedErrorAt < wordProg.lastErrorAt)
        );
        if (hasActiveErr && wordProg?.lastErrorAxis === axis) {
          score += 6;
        }
        return { kind, score };
      })
      .sort((a, b) => b.score - a.score)
      .map((item) => item.kind);

    let q: QuizQuestion | null = null;
    for (const candidateKind of rankedKinds) {
      const chosenSent = pickSentenceForKind(
        candidateKind,
        word,
        candidateKind === 'sentence-order' ? sentenceOrderCandidates : candidates
      );
      const chosenDialogue =
        candidateKind === 'dialogue' ? pickDialogueForWord(word, dialogueCandidates) : undefined;
      q = buildQuestionByKind(
        candidateKind,
        uid,
        word,
        chosenSent,
        pool,
        allWords,
        hidePinyin,
        chosenDialogue
      );
      if (q) break;
    }

    if (!q && !hasCustomKinds) {
      // Safe universal fallback: hanzi-to-fr (only when not strictly pinned to custom kinds)
      const fallbackSent = pickSentenceForKind('hanzi-to-fr', word, candidates);
      q = buildQuestionByKind('hanzi-to-fr', uid, word, fallbackSent, pool, allWords, hidePinyin);
    }

    if (q) {
      questions.push(q);
      kindCountInSession.set(q.kind, (kindCountInSession.get(q.kind) || 0) + 1);
      usedPairs.add(`${word.id}|${q.kind}`);
      prevKind = q.kind;
      if ((q.kind === 'sentence-cloze' || q.kind === 'sentence-order') && q.sentence) {
        usedSentenceIds.add(q.sentence.id);
      }
      if (q.kind === 'dialogue' && q.dialogue) {
        usedDialogueIds.add(q.dialogue.id);
      }
    }
  }

  return questions;
}
