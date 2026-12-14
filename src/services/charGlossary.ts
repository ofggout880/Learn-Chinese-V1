import charsRaw from '../data/hskChars.json';
import wordsRaw from '../data/hskWords.json';
import type { HskChar, HskWord } from '../types/learning';

export interface CharGlossaryEntry {
  char: string;
  level: number;
  pinyin: string;
  fr: string;
}

const FALLBACK_CHAR_GLOSSARY: Record<string, { pinyin: string; fr: string; level?: number }> = {
  王: { pinyin: 'Wáng', fr: 'Wang (nom de famille) / roi', level: 2 },
  京: { pinyin: 'jīng', fr: 'capitale (ex. 北京 Pékin)', level: 2 },
  梅: { pinyin: 'Méi', fr: 'prunier / Mei (prénom)', level: 2 },
  丽: { pinyin: 'Lì', fr: 'joli(e) / Li (prénom)', level: 2 },
  光: { pinyin: 'guāng', fr: 'lumière / seul (欢迎光临 : bienvenue)', level: 2 },
  临: { pinyin: 'lín', fr: 'arriver / être présent (光临)', level: 3 },
  订: { pinyin: 'dìng', fr: 'réserver / commander', level: 2 },
  林: { pinyin: 'Lín', fr: 'forêt / Lin (nom de famille)', level: 2 },
  盒: { pinyin: 'hé', fr: 'boîte / étui', level: 2 },
  支: { pinyin: 'zhī', fr: 'payer (支付) / classificateur', level: 2 },
  付: { pinyin: 'fù', fr: 'payer / régler (支付)', level: 2 },
  暖: { pinyin: 'nuǎn', fr: 'chaud / tiède (暖和)', level: 2 },
  幼: { pinyin: 'yòu', fr: 'jeune / petit (幼儿园 : maternelle)', level: 3 },
  陪: { pinyin: 'péi', fr: 'accompagner', level: 2 },
  朗: { pinyin: 'lǎng', fr: 'clair / ensoleillé (晴朗)', level: 3 },
  英: { pinyin: 'yīng', fr: 'anglais / Angleterre (英国)', level: 2 },
  免: { pinyin: 'miǎn', fr: 'gratuit / éviter (免费)', level: 2 },
  费: { pinyin: 'fèi', fr: 'frais / coût (免费 : gratuit)', level: 2 },
  嗯: { pinyin: 'ǹg', fr: 'hm / oui (interjection)', level: 2 },
};

const CJK_REGEX = /[\u4e00-\u9fff]/;

export function isCjkChar(ch: string): boolean {
  return CJK_REGEX.test(ch);
}

const glossaryMap: Map<string, CharGlossaryEntry> = (() => {
  const map = new Map<string, CharGlossaryEntry>();
  const chars = charsRaw as HskChar[];
  const words = wordsRaw as HskWord[];

  // Compute minimum HSK level for each character from HSK words
  const minWordLevelByChar = new Map<string, number>();
  const singleCharWord = new Map<string, HskWord>();

  for (const w of words) {
    const segs = Array.from(w.hanzi);
    if (segs.length === 1 && !singleCharWord.has(w.hanzi)) {
      singleCharWord.set(w.hanzi, w);
    }
    for (const ch of segs) {
      if (!isCjkChar(ch)) continue;
      const prev = minWordLevelByChar.get(ch);
      if (prev === undefined || w.level < prev) {
        minWordLevelByChar.set(ch, w.level);
      }
    }
  }

  for (const c of chars) {
    const level = minWordLevelByChar.get(c.char) ?? c.level;
    map.set(c.char, {
      char: c.char,
      level,
      pinyin: c.pinyin,
      fr: c.fr,
    });
  }

  for (const [ch, w] of singleCharWord.entries()) {
    if (!map.has(ch)) {
      map.set(ch, {
        char: ch,
        level: w.level,
        pinyin: w.pinyin,
        fr: w.fr,
      });
    }
  }

  for (const [ch, fb] of Object.entries(FALLBACK_CHAR_GLOSSARY)) {
    if (!map.has(ch)) {
      map.set(ch, {
        char: ch,
        level: fb.level ?? 2,
        pinyin: fb.pinyin,
        fr: fb.fr,
      });
    }
  }

  return map;
})();

export function getCharGlossaryEntry(ch: string): CharGlossaryEntry | null {
  if (!isCjkChar(ch)) return null;
  return (
    glossaryMap.get(ch) ?? {
      char: ch,
      level: 99,
      pinyin: '?',
      fr: 'caractère hors programme HSK 1',
    }
  );
}

export function getOutOfLevelChars(texts: string[], maxLevel: number): CharGlossaryEntry[] {
  const seen = new Set<string>();
  const result: CharGlossaryEntry[] = [];

  for (const text of texts) {
    for (const ch of Array.from(text)) {
      if (!isCjkChar(ch) || seen.has(ch)) continue;
      const entry = getCharGlossaryEntry(ch);
      if (entry && entry.level > maxLevel) {
        seen.add(ch);
        result.push(entry);
      }
    }
  }

  return result;
}

export function hasOutOfLevelChars(texts: string[], maxLevel: number): boolean {
  return getOutOfLevelChars(texts, maxLevel).length > 0;
}
