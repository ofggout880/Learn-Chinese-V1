import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HSK_CHARS, HSK_SENTENCES, HSK_UNITS, HSK_WORDS, sentencesById } from '../src/services/hskCatalog';

const PUBLIC_DIR = resolve(process.cwd(), 'public');

describe('Intégrité du dataset HSK 3.0 (niveaux 1 à 3)', () => {
  it('contient exactement 300 mots HSK 1, 200 mots HSK 2 et 500 mots HSK 3 (1 000 au total)', () => {
    expect(HSK_WORDS).toHaveLength(1000);
    expect(HSK_WORDS.filter((w) => w.level === 1)).toHaveLength(300);
    expect(HSK_WORDS.filter((w) => w.level === 2)).toHaveLength(200);
    expect(HSK_WORDS.filter((w) => w.level === 3)).toHaveLength(500);
  });

  it('fournit une traduction française non vide et un pinyin pour 100 % des mots, caractères et phrases', () => {
    for (const w of HSK_WORDS) {
      expect(w.fr.trim().length, `Mot ${w.id} (${w.hanzi}) sans fr`).toBeGreaterThan(0);
      expect(w.pinyin.trim().length, `Mot ${w.id} (${w.hanzi}) sans pinyin`).toBeGreaterThan(0);
      expect(w.sentenceId, `Mot ${w.id} (${w.hanzi}) sans sentenceId`).toBeTruthy();
      expect(sentencesById.has(w.sentenceId!)).toBe(true);
    }

    for (const c of HSK_CHARS) {
      expect(c.fr.trim().length, `Caractère ${c.char} sans fr`).toBeGreaterThan(0);
    }

    for (const s of HSK_SENTENCES) {
      expect(s.fr.trim().length, `Phrase ${s.id} sans fr`).toBeGreaterThan(0);
      expect(s.hanzi.trim().length).toBeGreaterThan(0);
    }

    expect(HSK_UNITS.length).toBeGreaterThan(20);
  });

  it('dispose bien de tous les fichiers MP3 référencés dans public/ et ne contient plus aucune illustration liée', () => {
    expect(existsSync(resolve(PUBLIC_DIR, 'illustrations'))).toBe(false);
    for (const w of HSK_WORDS) {
      const mp3 = resolve(PUBLIC_DIR, w.audio);
      expect(existsSync(mp3), `MP3 manquant: ${w.audio}`).toBe(true);
      expect(statSync(mp3).size).toBeGreaterThan(700);
      expect('illustration' in (w as unknown as Record<string, unknown>)).toBe(false);
    }

    for (const c of HSK_CHARS) {
      const mp3 = resolve(PUBLIC_DIR, c.audio);
      expect(existsSync(mp3), `MP3 caractère manquant: ${c.audio}`).toBe(true);
      expect(statSync(mp3).size).toBeGreaterThan(700);
    }

    for (const s of HSK_SENTENCES) {
      const mp3 = resolve(PUBLIC_DIR, s.audio);
      expect(existsSync(mp3), `MP3 phrase manquant: ${s.audio}`).toBe(true);
      expect(statSync(mp3).size).toBeGreaterThan(700);
    }
  });

  it('fournit des icônes PNG iPhone / PWA valides et un manifeste référencés dans index.html', () => {
    const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
    expect(html).toContain('./apple-touch-icon.png');
    expect(html).toContain('./icon-192.png');
    expect(html).toContain('./manifest.webmanifest');

    for (const file of ['apple-touch-icon.png', 'icon-192.png', 'icon-512.png']) {
      const fullPath = resolve(PUBLIC_DIR, file);
      expect(existsSync(fullPath), `${file} manquant`).toBe(true);
      const buf = readFileSync(fullPath);
      expect(buf.length).toBeGreaterThan(1000);
      // Signature PNG: 89 50 4E 47
      expect(buf[0]).toBe(0x89);
      expect(buf[1]).toBe(0x50);
      expect(buf[2]).toBe(0x4e);
      expect(buf[3]).toBe(0x47);
    }

    const manifestPath = resolve(PUBLIC_DIR, 'manifest.webmanifest');
    expect(existsSync(manifestPath)).toBe(true);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    expect(manifest.short_name).toBe('Carnet HSK');
    expect(manifest.icons.length).toBeGreaterThanOrEqual(3);
  });
});
