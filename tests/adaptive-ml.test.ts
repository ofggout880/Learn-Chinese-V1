import { describe, expect, it } from 'vitest';
import {
  bootstrapAdaptiveModelFromProgress,
  evaluateResponseTiming,
  extractWordAxisFeatures,
  getAdaptiveDiagnostics,
  getAdaptiveRecommendedAxis,
  loadAdaptiveModelState,
  predictRecallProbability,
  recordAndTrainAdaptiveModel,
} from '../src/services/adaptiveLearner';
import { HSK_WORDS, sentencesById, sentencesByWordId, dialoguesByWordId } from '../src/services/hskCatalog';
import { createEmptyProfileState, recordExerciseAnswer } from '../src/services/progressionEngine';
import { generateQuizSession } from '../src/services/quizGenerator';
import { sanitizeProfileState } from '../src/services/syncService';

describe('Télémétrie anti-distraction & Modèle ML local', () => {
  it('filtre les temps aberrants (distraction / changement d’onglet) sans polluer avgResponseMs', () => {
    window.localStorage.clear();
    let state = createEmptyProfileState('matthieu');

    // 1. Réponse normale en 2 800 ms sur QCM hanzi-to-fr
    state = recordExerciseAnswer(state, 1, true, 1000, 'hanzi-to-fr', {
      activeResponseMs: 2800,
      rawElapsedMs: 2800,
      wasInterrupted: false,
      interruptionCount: 0,
      usedHint: false,
      audioReplays: 0,
      hesitationActions: 0,
    }).nextState;

    expect(state.words['1']?.avgResponseMs).toBe(2800);
    expect(state.words['1']?.validTimeCount).toBe(1);
    expect(state.words['1']?.outlierTimeCount).toBeUndefined();

    // 2. Réponse distraite (45 000 ms) -> outlier neutralisé
    const outlierEval = evaluateResponseTiming('hanzi-to-fr', {
      activeResponseMs: 45_000,
      rawElapsedMs: 45_000,
      wasInterrupted: false,
      interruptionCount: 0,
      usedHint: false,
      audioReplays: 0,
      hesitationActions: 0,
    });
    expect(outlierEval.category).toBe('distracted_outlier');
    expect(outlierEval.isTimeValid).toBe(false);

    state = recordExerciseAnswer(state, 1, true, 2000, 'hanzi-to-fr', {
      activeResponseMs: 45_000,
      rawElapsedMs: 45_000,
      wasInterrupted: false,
      interruptionCount: 0,
      usedHint: false,
      audioReplays: 0,
      hesitationActions: 0,
    }).nextState;

    expect(state.words['1']?.avgResponseMs).toBe(2800);
    expect(state.words['1']?.validTimeCount).toBe(1);
    expect(state.words['1']?.outlierTimeCount).toBe(1);
  });

  it('entraîne le modèle ML de Matthieu indépendamment d’Agathe et oriente l’axe recommandé', () => {
    window.localStorage.clear();
    const stateM = createEmptyProfileState('matthieu');
    const stateA = createEmptyProfileState('agathe');
    const word = HSK_WORDS[0];

    for (let i = 0; i < 8; i += 1) {
      recordAndTrainAdaptiveModel(
        'matthieu',
        word,
        false,
        'audio-to-fr',
        {
          activeResponseMs: 4200,
          rawElapsedMs: 4200,
          wasInterrupted: false,
          interruptionCount: 0,
          usedHint: false,
          audioReplays: 1,
          hesitationActions: 0,
        },
        stateM,
        HSK_WORDS,
        1000 + i
      );
    }

    const modelM = loadAdaptiveModelState('matthieu');
    const modelA = loadAdaptiveModelState('agathe');
    expect(modelM.sampleCount).toBe(8);
    expect(modelA.sampleCount).toBe(0);

    const pListenM = predictRecallProbability(
      modelM.weights,
      extractWordAxisFeatures(word, 'listen', stateM, new Set(), 2000)
    );
    const pListenA = predictRecallProbability(
      modelA.weights,
      extractWordAxisFeatures(word, 'listen', stateA, new Set(), 2000)
    );
    expect(pListenM).toBeLessThan(pListenA);
    expect(getAdaptiveRecommendedAxis(word, stateM, HSK_WORDS, 2000)).toBe('listen');
  });

  it('génère une session adaptive personnalisée et préserve les champs télémétriques dans sanitizeProfileState', () => {
    window.localStorage.clear();
    let state = createEmptyProfileState('matthieu');
    state = recordExerciseAnswer(state, 1, true, 1000, 'hanzi-to-fr', {
      activeResponseMs: 3100,
      rawElapsedMs: 3100,
      wasInterrupted: false,
      interruptionCount: 0,
      usedHint: true,
      audioReplays: 0,
      hesitationActions: 0,
    }).nextState;

    const questions = generateQuizSession({
      source: { type: 'adaptive' },
      count: 10,
      allWords: HSK_WORDS,
      sentencesById,
      sentencesByWordId,
      dialoguesByWordId,
      progress: state,
    });
    expect(questions.length).toBeGreaterThan(0);

    const sanitized = sanitizeProfileState(state, 'matthieu', 2000);
    expect(sanitized.words['1']?.avgResponseMs).toBe(3100);
    expect(sanitized.words['1']?.validTimeCount).toBe(1);
    expect(sanitized.words['1']?.hintCount).toBe(1);
    expect(sanitized.words['1']?.confidenceScore).toBeDefined();
    expect(sanitized.words['1']?.easeFactor).toBeDefined();
  });

  it('pré-entraîne le modèle depuis l’historique Supabase et produit des diagnostics complets', () => {
    window.localStorage.clear();
    let state = createEmptyProfileState('matthieu');
    state = recordExerciseAnswer(state, 1, true, 1000, 'hanzi-to-fr').nextState;
    state = recordExerciseAnswer(state, 2, false, 1500, 'audio-to-fr').nextState;
    state = recordExerciseAnswer(state, 2, false, 2000, 'audio-to-fr').nextState;

    const bootstrapped = bootstrapAdaptiveModelFromProgress(state, HSK_WORDS, false, 3000);
    expect(bootstrapped.historicalSampleCount).toBe(3);
    expect(bootstrapped.sampleCount).toBe(3);

    const diag = getAdaptiveDiagnostics(state, HSK_WORDS, 3000);
    expect(diag.dataStats.wordsPracticed).toBe(2);
    expect(diag.dataStats.historicalAnswers).toBe(3);
    expect(diag.trainingStats.weights.length).toBe(14);
    expect(diag.predictions.fragileWords.length).toBe(2);
    expect(diag.predictions.fragileWords[0].word.id).toBe(2);
    expect(diag.predictions.recommendedNext.length).toBeGreaterThan(0);
  });
});
