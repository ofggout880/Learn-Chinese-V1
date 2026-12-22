import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Lightbulb,
  Moon,
  Pause,
  Play,
  RotateCcw,
  Sun,
  Trophy,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { audioPlayer } from '../services/audioPlayer';
import { recordAndTrainAdaptiveModel } from '../services/adaptiveLearner';
import { HSK_WORDS, wordsById } from '../services/hskCatalog';
import type {
  MasteryStatus,
  ProfileId,
  ProfileProgressState,
  ProfilesStore,
} from '../types/learning';
import {
  PRIMARY_HSK_SELECTOR_OPTIONS,
  buildJadeVocabPool,
  buildSyncedHighScores,
  computeMatchScore,
  computeNextPressureDropDelayMs,
  isPairStagnant,
  pickAdaptiveVocab,
  recordJadeScore,
  rollIsHardTileForWord,
  shuffleArray,
} from './jadeTilesData';
import { jadeSfx } from './jadeTilesSfx';
import type {
  HskRangeKey,
  JadeGameMode,
  JadeGameSummary,
  JadeHighScoresByMode,
  JadeTensionMode,
  JadeTheme,
  JadeTile,
  JadeTileVocabItem,
  JadeWordEncounter,
  SessionWordModelEntry,
} from './jadeTilesTypes';
import './jadeTiles.css';

const PRESSURE_COLS = 4;
const PRESSURE_MAX_ROWS = 7;
const PRESSURE_MAX_TILES = PRESSURE_COLS * PRESSURE_MAX_ROWS; // 28
const PRESSURE_INITIAL_PAIRS = 10; // 20 tuiles (5 rangées x 4 colonnes)
const PRESSURE_INITIAL_MS = 90_000;
const PRESSURE_MAX_MS = 150_000;
const PRESSURE_ERROR_PENALTY_MS = 4_000;
const COMBO_LADDER = [1, 2, 3, 4, 5, 7, 9] as const;
const THEME_STORAGE_KEY = 'jade_tiles_theme_v1';
const DRAG_THRESHOLD_PX = 6;
const PARTICLE_COLORS = ['#34d399', '#6ee7b7', '#fbbf24', '#a7f3d0', '#22d3ee'];

interface PendingHalf {
  vocab: JadeTileVocabItem;
  missingKind: 'hanzi' | 'meaning';
  dropsWaited: number;
}

function getPressureComboBonusMs(comboValue: number): number {
  switch (comboValue) {
    case 2:
      return 6000;
    case 3:
      return 8000;
    case 4:
      return 9500;
    case 5:
      return 11000;
    case 7:
      return 12500;
    case 9:
      return 14000;
    default:
      return 6000;
  }
}

function getMahjongNumeral(level: number): string {
  if (level === 1) return '一';
  if (level === 2) return '二';
  return '三';
}

interface DragSession {
  tile: JadeTile;
  startX: number;
  startY: number;
  offsetX: number;
  offsetY: number;
  x: number;
  y: number;
  width: number;
  height: number;
  isDragging: boolean;
  overUid: string | null;
}

interface ParticleItem {
  id: number;
  px: number;
  py: number;
  size: number;
  color: string;
  dur: number;
}

interface ParticleBurst {
  id: number;
  x: number;
  y: number;
  particles: ParticleItem[];
}

const STATUS_LABELS: Record<MasteryStatus, string> = {
  0: 'Non appris',
  1: 'Découvert',
  2: 'En cours',
  3: 'Maîtrisé',
};

export interface JadeTilesGameProps {
  activeProfile?: ProfileId;
  progress?: ProfileProgressState | null;
  store?: ProfilesStore | null;
  onRecordScore?: (mode: JadeGameMode, score: number) => void;
  onBackToApp?: () => void;
}

