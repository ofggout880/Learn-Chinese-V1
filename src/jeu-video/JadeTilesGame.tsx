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
  pickAdaptiveVocab,
  recordJadeScore,
  rollIsHardTile,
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

const CALM_DURATION_SEC = 120;
const CALM_PAIRS_PER_WAVE = 6; // 12 tuiles (4x3)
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

  const [mode, setMode] = useState<JadeGameMode>('calm');
  const [hskRange, setHskRange] = useState<HskRangeKey>('1');
  const [phase, setPhase] = useState<'playing' | 'paused' | 'summary'>('playing');

  const [tiles, setTiles] = useState<JadeTile[]>([]);
  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [mismatchUids, setMismatchUids] = useState<string[]>([]);
  const [hintedUids, setHintedUids] = useState<string[]>([]);

  const [wave, setWave] = useState(1);
  const [score, setScore] = useState(0);
  const [combo, setCombo] = useState(1);
  const [maxCombo, setMaxCombo] = useState(1);
  const [pairsMatched, setPairsMatched] = useState(0);
  const [mistakes, setMistakes] = useState(0);
  const [hintsRemaining, setHintsRemaining] = useState(3);
  const [hintsUsed, setHintsUsed] = useState(0);

  const [timeLeftSec, setTimeLeftSec] = useState(CALM_DURATION_SEC);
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
  const mismatchTimerRef = useRef<number | null>(null);
  const tilesRef = useRef<JadeTile[]>(tiles);
  tilesRef.current = tiles;
  const elapsedSecRef = useRef(elapsedSec);
  elapsedSecRef.current = elapsedSec;
  const timeLeftSecRef = useRef(timeLeftSec);
  timeLeftSecRef.current = timeLeftSec;
  const dragRef = useRef<DragSession | null>(null);
  const burstSeqRef = useRef(0);
  const deltaSeqRef = useRef(0);
  const pendingHalvesRef = useRef<PendingHalf[]>([]);
  const sessionModelRef = useRef<Map<number, SessionWordModelEntry>>(new Map());
  const spawnStepRef = useRef(0);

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

  const spawnCalmWave = useCallback(
    (pool: JadeTileVocabItem[], excludeIds: Set<number> = new Set()): JadeTile[] => {
      spawnStepRef.current += 1;
      const picked = pickAdaptiveVocab({
        pool,
        count: CALM_PAIRS_PER_WAVE,
        excludeIds,
        sessionModel: sessionModelRef.current,
        currentStep: spawnStepRef.current,
        tensionMode: 'neutral',
      });
      const rawTiles: JadeTile[] = [];
      const calmElapsedSec = Math.max(0, CALM_DURATION_SEC - timeLeftSecRef.current);
      picked.forEach((v, idx) => {
        const isHard = rollIsHardTile(calmElapsedSec, 'calm');
        const [t1, t2] = makePairTiles(v, [idx % 4, (idx + 2) % 4], isHard);
        rawTiles.push(t1, t2);
      });
      return shuffleArray(rawTiles);
    },
    []
  );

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
      const isHard = rollIsHardTile(0, 'pressure');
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
    (targetMode: JadeGameMode = mode, targetRange: HskRangeKey = hskRange) => {
      if (mismatchTimerRef.current) {
        window.clearTimeout(mismatchTimerRef.current);
        mismatchTimerRef.current = null;
      }
      const pool = buildJadeVocabPool(targetRange, progress);
      encountersRef.current = new Map();
      pendingHalvesRef.current = [];
      sessionModelRef.current = new Map();
      spawnStepRef.current = 0;
      setSelectedUid(null);
      setMismatchUids([]);
      setHintedUids([]);
      setWave(1);
      setScore(0);
      setCombo(1);
      setMaxCombo(1);
      setPairsMatched(0);
      setMistakes(0);
      setHintsRemaining(3);
      setHintsUsed(0);
      setTimeLeftSec(CALM_DURATION_SEC);
      timeLeftSecRef.current = CALM_DURATION_SEC;
      setPressureTimeMs(PRESSURE_INITIAL_MS);
      setTimerDelta(null);
      setElapsedSec(0);
      elapsedSecRef.current = 0;
      setSummary(null);
      setInspectedWord(null);
      setSessionId((s) => s + 1);
      setPhase('playing');

      if (targetMode === 'calm') {
        setTiles(spawnCalmWave(pool));
      } else {
        setTiles(spawnInitialPressure(pool));
      }
    },
    [hskRange, mode, progress, spawnCalmWave, spawnInitialPressure]
  );

  // Initialise la partie au montage ou lors d'un changement de mode / plage HSK
  useEffect(() => {
    startNewGame(mode, hskRange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, hskRange]);

  const finishGame = useCallback(
    (endReason: 'timeout' | 'overflow' | 'manual') => {
      if (phase === 'summary') return;
      jadeSfx.gameOver(soundEnabled);
      recordJadeScore(mode, activeProfile, score);
      onRecordScore?.(mode, score);
      setHighScores(buildSyncedHighScores(store));

      const encounters = Array.from(encountersRef.current.values()).sort((a, b) => {
        if (b.mistakeCount !== a.mistakeCount) return b.mistakeCount - a.mistakeCount;
        return b.matchedCount - a.matchedCount;
      });

      setSummary({
        mode,
        hskRange,
        score,
        wave,
        maxCombo,
        pairsMatched,
        mistakes,
        hintsUsed,
        durationSec: mode === 'calm' ? CALM_DURATION_SEC - timeLeftSec : elapsedSec,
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
      score,
      soundEnabled,
      store,
      timeLeftSec,
      wave,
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
      const isHard =
        item.missingKind === 'hanzi' && rollIsHardTile(elapsedSecRef.current, 'pressure');
      const newTile: JadeTile = {
        uid: `jt-${tileSeq}-${item.missingKind === 'hanzi' ? 'h' : 'm'}`,
        vocabId: item.vocab.id,
        kind: item.missingKind,
        vocab: item.vocab,
        col: targetCol,
        isNew: true,
        spawnedAtMs: Date.now(),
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
    const isHard = dropKind === 'hanzi' && rollIsHardTile(elapsedSecRef.current, 'pressure');
    const newTile: JadeTile = {
      uid: `jt-${tileSeq}-${dropKind === 'hanzi' ? 'h' : 'm'}`,
      vocabId: nextVocab.id,
      kind: dropKind,
      vocab: nextVocab,
      col: targetCol,
      isNew: true,
      spawnedAtMs: Date.now(),
      ...(isHard ? { isHard: true } : {}),
    };
    setTiles((prev) => [...prev, newTile]);
  }, [finishGame, getTensionMode, vocabPool]);

  // Horloge principale (décompte en Calm, chrono écoulé en Pressure)
  useEffect(() => {
    if (phase !== 'playing') return;
    const id = window.setInterval(() => {
      if (mode === 'calm') {
        setTimeLeftSec((prev) => (prev <= 1 ? 0 : prev - 1));
      } else {
        setElapsedSec((prev) => prev + 1);
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [mode, phase]);

  // Décompte précis (200 ms) du timer en Classic · Pressure
  useEffect(() => {
    if (phase !== 'playing' || mode !== 'pressure') return;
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
  }, [finishGame, mode, phase]);

  // Fin automatique lorsque le timer Calm atteint 0
  useEffect(() => {
    if (phase === 'playing' && mode === 'calm' && timeLeftSec === 0) {
      finishGame('timeout');
    }
  }, [finishGame, mode, phase, timeLeftSec]);

  const dropOnePressureTileRef = useRef(dropOnePressureTile);
  dropOnePressureTileRef.current = dropOnePressureTile;

  // Chute automatique aléatoire et progressive en Classic · Pressure
  // (ne dépend PAS de elapsedSec ni de dropOnePressureTile pour ne jamais annuler le timer chaque seconde)
  useEffect(() => {
    if (phase !== 'playing' || mode !== 'pressure') return;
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
  }, [mode, phase, sessionId]);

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

        if (mode === 'calm') {
          if (remaining.length === 0) {
            jadeSfx.waveClear(soundEnabled);
            setWave((w) => w + 1);
            const exclude = new Set([second.vocabId]);
            setTiles(spawnCalmWave(vocabPool, exclude));
          } else {
            setTiles(remaining);
          }
        } else {
          // Pressure mode : bonus de secondes selon le combo (+1,5 s si paire Hard), pas de Waves
          const bonusMs = getPressureComboBonusMs(nextCombo) + (isHardPair ? 1500 : 0);
          setPressureTimeMs((prev) => Math.min(PRESSURE_MAX_MS, prev + bonusMs));
          flashTimerDelta(bonusMs);

          if (remaining.length === 0) {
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
              const isHard = rollIsHardTile(elapsedSecRef.current, 'pressure');
              const [t1, t2] = makePairTiles(v, [idx % 4, (idx + 2) % 4], isHard);
              fresh.push(t1, t2);
            });
            setTiles(fresh);
          } else {
            setTiles(remaining);
          }
        }
      } else {
        // Erreur d'association
        jadeSfx.mismatch(soundEnabled);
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

        if (mode === 'pressure') {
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
        }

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
      mode,
      pairsMatched,
      recordEncounter,
      soundEnabled,
      spawnCalmWave,
      spawnParticleBurst,
      vocabPool,
    ]
  );

  const handleTileTap = useCallback(
    (tile: JadeTile, center: { x: number; y: number }) => {
      if (phase !== 'playing' || mismatchUids.length > 0) return;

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
    [attemptMatch, mismatchUids.length, phase, selectedUid, soundEnabled]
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
    if (phase !== 'playing' || mismatchUids.length > 0) return;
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
    if (phase !== 'playing' || hintsRemaining <= 0) return;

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

  const fillPercent = Math.min(100, Math.round((tiles.length / PRESSURE_MAX_TILES) * 100));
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
        ]
          .filter(Boolean)
          .join(' ')}
      >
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
              <button
                type="button"
                className="jt-chip-btn"
                onClick={() => setTheme((t) => (t === 'jade-night' ? 'jade-day' : 'jade-night'))}
                aria-label="Changer de thème"
              >
                {theme === 'jade-night' ? <Moon size={13} /> : <Sun size={13} />}
                {theme === 'jade-night' ? 'Jade Night' : 'Jade Day'}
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

          <div className="jt-controls-row">
            <div className="jt-mode-tabs" role="tablist" aria-label="Mode de jeu">
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'calm'}
                className={`jt-mode-tab ${mode === 'calm' ? 'is-active' : ''}`}
                onClick={() => setMode('calm')}
              >
                Classic · Calm
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'pressure'}
                className={`jt-mode-tab ${mode === 'pressure' ? 'is-active' : ''}`}
                onClick={() => setMode('pressure')}
              >
                Classic · Pressure
              </button>
            </div>

            <div className="jt-timer-wrap">
              <div
                className={`jt-timer-pill ${
                  (mode === 'calm' && timeLeftSec <= 15) ||
                  (mode === 'pressure' && pressureTimeMs <= 12000)
                    ? 'is-warning'
                    : ''
                }`}
              >
                {mode === 'calm'
                  ? formatClock(timeLeftSec)
                  : formatClock(Math.ceil(pressureTimeMs / 1000))}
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
          </div>
        </header>

        {/* Ligne de statistiques */}
        <section className="jt-stats-row" aria-label="Statistiques de partie">
          <div className="jt-stat-card">
            <span className="jt-stat-label">{mode === 'calm' ? 'Wave' : 'Paires'}</span>
            <span className="jt-stat-value">
              {mode === 'calm' ? `Wave ${wave}` : pairsMatched}
            </span>
          </div>
          <div className="jt-stat-card">
            <span className="jt-stat-label">Score</span>
            <span className="jt-stat-value">{score}</span>
          </div>
          <div className="jt-stat-card">
            <span className="jt-stat-label">Combo</span>
            <span className="jt-stat-value is-combo">x{combo}</span>
            {mode === 'pressure' && (
              <>
                <span className="jt-combo-sub">
                  +{(getPressureComboBonusMs(nextComboValue(combo)) / 1000).toFixed(1)}s/paire
                </span>
                <div className="jt-combo-meter">
                  <div
                    className="jt-combo-meter-fill"
                    style={{
                      width: `${Math.round(
                        ((COMBO_LADDER.indexOf(combo as (typeof COMBO_LADDER)[number]) + 1) /
                          COMBO_LADDER.length) *
                          100
                      )}%`,
                    }}
                  />
                </div>
              </>
            )}
          </div>
        </section>

        {/* Indicateur de remplissage en mode Pressure */}
        {mode === 'pressure' && phase !== 'summary' && (
          <div className="jt-pressure-bar-wrap">
            <div className="jt-pressure-track">
              <div
                className={`jt-pressure-fill ${fillPercent >= 75 ? 'is-high' : ''}`}
                style={{ width: `${fillPercent}%` }}
              />
            </div>
            <span className="jt-pressure-text">{fillPercent}% full</span>
          </div>
        )}

        {/* Zone centrale : Plateau ou Récapitulatif de fin */}
        {phase !== 'summary' ? (
          <>
            <main className="jt-board-wrap">
              {mode === 'calm' ? (
                <div className="jt-calm-grid">{tiles.map(renderTileButton)}</div>
              ) : (
                <div className="jt-pressure-well">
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
              )}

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
                      onClick={() => startNewGame(mode, hskRange)}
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
                disabled={phase !== 'playing' || hintsRemaining <= 0}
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
                      ? 'Temps écoulé · Classic Calm'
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
                Wave {summary.wave} · {summary.pairsMatched} paires · Combo max x{summary.maxCombo} ·{' '}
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
                  onClick={() => startNewGame(mode, hskRange)}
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
