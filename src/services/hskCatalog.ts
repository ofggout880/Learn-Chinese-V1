import wordsRaw from '../data/hskWords.json';
import charsRaw from '../data/hskChars.json';
import sentencesRaw from '../data/hskSentences.json';
import unitsRaw from '../data/hskUnits.json';
import { HSK_CATEGORIES, type HskCategory } from '../data/hskCategories';
import { HSK_DIALOGUES } from '../data/hskDialogues';
import type { HskChar, HskSentence, HskUnit, HskWord, ProfileId, ProfileProgressState } from '../types/learning';
import { buildWordDialogueIndex, buildWordSentenceIndex } from './quizGenerator';
import { countWordStatuses } from './progressionEngine';

export const HSK_WORDS = wordsRaw as HskWord[];
export const HSK_CHARS = charsRaw as HskChar[];
export const HSK_SENTENCES = sentencesRaw as HskSentence[];
export const HSK_UNITS = unitsRaw as HskUnit[];
export const CATEGORIES = HSK_CATEGORIES;
export { HSK_DIALOGUES };

export const wordsById = new Map<number, HskWord>(HSK_WORDS.map((w) => [w.id, w]));
export const charsByChar = new Map<string, HskChar>(HSK_CHARS.map((c) => [c.char, c]));
export const sentencesById = new Map<string, HskSentence>(HSK_SENTENCES.map((s) => [s.id, s]));
export const sentencesByWordId = buildWordSentenceIndex(HSK_WORDS, HSK_SENTENCES);
export const dialoguesByWordId = buildWordDialogueIndex(HSK_WORDS, HSK_DIALOGUES);
export const unitsById = new Map<string, HskUnit>(HSK_UNITS.map((u) => [u.id, u]));
export const categoriesById = new Map<string, HskCategory>(CATEGORIES.map((c) => [c.id, c]));

export function getWordsForUnit(unitId: string): HskWord[] {
  const unit = unitsById.get(unitId);
  if (!unit) return [];
  return unit.wordIds.map((id) => wordsById.get(id)).filter((w): w is HskWord => Boolean(w));
}

export function getSentenceForWord(word: HskWord): HskSentence | null {
  if (!word.sentenceId) return null;
  return sentencesById.get(word.sentenceId) || null;
}

export function getWordChars(word: HskWord): HskChar[] {
  return word.chars.map((ch) => charsByChar.get(ch)).filter((c): c is HskChar => Boolean(c));
}

export function getRelatedWordsForChar(charEntry: HskChar): HskWord[] {
  return charEntry.wordIds.map((id) => wordsById.get(id)).filter((w): w is HskWord => Boolean(w));
}

export function loadLastUnitId(profileId: ProfileId): string | null {
  try {
    return window.localStorage.getItem(`carnet_hsk_last_unit_v1_${profileId}`);
  } catch {
    return null;
  }
}

export function saveLastUnitId(profileId: ProfileId, unitId: string): void {
  try {
    window.localStorage.setItem(`carnet_hsk_last_unit_v1_${profileId}`, unitId);
  } catch {
    // ignore storage errors
  }
}

export function getResumeUnitInfo(
  progress: ProfileProgressState,
  profileId: ProfileId
): { unit: HskUnit; known: number; total: number; code: string } | null {
  const formatCode = (u: HskUnit) => {
    const match = u.id.match(/-(\d+)$/);
    return `HSK ${u.level} P${match ? match[1] : '1'}`;
  };

  const preferredId = loadLastUnitId(profileId);
  if (preferredId) {
    const prefUnit = unitsById.get(preferredId);
    if (prefUnit) {
      const words = getWordsForUnit(prefUnit.id);
      const counts = countWordStatuses(words, progress);
      if (counts[3] < words.length) {
        return { unit: prefUnit, known: counts[3], total: words.length, code: formatCode(prefUnit) };
      }
    }
  }

  let firstIncomplete: { unit: HskUnit; known: number; total: number; code: string } | null = null;
  for (const u of HSK_UNITS) {
    const words = getWordsForUnit(u.id);
    const counts = countWordStatuses(words, progress);
    if (counts[3] < words.length) {
      const info = { unit: u, known: counts[3], total: words.length, code: formatCode(u) };
      if (!firstIncomplete) firstIncomplete = info;
      if (counts[1] + counts[2] + counts[3] > 0) {
        return info;
      }
    }
  }
  return firstIncomplete;
}