function formatClock(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function nextComboValue(current: number): number {
  const idx = COMBO_LADDER.indexOf(current as (typeof COMBO_LADDER)[number]);
  if (idx === -1) return 2;
  return COMBO_LADDER[Math.min(idx + 1, COMBO_LADDER.length - 1)];
}

let tileSeq = 0;
function makePairTiles(
  vocab: JadeTileVocabItem,
  cols: [number, number],
  isHard = false
): [JadeTile, JadeTile] {
  tileSeq += 1;
  const seq = tileSeq;
  const now = Date.now();
  return [
    {
      uid: `jt-${seq}-h`,
      vocabId: vocab.id,
      kind: 'hanzi',
      vocab,
      col: cols[0],
      isNew: true,
      spawnedAtMs: now,
      ...(isHard ? { isHard: true } : {}),
    },
    {
      uid: `jt-${seq}-m`,
      vocabId: vocab.id,
      kind: 'meaning',
      vocab,
      col: cols[1],
      isNew: true,
      spawnedAtMs: now,
    },
  ];
}

export function JadeTilesGame({
  activeProfile = 'matthieu',
  progress = null,
  store = null,
  onRecordScore,
  onBackToApp,
}: JadeTilesGameProps) {
  const [theme, setTheme] = useState<JadeTheme>(() => {
    try {
      return window.localStorage.getItem(THEME_STORAGE_KEY) === 'jade-day'
        ? 'jade-day'
        : 'jade-night';
    } catch {
      return 'jade-night';
    }
  });

  const mode: JadeGameMode = 'pressure';
  const [hskRange, setHskRange] = useState<HskRangeKey>('1');
  const [phase, setPhase] = useState<'playing' | 'paused' | 'summary'>('playing');
  const [isShuffling, setIsShuffling] = useState(false);
  const [isTilesFaceDown, setIsTilesFaceDown] = useState(false);

  const [tiles, setTiles] = useState<JadeTile[]>([]);
  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [mismatchUids, setMismatchUids] = useState<string[]>([]);
  const [hintedUids, setHintedUids] = useState<string[]>([]);

  const [score, setScore] = useState(0);
  const [combo, setCombo] = useState(1);
  const [maxCombo, setMaxCombo] = useState(1);
  const [pairsMatched, setPairsMatched] = useState(0);
  const [mistakes, setMistakes] = useState(0);
  const [hintsRemaining, setHintsRemaining] = useState(3);
  const [hintsUsed, setHintsUsed] = useState(0);

  const [pressureTimeMs, setPressureTimeMs] = useState(PRESSURE_INITIAL_MS);
  const [timerDelta, setTimerDelta] = useState<{ id: number; text: string; positive: boolean } | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [soundEnabled, setSoundEnabled] = useState(true);

  const [highScores, setHighScores] = useState<JadeHighScoresByMode>(() =>
    buildSyncedHighScores(store)
  );

  useEffect(() => {
    setHighScores(buildSyncedHighScores(store));
  }, [store]);
  const [summary, setSummary] = useState<JadeGameSummary | null>(null);
  const [inspectedWord, setInspectedWord] = useState<JadeTileVocabItem | null>(null);
  const [dragState, setDragState] = useState<DragSession | null>(null);
  const [bursts, setBursts] = useState<ParticleBurst[]>([]);

  const [sessionId, setSessionId] = useState(0);
  const encountersRef = useRef<Map<number, JadeWordEncounter>>(new Map());
  const pairCompleteSinceSecRef = useRef<
    Map<number, { startElapsedSec: number; startPairsMatched: number; vocab: JadeTileVocabItem }>
  >(new Map());
  const pairsMatchedRef = useRef(pairsMatched);
  pairsMatchedRef.current = pairsMatched;
  const mismatchTimerRef = useRef<number | null>(null);
  const tilesRef = useRef<JadeTile[]>(tiles);
  tilesRef.current = tiles;
  const elapsedSecRef = useRef(elapsedSec);
  elapsedSecRef.current = elapsedSec;
  const dragRef = useRef<DragSession | null>(null);
  const burstSeqRef = useRef(0);
  const deltaSeqRef = useRef(0);
  const pendingHalvesRef = useRef<PendingHalf[]>([]);
  const sessionModelRef = useRef<Map<number, SessionWordModelEntry>>(new Map());
  const spawnStepRef = useRef(0);
  const dropSeqRef = useRef(0);
  const recentDropMatchStreakRef = useRef(0);
  const shuffleTimersRef = useRef<number[]>([]);

  const vocabPool = useMemo(() => buildJadeVocabPool(hskRange, progress), [hskRange, progress]);

  useEffect(() => {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  const recordEncounter = useCallback(
    (vocab: JadeTileVocabItem, field: 'matchedCount' | 'mistakeCount' | 'hintedCount') => {
      const existing = encountersRef.current.get(vocab.id);
      if (existing) {
        existing[field] += 1;
      } else {
        encountersRef.current.set(vocab.id, {
          vocab,
          matchedCount: field === 'matchedCount' ? 1 : 0,
          mistakeCount: field === 'mistakeCount' ? 1 : 0,
          hintedCount: field === 'hintedCount' ? 1 : 0,
        });
      }
    },
    []
  );

  const getTensionMode = useCallback((tileCount: number): JadeTensionMode => {
    const ratio = tileCount / PRESSURE_MAX_TILES;
    if (ratio < 0.45) return 'challenge';
    if (ratio > 0.75) return 'relief';
    return 'neutral';
  }, []);

  const spawnInitialPressure = useCallback((pool: JadeTileVocabItem[]): JadeTile[] => {
    pendingHalvesRef.current = [];
    spawnStepRef.current += 1;
    const picked = pickAdaptiveVocab({
      pool,
      count: PRESSURE_INITIAL_PAIRS,
      sessionModel: sessionModelRef.current,
      currentStep: spawnStepRef.current,
      tensionMode: 'neutral',
    });
    const result: JadeTile[] = [];
    // Distribue 20 tuiles (5 rangées x 4 colonnes) équitablement
    const slots = shuffleArray([
      0, 0, 0, 0, 0,
      1, 1, 1, 1, 1,
      2, 2, 2, 2, 2,
      3, 3, 3, 3, 3,
    ]);
    picked.forEach((v, idx) => {
      const c1 = slots[idx * 2];
      const c2 = slots[idx * 2 + 1];
      const isHard = rollIsHardTileForWord(0, 'pressure', v.mlRecallProb);
      const [t1, t2] = makePairTiles(v, [c1, c2], isHard);
      result.push(t1, t2);
    });
    return result;
  }, []);

  const flashTimerDelta = useCallback((deltaMs: number) => {
    deltaSeqRef.current += 1;
    const id = deltaSeqRef.current;
    const secs = (Math.abs(deltaMs) / 1000).toFixed(1);
    setTimerDelta({
      id,
      text: `${deltaMs >= 0 ? '+' : '-'}${secs}s`,
      positive: deltaMs >= 0,
    });
    window.setTimeout(() => {
      setTimerDelta((cur) => (cur?.id === id ? null : cur));
    }, 850);
  }, []);

  const startNewGame = useCallback(
    (targetRange: HskRangeKey = hskRange) => {
      if (mismatchTimerRef.current) {
        window.clearTimeout(mismatchTimerRef.current);
        mismatchTimerRef.current = null;
      }
      shuffleTimersRef.current.forEach((id) => window.clearTimeout(id));
      shuffleTimersRef.current = [];
      const pool = buildJadeVocabPool(targetRange, progress);
      encountersRef.current = new Map();
      pairCompleteSinceSecRef.current = new Map();
      pendingHalvesRef.current = [];
      sessionModelRef.current = new Map();
      spawnStepRef.current = 0;
      dropSeqRef.current = 0;
      recentDropMatchStreakRef.current = 0;
      setIsTilesFaceDown(false);
      setIsShuffling(false);
      setSelectedUid(null);
      setMismatchUids([]);
      setHintedUids([]);
      setScore(0);
      setCombo(1);
      setMaxCombo(1);
      setPairsMatched(0);
      setMistakes(0);
      setHintsRemaining(3);
      setHintsUsed(0);
      setPressureTimeMs(PRESSURE_INITIAL_MS);
      setTimerDelta(null);
      setElapsedSec(0);
      elapsedSecRef.current = 0;
      setSummary(null);
      setInspectedWord(null);
      setSessionId((s) => s + 1);
      setPhase('playing');
      setTiles(spawnInitialPressure(pool));
    },
    [hskRange, progress, spawnInitialPressure]
  );

  // Initialise la partie au montage ou lors d'un changement de plage HSK
  useEffect(() => {
    startNewGame(hskRange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hskRange]);

  // Suivi du temps de présence active des paires complètes (hanzi + sens tous deux visibles)
  useEffect(() => {
    const byVocab = new Map<number, { hasHanzi: boolean; hasMeaning: boolean; vocab: JadeTileVocabItem }>();
    for (const t of tiles) {
      const entry = byVocab.get(t.vocabId) || { hasHanzi: false, hasMeaning: false, vocab: t.vocab };
      if (t.kind === 'hanzi') entry.hasHanzi = true;
      if (t.kind === 'meaning') entry.hasMeaning = true;
      byVocab.set(t.vocabId, entry);
    }
    const map = pairCompleteSinceSecRef.current;
    for (const vid of Array.from(map.keys())) {
      const cur = byVocab.get(vid);
      if (!cur || !cur.hasHanzi || !cur.hasMeaning) {
        map.delete(vid);
      }
    }
    for (const [vid, info] of byVocab.entries()) {
      if (info.hasHanzi && info.hasMeaning && !map.has(vid)) {
        map.set(vid, {
          startElapsedSec: elapsedSecRef.current,
          startPairsMatched: pairsMatchedRef.current,
          vocab: info.vocab,
        });
      }
    }
  }, [tiles]);

  const finishGame = useCallback(
    (endReason: 'timeout' | 'overflow' | 'manual') => {
      if (phase === 'summary') return;
      jadeSfx.gameOver(soundEnabled);
      recordJadeScore(mode, activeProfile, score);
      onRecordScore?.(mode, score);
      setHighScores(buildSyncedHighScores(store));

      // T3 : Détecte les paires complètes restées stagnantes / évitées
      const finalElapsed = elapsedSecRef.current;
      const finalMatched = pairsMatchedRef.current;
      for (const [vid, meta] of pairCompleteSinceSecRef.current.entries()) {
        const pairElapsed = Math.max(0, finalElapsed - meta.startElapsedSec);
        const bypassed = Math.max(0, finalMatched - meta.startPairsMatched);
        if (
          isPairStagnant({
            pairCompleteElapsedSec: pairElapsed,
            bypassedPairs: bypassed,
            sessionDurationSec: finalElapsed,
          })
        ) {
          const existing = encountersRef.current.get(vid);
          if (existing) {
            existing.isStagnant = true;
            existing.stagnantSec = Math.round(pairElapsed);
          } else {
            encountersRef.current.set(vid, {
              vocab: meta.vocab,
              matchedCount: 0,
              mistakeCount: 0,
              hintedCount: 0,
              isStagnant: true,
              stagnantSec: Math.round(pairElapsed),
            });
          }
        }
      }

      const encounters = Array.from(encountersRef.current.values()).sort((a, b) => {
        if (b.mistakeCount !== a.mistakeCount) return b.mistakeCount - a.mistakeCount;
        if (Boolean(b.isStagnant) !== Boolean(a.isStagnant)) return b.isStagnant ? 1 : -1;
        return b.matchedCount - a.matchedCount;
      });

      // T3 : Boucle retour vers le modèle ML local uniquement (ne modifie pas le statut SRS Supabase)
      if (progress) {
        for (const enc of encounters) {
          const hskWord = wordsById.get(enc.vocab.id);
          if (!hskWord) continue;
          const isFragile = enc.mistakeCount > 0 || enc.hintedCount > 0 || Boolean(enc.isStagnant);
          if (isFragile) {
            recordAndTrainAdaptiveModel(
              activeProfile,
              hskWord,
              false,
              'hanzi-to-fr',
              undefined,
              progress,
              HSK_WORDS
            );
          } else if (enc.matchedCount > 0) {
            recordAndTrainAdaptiveModel(
              activeProfile,
              hskWord,
              true,
              'hanzi-to-fr',
              undefined,
              progress,
              HSK_WORDS
            );
          }
        }
      }

      setSummary({
        mode,
        hskRange,
        score,
        wave: 1,
        maxCombo,
        pairsMatched,
        mistakes,
        hintsUsed,
        durationSec: elapsedSec,
        endReason,
        encounters,
      });
      setPhase('summary');
    },
    [
      activeProfile,
      elapsedSec,
      hintsUsed,
      hskRange,
      maxCombo,
      mistakes,
      mode,
      onRecordScore,
      pairsMatched,
      phase,
      progress,
      score,
      soundEnabled,
      store,
    ]
  );

  const dropOnePressureTile = useCallback(() => {
    const currentTiles = tilesRef.current;
    const colCounts = [0, 0, 0, 0];
    const visibleIds = new Set<number>();

    for (const t of currentTiles) {
      colCounts[t.col] = (colCounts[t.col] ?? 0) + 1;
      visibleIds.add(t.vocabId);
    }

    const minCol = Math.min(...colCounts);
    const maxCol = Math.max(...colCounts);
    const candidateCols = [0, 1, 2, 3].filter(
      (c) => colCounts[c] <= minCol + 2 && colCounts[c] < PRESSURE_MAX_ROWS
    );

    if (candidateCols.length === 0 || currentTiles.length >= PRESSURE_MAX_TILES) {
      finishGame('overflow');
      return;
    }

    const targetCol = candidateCols[Math.floor(Math.random() * candidateCols.length)];

    // Nettoie les orphelins dont la tuile d'origine a déjà disparu
    pendingHalvesRef.current = pendingHalvesRef.current.filter((p) =>
      currentTiles.some((t) => t.vocabId === p.vocab.id && t.kind !== p.missingKind)
    );

    const pending = pendingHalvesRef.current;
    const hasUrgentOrphan = pending.some((p) => p.dropsWaited >= 2);
    const mustCompleteOrphan =
      pending.length > 0 &&
      (hasUrgentOrphan ||
        pending.length >= 3 ||
        currentTiles.length >= 22 ||
        maxCol >= PRESSURE_MAX_ROWS - 1);

    const shouldCompleteOrphan =
      mustCompleteOrphan || (pending.length > 0 && Math.random() < 0.5);

    if (shouldCompleteOrphan) {
      const [item, ...rest] = pending;
      pendingHalvesRef.current = rest.map((p) => ({ ...p, dropsWaited: p.dropsWaited + 1 }));
      tileSeq += 1;
      dropSeqRef.current += 1;
      const isHard =
        item.missingKind === 'hanzi' &&
        rollIsHardTileForWord(elapsedSecRef.current, 'pressure', item.vocab.mlRecallProb);
      const newTile: JadeTile = {
        uid: `jt-${tileSeq}-${item.missingKind === 'hanzi' ? 'h' : 'm'}`,
        vocabId: item.vocab.id,
        kind: item.missingKind,
        vocab: item.vocab,
        col: targetCol,
        isNew: true,
        spawnedAtMs: Date.now(),
        dropSeq: dropSeqRef.current,
        ...(isHard ? { isHard: true } : {}),
      };
      setTiles((prev) => [...prev, newTile]);
      return;
    }

    const excluded = new Set<number>(visibleIds);
    const excludeHanzi = new Set<string>();
    const excludeMeanings = new Set<string>();
    for (const t of currentTiles) {
      excludeHanzi.add(t.vocab.hanzi);
      excludeMeanings.add(t.vocab.meaning.trim().toLowerCase());
    }
    for (const p of pending) {
      excluded.add(p.vocab.id);
      excludeHanzi.add(p.vocab.hanzi);
      excludeMeanings.add(p.vocab.meaning.trim().toLowerCase());
    }

    spawnStepRef.current += 1;
    const [nextVocab] = pickAdaptiveVocab({
      pool: vocabPool,
      count: 1,
      excludeIds: excluded,
      excludeHanzi,
      excludeMeanings,
      sessionModel: sessionModelRef.current,
      currentStep: spawnStepRef.current,
      tensionMode: getTensionMode(currentTiles.length),
    });
    if (!nextVocab) return;

    const dropKind: 'hanzi' | 'meaning' = Math.random() < 0.5 ? 'hanzi' : 'meaning';
    const missingKind: 'hanzi' | 'meaning' = dropKind === 'hanzi' ? 'meaning' : 'hanzi';

    pendingHalvesRef.current = [
      ...pending.map((p) => ({ ...p, dropsWaited: p.dropsWaited + 1 })),
      { vocab: nextVocab, missingKind, dropsWaited: 0 },
    ];

    tileSeq += 1;
    dropSeqRef.current += 1;
    const isHard =
      dropKind === 'hanzi' &&
      rollIsHardTileForWord(elapsedSecRef.current, 'pressure', nextVocab.mlRecallProb);
    const newTile: JadeTile = {
      uid: `jt-${tileSeq}-${dropKind === 'hanzi' ? 'h' : 'm'}`,
      vocabId: nextVocab.id,
      kind: dropKind,
      vocab: nextVocab,
      col: targetCol,
      isNew: true,
      spawnedAtMs: Date.now(),
      dropSeq: dropSeqRef.current,
      ...(isHard ? { isHard: true } : {}),
    };
    setTiles((prev) => [...prev, newTile]);
  }, [finishGame, getTensionMode, vocabPool]);

  // Retourne les tuiles, attend ~1s, remplace par de nouvelles paires puis retourne face visible
  const triggerGridShuffle = useCallback(
    (remainingTiles: JadeTile[]) => {
      if (remainingTiles.length < 2) {
        setTiles(remainingTiles);
        return;
      }

      shuffleTimersRef.current.forEach((id) => window.clearTimeout(id));
      shuffleTimersRef.current = [];

      setSelectedUid(null);
      setHintedUids([]);
      setIsShuffling(true);
      setTiles(remainingTiles.map((t) => ({ ...t, isNew: false })));
      setIsTilesFaceDown(true);

      const pairCount = Math.min(
        PRESSURE_MAX_TILES / 2,
        Math.max(2, Math.round(remainingTiles.length / 2))
      );
      const excludeIds = new Set(remainingTiles.map((t) => t.vocabId));

      const swapTimer = window.setTimeout(() => {
        pendingHalvesRef.current = [];
        spawnStepRef.current += 1;
        const picked = pickAdaptiveVocab({
          pool: vocabPool,
          count: pairCount,
          excludeIds,
          sessionModel: sessionModelRef.current,
          currentStep: spawnStepRef.current,
          tensionMode: getTensionMode(pairCount * 2),
        });

        const colSlots: number[] = [];
        for (let r = 0; r < PRESSURE_MAX_ROWS; r++) {
          for (let c = 0; c < PRESSURE_COLS; c++) {
            colSlots.push(c);
          }
        }
        const shuffledCols = shuffleArray(colSlots.slice(0, pairCount * 2));
        const freshTiles: JadeTile[] = [];
        picked.forEach((vocab, idx) => {
          const [t1, t2] = makePairTiles(vocab, [
            shuffledCols[idx * 2] ?? idx % PRESSURE_COLS,
            shuffledCols[idx * 2 + 1] ?? (idx + 2) % PRESSURE_COLS,
          ]);
          freshTiles.push(
            { ...t1, isNew: false },
            { ...t2, isNew: false }
          );
        });
        setTiles(shuffleArray(freshTiles));
      }, 450);

      const flipUpTimer = window.setTimeout(() => {
        setIsTilesFaceDown(false);
      }, 1280);

      const resumeTimer = window.setTimeout(() => {
        setIsShuffling(false);
        shuffleTimersRef.current = [];
      }, 1580);

      shuffleTimersRef.current = [swapTimer, flipUpTimer, resumeTimer];
    },
    [getTensionMode, vocabPool]
  );

  useEffect(() => {
    return () => {
      shuffleTimersRef.current.forEach((id) => window.clearTimeout(id));
    };
  }, []);

  // Horloge principale (chrono écoulé en Classic · Pressure, mis en pause pendant le mélange)
  useEffect(() => {
    if (phase !== 'playing' || isShuffling) return;
    const id = window.setInterval(() => {
      setElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [isShuffling, phase]);

  // Décompte précis (200 ms) du timer en Classic · Pressure
  useEffect(() => {
    if (phase !== 'playing' || isShuffling) return;
    const id = window.setInterval(() => {
      setPressureTimeMs((prev) => {
        if (prev <= 200) {
          window.setTimeout(() => finishGame('timeout'), 0);
          return 0;
        }
        return prev - 200;
      });
    }, 200);
    return () => window.clearInterval(id);
  }, [finishGame, isShuffling, phase]);

  const dropOnePressureTileRef = useRef(dropOnePressureTile);
  dropOnePressureTileRef.current = dropOnePressureTile;

  // Chute automatique aléatoire et progressive en Classic · Pressure
  // (ne dépend PAS de elapsedSec ni de dropOnePressureTile pour ne jamais annuler le timer chaque seconde)
  useEffect(() => {
    if (phase !== 'playing' || isShuffling) return;
    let cancelled = false;
    let timerId: number | null = null;

    const scheduleNextDrop = () => {
      if (cancelled) return;
      const { delayMs } = computeNextPressureDropDelayMs(
        tilesRef.current.length,
        elapsedSecRef.current,
        PRESSURE_MAX_TILES
      );

      timerId = window.setTimeout(() => {
        if (cancelled) return;
        dropOnePressureTileRef.current();
        scheduleNextDrop();
      }, delayMs);
    };

    scheduleNextDrop();
    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [isShuffling, phase, sessionId]);

  const spawnParticleBurst = useCallback((x: number, y: number) => {
    burstSeqRef.current += 1;
    const burstId = burstSeqRef.current;
    const count = 16;
    const particles: ParticleItem[] = Array.from({ length: count }, (_, idx) => {
      const angle = (Math.PI * 2 * idx) / count + (Math.random() - 0.5) * 0.35;
      const dist = 42 + Math.random() * 54;
      return {
        id: idx,
        px: Math.round(Math.cos(angle) * dist),
        py: Math.round(Math.sin(angle) * dist),
        size: 6 + Math.round(Math.random() * 6),
        color: PARTICLE_COLORS[idx % PARTICLE_COLORS.length],
        dur: 420 + Math.round(Math.random() * 180),
      };
    });

    setBursts((prev) => [...prev, { id: burstId, x, y, particles }]);
    window.setTimeout(() => {
      setBursts((prev) => prev.filter((b) => b.id !== burstId));
    }, 650);
  }, []);

  const attemptMatch = useCallback(
    (first: JadeTile, second: JadeTile, burstOrigin?: { x: number; y: number }) => {
      // Paire valide ?
      if (first.vocabId === second.vocabId && first.kind !== second.kind) {
        const nextCombo = nextComboValue(combo);
        const isHardPair = Boolean(first.isHard || second.isHard);
        const gained = computeMatchScore(nextCombo, isHardPair);
        const nextPairs = pairsMatched + 1;

        setCombo(nextCombo);
        setMaxCombo((m) => Math.max(m, nextCombo));
        setScore((s) => s + gained);
        setPairsMatched(nextPairs);
        setSelectedUid(null);
        setHintedUids((prev) => prev.filter((id) => id !== first.uid && id !== second.uid));

        if (burstOrigin) {
          spawnParticleBurst(burstOrigin.x, burstOrigin.y);
        }

        jadeSfx.match(soundEnabled, nextCombo);
        if (soundEnabled && second.vocab.audio) {
          void audioPlayer.play(second.vocab.audio, second.vocab.hanzi);
        }
        recordEncounter(second.vocab, 'matchedCount');

        // Mise à jour du modèle adaptatif de session (latence + cooldown)
        const pairReadyAt = Math.max(first.spawnedAtMs ?? 0, second.spawnedAtMs ?? 0);
        const latencyMs = pairReadyAt > 0 ? Date.now() - pairReadyAt : 0;
        const prevEntry = sessionModelRef.current.get(second.vocabId) ?? {
          multiplier: 1,
          cooldownUntilStep: 0,
          mistakesInSession: 0,
        };
        if (latencyMs > 18_000) {
          sessionModelRef.current.set(second.vocabId, {
            ...prevEntry,
            multiplier: Math.min(4.5, prevEntry.multiplier * 1.2),
            cooldownUntilStep: spawnStepRef.current + 6,
          });
        } else {
          sessionModelRef.current.set(second.vocabId, {
            ...prevEntry,
            multiplier: Math.max(0.15, prevEntry.multiplier * 0.55),
            cooldownUntilStep: spawnStepRef.current + 10,
          });
        }

        const remaining = tilesRef.current.filter(
          (t) => t.uid !== first.uid && t.uid !== second.uid
        );
        pendingHalvesRef.current = pendingHalvesRef.current.filter(
          (p) => p.vocab.id !== second.vocabId
        );

        // Pressure mode : bonus de secondes selon le combo (+1,5 s si paire Hard), pas de Waves
        const bonusMs = getPressureComboBonusMs(nextCombo) + (isHardPair ? 1500 : 0);
        setPressureTimeMs((prev) => Math.min(PRESSURE_MAX_MS, prev + bonusMs));
        flashTimerDelta(bonusMs);

        // Détecte si le joueur enchaîne > 3 paires de tuiles fraîchement tombées d'affilée
        const d1 = first.dropSeq ?? 0;
        const d2 = second.dropSeq ?? 0;
        const isRecentDropPair =
          d1 > 0 &&
          d2 > 0 &&
          dropSeqRef.current - Math.min(d1, d2) <= 5 &&
          Math.abs(d1 - d2) <= 3;

        if (isRecentDropPair) {
          recentDropMatchStreakRef.current += 1;
        } else {
          recentDropMatchStreakRef.current = 0;
        }

        if (remaining.length === 0) {
          recentDropMatchStreakRef.current = 0;
          jadeSfx.waveClear(soundEnabled);
          setScore((s) => s + 50);
          setPressureTimeMs((prev) => Math.min(PRESSURE_MAX_MS, prev + 3000));
          spawnStepRef.current += 1;
          const picked = pickAdaptiveVocab({
            pool: vocabPool,
            count: 3,
            sessionModel: sessionModelRef.current,
            currentStep: spawnStepRef.current,
            tensionMode: 'challenge',
          });
          const fresh: JadeTile[] = [];
          picked.forEach((v, idx) => {
            const isHard = rollIsHardTileForWord(elapsedSecRef.current, 'pressure', v.mlRecallProb);
            const [t1, t2] = makePairTiles(v, [idx % 4, (idx + 2) % 4], isHard);
            fresh.push(t1, t2);
          });
          setTiles(fresh);
        } else if (recentDropMatchStreakRef.current > 3 && remaining.length >= 2) {
          recentDropMatchStreakRef.current = 0;
          triggerGridShuffle(remaining);
        } else {
          setTiles(remaining);
        }
      } else {
        // Erreur d'association
        jadeSfx.mismatch(soundEnabled);
        recentDropMatchStreakRef.current = 0;
        setCombo(1);
        setMistakes((m) => m + 1);
        setSelectedUid(null);
        setMismatchUids([first.uid, second.uid]);
        recordEncounter(first.vocab, 'mistakeCount');
        const bumpMistake = (vid: number) => {
          const prevEntry = sessionModelRef.current.get(vid) ?? {
            multiplier: 1,
            cooldownUntilStep: 0,
            mistakesInSession: 0,
          };
          sessionModelRef.current.set(vid, {
            multiplier: Math.min(4.5, prevEntry.multiplier * 1.75),
            cooldownUntilStep: spawnStepRef.current + 3,
            mistakesInSession: prevEntry.mistakesInSession + 1,
          });
        };
        bumpMistake(first.vocabId);
        if (second.vocabId !== first.vocabId) {
          recordEncounter(second.vocab, 'mistakeCount');
          bumpMistake(second.vocabId);
        }

        flashTimerDelta(-PRESSURE_ERROR_PENALTY_MS);
        setPressureTimeMs((prev) => {
          const next = prev - PRESSURE_ERROR_PENALTY_MS;
          if (next <= 0) {
            window.setTimeout(() => finishGame('timeout'), 0);
            return 0;
          }
          return next;
        });
        dropOnePressureTile();

        if (mismatchTimerRef.current) {
          window.clearTimeout(mismatchTimerRef.current);
        }
        mismatchTimerRef.current = window.setTimeout(() => {
          setMismatchUids([]);
          mismatchTimerRef.current = null;
        }, 380);
      }
    },
    [
      combo,
      dropOnePressureTile,
      finishGame,
      flashTimerDelta,
      pairsMatched,
      recordEncounter,
      soundEnabled,
      spawnParticleBurst,
      triggerGridShuffle,
      vocabPool,
    ]
  );

  const handleTileTap = useCallback(
    (tile: JadeTile, center: { x: number; y: number }) => {
      if (phase !== 'playing' || isShuffling || mismatchUids.length > 0) return;

      if (selectedUid === tile.uid) {
        setSelectedUid(null);
        return;
      }

      if (!selectedUid) {
        jadeSfx.tap(soundEnabled);
        setSelectedUid(tile.uid);
        return;
      }

      const first = tilesRef.current.find((t) => t.uid === selectedUid);
      if (!first) {
        setSelectedUid(tile.uid);
        return;
      }

      attemptMatch(first, tile, center);
    },
    [attemptMatch, isShuffling, mismatchUids.length, phase, selectedUid, soundEnabled]
  );

  const findDropTargetAt = useCallback((clientX: number, clientY: number, sourceUid: string) => {
    const nodes = document.querySelectorAll<HTMLElement>('[data-tile-uid]');
    for (const el of nodes) {
      const uid = el.dataset.tileUid;
      if (!uid || uid === sourceUid) continue;
      const rect = el.getBoundingClientRect();
      if (
        clientX >= rect.left &&
        clientX <= rect.right &&
        clientY >= rect.top &&
        clientY <= rect.bottom
      ) {
        return {
          uid,
          centerX: rect.left + rect.width / 2,
          centerY: rect.top + rect.height / 2,
        };
      }
    }
    return null;
  }, []);

  const handleTilePointerDown = (
    e: React.PointerEvent<HTMLButtonElement>,
    tile: JadeTile
  ) => {
    if (phase !== 'playing' || isShuffling || mismatchUids.length > 0) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    const rect = e.currentTarget.getBoundingClientRect();
    const session: DragSession = {
      tile,
      startX: e.clientX,
      startY: e.clientY,
      offsetX: e.clientX - rect.left,
      offsetY: e.clientY - rect.top,
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
      isDragging: false,
      overUid: null,
    };

    dragRef.current = session;

    const onMove = (ev: PointerEvent) => {
      const cur = dragRef.current;
      if (!cur) return;
      const dist = Math.hypot(ev.clientX - cur.startX, ev.clientY - cur.startY);
      const nowDragging = cur.isDragging || dist >= DRAG_THRESHOLD_PX;

      if (nowDragging && !cur.isDragging) {
        jadeSfx.tap(soundEnabled);
        setSelectedUid(null);
      }

      const target = nowDragging
        ? findDropTargetAt(ev.clientX, ev.clientY, cur.tile.uid)
        : null;

      const updated: DragSession = {
        ...cur,
        isDragging: nowDragging,
        x: ev.clientX - cur.offsetX,
        y: ev.clientY - cur.offsetY,
        overUid: target?.uid ?? null,
      };
      dragRef.current = updated;
      if (nowDragging) {
        setDragState(updated);
      }
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      dragRef.current = null;
      setDragState(null);
    };

    const onUp = (ev: PointerEvent) => {
      const cur = dragRef.current;
      cleanup();
      if (!cur) return;

      if (cur.isDragging) {
        const target = findDropTargetAt(ev.clientX, ev.clientY, cur.tile.uid);
        if (target) {
          const targetTile = tilesRef.current.find((t) => t.uid === target.uid);
          if (targetTile) {
            attemptMatch(cur.tile, targetTile, {
              x: target.centerX,
              y: target.centerY,
            });
          }
        }
      } else {
        handleTileTap(cur.tile, {
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
        });
      }
    };

    const onCancel = () => {
      cleanup();
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

  const handleHint = () => {
    if (phase !== 'playing' || isShuffling || hintsRemaining <= 0) return;

    // Trouve une paire valide présente sur le plateau
    const byVocab = new Map<number, JadeTile[]>();
    for (const t of tiles) {
      const list = byVocab.get(t.vocabId) ?? [];
      list.push(t);
      byVocab.set(t.vocabId, list);
    }

    for (const group of byVocab.values()) {
      const hanziTile = group.find((t) => t.kind === 'hanzi');
      const meaningTile = group.find((t) => t.kind === 'meaning');
      if (hanziTile && meaningTile) {
        setHintedUids([hanziTile.uid, meaningTile.uid]);
        setHintsRemaining((h) => h - 1);
        setHintsUsed((u) => u + 1);
        jadeSfx.hint(soundEnabled);
        recordEncounter(hanziTile.vocab, 'hintedCount');
        const prevEntry = sessionModelRef.current.get(hanziTile.vocabId) ?? {
          multiplier: 1,
          cooldownUntilStep: 0,
          mistakesInSession: 0,
        };
        sessionModelRef.current.set(hanziTile.vocabId, {
          ...prevEntry,
          multiplier: Math.min(4.5, prevEntry.multiplier * 1.35),
        });
        return;
      }
    }
  };

  const opponentId: ProfileId = activeProfile === 'matthieu' ? 'agathe' : 'matthieu';
  const myLabel = activeProfile === 'matthieu' ? 'Mathieu' : 'Agathe';
  const opponentLabel = opponentId === 'matthieu' ? 'Mathieu' : 'Agathe';

  const myRecord = highScores[mode][activeProfile];
  const opponentRecord = highScores[mode][opponentId];

  const pressureColumns = useMemo(() => {
    const cols: JadeTile[][] = [[], [], [], []];
    for (const t of tiles) {
      const c = Math.min(3, Math.max(0, t.col));
      cols[c].push(t);
    }
    return cols;
  }, [tiles]);

  const renderTileButton = (tile: JadeTile) => {
    const isSelected = selectedUid === tile.uid;
    const isMismatch = mismatchUids.includes(tile.uid);
    const isHinted = hintedUids.includes(tile.uid);
    const isDraggingSource = Boolean(dragState?.isDragging && dragState.tile.uid === tile.uid);
    const isDropTarget = Boolean(dragState?.isDragging && dragState.overUid === tile.uid);

    return (
      <button
        key={tile.uid}
        type="button"
        data-tile-uid={tile.uid}
        onPointerDown={(e) => handleTilePointerDown(e, tile)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            const rect = e.currentTarget.getBoundingClientRect();
            handleTileTap(tile, {
              x: rect.left + rect.width / 2,
              y: rect.top + rect.height / 2,
            });
          }
        }}
        className={[
          'jt-tile',
          tile.kind === 'hanzi' ? 'is-hanzi' : 'is-meaning',
          tile.isHard ? 'is-hard' : '',
          isSelected ? 'is-selected' : '',
          isMismatch ? 'is-mismatch' : '',
          isHinted ? 'is-hinted' : '',
          isDraggingSource ? 'is-dragging-source' : '',
          isDropTarget ? 'is-drop-target' : '',
          tile.isNew ? 'is-new' : '',
          isTilesFaceDown ? 'is-face-down' : '',
        ]
          .filter(Boolean)
          .join(' ')}
      >
        <span className="jt-tile-face jt-tile-front">
          {tile.kind === 'hanzi' ? (
            <>
              <span className="jt-tile-numeral" aria-hidden="true">
                {getMahjongNumeral(tile.vocab.hskLevel)}
              </span>
              <span className="jt-tile-hanzi">{tile.vocab.hanzi}</span>
              {!tile.isHard && <span className="jt-tile-pinyin">{tile.vocab.pinyin}</span>}
            </>
          ) : (
            <span className="jt-tile-meaning">{tile.vocab.meaning}</span>
          )}
        </span>
        <span className="jt-tile-face jt-tile-back" aria-hidden="true">
          <span className="jt-tile-back-glyph">玉</span>
        </span>
      </button>
    );
  };

  return (
    <div className="jt-shell" data-jade-theme={theme}>
      <div className="jt-container">
        {/* Barre supérieure */}
        <header className="jt-topbar">
          <div className="jt-topbar-row">
            <div className="jt-brand">
              {onBackToApp && (
                <button
                  type="button"
                  className="jt-back-btn"
                  onClick={onBackToApp}
                  title="Retour à l'application"
                >
                  <ArrowLeft size={14} />
                  App
                </button>
              )}
              <span className="jt-title">Tetra HSK</span>
            </div>

            <div className="jt-top-actions">
              <div className="jt-timer-wrap">
                <div
                  className={`jt-timer-pill ${pressureTimeMs <= 12000 ? 'is-warning' : ''}`}
                >
                  {formatClock(Math.ceil(pressureTimeMs / 1000))}
                </div>
                {timerDelta && (
                  <span
                    key={timerDelta.id}
                    className={`jt-timer-delta ${timerDelta.positive ? 'is-plus' : 'is-minus'}`}
                  >
                    {timerDelta.text}
                  </span>
                )}
              </div>
              <button
                type="button"
                className="jt-chip-btn"
                onClick={() => setTheme((t) => (t === 'jade-night' ? 'jade-day' : 'jade-night'))}
                aria-label="Changer de thème"
              >
                {theme === 'jade-night' ? <Moon size={13} /> : <Sun size={13} />}
                {theme === 'jade-night' ? 'Night' : 'Day'}
              </button>
            </div>
          </div>

          <div className="jt-hsk-seg-group" role="group" aria-label="Plage HSK">
            {PRIMARY_HSK_SELECTOR_OPTIONS.map((opt) => (
              <button
                key={opt.key}
                type="button"
                className={`jt-hsk-seg-btn ${hskRange === opt.key ? 'is-active' : ''}`}
                onClick={() => setHskRange(opt.key)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </header>

        {/* Ligne de statistiques compacte */}
        <section className="jt-stats-compact" aria-label="Statistiques de partie">
          <span className="jt-stat-mini">
            <span className="jt-stat-mini-label">Paires</span>
            <strong className="jt-stat-mini-val">{pairsMatched}</strong>
          </span>
          <span className="jt-stat-mini">
            <span className="jt-stat-mini-label">Score</span>
            <strong className="jt-stat-mini-val">{score}</strong>
          </span>
          <span className="jt-stat-mini">
            <span className="jt-stat-mini-label">Combo</span>
            <strong className="jt-stat-mini-val is-combo">x{combo}</strong>
          </span>
        </section>

        {/* Zone centrale : Plateau ou Récapitulatif de fin */}
        {phase !== 'summary' ? (
          <>
            <main className="jt-board-wrap">
              {isShuffling && (
                <div className="jt-shuffle-banner" role="status" aria-live="polite">
                  Nouvelles paires…
                </div>
              )}
              <div className={`jt-pressure-well ${isShuffling ? 'is-shuffling' : ''}`}>
                {pressureColumns.map((colTiles, colIdx) => (
                  <div
                    key={colIdx}
                    className={`jt-pressure-col ${
                      colTiles.length >= PRESSURE_MAX_ROWS - 1 ? 'is-near-top' : ''
                    }`}
                  >
                    {colTiles.map(renderTileButton)}
                  </div>
                ))}
              </div>

              {phase === 'paused' && (
                <div className="jt-pause-overlay">
                  <h2 style={{ margin: 0, fontSize: '1.25rem' }}>Partie en pause</h2>
                  <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--jt-text-muted)' }}>
                    Prends une respiration. Les tuiles t&apos;attendent.
                  </p>
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
                    <button
                      type="button"
                      className="jt-primary-btn"
                      onClick={() => setPhase('playing')}
                    >
                      <Play size={16} /> Reprendre
                    </button>
                    <button
                      type="button"
                      className="jt-secondary-btn"
                      onClick={() => finishGame('manual')}
                    >
                      Voir le bilan
                    </button>
                    <button
                      type="button"
                      className="jt-secondary-btn"
                      onClick={() => startNewGame(hskRange)}
                    >
                      <RotateCcw size={15} /> Recommencer
                    </button>
                  </div>
                </div>
              )}
            </main>

            {/* Barre de contrôles en bas */}
            <footer className="jt-bottom-bar">
              <button
                type="button"
                className="jt-action-btn"
                disabled={phase !== 'playing' || isShuffling || hintsRemaining <= 0}
                onClick={handleHint}
              >
                <Lightbulb size={16} />
                Hint
                <span className="jt-badge">{hintsRemaining}</span>
              </button>

              <button
                type="button"
                className="jt-action-btn"
                onClick={() => setSoundEnabled((s) => !s)}
              >
                {soundEnabled ? <Volume2 size={16} /> : <VolumeX size={16} />}
                {soundEnabled ? 'Sound' : 'Muted'}
              </button>

              <button
                type="button"
                className="jt-action-btn"
                disabled={isShuffling}
                onClick={() => setPhase((p) => (p === 'paused' ? 'playing' : 'paused'))}
              >
                {phase === 'paused' ? <Play size={16} /> : <Pause size={16} />}
                {phase === 'paused' ? 'Resume' : 'Pause'}
              </button>
            </footer>
          </>
        ) : (
          summary && (
            <section className="jt-summary-card" aria-label="Bilan de fin de partie">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div>
                  <div style={{ fontSize: '0.78rem', color: 'var(--jt-text-muted)', fontWeight: 700 }}>
                    {summary.endReason === 'timeout'
                      ? 'Temps écoulé · Classic Pressure'
                      : summary.endReason === 'overflow'
                      ? 'Grille saturée · Classic Pressure'
                      : 'Partie terminée'}
                  </div>
                  <h2 style={{ margin: '2px 0 0', fontSize: '1.35rem', fontWeight: 900 }}>
                    Score : {summary.score} pts
                  </h2>
                </div>
                <Trophy size={28} color="var(--jt-gold)" />
              </div>

              <div style={{ fontSize: '0.8rem', color: 'var(--jt-text-muted)' }}>
                {summary.pairsMatched} paires · Combo max x{summary.maxCombo} ·{' '}
                {summary.mistakes} erreur{summary.mistakes > 1 ? 's' : ''}
              </div>

              {/* Comparaison Duel Mathieu vs Agathe */}
              <div className="jt-duel-grid">
                <div className="jt-duel-box is-me">
                  <span className="jt-duel-name">High score de {myLabel}</span>
                  <span className="jt-duel-score">{myRecord.highScore} pts</span>
                  <span className="jt-duel-sub">
                    Dernier : {myRecord.lastScore} pts
                    {summary.score > 0 && summary.score >= myRecord.highScore ? ' · Record !' : ''}
                  </span>
                </div>

                <div className="jt-duel-box">
                  <span className="jt-duel-name">High score de {opponentLabel}</span>
                  <span className="jt-duel-score">{opponentRecord.highScore} pts</span>
                  <span className="jt-duel-sub">
                    {opponentRecord.highScore === 0
                      ? 'Pas encore de score'
                      : summary.score > opponentRecord.highScore
                      ? `Tu bats ${opponentLabel} !`
                      : `Encore ${opponentRecord.highScore - summary.score} pts pour battre ${opponentLabel}`}
                  </span>
                </div>
              </div>

              {/* Liste des mots rencontrés pour révision */}
              <div>
                <div
                  style={{
                    fontSize: '0.8rem',
                    fontWeight: 800,
                    marginBottom: 6,
                    color: 'var(--jt-text-muted)',
                  }}
                >
                  Mots et caractères vus ({summary.encounters.length}) — touche un mot pour le réviser
                </div>

                {summary.encounters.length === 0 ? (
                  <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--jt-text-muted)' }}>
                    Aucune paire jouée sur cette manche.
                  </p>
                ) : (
                  <div className="jt-word-list">
                    {summary.encounters.map((enc) => (
                      <button
                        key={enc.vocab.id}
                        type="button"
                        className="jt-word-row"
                        onClick={() => setInspectedWord(enc.vocab)}
                      >
                        <div className="jt-word-row-left">
                          <span className={`jt-status-dot jt-status-${enc.vocab.status}`} />
                          <span className="jt-word-hanzi">{enc.vocab.hanzi}</span>
                          <span className="jt-word-pinyin">{enc.vocab.pinyin}</span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          {enc.isStagnant && (
                            <span
                              style={{
                                fontSize: '0.68rem',
                                fontWeight: 800,
                                color: '#d97706',
                              }}
                            >
                              Évité{enc.stagnantSec ? ` (${enc.stagnantSec}s)` : ''}
                            </span>
                          )}
                          {enc.mistakeCount > 0 && (
                            <span
                              style={{
                                fontSize: '0.68rem',
                                fontWeight: 800,
                                color: 'var(--jt-danger)',
                              }}
                            >
                              {enc.mistakeCount} err.
                            </span>
                          )}
                          <span className="jt-word-meaning">{enc.vocab.meaning}</span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div style={{ display: 'flex', gap: 10 }}>
                <button
                  type="button"
                  className="jt-primary-btn"
                  style={{ flex: 1 }}
                  onClick={() => startNewGame(hskRange)}
                >
                  <RotateCcw size={16} /> Rejouer
                </button>
              </div>
            </section>
          )
        )}
      </div>

      {/* Carte d'inspection d'un mot */}
      {inspectedWord && (
        <div
          className="jt-modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={() => setInspectedWord(null)}
        >
          <div className="jt-modal" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: '2rem', fontWeight: 900 }}>{inspectedWord.hanzi}</span>
                  <button
                    type="button"
                    className="jt-chip-btn"
                    onClick={() => {
                      if (inspectedWord.audio) {
                        void audioPlayer.play(inspectedWord.audio, inspectedWord.hanzi);
                      }
                    }}
                  >
                    <Volume2 size={14} /> Écouter
                  </button>
                </div>
                <div style={{ fontSize: '0.95rem', fontWeight: 700, color: 'var(--jt-accent-strong)' }}>
                  {inspectedWord.pinyin} · HSK {inspectedWord.hskLevel} ({inspectedWord.partOfSpeech})
                </div>
              </div>

              <button
                type="button"
                className="jt-chip-btn"
                onClick={() => setInspectedWord(null)}
                aria-label="Fermer"
              >
                <X size={15} />
              </button>
            </div>

            <div style={{ fontSize: '1rem', fontWeight: 700 }}>{inspectedWord.meaning}</div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.78rem', color: 'var(--jt-text-muted)' }}>
              <span className={`jt-status-dot jt-status-${inspectedWord.status}`} />
              Statut actuel dans l&apos;app : <strong>{STATUS_LABELS[inspectedWord.status]}</strong>
            </div>

            {inspectedWord.exampleHanzi && (
              <div
                style={{
                  background: 'var(--jt-well-bg)',
                  border: '1px solid var(--jt-tile-border)',
                  borderRadius: 12,
                  padding: 10,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 3,
                }}
              >
                <span style={{ fontSize: '0.7rem', fontWeight: 800, color: 'var(--jt-text-muted)' }}>
                  EXEMPLE EN CONTEXTE
                </span>
                <span style={{ fontSize: '0.98rem', fontWeight: 800 }}>{inspectedWord.exampleHanzi}</span>
                <span style={{ fontSize: '0.78rem', color: 'var(--jt-accent-strong)' }}>
                  {inspectedWord.examplePinyin}
                </span>
                <span style={{ fontSize: '0.8rem', color: 'var(--jt-text-muted)' }}>
                  {inspectedWord.exampleMeaning}
                </span>
              </div>
            )}
          </div>
        </div>
      )}
      {/* Tuile flottante zoomée pendant le drag-and-drop */}
      {dragState?.isDragging && (
        <div
          className={`jt-tile jt-drag-ghost ${
            dragState.tile.kind === 'hanzi' ? 'is-hanzi' : 'is-meaning'
          }${dragState.tile.isHard ? ' is-hard' : ''}`}
          style={
            {
              width: dragState.width,
              height: dragState.height,
              '--gx': `${dragState.x}px`,
              '--gy': `${dragState.y}px`,
            } as React.CSSProperties
          }
        >
          {dragState.tile.kind === 'hanzi' ? (
            <>
              <span className="jt-tile-numeral" aria-hidden="true">
                {getMahjongNumeral(dragState.tile.vocab.hskLevel)}
              </span>
              <span className="jt-tile-hanzi">{dragState.tile.vocab.hanzi}</span>
              {!dragState.tile.isHard && (
                <span className="jt-tile-pinyin">{dragState.tile.vocab.pinyin}</span>
              )}
            </>
          ) : (
            <span className="jt-tile-meaning">{dragState.tile.vocab.meaning}</span>
          )}
        </div>
      )}

      {/* Explosion de particules rondes lors de la fusion d'une bonne paire */}
      {bursts.length > 0 && (
        <div className="jt-burst-layer" aria-hidden="true">
          {bursts.map((burst) => (
            <div
              key={burst.id}
              className="jt-burst-origin"
              style={{ left: burst.x, top: burst.y }}
            >
              <div className="jt-fusion-ring" />
              {burst.particles.map((p) => (
                <span
                  key={p.id}
                  className="jt-particle"
                  style={
                    {
                      width: p.size,
                      height: p.size,
                      background: p.color,
                      boxShadow: `0 0 8px ${p.color}`,
                      '--px': `${p.px}px`,
                      '--py': `${p.py}px`,
                      '--dur': `${p.dur}ms`,
                    } as React.CSSProperties
                  }
                />
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
