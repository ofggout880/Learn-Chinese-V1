import type { SupabaseClient } from '@supabase/supabase-js';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import {
  JadeTilesGame,
  TETRA_SCORE_NOTE_ID,
  buildJadeVocabPool,
  buildSyncedHighScores,
  computeHardTileProbability,
  computeMatchScore,
  computeNextPressureDropDelayMs,
  extractProfileTetraScores,
  isPairStagnant,
  recordTetraScoreInProfile,
  rollIsHardTile,
  rollIsHardTileForWord,
} from '../src/jeu-video';
import {
  createEmptyProfileState,
  getActiveStudyNotes,
  mergeProfileStates,
} from '../src/services/progressionEngine';
import { syncProfileWithSupabase } from '../src/services/syncService';

describe('Tetra HSK (jeu-video)', () => {
  afterEach(() => {
    vi.useRealTimers();
    window.location.hash = '#/dashboard';
  });

  it('construit le pool modulaire depuis hskWords.json et hskSentences.json', () => {
    const pool1 = buildJadeVocabPool('1');
    expect(pool1.length).toBe(300);
    expect(pool1[0]).toMatchObject({
      id: expect.any(Number),
      hskLevel: 1,
      hanzi: expect.any(String),
      pinyin: expect.any(String),
      meaning: expect.any(String),
      partOfSpeech: expect.any(String),
    });

    const poolAll = buildJadeVocabPool('1-3');
    expect(poolAll.length).toBe(1000);
    expect(buildJadeVocabPool('all').length).toBe(1000);
  });

  it('utilise la classification (status > 0) et le modèle AlgoBoost (confidenceScore, easeFactor, erreurs)', () => {
    const progress = createEmptyProfileState('matthieu');
    for (let id = 1; id <= 20; id++) {
      progress.words[String(id)] = {
        status: id <= 5 ? 1 : id <= 15 ? 2 : 3,
        streak: id <= 15 ? 1 : 4,
        correct: 3,
        wrong: id === 1 ? 3 : 0,
        updatedAt: Date.now(),
        lastErrorAt: id === 1 ? Date.now() : undefined,
        confidenceScore: id === 2 ? 15 : 95,
        easeFactor: id === 2 ? 1.35 : 2.5,
      };
    }

    const pool = buildJadeVocabPool('1', progress);
    expect(pool.length).toBe(20);
    expect(pool.every((w) => w.status > 0)).toBe(true);

    const errWord = pool.find((w) => w.id === 1)!;
    const lowAlgoBoostWord = pool.find((w) => w.id === 2)!;
    const highConfSameStatusWord = pool.find((w) => w.id === 3)!;
    const masteredWord = pool.find((w) => w.id === 18)!;

    expect(errWord.baseWeight).toBeGreaterThan(masteredWord.baseWeight);
    expect(lowAlgoBoostWord.baseWeight).toBeGreaterThan(highConfSameStatusWord.baseWeight);

    // Filet de sécurité à 24 mots si un profil a < 16 mots commencés
    const smallProgress = createEmptyProfileState('agathe');
    smallProgress.words['1'] = {
      status: 1,
      streak: 0,
      correct: 0,
      wrong: 0,
      updatedAt: Date.now(),
    };
    expect(buildJadeVocabPool('1', smallProgress).length).toBe(24);
  });

  it('synchronise les high scores Matthieu & Agathe via Supabase sans altérer words/charOverrides ni polluer les fiches', async () => {
    window.localStorage.removeItem('jade_tiles_hsk_scores_v1');

    let matthieuLocal = createEmptyProfileState('matthieu');
    matthieuLocal.words['1'] = {
      status: 2,
      streak: 1,
      correct: 2,
      wrong: 1,
      updatedAt: 1000,
    };
    matthieuLocal = recordTetraScoreInProfile(matthieuLocal, 'pressure', 420, 2000);

    // words et charOverrides strictement inchangés, note système masquée des fiches actives
    expect(matthieuLocal.words['1'].status).toBe(2);
    expect(Object.keys(matthieuLocal.charOverrides)).toHaveLength(0);
    expect(getActiveStudyNotes(matthieuLocal)).toHaveLength(0);
    expect(matthieuLocal.notes[TETRA_SCORE_NOTE_ID]).toBeDefined();

    // Un autre appareil de Matthieu avait un record de 510 pts mais un dernier score plus ancien
    let matthieuRemote = createEmptyProfileState('matthieu');
    matthieuRemote = recordTetraScoreInProfile(matthieuRemote, 'pressure', 510, 1500);

    const creds = {
      url: 'https://example.supabase.co',
      anonKey: 'sb_publishable_test',
      secret: 'MonSecret123',
    };
    let pushedPayload: unknown = null;
    const mockClient = {
      rpc: vi.fn(async (fnName: string, args: Record<string, unknown>) => {
        if (fnName === 'pull_learner_progress') {
          return {
            data: { ok: true, state_json: matthieuRemote, updated_at: '2026-12-15T10:00:00Z' },
            error: null,
          };
        }
        pushedPayload = args.p_state;
        return { data: { ok: true, updated_at: '2026-12-15T10:01:00Z' }, error: null };
      }),
    } as unknown as SupabaseClient;

    const syncRes = await syncProfileWithSupabase('matthieu', matthieuLocal, creds, mockClient);
    expect(syncRes.status).toBe('synced');
    expect(pushedPayload).not.toBeNull();

    const mergedMatthieu = syncRes.mergedState!;
    const mScores = extractProfileTetraScores(mergedMatthieu);
    expect(mScores.pressure.highScore).toBe(510);
    expect(mScores.pressure.lastScore).toBe(420);

    // Agathe de son côté a 640 pts sur Supabase
    let agatheCloud = createEmptyProfileState('agathe');
    agatheCloud = recordTetraScoreInProfile(agatheCloud, 'pressure', 640, 2500);

    const syncedDuel = buildSyncedHighScores({
      matthieu: mergedMatthieu,
      agathe: mergeProfileStates(createEmptyProfileState('agathe'), agatheCloud),
    });
    expect(syncedDuel.pressure.matthieu.highScore).toBe(510);
    expect(syncedDuel.pressure.agathe.highScore).toBe(640);
  });

  it('régule le délai de chute DDA autour de 50 % et accélère nettement si <= 10 tuiles dans les 90 premières secondes', () => {
    const veryLowEarly = computeNextPressureDropDelayMs(10, 30, 28);
    expect(veryLowEarly.maxMs).toBeLessThan(1500);

    const lowFill = computeNextPressureDropDelayMs(8, 0, 28);
    const highFill = computeNextPressureDropDelayMs(23, 0, 28);
    expect(lowFill.maxMs).toBeLessThan(highFill.minMs);

    const earlyMid = computeNextPressureDropDelayMs(15, 0, 28);
    const lateMid = computeNextPressureDropDelayMs(15, 280, 28);
    expect(lateMid.maxMs).toBeLessThan(earlyMid.minMs);
  });

  it('affiche Tetra HSK directement en Classic · Pressure (20 tuiles, 1:30, sans barre % full) et permet d’y accéder depuis le Dashboard', () => {
    const gameRender = render(<JadeTilesGame activeProfile="matthieu" />);

    expect(screen.getByText('Tetra HSK')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tous' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'HSK 1' })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: /Classic · Calm/i })).toBeNull();
    expect(screen.queryByText(/% full/i)).toBeNull();
    expect(screen.getByText('1:30')).toBeTruthy();
    expect(screen.getByText('Paires')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Pause/i }));
    fireEvent.click(screen.getByRole('button', { name: /Voir le bilan/i }));
    expect(screen.getByText(/High score de Mathieu/i)).toBeTruthy();
    expect(screen.getByText(/High score de Agathe/i)).toBeTruthy();
    gameRender.unmount();

    // Vérifie le bouton "Tetra HSK" sous Continuer le parcours / Erreurs passées dans le Dashboard
    window.location.hash = '#/dashboard';
    const appRender = render(<App />);
    const tetraBtn = screen.getByRole('button', { name: /Tetra HSK/i });
    expect(tetraBtn).toBeTruthy();
    fireEvent.click(tetraBtn);
    expect(window.location.hash).toBe('#/jeu-video');
    appRender.unmount();
  });

  it('fait tomber des blocs automatiquement en Classic · Pressure avec le régulateur DDA', () => {
    vi.useFakeTimers();
    const { container } = render(<JadeTilesGame activeProfile="matthieu" />);

    expect(container.querySelectorAll('[data-tile-uid]').length).toBe(20);

    for (let i = 0; i < 21; i++) {
      act(() => {
        vi.advanceTimersByTime(500);
      });
    }
    expect(container.querySelectorAll('[data-tile-uid]').length).toBeGreaterThanOrEqual(21);
  });

  it('fait évoluer la probabilité des tuiles Hard de 25 % à 40 % selon le temps écoulé', () => {
    expect(computeHardTileProbability(0, 'pressure')).toBeCloseTo(0.25);
    expect(computeHardTileProbability(150, 'pressure')).toBeCloseTo(0.325);
    expect(computeHardTileProbability(300, 'pressure')).toBeCloseTo(0.4);
    expect(computeHardTileProbability(600, 'pressure')).toBeCloseTo(0.4);

    expect(computeHardTileProbability(0, 'calm')).toBeCloseTo(0.25);
    expect(computeHardTileProbability(60, 'calm')).toBeCloseTo(0.325);
    expect(computeHardTileProbability(120, 'calm')).toBeCloseTo(0.4);

    expect(rollIsHardTile(0, 'pressure', () => 0.24)).toBe(true);
    expect(rollIsHardTile(0, 'pressure', () => 0.26)).toBe(false);
    expect(rollIsHardTile(300, 'pressure', () => 0.39)).toBe(true);
  });

  it('valorise le score des paires Hard à 15 * combo contre 10 * combo en normal', () => {
    expect(computeMatchScore(2, false)).toBe(20);
    expect(computeMatchScore(2, true)).toBe(30);
    expect(computeMatchScore(5, false)).toBe(50);
    expect(computeMatchScore(5, true)).toBe(75);
  });

  it('affiche les tuiles hanzi Hard sans pinyin (.is-hard) et les tuiles hanzi normales avec pinyin', () => {
    let callIdx = 0;
    const randSpy = vi.spyOn(Math, 'random').mockImplementation(() => {
      callIdx += 1;
      // Alterne des valeurs basses (< 0.20) et hautes (> 0.30) pour produire à la fois des tuiles Hard et normales
      return (callIdx % 5) * 0.22;
    });
    try {
      const { container, unmount } = render(<JadeTilesGame activeProfile="matthieu" />);

      const hardHanziTiles = Array.from(container.querySelectorAll('.jt-tile.is-hanzi.is-hard'));
      const normalHanziTiles = Array.from(
        container.querySelectorAll('.jt-tile.is-hanzi:not(.is-hard)')
      );
      const hardMeaningTiles = container.querySelectorAll('.jt-tile.is-meaning.is-hard');

      expect(hardHanziTiles.length).toBeGreaterThan(0);
      expect(normalHanziTiles.length).toBeGreaterThan(0);
      expect(hardMeaningTiles.length).toBe(0);

      for (const tile of hardHanziTiles) {
        expect(tile.querySelector('.jt-tile-hanzi')?.textContent?.trim().length).toBeGreaterThan(0);
        expect(tile.querySelector('.jt-tile-pinyin')).toBeNull();
      }
      for (const tile of normalHanziTiles) {
        expect(tile.querySelector('.jt-tile-hanzi')?.textContent?.trim().length).toBeGreaterThan(0);
        expect(tile.querySelector('.jt-tile-pinyin')?.textContent?.trim().length).toBeGreaterThan(0);
      }
      unmount();
    } finally {
      randSpy.mockRestore();
    }
  });

  it('adapte les tuiles Hard au rappel ML et détecte les paires stagnantes/évitées', () => {
    // Mot solide (P_ML = 0.90) -> probabilité Hard augmentée (~0.3625)
    expect(rollIsHardTileForWord(0, 'pressure', 0.9, () => 0.32)).toBe(true);
    // Mot fragile (P_ML = 0.25) -> protégé (~0.1125)
    expect(rollIsHardTileForWord(0, 'pressure', 0.25, () => 0.2)).toBe(false);

    // Paire stagnante : >= 35s ET >= 4 paires dépassées
    expect(
      isPairStagnant({ pairCompleteElapsedSec: 40, bypassedPairs: 5, sessionDurationSec: 60 })
    ).toBe(true);
    // Non stagnante si peu de paires dépassées (joueur inactif / pause)
    expect(
      isPairStagnant({ pairCompleteElapsedSec: 40, bypassedPairs: 2, sessionDurationSec: 60 })
    ).toBe(false);
    // Non stagnante si résolue vite
    expect(
      isPairStagnant({ pairCompleteElapsedSec: 12, bypassedPairs: 6, sessionDurationSec: 60 })
    ).toBe(false);
  });
});
