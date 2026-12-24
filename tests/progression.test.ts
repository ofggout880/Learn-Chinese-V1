import { describe, expect, it } from 'vitest';
import { HSK_WORDS } from '../src/services/hskCatalog';
import {
  computeSkillCoverage,
  createEmptyProfileState,
  getActiveErrorWordIds,
  getDueReviewWordIds,
  getEffectiveConfidenceScore,
  getWordStatus,
  isWordDueForReview,
  markWordDiscovered,
  mergeProfileStates,
  recordExerciseAnswer,
  setWordStatusManual,
} from '../src/services/progressionEngine';

describe('Moteur de progression & isolation Matthieu / Agathe', () => {
  it('fait évoluer les statuts Blanc -> Rouge -> Orange -> Vert puis redescend doucement sur erreur', () => {
    let state = createEmptyProfileState('matthieu');
    expect(getWordStatus(state, 1)).toBe(0);

    // Découverte
    state = markWordDiscovered(state, 1, 100);
    expect(getWordStatus(state, 1)).toBe(1);

    // 1 bonne réponse (reste Rouge, streak 1)
    let res = recordExerciseAnswer(state, 1, true, 200);
    state = res.nextState;
    expect(res.nextStatus).toBe(1);

    // 2e bonne réponse -> Orange (streak 2)
    res = recordExerciseAnswer(state, 1, true, 300);
    state = res.nextState;
    expect(res.nextStatus).toBe(2);

    // 3e puis 4e bonne réponse -> Vert (streak 4)
    state = recordExerciseAnswer(state, 1, true, 400).nextState;
    res = recordExerciseAnswer(state, 1, true, 500);
    state = res.nextState;
    expect(res.nextStatus).toBe(3);

    // 1re erreur sur un mot Vert -> bouclier fissuré : reste Vert, va dans À réviser (Option A), pas Erreurs passées
    res = recordExerciseAnswer(state, 1, false, 600);
    state = res.nextState;
    expect(res.nextStatus).toBe(3);
    expect(res.shieldEvent).toBe('cracked');
    expect(state.words['1']?.greenErrors).toBe(1);
    expect(getActiveErrorWordIds(state)).not.toContain(1);
    expect(getDueReviewWordIds(state, 600)).toContain(1);

    // 2e erreur sur le mot Vert -> bouclier brisé : redescend en Orange et alimente Erreurs passées (zéro doublon avec À réviser)
    res = recordExerciseAnswer(state, 1, false, 650);
    state = res.nextState;
    expect(res.nextStatus).toBe(2);
    expect(res.shieldEvent).toBe('broken');
    expect(state.words['1']?.greenErrors).toBe(0);
    expect(getActiveErrorWordIds(state)).toContain(1);
    expect(getDueReviewWordIds(state, 650)).not.toContain(1);

    // 2 bonnes réponses consécutives résolvent l'erreur passée
    state = recordExerciseAnswer(state, 1, true, 700).nextState;
    state = recordExerciseAnswer(state, 1, true, 800).nextState;
    expect(getActiveErrorWordIds(state)).not.toContain(1);
  });

  it('permet le marquage manuel sur la Map et fusionne les états offline/cloud par timestamp', () => {
    const local = setWordStatusManual(createEmptyProfileState('agathe'), 12, 3, 2000);
    const remote = setWordStatusManual(
      setWordStatusManual(createEmptyProfileState('agathe'), 12, 1, 1000),
      45,
      2,
      3000
    );

    const merged = mergeProfileStates(local, remote);
    // Pour mot 12, local (2000) > remote (1000) -> garde Vert (3)
    expect(getWordStatus(merged, 12)).toBe(3);
    // Pour mot 45, remote (3000) présent -> garde Orange (2)
    expect(getWordStatus(merged, 45)).toBe(2);
  });

  it('exige au moins 2 compétences distinctes pour passer Vert quand kind est fourni et met à jour les stats par axe', () => {
    let state = createEmptyProfileState('matthieu');

    state = recordExerciseAnswer(state, 1, true, 100, 'audio-to-fr').nextState;
    state = recordExerciseAnswer(state, 1, true, 200, 'audio-to-fr').nextState;
    state = recordExerciseAnswer(state, 1, true, 300, 'audio-to-fr').nextState;
    const fourth = recordExerciseAnswer(state, 1, true, 400, 'audio-to-fr');
    state = fourth.nextState;

    expect(fourth.nextStatus).toBe(2);
    expect(state.words['1']?.skills?.listen).toEqual({ ok: 4, ko: 0, streak: 4 });
    expect(state.words['1']?.recentKinds).toEqual(['audio-to-fr', 'audio-to-fr', 'audio-to-fr']);

    const fifth = recordExerciseAnswer(state, 1, true, 500, 'hanzi-to-fr');
    state = fifth.nextState;
    expect(fifth.nextStatus).toBe(3);
    expect(state.words['1']?.recentKinds).toHaveLength(3);

    const fail = recordExerciseAnswer(state, 1, false, 600, 'hanzi-to-fr');
    state = fail.nextState;
    expect(state.words['1']?.skills?.comp).toEqual({ ok: 1, ko: 1, streak: 0 });
  });

  it('calcule correctement la couverture par compétence avec computeSkillCoverage', () => {
    const sampleWords = HSK_WORDS.slice(0, 10);
    let state = createEmptyProfileState('agathe');

    state = recordExerciseAnswer(state, sampleWords[0].id, true, 100, 'hanzi-to-fr').nextState;
    state = recordExerciseAnswer(state, sampleWords[0].id, true, 200, 'hanzi-to-fr').nextState;
    state = recordExerciseAnswer(state, sampleWords[1].id, true, 300, 'hanzi-to-fr').nextState;
    state = recordExerciseAnswer(state, sampleWords[1].id, true, 400, 'hanzi-to-fr').nextState;
    state = recordExerciseAnswer(state, sampleWords[2].id, true, 500, 'hanzi-to-fr').nextState;

    const cov = computeSkillCoverage(sampleWords, state);
    expect(cov.comp).toEqual({
      pct: 25,
      validated: 2,
      started: 3,
      total: 10,
    });
  });

  it('enregistre et met à jour confidenceScore, easeFactor et intervalDays avec AlgoBoost et gère la régression douce', () => {
    let state = createEmptyProfileState('matthieu');

    // 1ère bonne réponse
    let res = recordExerciseAnswer(state, 10, true, 100);
    state = res.nextState;
    const p1 = state.words['10'];
    expect(p1.confidenceScore).toBeGreaterThan(0);
    expect(p1.easeFactor).toBe(2.5);
    expect(p1.intervalDays).toBeGreaterThan(0);
    expect(p1.streak).toBe(1);

    // Réponses supplémentaires jusqu'à streak 4
    state = recordExerciseAnswer(state, 10, true, 200).nextState;
    state = recordExerciseAnswer(state, 10, true, 300).nextState;
    state = recordExerciseAnswer(state, 10, true, 400).nextState;
    const p4 = state.words['10'];
    expect(p4.streak).toBe(4);
    expect(p4.confidenceScore).toBe(100);
    expect(p4.easeFactor).toBe(2.8);

    // Une erreur sur un mot à streak 4 applique le soft decay (streak 4 / 2 = 2) au lieu de 0
    state = recordExerciseAnswer(state, 10, false, 500).nextState;
    const p5 = state.words['10'];
    expect(p5.streak).toBe(2);
    expect(p5.easeFactor).toBe(2.6);
    expect(p5.wrong).toBe(1);
  });

  it('exclut les fiches simplement feuilletées de À réviser, mémorise lastErrorAxis et résout une erreur si marquée Vert manuellement', () => {
    let state = createEmptyProfileState('matthieu');
    // Feuilleter une fiche en flashcard (status 1, 0 tentative) -> pas dans À réviser
    state = markWordDiscovered(state, 20, 100);
    expect(isWordDueForReview(state, 20, 200)).toBe(false);
    expect(getDueReviewWordIds(state, 200)).not.toContain(20);

    // Erreur sur l'axe audio -> lastErrorAxis = 'listen', présent dans Erreurs passées
    state = recordExerciseAnswer(state, 21, false, 300, 'audio-to-fr').nextState;
    expect(state.words['21']?.lastErrorAxis).toBe('listen');
    expect(getActiveErrorWordIds(state)).toContain(21);

    // Marquer manuellement Vert (3) résout l'erreur active
    state = setWordStatusManual(state, 21, 3, 400);
    expect(getActiveErrorWordIds(state)).not.toContain(21);
  });

  it('répare le bouclier Vert sur bonne réponse et fait décroître la confiance effective avec le temps uniquement pour À réviser', () => {
    const t0 = 1_700_000_000_000;
    const DAY = 86400_000;
    let state = setWordStatusManual(createEmptyProfileState('matthieu'), 30, 3, t0);

    // 1re erreur -> bouclier fissuré mais mot reste Vert
    const err1 = recordExerciseAnswer(state, 30, false, t0 + 1000, 'hanzi-to-fr');
    state = err1.nextState;
    expect(err1.shieldEvent).toBe('cracked');
    expect(err1.nextStatus).toBe(3);

    // Bonne réponse -> répare le bouclier
    const ok1 = recordExerciseAnswer(state, 30, true, t0 + 2000, 'hanzi-to-fr');
    state = ok1.nextState;
    expect(state.words['30']?.greenErrors).toBe(0);
    expect(isWordDueForReview(state, 30, t0 + 3000)).toBe(false);

    // Le temps qui passe érode la confiance effective sans déclasser le mot ni l'envoyer dans Erreurs passées
    const confFresh = getEffectiveConfidenceScore(state.words['30'], t0 + 3000);
    const confOld = getEffectiveConfidenceScore(state.words['30'], t0 + 30 * DAY);
    expect(confOld).toBeLessThan(confFresh);
    expect(getWordStatus(state, 30)).toBe(3);
    expect(getActiveErrorWordIds(state)).not.toContain(30);
    expect(isWordDueForReview(state, 30, t0 + 30 * DAY)).toBe(true);
  });
});
