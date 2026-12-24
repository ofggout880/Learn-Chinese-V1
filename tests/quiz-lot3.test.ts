import { fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  CATEGORIES,
  HSK_DIALOGUES,
  HSK_WORDS,
  dialoguesByWordId,
  sentencesById,
  sentencesByWordId,
  wordsById,
} from '../src/services/hskCatalog';
import {
  computeNextReviewIntervalMs,
  createEmptyProfileState,
  getDueReviewWordIds,
  isWordDueForReview,
  recordExerciseAnswer,
} from '../src/services/progressionEngine';
import {
  generateQuizSession,
  selectPreviousUnitWords,
} from '../src/services/quizGenerator';
import { sanitizeProfileState } from '../src/services/syncService';
import { DashboardView } from '../src/views/DashboardView';
import { ExercisesView } from '../src/views/ExercisesView';
import { ParcoursView } from '../src/views/ParcoursView';

describe('Lot 3 — Révision espacée (SRS), Interleaving & Mini-dialogues', () => {
  it('valide l’intégrité complète de HSK_DIALOGUES (42+ dialogues, mots valides, 8+ thèmes)', () => {
    expect(HSK_DIALOGUES.length).toBeGreaterThanOrEqual(42);
    const ids = new Set<string>();
    const validCategories = new Set(CATEGORIES.map((c) => c.id));
    const coveredCategories = new Set<string>();

    for (const d of HSK_DIALOGUES) {
      expect(ids.has(d.id), `ID dupliqué : ${d.id}`).toBe(false);
      ids.add(d.id);
      expect(validCategories.has(d.categoryId), `Catégorie invalide : ${d.categoryId}`).toBe(true);
      coveredCategories.add(d.categoryId);

      expect(d.distractors).toHaveLength(3);
      const targetHanzi = d.missingTurn === 'A' ? d.speakerA.hanzi : d.speakerB.hanzi;
      const allReplies = [targetHanzi, ...d.distractors.map((x) => x.hanzi)];
      expect(new Set(allReplies).size).toBe(4);

      for (const dist of d.distractors) {
        expect(dist.hanzi.trim().length).toBeGreaterThan(0);
        expect(dist.pinyin.trim().length).toBeGreaterThan(0);
        expect(dist.fr.trim().length).toBeGreaterThan(0);
      }

      const fullDialogueHanzi = `${d.speakerA.hanzi}${d.speakerB.hanzi}`;
      expect(d.wordIds.length).toBeGreaterThan(0);
      for (const wid of d.wordIds) {
        const w = wordsById.get(wid);
        expect(w, `wordId inconnu ${wid} dans ${d.id}`).toBeDefined();
        expect(
          fullDialogueHanzi.includes(w!.hanzi),
          `${w!.hanzi} (${wid}) absent du dialogue ${d.id}`
        ).toBe(true);
      }
    }

    expect(coveredCategories.size).toBeGreaterThanOrEqual(8);
  });

  it('planifie nextReviewAt (SRS), filtre les mots dus et préserve l’échéance dans sanitizeProfileState', () => {
    expect(computeNextReviewIntervalMs(0)).toBe(0);
    expect(computeNextReviewIntervalMs(1)).toBe(4 * 3600_000);
    expect(computeNextReviewIntervalMs(2)).toBe(16 * 3600_000);
    expect(computeNextReviewIntervalMs(3)).toBe(2 * 86400_000);
    expect(computeNextReviewIntervalMs(4)).toBe(5 * 86400_000);

    const t0 = 1_700_000_000_000;
    let state = createEmptyProfileState('matthieu');
    // 2 bonnes réponses -> passe Orange (2), éligible à « À réviser » une fois son échéance SRS dépassée
    state = recordExerciseAnswer(state, 147, true, t0, 'hanzi-to-fr').nextState;
    expect(state.words['147']?.nextReviewAt).toBe(t0 + 4 * 3600_000);
    // Mot encore Rouge (1) : non inclus dans « À réviser »
    expect(isWordDueForReview(state, 147, t0 + 5 * 3600_000)).toBe(false);

    state = recordExerciseAnswer(state, 147, true, t0 + 1000, 'hanzi-to-fr').nextState;
    expect(state.words['147']?.status).toBe(2);
    expect(isWordDueForReview(state, 147, t0 + 2000)).toBe(false);
    expect(isWordDueForReview(state, 147, t0 + 20 * 3600_000)).toBe(true);

    // Erreur sur un mot neuf (Rouge) -> va dans « Erreurs passées », pas en doublon dans « À réviser »
    state = recordExerciseAnswer(state, 148, false, t0, 'audio-to-fr').nextState;
    expect(state.words['148']?.nextReviewAt).toBe(t0);
    expect(isWordDueForReview(state, 148, t0)).toBe(false);
    expect(getDueReviewWordIds(state, t0 + 2000)).toEqual([]);
    expect(getDueReviewWordIds(state, t0 + 20 * 3600_000)).toEqual([147]);

    // sanitizeProfileState préserve +15 jours et plafonne > 90 jours
    const fifteenDays = t0 + 15 * 86400_000;
    const twoYears = t0 + 730 * 86400_000;
    const clean = sanitizeProfileState(
      {
        profileId: 'matthieu',
        words: {
          '147': { status: 2, streak: 4, correct: 4, wrong: 0, updatedAt: t0, nextReviewAt: fifteenDays },
          '148': { status: 3, streak: 6, correct: 6, wrong: 0, updatedAt: t0, nextReviewAt: twoYears },
        },
      },
      'matthieu',
      t0
    );
    expect(clean.words['147']?.nextReviewAt).toBe(fifteenDays);
    expect(clean.words['148']?.nextReviewAt).toBe(t0 + 90 * 86400_000);

    // Source 'due' sélectionne uniquement les mots dus (Orange/Vert sans erreur active)
    const dueQuestions = generateQuizSession({
      source: { type: 'due' },
      count: 10,
      allWords: HSK_WORDS,
      sentencesById,
      sentencesByWordId,
      dialoguesByWordId,
      progress: state,
      now: t0 + 20 * 3600_000,
    });
    expect(new Set(dueQuestions.map((q) => q.word.id))).toEqual(new Set([147]));

    // Tri SRS : les mots en repos SRS passent après les mots dus/nouveaux sur un palier
    let g2State = createEmptyProfileState('agathe');
    const g2Ids = HSK_WORDS.filter((w) => w.unitId === 'hsk1-greetings-2').map((w) => w.id);
    for (const wid of g2Ids.slice(0, 6)) {
      g2State = recordExerciseAnswer(g2State, wid, true, t0, 'hanzi-to-fr').nextState;
    }
    const ordered = generateQuizSession({
      source: { type: 'unit', unitId: 'hsk1-greetings-2' },
      enabledKinds: ['hanzi-to-fr'],
      count: 6,
      allWords: HSK_WORDS,
      sentencesById,
      sentencesByWordId,
      dialoguesByWordId,
      progress: g2State,
      now: t0 + 1000,
    });
    const restingSet = new Set(g2Ids.slice(0, 6));
    expect(ordered.every((q) => !restingSet.has(q.word.id))).toBe(true);
  });

  it('entrelace ~30 % de rappel des paliers précédents avec interleave: true et comble les mini-paliers', () => {
    const prev = selectPreviousUnitWords('hsk1-greetings-2', HSK_WORDS);
    expect(prev.sameTheme.length).toBe(12);
    expect(prev.sameTheme.every((w) => w.unitId === 'hsk1-greetings-1')).toBe(true);

    // Palier 2 avec rappel
    const interleaved = generateQuizSession({
      source: { type: 'unit', unitId: 'hsk1-greetings-2', interleave: true },
      count: 16,
      allWords: HSK_WORDS,
      sentencesById,
      sentencesByWordId,
      dialoguesByWordId,
      progress: createEmptyProfileState('matthieu'),
    });
    expect(interleaved).toHaveLength(16);
    const p2Count = interleaved.filter((q) => q.word.unitId === 'hsk1-greetings-2').length;
    const p1Count = interleaved.filter((q) => q.word.unitId === 'hsk1-greetings-1').length;
    expect(p2Count).toBe(11);
    expect(p1Count).toBe(5);

    // Mini-palier hsk2-greetings-1 (2 mots) -> 10 mots distincts grâce au rappel
    const miniInterleaved = generateQuizSession({
      source: { type: 'unit', unitId: 'hsk2-greetings-1', interleave: true },
      count: 10,
      allWords: HSK_WORDS,
      sentencesById,
      sentencesByWordId,
      dialoguesByWordId,
      progress: createEmptyProfileState('matthieu'),
    });
    expect(miniInterleaved).toHaveLength(10);
    expect(new Set(miniInterleaved.map((q) => q.word.id)).size).toBe(10);
    expect(miniInterleaved.some((q) => q.word.unitId === 'hsk2-greetings-1')).toBe(true);
    expect(miniInterleaved.some((q) => q.word.categoryId === 'greetings' && q.word.level === 1)).toBe(
      true
    );

    // Sans interleave -> 100 % du palier ciblé
    const strictP2 = generateQuizSession({
      source: { type: 'unit', unitId: 'hsk1-greetings-2' },
      count: 12,
      allWords: HSK_WORDS,
      sentencesById,
      sentencesByWordId,
      dialoguesByWordId,
      progress: createEmptyProfileState('matthieu'),
    });
    expect(strictP2.every((q) => q.word.unitId === 'hsk1-greetings-2')).toBe(true);
  });

  it('génère des mini-dialogues uniques en session et les valide dans ExercisesView (axe ctx)', () => {
    const questions = generateQuizSession({
      source: { type: 'level', level: 1 },
      enabledKinds: ['dialogue'],
      count: 10,
      allWords: HSK_WORDS,
      sentencesById,
      sentencesByWordId,
      dialoguesByWordId,
      progress: createEmptyProfileState('matthieu'),
    });

    expect(questions).toHaveLength(10);
    const dlgIds = new Set<string>();
    for (const q of questions) {
      expect(q.kind).toBe('dialogue');
      expect(q.dialogue).toBeDefined();
      expect(dlgIds.has(q.dialogue!.id)).toBe(false);
      dlgIds.add(q.dialogue!.id);
      expect(q.options).toHaveLength(4);
      expect(q.options!.filter((o) => o.isCorrect)).toHaveLength(1);
    }

    const g2Dialogues = generateQuizSession({
      source: { type: 'unit', unitId: 'hsk1-greetings-2' },
      enabledKinds: ['dialogue'],
      count: 6,
      allWords: HSK_WORDS,
      sentencesById,
      sentencesByWordId,
      dialoguesByWordId,
      progress: createEmptyProfileState('matthieu'),
    });
    expect(g2Dialogues.length).toBeGreaterThanOrEqual(4);
    expect(g2Dialogues.every((q) => q.kind === 'dialogue')).toBe(true);

    // UI ExercisesView + Mini-dialogues
    const onAnswer = vi.fn((_wordId: number, _isCorrect: boolean, _kind?: string) => ({
      prevStatus: 0 as const,
      nextStatus: 1 as const,
    }));
    const view = render(
      createElement(ExercisesView, {
        progress: createEmptyProfileState('matthieu'),
        pendingRequest: null,
        onConsumePendingRequest: vi.fn(),
        onAnswerWord: onAnswer,
        onCompleteSession: vi.fn(),
        onOpenNotes: vi.fn(),
        onSaveNote: vi.fn(),
      })
    );

    fireEvent.click(screen.getByRole('button', { name: /Audio uniquement/i }));
    fireEvent.click(screen.getByRole('button', { name: /Audio vers Pinyin/i }));
    fireEvent.click(screen.getByRole('button', { name: /Audio vers Symbole/i }));
    fireEvent.click(screen.getByRole('button', { name: /Audio vers Français/i }));
    fireEvent.click(screen.getByRole('button', { name: /Mini-dialogues/i }));
    fireEvent.click(screen.getByRole('button', { name: /Démarrer le quiz/i }));

    const ctxBadge = document.querySelector('.dialogue-context-badge')?.textContent || '';
    expect(ctxBadge).toContain('Situation :');
    const matchedDialogue = HSK_DIALOGUES.find((d) => ctxBadge.includes(d.contextFr))!;
    expect(matchedDialogue).toBeDefined();

    const expectedReply =
      matchedDialogue.missingTurn === 'A'
        ? matchedDialogue.speakerA.hanzi
        : matchedDialogue.speakerB.hanzi;
    const optionButtons = Array.from(document.querySelectorAll('.quiz-option-btn')) as HTMLButtonElement[];
    const correctBtn = optionButtons.find((btn) => btn.textContent?.includes(expectedReply))!;
    expect(correctBtn).toBeDefined();
    fireEvent.click(correctBtn);

    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onAnswer.mock.calls[0][1]).toBe(true);
    expect(onAnswer.mock.calls[0][2]).toBe('dialogue');
    view.unmount();

    // Vérifier rattachement à l'axe ctx
    const afterDlg = recordExerciseAnswer(
      createEmptyProfileState('matthieu'),
      147,
      true,
      1000,
      'dialogue'
    ).nextState;
    expect(afterDlg.words['147']?.skills?.ctx).toEqual({ ok: 1, ko: 0, streak: 1 });
  });

  it('expose les boutons À réviser (Dashboard) et Quiz + rappel (Parcours)', () => {
    const t0 = 1_700_000_000_000;
    // Mot connu (Orange) dont l'échéance SRS est dépassée -> présent dans À réviser (1)
    let stateWithDue = recordExerciseAnswer(
      createEmptyProfileState('matthieu'),
      147,
      true,
      t0,
      'hanzi-to-fr'
    ).nextState;
    stateWithDue = recordExerciseAnswer(
      stateWithDue,
      147,
      true,
      t0 + 1000,
      'dialogue'
    ).nextState;

    const onLaunchDash = vi.fn();
    const dashView = render(
      createElement(DashboardView, {
        profileId: 'matthieu',
        progress: stateWithDue,
        onNavigateTab: vi.fn(),
        onLaunchQuiz: onLaunchDash,
        onOpenDetail: vi.fn(),
      })
    );
    fireEvent.click(screen.getByRole('button', { name: /À réviser \(1\)/i }));
    expect(onLaunchDash).toHaveBeenCalledWith({ type: 'due' }, 'mix');
    dashView.unmount();

    const onLaunchParcours = vi.fn();
    render(
      createElement(ParcoursView, {
        progress: stateWithDue,
        onDiscoverWord: vi.fn(),
        onSetWordStatus: vi.fn(),
        onLaunchQuiz: onLaunchParcours,
        onOpenDetail: vi.fn(),
        onOpenNotes: vi.fn(),
        onSaveNote: vi.fn(),
      })
    );
    const rappelButtons = screen.getAllByRole('button', { name: /Quiz \+ rappel/i });
    expect(rappelButtons.length).toBeGreaterThan(0);
    fireEvent.click(rappelButtons[0]);
    expect(onLaunchParcours).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'unit', interleave: true }),
      'mix'
    );
  });

  it('filtre les dialogues hors-niveau en mode mixte HSK 1 et affiche orange + pinyin + lexique si un caractère hors HSK 1 apparaît', () => {
    // En mode mixte sur le tout premier palier HSK 1, aucun dialogue hors HSK 1 ne doit sortir
    const mixHsk1 = generateQuizSession({
      source: { type: 'unit', unitId: 'hsk1-greetings-1' },
      format: 'mix',
      count: 20,
      allWords: HSK_WORDS,
      sentencesById,
      sentencesByWordId,
      dialoguesByWordId,
      progress: createEmptyProfileState('matthieu'),
    });
    expect(mixHsk1.some((q) => q.kind === 'dialogue')).toBe(false);

    // En mode dialogue explicite sur HSK 1 avec caractères hors HSK 1, l'UI affiche orange + pinyin + lexique
    const view = render(
      createElement(ExercisesView, {
        progress: createEmptyProfileState('matthieu'),
        pendingRequest: null,
        onConsumePendingRequest: vi.fn(),
        onAnswerWord: vi.fn(() => ({ prevStatus: 0 as const, nextStatus: 1 as const })),
        onCompleteSession: vi.fn(),
        onOpenNotes: vi.fn(),
        onSaveNote: vi.fn(),
      })
    );
    fireEvent.click(screen.getByRole('button', { name: /Audio uniquement/i }));
    fireEvent.click(screen.getByRole('button', { name: /Audio vers Pinyin/i }));
    fireEvent.click(screen.getByRole('button', { name: /Audio vers Symbole/i }));
    fireEvent.click(screen.getByRole('button', { name: /Audio vers Français/i }));
    fireEvent.click(screen.getByRole('button', { name: /Mini-dialogues/i }));
    fireEvent.click(screen.getByRole('button', { name: /Démarrer le quiz/i }));

    // Vérifie la présence d'au moins un caractère orange, du lexique d'aide et du pinyin affiché d'office
    expect(screen.getByLabelText('Lexique des caractères hors niveau')).toBeDefined();
    expect(document.querySelectorAll('.char-unknown-orange').length).toBeGreaterThan(0);
    expect(document.querySelectorAll('.dialogue-pinyin').length).toBeGreaterThan(0);
    expect(document.querySelectorAll('.dialogue-option-pinyin').length).toBeGreaterThan(0);
    view.unmount();
  });

  it('Issue #2 (Créateur de phrase) : filtre les mots non appris en mode normal, surligne en vert les tuiles utilisées et permet de passer sans impact sur la streak', () => {
    // 1) Sur le palier 1 HSK 1 avec tous les formats activés, aucune question sentence-order ne doit contenir de caractère hors palier
    const u1Words = HSK_WORDS.filter((w) => w.unitId === 'hsk1-greetings-1');
    const u1Chars = new Set<string>();
    for (const w of u1Words) {
      for (const ch of w.hanzi) {
        if (/[\u4e00-\u9fff]/.test(ch)) u1Chars.add(ch);
      }
    }

    for (let run = 0; run < 5; run += 1) {
      const session = generateQuizSession({
        source: { type: 'unit', unitId: 'hsk1-greetings-1' },
        format: 'sentences',
        count: 15,
        allWords: HSK_WORDS,
        sentencesById,
        sentencesByWordId,
        dialoguesByWordId,
        progress: createEmptyProfileState('matthieu'),
      });
      for (const q of session) {
        if (q.kind === 'sentence-order' && q.sentence) {
          for (const ch of q.sentence.hanzi) {
            if (/[\u4e00-\u9fff]/.test(ch)) {
              expect(u1Chars.has(ch)).toBe(true);
            }
          }
        }
      }
    }

    // 2) UI sentence-order : surlignement vert (.token-chip.is-used) + bouton "Passer la phrase" à 0 impact
    const onAnswerWord = vi.fn((_wordId: number, _isCorrect: boolean) => ({
      prevStatus: 2 as const,
      nextStatus: 3 as const,
    }));
    const view = render(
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
    fireEvent.click(screen.getByRole('button', { name: /Ordre de la phrase/i }));

    // Fige Math.random à 0.99 pour obtenir shuffledTokens == orderedTokens de façon déterministe
    const randSpy = vi.spyOn(Math, 'random').mockReturnValue(0.99);
    try {
      fireEvent.click(screen.getByRole('button', { name: /Démarrer le quiz/i }));

      expect(screen.getByText(/Question 1 sur/i)).toBeDefined();
      const bankChips = Array.from(
        document.querySelectorAll('.token-bank .token-chip')
      ) as HTMLButtonElement[];
      expect(bankChips.length).toBeGreaterThanOrEqual(2);
      expect(bankChips[0].classList.contains('is-used')).toBe(false);

      // Clic sur une tuile -> classe is-used ajoutée (surlignement vert)
      fireEvent.click(bankChips[0]);
      expect(bankChips[0].classList.contains('is-used')).toBe(true);

      // Passe la Question 1 sans impact sur la série
      const skipBtn = screen.getByRole('button', { name: /Passer la phrase/i });
      fireEvent.click(skipBtn);
      expect(onAnswerWord).not.toHaveBeenCalled();
      expect(screen.getByText(/Question 2 sur/i)).toBeDefined();

      // Valide la Question 2 en ordre inversé -> garantit le marquage rouge (.is-wrong)
      const bankChips2 = Array.from(
        document.querySelectorAll('.token-bank .token-chip')
      ) as HTMLButtonElement[];
      expect(bankChips2.length).toBeGreaterThanOrEqual(2);
      for (const chip of [...bankChips2].reverse()) {
        fireEvent.click(chip);
      }
      fireEvent.click(screen.getByRole('button', { name: /Valider la phrase/i }));
      expect(onAnswerWord).toHaveBeenCalledTimes(1);
      expect(onAnswerWord.mock.calls[0][1]).toBe(false);
      const trayChips = Array.from(document.querySelectorAll('.token-answer-tray .token-chip'));
      expect(trayChips.length).toBe(bankChips2.length);
      expect(document.querySelectorAll('.token-answer-tray .token-chip.is-wrong').length).toBeGreaterThan(0);
    } finally {
      randSpy.mockRestore();
      view.unmount();
    }
  });
});
