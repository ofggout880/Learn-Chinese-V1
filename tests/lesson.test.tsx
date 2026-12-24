import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { HSK_UNITS, HSK_WORDS } from '../src/services/hskCatalog';
import { LessonView } from '../src/views/LessonView';
import {
  CHECKPOINT_EVERY_LESSONS,
  CHECKPOINT_QUESTION_COUNT,
  LESSON_EXERCISE_COUNT,
  RED_BACKLOG_VALVE_THRESHOLD,
  buildRetryVariantStep,
  generateHsk1Lesson,
  generateLessonCheckpointQuiz,
  loadLessonCheckpointState,
  markCheckpointQuizCompleted,
  recordCompletedLessonInCheckpoint,
  selectLessonWords,
} from '../src/services/lessonGenerator';
import {
  createEmptyProfileState,
  getWordStatus,
  recordExerciseAnswer,
  setWordStatusManual,
} from '../src/services/progressionEngine';

const HSK1_WORDS = HSK_WORDS.filter((w) => w.level === 1);

describe('Mode Leçon HSK 1 & Refonte Dashboard', () => {
  afterEach(() => {
    window.location.hash = '#/dashboard';
  });

  it('sélectionne en priorité les mots À voir (status 0) puis bascule en cascade sur 1 -> 2 -> 3', () => {
    // 1. Profil vierge : 4 mots À voir
    const empty = createEmptyProfileState('matthieu');
    const s0 = selectLessonWords({ progress: empty, profileId: 'matthieu' });
    expect(s0.targetWords).toHaveLength(4);
    expect(s0.targetWords.every((w) => getWordStatus(empty, w.id) === 0)).toBe(true);
    expect(s0.redValveActive).toBe(false);

    // 2. Quelques mots déjà vus (< 12 rouges) : 3 À voir + 2 rappels
    let partial = createEmptyProfileState('matthieu');
    for (let i = 0; i < 4; i++) {
      partial = setWordStatusManual(partial, HSK1_WORDS[i].id, 2);
    }
    const s1 = selectLessonWords({ progress: partial, profileId: 'matthieu' });
    expect(s1.targetWords).toHaveLength(3);
    expect(s1.reviewWords).toHaveLength(2);
    expect(s1.targetWords.every((w) => getWordStatus(partial, w.id) === 0)).toBe(true);

    // 3. Soupape mots Rouges (> 12 mots status 1) : bascule à 2 À voir + 3 Rouges
    let manyRed = createEmptyProfileState('matthieu');
    for (let i = 0; i < RED_BACKLOG_VALVE_THRESHOLD + 2; i++) {
      manyRed = setWordStatusManual(manyRed, HSK1_WORDS[i].id, 1);
    }
    const sValve = selectLessonWords({ progress: manyRed, profileId: 'matthieu' });
    expect(sValve.redValveActive).toBe(true);
    expect(sValve.targetWords).toHaveLength(2);
    expect(sValve.reviewWords).toHaveLength(3);
    expect(sValve.reviewWords.every((w) => getWordStatus(manyRed, w.id) === 1)).toBe(true);

    // 4. Plus aucun mot À voir : bascule sur Découverts (1), puis En cours (2), puis Connus (3)
    let allSeen = createEmptyProfileState('matthieu');
    for (const w of HSK1_WORDS) {
      allSeen = setWordStatusManual(allSeen, w.id, 3);
    }
    allSeen = setWordStatusManual(allSeen, HSK1_WORDS[0].id, 1);
    allSeen = setWordStatusManual(allSeen, HSK1_WORDS[1].id, 2);
    const sCascade = selectLessonWords({ progress: allSeen, profileId: 'matthieu' });
    expect(sCascade.allLessonWords.length).toBe(5);
    expect(sCascade.allLessonWords.some((w) => w.id === HSK1_WORDS[0].id)).toBe(true);
    expect(sCascade.allLessonWords.some((w) => w.id === HSK1_WORDS[1].id)).toBe(true);
  });

  it('génère exactement 15 exercices HSK 1 avec sevrage progressif du Pinyin en 3 phases', () => {
    const empty = createEmptyProfileState('matthieu');
    const lesson = generateHsk1Lesson({ progress: empty, profileId: 'matthieu' });

    const teachSteps = lesson.steps.filter((s) => s.type === 'teach');
    const exSteps = lesson.steps.filter((s) => s.type === 'exercise');

    expect(teachSteps.length).toBeGreaterThanOrEqual(2);
    expect(exSteps).toHaveLength(LESSON_EXERCISE_COUNT);

    for (const step of exSteps) {
      expect(step.question.word.level).toBe(1);
      if (step.exerciseIndex <= 5) {
        expect(step.phase).toBe(1);
        expect(step.pinyinPolicy).toBe('visible');
      } else if (step.exerciseIndex <= 10) {
        expect(step.phase).toBe(2);
        expect(step.pinyinPolicy).toBe('hint');
      } else {
        expect(step.phase).toBe(3);
        expect(step.pinyinPolicy).toBe('hidden');
        expect(step.question.hintPinyin).toBeUndefined();
      }
    }
  });

  it('plafonne un mot neuf (status 0) à En cours (2, J+1) avec capAtLearning: true', () => {
    let state = createEmptyProfileState('matthieu');
    const wordId = HSK1_WORDS[0].id;
    const kinds = ['hanzi-to-fr', 'audio-to-hanzi', 'fr-to-hanzi', 'sentence-cloze', 'usage-context'];

    for (const k of kinds) {
      const res = recordExerciseAnswer(state, wordId, true, Date.now(), k, {
        capAtLearning: true,
      });
      state = res.nextState;
    }

    expect(state.words[String(wordId)].status).toBe(2);
    expect(state.words[String(wordId)].intervalDays).toBeLessThanOrEqual(1);

    // Sans capAtLearning, un mot déjà En cours (2) passe bien Vert (3)
    const promoted = recordExerciseAnswer(state, wordId, true, Date.now(), 'hanzi-to-fr');
    expect(promoted.nextStatus).toBe(3);
  });

  it('lance immédiatement une leçon HSK 1 depuis le bouton Faire une leçon du Dashboard', () => {
    window.location.hash = '#/dashboard';
    const { unmount } = render(<App />);

    expect(screen.queryByText(/Tableau de bord de/i)).toBeNull();
    const startBtn = screen.getByRole('button', { name: /Faire une leçon/i });
    fireEvent.click(startBtn);

    expect(window.location.hash).toBe('#/lecon');
    expect(screen.getByText(/Fiche Découverte/i)).toBeDefined();
    expect(screen.getByText(/Où et comment l’utiliser/i)).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: /Continuer/i }));
    // Après la/les fiches découverte initiales, on arrive sur l'Exercice 1 / 15
    if (screen.queryByText(/Fiche Découverte/i)) {
      fireEvent.click(screen.getByRole('button', { name: /Continuer/i }));
    }
    expect(screen.getByText(/Exercice 1 \/ 15/i)).toBeDefined();

    unmount();
  });

  it('affiche 5 barres de progression croissantes sur chaque carte de thème HSK 1 (ex. 5/15 => 2 barres vertes)', () => {
    const firstUnit = HSK_UNITS.find((u) => u.level === 1)!;
    let progress = createEmptyProfileState('matthieu');
    const unitWordIds = firstUnit.wordIds;
    // Marque exactement 1/3 des mots (ex. 5 sur 15) comme connus -> 2 barres remplies sur 5
    const oneThirdCount = Math.ceil(unitWordIds.length / 3);
    for (let i = 0; i < oneThirdCount; i++) {
      progress = setWordStatusManual(progress, unitWordIds[i], 3);
    }

    const { container, unmount } = render(
      <LessonView
        profileId="matthieu"
        progress={progress}
        onDiscoverWord={() => {}}
        onSetWordStatus={() => {}}
        onAnswerWord={() => ({ prevStatus: 0, nextStatus: 2 })}
        onCompleteSession={() => {}}
        onNavigateDashboard={() => {}}
        onOpenDetail={() => {}}
      />
    );

    const cards = Array.from(container.querySelectorAll('.lesson-unit-card'));
    expect(cards.length).toBeGreaterThan(0);

    const firstBars = cards[0].querySelectorAll('.lesson-signal-bar');
    const firstFilled = cards[0].querySelectorAll('.lesson-signal-bar.is-filled');
    expect(firstBars).toHaveLength(5);
    expect(firstFilled).toHaveLength(2);

    const secondFilled = cards[1].querySelectorAll('.lesson-signal-bar.is-filled');
    expect(secondFilled).toHaveLength(0);

    unmount();
  });

  it('fait varier les angles de rattrapage (L-B) entre caractère caché, pont et sans pinyin', () => {
    const word = HSK1_WORDS[0];
    const pool = HSK1_WORDS.slice(0, 6);

    const v1 = buildRetryVariantStep({
      word,
      pool,
      previousKinds: ['hanzi-to-fr'],
      previousPolicies: ['hidden'],
      uidSuffix: '1',
    });
    expect(v1.step.question.kind).not.toBe('hanzi-to-fr');
    expect(v1.step.pinyinPolicy).toBe('visible');
    expect(v1.angleLabel).toMatch(/Caractère caché/i);

    const v2 = buildRetryVariantStep({
      word,
      pool,
      previousKinds: ['hanzi-to-fr', v1.step.question.kind],
      previousPolicies: ['hidden', v1.step.pinyinPolicy],
      forceHiddenPinyin: true,
      uidSuffix: '2',
    });
    expect(v2.step.pinyinPolicy).toBe('hidden');
    expect(v2.step.question.kind).not.toBe(v1.step.question.kind);
    expect(v2.angleLabel).toMatch(/Sans pinyin/i);
  });

  it('déclenche un Grand Quiz Bilan de 30 questions toutes les 5 leçons dans l’onglet Leçon', () => {
    window.localStorage.clear();
    for (let i = 0; i < CHECKPOINT_EVERY_LESSONS; i += 1) {
      const slice = HSK1_WORDS.slice(i * 4, i * 4 + 4).map((w) => w.id);
      recordCompletedLessonInCheckpoint('matthieu', slice, HSK_UNITS[i].id);
    }

    const stateAfter5 = loadLessonCheckpointState('matthieu');
    expect(stateAfter5.completedLessons).toBe(5);
    expect(stateAfter5.lessonsSinceCheckpoint).toBe(5);
    expect(stateAfter5.recentWordIds).toHaveLength(20);

    const progress = createEmptyProfileState('matthieu');
    const cpQuiz = generateLessonCheckpointQuiz({
      progress,
      profileId: 'matthieu',
      wordIds: stateAfter5.recentWordIds,
    });
    expect(cpQuiz.isCheckpoint).toBe(true);
    expect(cpQuiz.steps).toHaveLength(CHECKPOINT_QUESTION_COUNT);
    expect(cpQuiz.steps.every((s) => s.type === 'exercise')).toBe(true);

    // Vérifie que l'écran Leçon propose bien le Grand Quiz Bilan de 30 questions
    const { unmount } = render(
      <LessonView
        profileId="matthieu"
        progress={progress}
        onDiscoverWord={() => {}}
        onSetWordStatus={() => {}}
        onAnswerWord={() => ({ prevStatus: 0, nextStatus: 2 })}
        onCompleteSession={() => {}}
        onNavigateDashboard={() => {}}
        onOpenDetail={() => {}}
      />
    );
    expect(screen.getByText(/Grand Quiz Bilan \(30 questions\)/i)).toBeDefined();
    expect(screen.getByText(/Grand quiz : 5 \/ 5 leçons/i)).toBeDefined();
    unmount();

    const reset = markCheckpointQuizCompleted('matthieu', 12345);
    expect(reset.lessonsSinceCheckpoint).toBe(0);
    expect(reset.recentWordIds).toHaveLength(0);
    expect(reset.checkpointsCompleted).toBe(1);
  });
});
