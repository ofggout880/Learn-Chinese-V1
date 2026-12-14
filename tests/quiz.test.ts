import { fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { HSK_UNITS, HSK_WORDS, getWordsForUnit, sentencesById } from '../src/services/hskCatalog';
import { createEmptyProfileState } from '../src/services/progressionEngine';
import { EXERCISE_TYPE_CATALOG, generateQuizSession } from '../src/services/quizGenerator';
import { ExercisesView } from '../src/views/ExercisesView';
import { ParcoursView, getUnitSeriesInfo } from '../src/views/ParcoursView';

describe('Générateur d’exercices HSK', () => {
  it('supprime complètement les questions à base d’images du catalogue et des sessions de quiz', () => {
    expect(EXERCISE_TYPE_CATALOG.some((e) => (e.id as string) === 'images')).toBe(false);
    expect(
      EXERCISE_TYPE_CATALOG.some((e) =>
        e.kinds.some((k) => (k as string) === 'image-to-hanzi' || (k as string) === 'hanzi-to-image')
      )
    ).toBe(false);

    const progress = createEmptyProfileState('matthieu');
    const questions = generateQuizSession({
      source: { type: 'level', level: 1 },
      format: 'mix',
      count: 30,
      allWords: HSK_WORDS,
      sentencesById,
      progress,
    });

    expect(questions.length).toBe(30);
    for (const q of questions) {
      expect((q.kind as string) === 'image-to-hanzi' || (q.kind as string) === 'hanzi-to-image').toBe(false);
      if (q.options) {
        const labels = new Set(q.options.map((o) => o.label));
        expect(labels.size).toBe(q.options.length);
        expect(q.options.filter((o) => o.isCorrect)).toHaveLength(1);
      }
    }
  });

  it('génère un mix complet couvrant audio, vocabulaire et phrases', () => {
    const progress = createEmptyProfileState('agathe');
    const questions = generateQuizSession({
      source: { type: 'level', level: 'all' },
      format: 'mix',
      count: 30,
      allWords: HSK_WORDS,
      sentencesById,
      progress,
    });

    expect(questions).toHaveLength(30);
    const kinds = new Set(questions.map((q) => q.kind));
    expect(kinds.size).toBeGreaterThanOrEqual(4);
  });

  it('génère uniquement Audio vers Pinyin sur les mots d’un palier précis', () => {
    const progress = createEmptyProfileState('matthieu');
    const unit = HSK_UNITS[0];
    const unitWordIds = new Set(getWordsForUnit(unit.id).map((w) => w.id));

    const questions = generateQuizSession({
      source: { type: 'unit', unitId: unit.id },
      enabledKinds: ['audio-to-pinyin'],
      count: unitWordIds.size,
      allWords: HSK_WORDS,
      sentencesById,
      progress,
    });

    expect(questions).toHaveLength(unitWordIds.size);
    for (const q of questions) {
      expect(q.kind).toBe('audio-to-pinyin');
      expect(unitWordIds.has(q.word.id)).toBe(true);
      expect(q.audioPath).toBeTruthy();
      expect(q.options).toHaveLength(4);
      const optionLabels = new Set(q.options!.map((o) => o.label));
      expect(optionLabels.size).toBe(4);
    }
  });

  it('génère uniquement des phrases à trous sur un palier quand sentence-cloze est sélectionné', () => {
    const progress = createEmptyProfileState('matthieu');
    const unit = HSK_UNITS[0];
    const unitWordIds = new Set(getWordsForUnit(unit.id).map((w) => w.id));

    const questions = generateQuizSession({
      source: { type: 'unit', unitId: unit.id },
      enabledKinds: ['sentence-cloze'],
      count: unitWordIds.size,
      allWords: HSK_WORDS,
      sentencesById,
      progress,
    });

    expect(questions.length).toBeGreaterThan(0);
    for (const q of questions) {
      expect(q.kind).toBe('sentence-cloze');
      expect(unitWordIds.has(q.word.id)).toBe(true);
      expect(q.promptMain).toContain('____');
    }
  });

  it('filtre un niveau HSK par sélection multiple de thèmes', () => {
    const progress = createEmptyProfileState('agathe');
    const questions = generateQuizSession({
      source: { type: 'level', level: 1, categoryIds: ['greetings', 'food'] },
      count: 20,
      allWords: HSK_WORDS,
      sentencesById,
      progress,
    });

    expect(questions).toHaveLength(20);
    for (const q of questions) {
      expect(q.word.level).toBe(1);
      expect(['greetings', 'food']).toContain(q.word.categoryId);
    }
  });

  it('lance immédiatement le quiz sur le palier demandé via pendingRequest sans passer par les cases à cocher', () => {
    const unit = HSK_UNITS[0];
    const unitWordIds = new Set(getWordsForUnit(unit.id).map((w) => w.id));
    const onAnswerWord = vi.fn((_wordId: number, _isCorrect: boolean) => ({
      prevStatus: 0 as const,
      nextStatus: 1 as const,
    }));

    const quizRender = render(
      createElement(ExercisesView, {
        progress: createEmptyProfileState('matthieu'),
        pendingRequest: { source: { type: 'unit', unitId: unit.id }, format: 'mix' },
        onConsumePendingRequest: vi.fn(),
        onAnswerWord,
        onCompleteSession: vi.fn(),
        onOpenNotes: vi.fn(),
        onSaveNote: vi.fn(),
      })
    );

    // La session démarre directement sur Question 1 avec le badge du palier, sans l'écran 1. Cible du quiz
    expect(screen.queryByText(/1\. Cible du quiz/i)).toBeNull();
    expect(screen.getByText(new RegExp(`Question 1 sur ${unitWordIds.size}`))).toBeDefined();
    expect(screen.getByText(unit.title)).toBeDefined();

    // Au premier mot répondu, le mot provient bien du palier cliqué
    const firstOption = document.querySelector('.quiz-option-btn') as HTMLButtonElement | null;
    if (firstOption) {
      fireEvent.click(firstOption);
      expect(onAnswerWord).toHaveBeenCalledTimes(1);
      expect(unitWordIds.has(onAnswerWord.mock.calls[0][0])).toBe(true);
    }

    quizRender.unmount();

    // Quand on ouvre Exercices sans pendingRequest, le configurateur personnalisable reste accessible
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
    expect(screen.getByText(/1\. Cible du quiz/i)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /Audio uniquement/i }));
    fireEvent.click(screen.getByRole('button', { name: /Audio vers Symbole/i }));
    fireEvent.click(screen.getByRole('button', { name: /Audio vers Français/i }));
    fireEvent.click(screen.getByRole('button', { name: /Démarrer le quiz/i }));
    expect(screen.getByText(/Écoute la piste MP3 et choisis le bon pinyin/i)).toBeDefined();
  });

  it('propose le quiz complet de la série (P1 à Pn) sur le dernier palier et mélange tous les paliers', () => {
    const g1 = HSK_UNITS.find((u) => u.id === 'hsk1-greetings-1')!;
    const g2 = HSK_UNITS.find((u) => u.id === 'hsk1-greetings-2')!;
    const g3 = HSK_UNITS.find((u) => u.id === 'hsk1-greetings-3')!;
    const singleFood = HSK_UNITS.find((u) => u.id === 'hsk1-food-1')!;

    expect(getUnitSeriesInfo(g1).isLastOfMultiSeries).toBe(false);
    expect(getUnitSeriesInfo(g2).isLastOfMultiSeries).toBe(false);
    expect(getUnitSeriesInfo(g3)).toMatchObject({
      palierIndex: 3,
      totalPaliers: 3,
      isLastOfMultiSeries: true,
    });
    expect(getUnitSeriesInfo(singleFood).isLastOfMultiSeries).toBe(false);

    // Génération d'un quiz sur toute la série Salutations (HSK 1) -> doit contenir des mots de P1, P2 et P3
    const seriesQuestions = generateQuizSession({
      source: { type: 'series', level: 1, categoryId: 'greetings' },
      count: 30,
      allWords: HSK_WORDS,
      sentencesById,
      progress: createEmptyProfileState('matthieu'),
    });
    expect(seriesQuestions).toHaveLength(30);
    const coveredUnits = new Set(seriesQuestions.map((q) => q.word.unitId));
    expect(coveredUnits.has('hsk1-greetings-1')).toBe(true);
    expect(coveredUnits.has('hsk1-greetings-2')).toBe(true);
    expect(coveredUnits.has('hsk1-greetings-3')).toBe(true);

    // Dans ParcoursView : Palier 1 n'a pas de bouton série, Palier 3 a "Quiz P1 à P3"
    const onLaunchQuiz = vi.fn();
    render(
      createElement(ParcoursView, {
        progress: createEmptyProfileState('matthieu'),
        onDiscoverWord: vi.fn(),
        onSetWordStatus: vi.fn(),
        onLaunchQuiz,
        onOpenDetail: vi.fn(),
        onOpenNotes: vi.fn(),
        onSaveNote: vi.fn(),
      })
    );

    const tiles = document.querySelectorAll('.units-tiles-mobile .unit-tile-btn');
    fireEvent.click(tiles[0]); // Salutations P1
    expect(screen.queryByRole('button', { name: /Quiz P1 à P3/i })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Retour/i }));
    const tilesAgain = document.querySelectorAll('.units-tiles-mobile .unit-tile-btn');
    fireEvent.click(tilesAgain[2]); // Salutations P3

    const seriesButtons = screen.getAllByRole('button', { name: /Quiz P1 à P3/i });
    expect(seriesButtons.length).toBeGreaterThanOrEqual(1);
    fireEvent.click(seriesButtons[0]);
    expect(onLaunchQuiz).toHaveBeenCalledWith(
      { type: 'series', level: 1, categoryId: 'greetings' },
      'mix'
    );
  });
});
