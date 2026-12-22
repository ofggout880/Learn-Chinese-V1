import { fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { audioPlayer } from '../src/services/audioPlayer';
import {
  HSK_UNITS,
  HSK_WORDS,
  sentencesById,
  sentencesByWordId,
  wordsById,
} from '../src/services/hskCatalog';
import { createEmptyProfileState, recordExerciseAnswer } from '../src/services/progressionEngine';
import {
  generateQuizSession,
  parsePinyinSyllables,
} from '../src/services/quizGenerator';
import { sanitizeProfileState } from '../src/services/syncService';
import { ExercisesView } from '../src/views/ExercisesView';

function launchSingleExerciseInView(
  exerciseButtonRegex: RegExp,
  onAnswerWord: (wordId: number, isCorrect: boolean, kind?: string) => { prevStatus: 0; nextStatus: 1 }
) {
  render(
    createElement(ExercisesView, {
      progress: createEmptyProfileState('matthieu'),
      pendingRequest: null,
      onConsumePendingRequest: vi.fn(),
      onAnswerWord,
      onCompleteSession: vi.fn(),
      onOpenNotes: vi.fn(),
      onSaveNote: vi.fn(),
    })
  );

  fireEvent.click(screen.getByRole('button', { name: /Audio uniquement/i }));
  fireEvent.click(screen.getByRole('button', { name: /Audio vers Pinyin/i }));
  fireEvent.click(screen.getByRole('button', { name: /Audio vers Symbole/i }));
  fireEvent.click(screen.getByRole('button', { name: /Audio vers Français/i }));
  fireEvent.click(screen.getByRole('button', { name: exerciseButtonRegex }));
  fireEvent.click(screen.getByRole('button', { name: /Démarrer le quiz/i }));
}

describe('Lot 2 — Nouveaux formats d’exercices', () => {
  it('parsePinyinSyllables découpe proprement 1, 2, 3 syllabes, tons neutres, erhua et exclut shéi/shuí', () => {
    const byHanzi = (hz: string) => HSK_WORDS.find((w) => w.hanzi === hz)!;

    expect(parsePinyinSyllables(byHanzi('你'))).toEqual([
      { hanziSegment: '你', base: 'ni', correctTone: 3, raw: 'nǐ' },
    ]);
    expect(parsePinyinSyllables(byHanzi('呢'))).toEqual([
      { hanziSegment: '呢', base: 'ne', correctTone: 0, raw: 'ne' },
    ]);
    expect(parsePinyinSyllables(byHanzi('请问'))!.map((s) => s.correctTone)).toEqual([3, 4]);
    expect(parsePinyinSyllables(byHanzi('你们'))!.map((s) => s.correctTone)).toEqual([3, 0]);
    expect(parsePinyinSyllables(byHanzi('女儿'))!.map((s) => s.correctTone)).toEqual([3, 2]);
    expect(parsePinyinSyllables(byHanzi('大学生'))!.map((s) => s.correctTone)).toEqual([4, 2, 1]);

    expect(parsePinyinSyllables(byHanzi('哪儿'))).toEqual([
      { hanziSegment: '哪儿', base: 'nar', correctTone: 3, raw: 'nǎr' },
    ]);
    expect(parsePinyinSyllables(byHanzi('好玩儿'))).toEqual([
      { hanziSegment: '好', base: 'hao', correctTone: 3, raw: 'hǎo' },
      { hanziSegment: '玩儿', base: 'wanr', correctTone: 2, raw: 'wánr' },
    ]);

    expect(parsePinyinSyllables(byHanzi('谁'))).toBeNull();

    let parsedCount = 0;
    for (const w of HSK_WORDS) {
      if (w.pinyin.includes('/')) continue;
      const res = parsePinyinSyllables(w);
      expect(res, `Échec parsePinyinSyllables pour ${w.hanzi} (${w.pinyin})`).not.toBeNull();
      parsedCount += 1;
    }
    expect(parsedCount).toBe(999);
  });

  it('génère pair-match avec 4 paires distinctes même sur un palier de 2 mots et valide sans ou avec erreur', () => {
    const questions = generateQuizSession({
      source: { type: 'unit', unitId: 'hsk2-greetings-1' },
      enabledKinds: ['pair-match'],
      count: 4,
      allWords: HSK_WORDS,
      sentencesById,
      sentencesByWordId,
      progress: createEmptyProfileState('matthieu'),
    });

    expect(questions.length).toBeGreaterThan(0);
    for (const q of questions) {
      expect(q.kind).toBe('pair-match');
      expect(q.matchPairs).toBeDefined();
      const { leftOrder, rightOrder } = q.matchPairs!;
      expect(leftOrder).toHaveLength(4);
      expect(rightOrder).toHaveLength(4);
      expect(new Set(leftOrder.map((i) => i.wordId)).size).toBe(4);
      expect(rightOrder.every((it, idx) => it.wordId === leftOrder[idx].wordId)).toBe(false);
    }

    // UI sans erreur
    const onAnswerClean = vi.fn((_wordId: number, _isCorrect: boolean, _kind?: string) => ({
      prevStatus: 0 as const,
      nextStatus: 1 as const,
    }));
    const view1 = render(
      createElement(ExercisesView, {
        progress: createEmptyProfileState('matthieu'),
        pendingRequest: null,
        onConsumePendingRequest: vi.fn(),
        onAnswerWord: onAnswerClean,
        onCompleteSession: vi.fn(),
        onOpenNotes: vi.fn(),
        onSaveNote: vi.fn(),
      })
    );
    fireEvent.click(screen.getByRole('button', { name: /Audio uniquement/i }));
    fireEvent.click(screen.getByRole('button', { name: /Audio vers Pinyin/i }));
    fireEvent.click(screen.getByRole('button', { name: /Audio vers Symbole/i }));
    fireEvent.click(screen.getByRole('button', { name: /Audio vers Français/i }));
    fireEvent.click(screen.getByRole('button', { name: /Paires à relier/i }));
    fireEvent.click(screen.getByRole('button', { name: /Démarrer le quiz/i }));

    const leftBtns = Array.from(document.querySelectorAll('.pair-match-btn.is-hanzi')) as HTMLButtonElement[];
    const rightBtns = Array.from(document.querySelectorAll('.pair-match-btn.is-fr')) as HTMLButtonElement[];
    expect(leftBtns).toHaveLength(4);
    expect(rightBtns).toHaveLength(4);

    const playSpy = vi.spyOn(audioPlayer, 'play').mockResolvedValue();
    const rightTexts = rightBtns.map((b) => b.textContent || '');
    for (const lb of leftBtns) {
      const hz = lb.textContent || '';
      const matchedWord = HSK_WORDS.find((w) => w.hanzi === hz && rightTexts.includes(w.fr))!;
      const rb = rightBtns.find((b) => b.textContent === matchedWord.fr)!;
      fireEvent.click(lb);
      expect(playSpy).toHaveBeenCalledWith(matchedWord.audio, matchedWord.hanzi);
      fireEvent.click(rb);
    }
    playSpy.mockRestore();
    // Les 4 mots de la paire sont crédités (issue #11)
    expect(onAnswerClean).toHaveBeenCalledTimes(4);
    for (const call of onAnswerClean.mock.calls) {
      expect(call[1]).toBe(true);
      expect(call[2]).toBe('pair-match');
    }
    view1.unmount();

    // UI avec 1 erreur préalable
    const onAnswerWithMistake = vi.fn((_wordId: number, _isCorrect: boolean, _kind?: string) => ({
      prevStatus: 0 as const,
      nextStatus: 1 as const,
    }));
    launchSingleExerciseInView(/Paires à relier/i, onAnswerWithMistake);
    const leftBtns2 = Array.from(document.querySelectorAll('.pair-match-btn.is-hanzi')) as HTMLButtonElement[];
    const rightBtns2 = Array.from(document.querySelectorAll('.pair-match-btn.is-fr')) as HTMLButtonElement[];
    const rightTexts2 = rightBtns2.map((b) => b.textContent || '');

    const firstHz = leftBtns2[0].textContent || '';
    const firstWord = HSK_WORDS.find((w) => w.hanzi === firstHz && rightTexts2.includes(w.fr))!;
    const wrongRightBtn = rightBtns2.find((b) => b.textContent !== firstWord.fr)!;
    fireEvent.click(leftBtns2[0]);
    fireEvent.click(wrongRightBtn);
    expect(onAnswerWithMistake).not.toHaveBeenCalled();

    for (const lb of leftBtns2) {
      const hz = lb.textContent || '';
      const matchedWord = HSK_WORDS.find((w) => w.hanzi === hz && rightTexts2.includes(w.fr))!;
      const rb = rightBtns2.find((b) => b.textContent === matchedWord.fr)!;
      fireEvent.click(lb);
      fireEvent.click(rb);
    }
    expect(onAnswerWithMistake).toHaveBeenCalledTimes(4);
    const mistakenCall = onAnswerWithMistake.mock.calls.find((c) => c[0] === firstWord.id);
    expect(mistakenCall?.[1]).toBe(false);
    expect(mistakenCall?.[2]).toBe('pair-match');
  });

  it('génère un quiz checkpoint toutes les 5 leçons couvrant les mots des paliers ciblés (issue #9)', () => {
    const hsk1Units = HSK_UNITS.filter((u) => u.level === 1).slice(0, 5);
    const unitIds = hsk1Units.map((u) => u.id);
    const allowedUnitIds = new Set(unitIds);
    const questions = generateQuizSession({
      source: {
        type: 'checkpoint',
        level: 1,
        unitIds,
        label: 'Quiz bilan HSK 1 (leçons 1–5)',
      },
      format: 'mix',
      count: 15,
      allWords: HSK_WORDS,
      sentencesById,
      sentencesByWordId,
      progress: createEmptyProfileState('matthieu'),
    });
    expect(questions).toHaveLength(15);
    for (const q of questions) {
      expect(allowedUnitIds.has(q.word.unitId)).toBe(true);
    }
  });

  it('char-build exclut les mots à 1 caractère, gère les mots redoublés et valide dans ExercisesView', () => {
    const questions = generateQuizSession({
      source: { type: 'unit', unitId: 'hsk1-greetings-2' },
      enabledKinds: ['char-build'],
      count: 10,
      allWords: HSK_WORDS,
      sentencesById,
      sentencesByWordId,
      progress: createEmptyProfileState('matthieu'),
    });

    expect(questions.length).toBeGreaterThan(0);
    for (const q of questions) {
      expect(q.kind).toBe('char-build');
      expect(Array.from(q.word.hanzi).length).toBeGreaterThanOrEqual(2);
      expect(q.shuffledTokens!.length).toBeGreaterThanOrEqual(6);
      for (const ch of q.orderedTokens!) {
        expect(q.shuffledTokens).toContain(ch);
      }
    }

    // Mot redoublé : 妈妈 (id 114, unité hsk1-family-1)
    const mama = wordsById.get(114)!;
    expect(mama.hanzi).toBe('妈妈');
    const familyQuestions = generateQuizSession({
      source: { type: 'unit', unitId: 'hsk1-family-1' },
      enabledKinds: ['char-build'],
      count: 10,
      allWords: HSK_WORDS,
      sentencesById,
      sentencesByWordId,
      progress: createEmptyProfileState('matthieu'),
    });
    const mamaQ = familyQuestions.find((q) => q.word.id === 114);
    expect(mamaQ).toBeDefined();
    expect(mamaQ!.shuffledTokens!.filter((ch) => ch === '妈')).toHaveLength(2);

    // UI char-build
    const onAnswer = vi.fn(() => ({ prevStatus: 0 as const, nextStatus: 1 as const }));
    launchSingleExerciseInView(/Assemblage de caractères/i, onAnswer);

    const promptFr = document.querySelector('h2.fr-lead')?.textContent || '';
    const bankButtons = Array.from(document.querySelectorAll('.token-bank .token-chip')) as HTMLButtonElement[];
    const bankChars = bankButtons.map((b) => b.textContent || '');
    const targetWord = HSK_WORDS.find(
      (w) =>
        w.fr === promptFr &&
        Array.from(w.hanzi).length >= 2 &&
        Array.from(w.hanzi).every((ch) => bankChars.includes(ch))
    )!;
    expect(targetWord).toBeDefined();

    for (const ch of Array.from(targetWord.hanzi)) {
      const btn = bankButtons.find((b) => !b.disabled && b.textContent === ch)!;
      fireEvent.click(btn);
    }
    fireEvent.click(screen.getByRole('button', { name: /Valider le mot/i }));
    expect(onAnswer).toHaveBeenCalledWith(targetWord.id, true, 'char-build', expect.any(Object));
  });

  it('tone-pick valide les tons exacts et signale une erreur si un ton est faux', () => {
    const onAnswerOk = vi.fn(() => ({ prevStatus: 0 as const, nextStatus: 1 as const }));
    const viewOk = render(
      createElement(ExercisesView, {
        progress: createEmptyProfileState('matthieu'),
        pendingRequest: null,
        onConsumePendingRequest: vi.fn(),
        onAnswerWord: onAnswerOk,
        onCompleteSession: vi.fn(),
        onOpenNotes: vi.fn(),
        onSaveNote: vi.fn(),
      })
    );
    fireEvent.click(screen.getByRole('button', { name: /Audio uniquement/i }));
    fireEvent.click(screen.getByRole('button', { name: /Audio vers Pinyin/i }));
    fireEvent.click(screen.getByRole('button', { name: /Audio vers Symbole/i }));
    fireEvent.click(screen.getByRole('button', { name: /Audio vers Français/i }));
    fireEvent.click(screen.getByRole('button', { name: /Défi des tons/i }));
    fireEvent.click(screen.getByRole('button', { name: /Démarrer le quiz/i }));

    const hanzi1 = document.querySelector('h2.hanzi-hero')?.textContent || '';
    const word1 = HSK_WORDS.find((w) => w.hanzi === hanzi1)!;
    const sylls1 = parsePinyinSyllables(word1)!;
    const rows1 = Array.from(document.querySelectorAll('.tone-syllable-row'));
    const toneOrder = [1, 2, 3, 4, 0];

    sylls1.forEach((s, idx) => {
      const btns = rows1[idx].querySelectorAll('.tone-choice-btn');
      const btnIdx = toneOrder.indexOf(s.correctTone);
      fireEvent.click(btns[btnIdx]);
    });
    fireEvent.click(screen.getByRole('button', { name: /Valider les tons/i }));
    expect(onAnswerOk).toHaveBeenCalledWith(word1.id, true, 'tone-pick', expect.any(Object));
    viewOk.unmount();

    // Mauvais ton
    const onAnswerKo = vi.fn(() => ({ prevStatus: 0 as const, nextStatus: 1 as const }));
    launchSingleExerciseInView(/Défi des tons/i, onAnswerKo);
    const hanzi2 = document.querySelector('h2.hanzi-hero')?.textContent || '';
    const word2 = HSK_WORDS.find((w) => w.hanzi === hanzi2)!;
    const sylls2 = parsePinyinSyllables(word2)!;
    const rows2 = Array.from(document.querySelectorAll('.tone-syllable-row'));

    sylls2.forEach((s, idx) => {
      const btns = rows2[idx].querySelectorAll('.tone-choice-btn');
      const wrongTone = idx === 0 ? (s.correctTone === 1 ? 2 : 1) : s.correctTone;
      fireEvent.click(btns[toneOrder.indexOf(wrongTone)]);
    });
    fireEvent.click(screen.getByRole('button', { name: /Valider les tons/i }));
    expect(onAnswerKo).toHaveBeenCalledWith(word2.id, false, 'tone-pick', expect.any(Object));
  });

  it('true-false génère une affirmation Vrai/Faux et la valide dans ExercisesView', () => {
    const questions = generateQuizSession({
      source: { type: 'level', level: 1 },
      enabledKinds: ['true-false'],
      count: 10,
      allWords: HSK_WORDS,
      sentencesById,
      sentencesByWordId,
      progress: createEmptyProfileState('matthieu'),
    });
    expect(questions).toHaveLength(10);
    for (const q of questions) {
      expect(q.kind).toBe('true-false');
      expect(q.tfStatement).toBeDefined();
      expect(q.options?.map((o) => o.label)).toEqual(['Vrai', 'Faux']);
    }

    const onAnswer = vi.fn(() => ({ prevStatus: 0 as const, nextStatus: 1 as const }));
    launchSingleExerciseInView(/Vrai ou Faux/i, onAnswer);

    const hanzi = document.querySelector('h2.hanzi-hero')?.textContent || '';
    const word = HSK_WORDS.find((w) => w.hanzi === hanzi)!;
    const label = document.querySelector('.tf-statement-label')?.textContent || '';
    const value = document.querySelector('.tf-statement-value')?.textContent || '';

    const expectedTrue =
      label.includes('Traduction') ? value === word.fr : value === word.pinyin;
    fireEvent.click(screen.getByRole('button', { name: expectedTrue ? /^Vrai$/ : /^Faux$/ }));
    expect(onAnswer).toHaveBeenCalledWith(word.id, true, 'true-false', expect.any(Object));
  });

  it('rattache les 4 nouveaux formats aux bons axes dans progressionEngine et les conserve dans syncService', () => {
    let state = createEmptyProfileState('matthieu');
    state = recordExerciseAnswer(state, 147, true, 100, 'pair-match').nextState;
    state = recordExerciseAnswer(state, 147, true, 200, 'true-false').nextState;
    state = recordExerciseAnswer(state, 147, true, 300, 'char-build').nextState;
    state = recordExerciseAnswer(state, 147, true, 400, 'tone-pick').nextState;

    expect(state.words['147']?.skills?.comp).toEqual({ ok: 2, ko: 0, streak: 2 });
    expect(state.words['147']?.skills?.prod).toEqual({ ok: 2, ko: 0, streak: 2 });
    expect(state.words['147']?.recentKinds).toEqual(['true-false', 'char-build', 'tone-pick']);

    const clean = sanitizeProfileState(state, 'matthieu', 1000);
    expect(clean.words['147']?.recentKinds).toEqual(['true-false', 'char-build', 'tone-pick']);

    const cleanWithPairMatch = sanitizeProfileState(
      {
        profileId: 'matthieu',
        words: {
          '147': {
            status: 1,
            streak: 1,
            correct: 1,
            wrong: 0,
            updatedAt: 500,
            recentKinds: ['pair-match', 'char-build', 'tone-pick'],
          },
        },
      },
      'matthieu',
      1000
    );
    expect(cleanWithPairMatch.words['147']?.recentKinds).toEqual([
      'pair-match',
      'char-build',
      'tone-pick',
    ]);
  });
});
