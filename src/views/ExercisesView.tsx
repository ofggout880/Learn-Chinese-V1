import { AlertTriangle, Check, CheckCircle2, Clock, Eye, EyeOff, Play, Plus, RotateCcw, Volume2, XCircle } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ExampleSentenceBlock } from '../components/ExampleSentenceBlock';
import { audioPlayer } from '../services/audioPlayer';
import { getCharGlossaryEntry, getOutOfLevelChars } from '../services/charGlossary';
import { evaluateResponseTiming } from '../services/adaptiveLearner';
import {
  CATEGORIES,
  HSK_UNITS,
  HSK_WORDS,
  categoriesById,
  dialoguesByWordId,
  getWordChars,
  getWordsForUnit,
  sentencesById,
  sentencesByWordId,
  unitsById,
} from '../services/hskCatalog';
import {
  countWordStatuses,
  getActiveErrorWordIds,
  getActiveStudyNotes,
  getDueReviewWordIds,
  type ShieldEvent,
} from '../services/progressionEngine';
import { ShieldBreakOverlay } from '../components/ShieldBreakOverlay';
import {
  ALL_SELECTABLE_EXERCISES,
  EXERCISE_TYPE_CATALOG,
  expandSelectableExercises,
  generateQuizSession,
  parsePinyinSyllables,
  selectPreviousUnitWords,
  selectSourceWords,
  type QuestionKind,
  type QuizFormatFilter,
  type QuizOption,
  type QuizQuestion,
  type QuizSource,
  type SelectableExerciseId,
} from '../services/quizGenerator';
import type {
  AttemptTelemetryInput,
  HskLevel,
  MasteryStatus,
  ProfileProgressState,
  ResponseTimingCategory,
} from '../types/learning';

interface ExercisesViewProps {
  progress: ProfileProgressState;
  pendingRequest: { source: QuizSource; format: QuizFormatFilter } | null;
  onConsumePendingRequest: () => void;
  onSessionActiveChange?: (active: boolean) => void;
  onAnswerWord: (
    wordId: number,
    isCorrect: boolean,
    kind?: string,
    telemetry?: AttemptTelemetryInput
  ) => { prevStatus: MasteryStatus; nextStatus: MasteryStatus; shieldEvent?: ShieldEvent };
  onCompleteSession: () => void;
  onOpenNotes: (noteId?: string | null) => void;
  onSaveNote: (input: {
    id: string;
    title: string;
    content: string;
    categoryId: string;
    level: HskLevel | 'all';
    pinned?: boolean;
  }) => void;
}

interface SessionOutcome {
  question: QuizQuestion;
  isCorrect: boolean;
  prevStatus: MasteryStatus;
  nextStatus: MasteryStatus;
  timingCategory?: ResponseTimingCategory;
  activeMs?: number;
}

const STATUS_NAMES: Record<MasteryStatus, string> = {
  0: 'Blanc',
  1: 'Rouge',
  2: 'Orange',
  3: 'Vert',
};

function isWordCompatibleWithKind(word: (typeof HSK_WORDS)[number], kind: QuestionKind): boolean {
  if (kind === 'char-build') {
    return Array.from(word.hanzi).length >= 2;
  }
  if (kind === 'tone-pick') {
    return parsePinyinSyllables(word) !== null;
  }
  if (kind === 'dialogue') {
    return (dialoguesByWordId.get(word.id)?.length ?? 0) > 0;
  }
  const sent = word.sentenceId ? sentencesById.get(word.sentenceId) : undefined;
  if (kind === 'sentence-cloze') {
    return Boolean(sent && sent.hanzi.includes(word.hanzi));
  }
  if (kind === 'sentence-order') {
    return Boolean(sent && sent.tokens.filter((t) => t.word.trim().length > 0).length >= 2);
  }
  return true;
}

const TONE_CHOICES: Array<{ tone: 0 | 1 | 2 | 3 | 4; label: string; name: string }> = [
  { tone: 1, label: '1 ˉ', name: '1er ton' },
  { tone: 2, label: '2 ˊ', name: '2e ton' },
  { tone: 3, label: '3 ˇ', name: '3e ton' },
  { tone: 4, label: '4 ˋ', name: '4e ton' },
  { tone: 0, label: 'Neutre ·', name: 'ton neutre' },
];

function renderHanziWithUnknownHighlight(text: string, maxLevel: number) {
  return Array.from(text).map((ch, idx) => {
    const entry = getCharGlossaryEntry(ch);
    if (entry && entry.level > maxLevel) {
      return (
        <span key={idx} className="char-unknown-orange">
          {ch}
        </span>
      );
    }
    return ch;
  });
}

export function ExercisesView({
  progress,
  pendingRequest,
  onConsumePendingRequest,
  onSessionActiveChange,
  onAnswerWord,
  onCompleteSession,
  onOpenNotes,
  onSaveNote,
}: ExercisesViewProps) {
  const [sourceMode, setSourceMode] = useState<'unit' | 'level' | 'due' | 'errors' | 'review' | 'adaptive'>('level');
  const [unitLevel, setUnitLevel] = useState<HskLevel>(1);
  const [selectedUnitId, setSelectedUnitId] = useState<string>(HSK_UNITS[0].id);
  const [interleaveUnit, setInterleaveUnit] = useState(false);
  const [selectedLevel, setSelectedLevel] = useState<HskLevel | 'all'>(1);
  const [selectedThemeIds, setSelectedThemeIds] = useState<string[]>(() =>
    CATEGORIES.map((c) => c.id)
  );
  const [selectedExercises, setSelectedExercises] = useState<SelectableExerciseId[]>(
    () => ALL_SELECTABLE_EXERCISES
  );
  const [lengthMode, setLengthMode] = useState<'unit-all' | '10' | '20' | '30'>('10');
  const [lastSessionConfig, setLastSessionConfig] = useState<{
    source: QuizSource;
    enabledKinds: QuestionKind[];
    count: number;
  } | null>(null);

  const notes = useMemo(() => getActiveStudyNotes(progress), [progress]);

  const [questions, setQuestions] = useState<QuizQuestion[]>([]);
  const [qIndex, setQIndex] = useState(0);
  const [selectedOptId, setSelectedOptId] = useState<string | null>(null);
  const [pickedTokens, setPickedTokens] = useState<number[]>([]);
  const [pickedTones, setPickedTones] = useState<Array<number | null>>([]);
  const [selectedLeftId, setSelectedLeftId] = useState<number | null>(null);
  const [selectedRightId, setSelectedRightId] = useState<number | null>(null);
  const [matchedIds, setMatchedIds] = useState<number[]>([]);
  const [mismatchPair, setMismatchPair] = useState<{ leftId: number; rightId: number } | null>(null);
  const [matchMistakes, setMatchMistakes] = useState(0);
  const [pairMistakeWordIds, setPairMistakeWordIds] = useState<number[]>([]);
  const mismatchTimerRef = useRef<number | null>(null);
  const [answeredCorrect, setAnsweredCorrect] = useState<boolean | null>(null);
  const [statusShift, setStatusShift] = useState<{ prev: MasteryStatus; next: MasteryStatus } | null>(null);
  const [shieldAnim, setShieldAnim] = useState<{ event: ShieldEvent; key: number } | null>(null);
  const [outcomes, setOutcomes] = useState<SessionOutcome[]>([]);
  const [skippedCount, setSkippedCount] = useState(0);
  const [playingPath, setPlayingPath] = useState<string | null>(null);
  const [showPromptPinyin, setShowPromptPinyin] = useState(false);
  const [formatsExpanded, setFormatsExpanded] = useState(false);

  const timerRef = useRef<{
    rawStartMs: number;
    activeAccumMs: number;
    activeSinceMs: number | null;
    wasInterrupted: boolean;
    interruptionCount: number;
    usedHint: boolean;
    audioReplays: number;
    hesitationActions: number;
  }>({
    rawStartMs: Date.now(),
    activeAccumMs: 0,
    activeSinceMs: Date.now(),
    wasInterrupted: false,
    interruptionCount: 0,
    usedHint: false,
    audioReplays: 0,
    hesitationActions: 0,
  });

  const isSessionActive = questions.length > 0 && qIndex < questions.length;
  useEffect(() => {
    onSessionActiveChange?.(isSessionActive);
  }, [isSessionActive, onSessionActiveChange]);

  useEffect(() => {
    return () => onSessionActiveChange?.(false);
  }, [onSessionActiveChange]);

  useEffect(() => {
    if (!isSessionActive) return;
    const now = Date.now();
    const isVisible = typeof document === 'undefined' ? true : !document.hidden;
    timerRef.current = {
      rawStartMs: now,
      activeAccumMs: 0,
      activeSinceMs: isVisible ? now : null,
      wasInterrupted: !isVisible,
      interruptionCount: 0,
      usedHint: false,
      audioReplays: 0,
      hesitationActions: 0,
    };

    const pauseTimer = () => {
      const t = timerRef.current;
      if (t.activeSinceMs !== null) {
        t.activeAccumMs += Math.max(0, Date.now() - t.activeSinceMs);
        t.activeSinceMs = null;
      }
      t.wasInterrupted = true;
      t.interruptionCount += 1;
    };

    const resumeTimer = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      const t = timerRef.current;
      if (t.activeSinceMs === null) {
        t.activeSinceMs = Date.now();
      }
    };

    const onVisibility = () => {
      if (document.hidden) pauseTimer();
      else resumeTimer();
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', pauseTimer);
    window.addEventListener('focus', resumeTimer);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', pauseTimer);
      window.removeEventListener('focus', resumeTimer);
    };
  }, [isSessionActive, qIndex, questions]);

  useEffect(() => {
    return audioPlayer.subscribe(setPlayingPath);
  }, []);

  useEffect(() => {
    return () => {
      if (mismatchTimerRef.current !== null) {
        window.clearTimeout(mismatchTimerRef.current);
      }
    };
  }, []);

  const resetInteractiveState = () => {
    if (mismatchTimerRef.current !== null) {
      window.clearTimeout(mismatchTimerRef.current);
      mismatchTimerRef.current = null;
    }
    setSelectedOptId(null);
    setPickedTokens([]);
    setPickedTones([]);
    setSelectedLeftId(null);
    setSelectedRightId(null);
    setMatchedIds([]);
    setMismatchPair(null);
    setMatchMistakes(0);
    setPairMistakeWordIds([]);
    setAnsweredCorrect(null);
    setStatusShift(null);
  };

  const errorIds = useMemo(() => getActiveErrorWordIds(progress), [progress]);
  const dueIds = useMemo(() => getDueReviewWordIds(progress), [progress]);

  const startSession = (
    source: QuizSource,
    fmt: QuizFormatFilter,
    count: number,
    enabledKinds?: QuestionKind[]
  ) => {
    const resolvedKinds = enabledKinds && enabledKinds.length > 0 ? enabledKinds : undefined;
    const generated = generateQuizSession({
      source,
      format: fmt,
      enabledKinds: resolvedKinds,
      count,
      allWords: HSK_WORDS,
      sentencesById,
      sentencesByWordId,
      dialoguesByWordId,
      progress,
    });
    setLastSessionConfig({
      source,
      enabledKinds: resolvedKinds || [],
      count,
    });
    setQuestions(generated);
    setQIndex(0);
    resetInteractiveState();
    setOutcomes([]);
    setSkippedCount(0);
    setShowPromptPinyin(false);
  };

  useEffect(() => {
    if (!pendingRequest) return;
    const { source, format: reqFormat } = pendingRequest;
    if (source.type === 'unit') {
      const targetUnit = unitsById.get(source.unitId);
      setSourceMode('unit');
      setInterleaveUnit(Boolean(source.interleave));
      if (targetUnit) {
        setUnitLevel(targetUnit.level);
        setSelectedUnitId(targetUnit.id);
      } else {
        setSelectedUnitId(source.unitId);
      }
      setLengthMode('unit-all');
    } else if (source.type === 'checkpoint') {
      setSourceMode('level');
      setSelectedLevel(source.level);
      if (lengthMode === 'unit-all') setLengthMode('20');
    } else if (source.type === 'series') {
      setSourceMode('level');
      setSelectedLevel(source.level);
      setSelectedThemeIds([source.categoryId]);
      if (lengthMode === 'unit-all') setLengthMode('30');
    } else if (source.type === 'category') {
      setSourceMode('level');
      setSelectedLevel(source.level);
      setSelectedThemeIds([source.categoryId]);
      if (lengthMode === 'unit-all') setLengthMode('10');
    } else if (source.type === 'level') {
      setSourceMode('level');
      setSelectedLevel(source.level);
      setSelectedThemeIds(
        source.categoryIds && source.categoryIds.length > 0
          ? source.categoryIds
          : CATEGORIES.map((c) => c.id)
      );
      if (lengthMode === 'unit-all') setLengthMode('10');
    } else if (source.type === 'due') {
      setSourceMode('due');
      if (lengthMode === 'unit-all') setLengthMode('20');
    } else if (source.type === 'errors') {
      setSourceMode('errors');
      if (lengthMode === 'unit-all') setLengthMode('10');
    } else {
      setSourceMode('review');
      if (lengthMode === 'unit-all') setLengthMode('10');
    }

    const resolvedExercises: SelectableExerciseId[] =
      reqFormat === 'audio'
        ? ['audio-to-pinyin', 'audio-to-hanzi', 'audio-to-fr']
        : reqFormat === 'vocab'
          ? ['hanzi-to-pinyin', 'hanzi-to-fr', 'fr-to-hanzi']
          : reqFormat === 'sentences'
            ? ['sentence-cloze', 'sentence-order', 'dialogue']
            : ALL_SELECTABLE_EXERCISES;

    setSelectedExercises(resolvedExercises);
    const kindsToRun = expandSelectableExercises(resolvedExercises);
    const compatible = selectSourceWords(source, HSK_WORDS, progress).filter((w) =>
      kindsToRun.some((k) => isWordCompatibleWithKind(w, k))
    );

    let autoCount: number;
    if (source.type === 'unit') {
      if (source.interleave) {
        const { sameTheme, otherEarlier } = selectPreviousUnitWords(source.unitId, HSK_WORDS);
        const reviewCompatible = [...sameTheme, ...otherEarlier].filter((w) =>
          kindsToRun.some((k) => isWordCompatibleWithKind(w, k))
        );
        const desiredReview = Math.min(
          reviewCompatible.length,
          Math.max(3, Math.round(compatible.length * 0.35))
        );
        autoCount = Math.max(
          compatible.length + desiredReview,
          Math.min(10, compatible.length + reviewCompatible.length)
        );
      } else {
        autoCount = compatible.length;
      }
    } else if (source.type === 'checkpoint') {
      autoCount = Math.min(compatible.length, Math.max(15, Math.min(25, source.unitIds.length * 3)));
    } else if (source.type === 'series') {
      autoCount = Math.min(compatible.length, 30);
    } else if (source.type === 'due' || source.type === 'errors') {
      autoCount = Math.min(compatible.length, 20);
    } else {
      autoCount = Math.min(compatible.length, 15);
    }

    if (compatible.length > 0 && autoCount > 0) {
      startSession(source, reqFormat, autoCount, kindsToRun);
    } else {
      setQuestions([]);
    }

    try {
      if (!/jsdom/i.test(window.navigator.userAgent)) {
        window.scrollTo?.({ top: 0 });
      }
    } catch {
      // ignore in headless test environments
    }
    onConsumePendingRequest();
  }, [pendingRequest]);

  const currentQuestion = questions[qIndex] || null;
  const sessionFinished = questions.length > 0 && qIndex >= questions.length;

  useEffect(() => {
    setShowPromptPinyin(false);
    resetInteractiveState();
    if (currentQuestion && currentQuestion.kind.startsWith('audio-to-')) {
      if (currentQuestion.audioPath) {
        audioPlayer.play(currentQuestion.audioPath, currentQuestion.word.hanzi);
      }
    }
  }, [currentQuestion?.uid]);

  const unitsForLevel = useMemo(
    () => HSK_UNITS.filter((u) => u.level === unitLevel),
    [unitLevel]
  );

  const activeUnitMeta = useMemo(
    () => unitsById.get(selectedUnitId) || unitsForLevel[0] || HSK_UNITS[0],
    [selectedUnitId, unitsForLevel]
  );

  const enabledKinds = useMemo(
    () => expandSelectableExercises(selectedExercises),
    [selectedExercises]
  );

  const candidateSource: QuizSource = useMemo(() => {
    if (sourceMode === 'unit') {
      return {
        type: 'unit',
        unitId: activeUnitMeta.id,
        interleave: interleaveUnit && activeUnitMeta.order > 1,
      };
    }
    if (sourceMode === 'level') {
      return {
        type: 'level',
        level: selectedLevel,
        categoryIds: selectedThemeIds,
      };
    }
    if (sourceMode === 'due') return { type: 'due' };
    if (sourceMode === 'errors') return { type: 'errors' };
    if (sourceMode === 'adaptive') return { type: 'adaptive' };
    return { type: 'review' };
  }, [sourceMode, activeUnitMeta.id, activeUnitMeta.order, interleaveUnit, selectedLevel, selectedThemeIds]);

  const candidatePool = useMemo(() => {
    if (sourceMode === 'level' && selectedThemeIds.length === 0) return [];
    return selectSourceWords(candidateSource, HSK_WORDS, progress);
  }, [sourceMode, selectedThemeIds.length, candidateSource, progress]);

  const compatiblePool = useMemo(() => {
    if (enabledKinds.length === 0) return [];
    return candidatePool.filter((w) => enabledKinds.some((k) => isWordCompatibleWithKind(w, k)));
  }, [candidatePool, enabledKinds]);

  const compatiblePrevPool = useMemo(() => {
    if (sourceMode !== 'unit' || !interleaveUnit || activeUnitMeta.order <= 1 || enabledKinds.length === 0) {
      return [];
    }
    const { sameTheme, otherEarlier } = selectPreviousUnitWords(activeUnitMeta.id, HSK_WORDS);
    return [...sameTheme, ...otherEarlier].filter((w) =>
      enabledKinds.some((k) => isWordCompatibleWithKind(w, k))
    );
  }, [sourceMode, interleaveUnit, activeUnitMeta.id, activeUnitMeta.order, enabledKinds]);

  const finalizeQuestionAnswer = (ok: boolean, audioText?: string) => {
    if (!currentQuestion) return;
    const t = timerRef.current;
    const now = Date.now();
    const activeMs =
      t.activeAccumMs + (t.activeSinceMs !== null ? Math.max(0, now - t.activeSinceMs) : 0);
    const telemetry: AttemptTelemetryInput = {
      activeResponseMs: activeMs,
      rawElapsedMs: Math.max(0, now - t.rawStartMs),
      wasInterrupted: t.wasInterrupted,
      interruptionCount: t.interruptionCount,
      usedHint: t.usedHint,
      audioReplays: t.audioReplays,
      hesitationActions: t.hesitationActions,
    };
    const timing = evaluateResponseTiming(currentQuestion.kind, telemetry);

    setAnsweredCorrect(ok);
    const { prevStatus, nextStatus, shieldEvent } = onAnswerWord(
      currentQuestion.word.id,
      ok,
      currentQuestion.kind,
      telemetry
    );
    setStatusShift({ prev: prevStatus, next: nextStatus });
    if (shieldEvent) {
      setShieldAnim({ event: shieldEvent, key: Date.now() });
    }
    setOutcomes((prev) => [
      ...prev,
      {
        question: currentQuestion,
        isCorrect: ok,
        prevStatus,
        nextStatus,
        timingCategory: timing.category,
        activeMs: timing.isTimeValid ? timing.activeMs : undefined,
      },
    ]);
    if (currentQuestion.audioPath) {
      audioPlayer.play(currentQuestion.audioPath, audioText ?? currentQuestion.word.hanzi);
    }
  };

  const handleSelectOption = (opt: QuizOption) => {
    if (answeredCorrect !== null || !currentQuestion) return;
    setSelectedOptId(opt.id);
    finalizeQuestionAnswer(opt.isCorrect);
  };

  const handleValidateSentenceOrder = () => {
    if (answeredCorrect !== null || !currentQuestion || !currentQuestion.shuffledTokens || !currentQuestion.orderedTokens) return;
    const built = pickedTokens.map((idx) => currentQuestion.shuffledTokens![idx]).join('');
    const expected = currentQuestion.orderedTokens.join('');
    finalizeQuestionAnswer(built === expected, currentQuestion.sentence?.hanzi);
  };

  const handleValidateCharBuild = () => {
    if (answeredCorrect !== null || !currentQuestion || !currentQuestion.shuffledTokens || !currentQuestion.orderedTokens) return;
    const built = pickedTokens.map((idx) => currentQuestion.shuffledTokens![idx]).join('');
    const expected = currentQuestion.orderedTokens.join('');
    finalizeQuestionAnswer(built === expected);
  };

  const handleValidateTonePick = () => {
    if (answeredCorrect !== null || !currentQuestion || !currentQuestion.toneSyllables) return;
    const ok = currentQuestion.toneSyllables.every((s, idx) => pickedTones[idx] === s.correctTone);
    finalizeQuestionAnswer(ok);
  };

  const resolvePairAttempt = (leftId: number, rightId: number) => {
    if (answeredCorrect !== null || !currentQuestion || !currentQuestion.matchPairs) return;
    if (mismatchTimerRef.current !== null) {
      window.clearTimeout(mismatchTimerRef.current);
      mismatchTimerRef.current = null;
    }
    setMismatchPair(null);

    if (leftId === rightId) {
      if (matchedIds.includes(leftId)) return;
      const nextMatched = [...matchedIds, leftId];
      setMatchedIds(nextMatched);
      setSelectedLeftId(null);
      setSelectedRightId(null);

      const matchedItem = currentQuestion.matchPairs.leftOrder.find((it) => it.wordId === leftId);
      if (matchedItem?.audio) {
        audioPlayer.play(matchedItem.audio, matchedItem.hanzi);
      }

      if (nextMatched.length === currentQuestion.matchPairs.leftOrder.length) {
        for (const pairItem of currentQuestion.matchPairs.leftOrder) {
          if (pairItem.wordId === currentQuestion.word.id) continue;
          const hadMistake = pairMistakeWordIds.includes(pairItem.wordId);
          onAnswerWord(pairItem.wordId, !hadMistake, currentQuestion.kind);
        }
        finalizeQuestionAnswer(matchMistakes === 0);
      }
    } else {
      setMatchMistakes((m) => m + 1);
      setPairMistakeWordIds((prev) => (prev.includes(leftId) ? prev : [...prev, leftId]));
      setSelectedLeftId(null);
      setSelectedRightId(null);
      setMismatchPair({ leftId, rightId });
      mismatchTimerRef.current = window.setTimeout(() => {
        setMismatchPair(null);
        mismatchTimerRef.current = null;
      }, 550);
    }
  };

  const handleNextQuestion = () => {
    const nextIdx = qIndex + 1;
    setQIndex(nextIdx);
    resetInteractiveState();
    if (nextIdx >= questions.length) {
      onCompleteSession();
    }
  };

  const handleSkipQuestion = () => {
    if (answeredCorrect !== null || !currentQuestion) return;
    audioPlayer.stop();
    setSkippedCount((c) => c + 1);
    handleNextQuestion();
  };

  if (sessionFinished) {
    const score = outcomes.filter((o) => o.isCorrect).length;
    const wrongOutcomes = outcomes.filter((o) => !o.isCorrect);

    return (
      <div className="quiz-shell surface-panel">
        <h1 className="page-title">Bilan de la session</h1>
        <p className="fr-lead tabular-num">
          Score : {score} sur {outcomes.length} (
          {outcomes.length > 0 ? Math.round((score / outcomes.length) * 100) : 100} %)
          {skippedCount > 0
            ? ` · ${skippedCount} phrase${skippedCount > 1 ? 's' : ''} passée${skippedCount > 1 ? 's' : ''} (0 impact)`
            : ''}
        </p>

        <div className="divider-band">
          <h2 className="section-heading">Évolution des mots</h2>
          <div className="word-chip-list">
            {outcomes.map((o) => (
              <div
                key={o.question.uid}
                className={`word-chip status-${o.nextStatus}`}
              >
                <span className="word-chip-hanzi">{o.question.word.hanzi}</span>
                <span>{o.question.word.fr}</span>
                <span>
                  ({STATUS_NAMES[o.prevStatus]} vers {STATUS_NAMES[o.nextStatus]})
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="toolbar-row section-gap">
          {lastSessionConfig && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() =>
                startSession(
                  lastSessionConfig.source,
                  'mix',
                  lastSessionConfig.count,
                  lastSessionConfig.enabledKinds
                )
              }
            >
              Refaire avec ces réglages
            </button>
          )}
          <button type="button" className="btn" onClick={() => setQuestions([])}>
            Modifier les exercices
          </button>
          {wrongOutcomes.length > 0 && (
            <button
              type="button"
              className="btn"
              onClick={() =>
                startSession(
                  { type: 'errors' },
                  'mix',
                  Math.max(10, wrongOutcomes.length),
                  lastSessionConfig?.enabledKinds
                )
              }
            >
              <RotateCcw size={15} />
              <span>Rejouer mes erreurs ({wrongOutcomes.length})</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  if (currentQuestion) {
    const ratio = (qIndex + (answeredCorrect !== null ? 1 : 0)) / questions.length;
    const activeSource = lastSessionConfig?.source;
    const activeSourceLabel = activeSource
      ? activeSource.type === 'unit'
        ? `${unitsById.get(activeSource.unitId)?.title || 'Palier'}${activeSource.interleave ? ' + rappel' : ''}`
        : activeSource.type === 'checkpoint'
          ? activeSource.label
          : activeSource.type === 'series'
          ? `Série ${categoriesById.get(activeSource.categoryId)?.short || activeSource.categoryId} (HSK ${activeSource.level})`
          : activeSource.type === 'due'
            ? 'À réviser (SRS)'
            : activeSource.type === 'errors'
              ? 'Erreurs passées'
              : activeSource.type === 'category'
                ? categoriesById.get(activeSource.categoryId)?.short || 'Thème'
                : activeSource.type === 'level'
                  ? activeSource.level === 'all'
                    ? 'HSK 1 à 3'
                    : `HSK ${activeSource.level}`
                  : activeSource.type === 'adaptive'
                    ? 'Parcours personnalisé (IA)'
                    : 'Mes acquis'
      : null;

    const activeTextsForGlossary =
      currentQuestion.kind === 'dialogue' && currentQuestion.dialogue
        ? [
            currentQuestion.dialogue.speakerA.hanzi,
            currentQuestion.dialogue.speakerB.hanzi,
            ...currentQuestion.dialogue.distractors.map((d) => d.hanzi),
          ]
        : currentQuestion.kind === 'sentence-cloze' || currentQuestion.kind === 'sentence-order'
          ? [currentQuestion.promptMain, currentQuestion.sentence?.hanzi || '']
          : [];

    const outOfLevelChars =
      activeTextsForGlossary.length > 0
        ? getOutOfLevelChars(activeTextsForGlossary, currentQuestion.word.level)
        : [];
    const hasOutOfLevel = outOfLevelChars.length > 0;

    return (
      <div className="quiz-shell">
        {shieldAnim && (
          <ShieldBreakOverlay
            event={shieldAnim.event}
            triggerKey={shieldAnim.key}
            onDone={() => setShieldAnim(null)}
          />
        )}
        <div className="level-row-head quiz-top-bar">
          <button type="button" className="btn btn-sm" onClick={() => setQuestions([])}>
            Quitter la session
          </button>
          {activeSourceLabel && <span className="status-badge">{activeSourceLabel}</span>}
          <span className="tabular-num page-desc">
            Question {qIndex + 1} sur {questions.length}
          </span>
        </div>

        <div className="meter-track" style={{ margin: '12px 0 20px' }}>
          <div className="meter-fill" style={{ transform: `scaleX(${ratio})` }} />
        </div>

        <article className="surface-panel">
          {currentQuestion.kind !== 'pair-match' &&
            currentQuestion.kind !== 'dialogue' &&
            !currentQuestion.kind.startsWith('audio-to-') && (
              <h2
                className={
                  currentQuestion.kind === 'fr-to-hanzi' ||
                  currentQuestion.kind === 'sentence-order' ||
                  currentQuestion.kind === 'char-build'
                    ? 'fr-lead'
                    : currentQuestion.kind === 'sentence-cloze'
                      ? 'sentence-hanzi'
                      : 'hanzi-hero'
                }
              >
                {currentQuestion.kind === 'sentence-cloze' && hasOutOfLevel
                  ? renderHanziWithUnknownHighlight(currentQuestion.promptMain, currentQuestion.word.level)
                  : currentQuestion.promptMain}
              </h2>
            )}

          <p className="page-desc">{currentQuestion.promptTitle}</p>

          {currentQuestion.kind === 'dialogue' && currentQuestion.dialogue && (
            <div className="dialogue-stage">
              <span className="status-badge dialogue-context-badge">
                Situation : {currentQuestion.dialogue.contextFr}
              </span>
              {(['A', 'B'] as const).map((turnKey) => {
                const d = currentQuestion.dialogue!;
                const turn = turnKey === 'A' ? d.speakerA : d.speakerB;
                const isMissing = d.missingTurn === turnKey;
                const showPinyinInBubble =
                  hasOutOfLevel || !currentQuestion.hintPinyin || showPromptPinyin || answeredCorrect !== null;

                return (
                  <div
                    key={turnKey}
                    className={`dialogue-bubble ${turnKey === 'A' ? 'is-speaker-a' : 'is-speaker-b'}`}
                  >
                    <span className="dialogue-speaker">{turn.label}</span>
                    {isMissing && answeredCorrect === null ? (
                      <div className="dialogue-missing-placeholder">
                        {turnKey === 'B'
                          ? '？ À toi de répondre…'
                          : '？ Choisis la réplique d’ouverture…'}
                      </div>
                    ) : (
                      <>
                        <div className="dialogue-hanzi">
                          {hasOutOfLevel
                            ? renderHanziWithUnknownHighlight(turn.hanzi, currentQuestion.word.level)
                            : turn.hanzi}
                        </div>
                        {(isMissing || showPinyinInBubble) && (
                          <div className="dialogue-pinyin">{turn.pinyin}</div>
                        )}
                        {answeredCorrect !== null && (
                          <div className="dialogue-fr">{turn.fr}</div>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {(currentQuestion.promptSub || currentQuestion.hintPinyin) &&
            currentQuestion.kind !== 'hanzi-to-pinyin' &&
            (currentQuestion.kind === 'sentence-order' || currentQuestion.hintPinyin ? (
              <div className="toolbar-row" style={{ marginTop: 8 }}>
                {!(hasOutOfLevel && currentQuestion.kind !== 'dialogue') && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-expanded={showPromptPinyin}
                    onClick={() => {
                      if (!showPromptPinyin) {
                        timerRef.current.usedHint = true;
                      }
                      setShowPromptPinyin((v) => !v);
                    }}
                  >
                    {showPromptPinyin ? <EyeOff size={14} /> : <Eye size={14} />}
                    <span>{showPromptPinyin ? 'Masquer le pinyin' : 'Afficher le pinyin'}</span>
                  </button>
                )}
                {(showPromptPinyin || hasOutOfLevel) && currentQuestion.kind !== 'dialogue' && (
                  <span className="sentence-pinyin">
                    {currentQuestion.hintPinyin || currentQuestion.promptSub}
                  </span>
                )}
              </div>
            ) : currentQuestion.kind !== 'dialogue' ? (
              <p className="page-desc">{currentQuestion.promptSub}</p>
            ) : null)}

          {hasOutOfLevel && (
            <div className="unknown-chars-glossary" aria-label="Lexique des caractères hors niveau">
              <div className="unknown-chars-glossary-title">
                Aide — Caractères hors HSK {currentQuestion.word.level} :
              </div>
              <div className="unknown-chars-glossary-list">
                {outOfLevelChars.map((entry) => (
                  <span key={entry.char} className="unknown-chars-glossary-item">
                    <span className="char-unknown-orange">{entry.char}</span>
                    <span className="unknown-chars-glossary-pinyin">{entry.pinyin}</span>
                    <span>: {entry.fr}</span>
                  </span>
                ))}
              </div>
            </div>
          )}

          {currentQuestion.audioPath && (
            <div className="toolbar-row" style={{ marginTop: 12 }}>
              <button
                type="button"
                className={`icon-audio-btn ${playingPath === currentQuestion.audioPath ? 'is-playing' : ''}`}
                onClick={() => {
                  timerRef.current.audioReplays += 1;
                  audioPlayer.play(currentQuestion.audioPath!, currentQuestion.word.hanzi);
                }}
              >
                <Volume2 size={16} />
                <span>Écouter la piste MP3</span>
              </button>
            </div>
          )}

          {currentQuestion.kind === 'true-false' && currentQuestion.tfStatement && (
            <div className="tf-statement-card">
              <span className="tf-statement-label">
                {currentQuestion.tfStatement.mode === 'fr' ? 'Traduction proposée' : 'Pinyin proposé'}
              </span>
              <strong className="tf-statement-value">{currentQuestion.tfStatement.proposed}</strong>
            </div>
          )}

          {currentQuestion.options && (
            <div
              className={`quiz-options-grid ${
                currentQuestion.kind === 'true-false'
                  ? 'is-true-false'
                  : currentQuestion.kind !== 'dialogue' && !currentQuestion.kind.endsWith('-to-fr')
                    ? 'is-compact-2col'
                    : ''
              }`}
            >
              {currentQuestion.options.map((opt) => {
                let stateClass = '';
                if (answeredCorrect !== null) {
                  if (opt.isCorrect) stateClass = 'is-correct';
                  else if (selectedOptId === opt.id) stateClass = 'is-wrong';
                }
                return (
                  <button
                    key={opt.id}
                    type="button"
                    className={`quiz-option-btn ${stateClass}`}
                    disabled={answeredCorrect !== null}
                    onClick={() => handleSelectOption(opt)}
                  >
                    <span
                      className={
                        currentQuestion.kind === 'dialogue'
                          ? 'dialogue-option-hanzi'
                          : currentQuestion.kind.endsWith('-to-fr') ||
                              currentQuestion.kind.endsWith('-to-pinyin') ||
                              currentQuestion.kind === 'true-false'
                            ? 'fr-lead'
                            : 'quiz-option-hanzi'
                      }
                    >
                      {currentQuestion.kind === 'dialogue' && hasOutOfLevel
                        ? renderHanziWithUnknownHighlight(opt.label, currentQuestion.word.level)
                        : opt.label}
                    </span>
                    {answeredCorrect === null &&
                      currentQuestion.kind === 'dialogue' &&
                      hasOutOfLevel &&
                      opt.pinyin && (
                        <span className="dialogue-option-pinyin">{opt.pinyin}</span>
                      )}
                    {answeredCorrect !== null && opt.sublabel && (
                      <span className="page-desc">{opt.sublabel}</span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {currentQuestion.kind === 'char-build' &&
            currentQuestion.orderedTokens &&
            currentQuestion.shuffledTokens && (
              <div>
                <div className="char-slots-tray" aria-label="Mot composé">
                  {currentQuestion.orderedTokens.map((_, pos) => {
                    const tokIdx = pickedTokens[pos];
                    if (tokIdx !== undefined) {
                      const slotState =
                        answeredCorrect === null
                          ? ''
                          : answeredCorrect
                            ? 'is-correct'
                            : 'is-wrong';
                      return (
                        <button
                          key={`slot-${pos}`}
                          type="button"
                          className={`char-slot-btn is-filled ${slotState}`}
                          disabled={answeredCorrect !== null}
                          onClick={() => setPickedTokens((prev) => prev.filter((__, p) => p !== pos))}
                        >
                          {currentQuestion.shuffledTokens![tokIdx]}
                        </button>
                      );
                    }
                    return (
                      <span key={`slot-${pos}`} className="char-slot-placeholder">
                        _
                      </span>
                    );
                  })}
                </div>

                <div className="token-bank">
                  {currentQuestion.shuffledTokens.map((tok, idx) => {
                    const used = pickedTokens.includes(idx);
                    return (
                      <button
                        key={`${tok}-${idx}`}
                        type="button"
                        className={`token-chip ${used ? 'is-used' : ''}`}
                        disabled={
                          used ||
                          answeredCorrect !== null ||
                          pickedTokens.length >= currentQuestion.orderedTokens!.length
                        }
                        onClick={() => setPickedTokens((prev) => [...prev, idx])}
                      >
                        {tok}
                      </button>
                    );
                  })}
                </div>

                {answeredCorrect === null && (
                  <div className="toolbar-row section-gap">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={pickedTokens.length !== currentQuestion.orderedTokens.length}
                      onClick={handleValidateCharBuild}
                    >
                      Valider le mot
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setPickedTokens([])}
                    >
                      Effacer
                    </button>
                  </div>
                )}
              </div>
            )}

          {currentQuestion.kind === 'tone-pick' && currentQuestion.toneSyllables && (
            <div>
              <div className="tone-syllables-list">
                {currentQuestion.toneSyllables.map((syll, sIdx) => (
                  <div key={`${syll.hanziSegment}-${sIdx}`} className="tone-syllable-row">
                    <div className="tone-syllable-head">
                      <span className="tone-syll-hanzi">{syll.hanziSegment}</span>
                      <span className="tone-syll-base">
                        {answeredCorrect !== null ? syll.raw : syll.base}
                      </span>
                    </div>
                    <div className="tone-choices-row" role="group" aria-label={`Ton de ${syll.base}`}>
                      {TONE_CHOICES.map(({ tone, label, name }) => {
                        const selected = pickedTones[sIdx] === tone;
                        let stateClass = selected ? 'is-selected' : '';
                        if (answeredCorrect !== null) {
                          if (syll.correctTone === tone) stateClass = 'is-correct';
                          else if (selected) stateClass = 'is-wrong';
                          else stateClass = '';
                        }
                        return (
                          <button
                            key={tone}
                            type="button"
                            className={`tone-choice-btn ${stateClass}`}
                            aria-label={`${syll.base} ${name}`}
                            aria-pressed={selected}
                            disabled={answeredCorrect !== null}
                            onClick={() =>
                              setPickedTones((prev) => {
                                const next = [...prev];
                                next[sIdx] = tone;
                                return next;
                              })
                            }
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>

              {answeredCorrect === null && (
                <div className="toolbar-row section-gap">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={currentQuestion.toneSyllables.some(
                      (_, idx) => pickedTones[idx] === null || pickedTones[idx] === undefined
                    )}
                    onClick={handleValidateTonePick}
                  >
                    Valider les tons
                  </button>
                </div>
              )}
            </div>
          )}

          {currentQuestion.kind === 'pair-match' && currentQuestion.matchPairs && (
            <div>
              <p className="page-desc tabular-num" style={{ marginTop: 8 }}>
                Paires reliées : {matchedIds.length} sur {currentQuestion.matchPairs.leftOrder.length}
                {matchMistakes > 0
                  ? ` · ${matchMistakes} erreur${matchMistakes > 1 ? 's' : ''}`
                  : ''}
              </p>

              <div className="pair-match-board">
                <div className="pair-match-col" role="group" aria-label="Mots chinois">
                  {currentQuestion.matchPairs.leftOrder.map((item) => {
                    const isMatched = matchedIds.includes(item.wordId);
                    const isSelected = selectedLeftId === item.wordId;
                    const isMismatch = mismatchPair?.leftId === item.wordId;
                    const isPlaying = playingPath === item.audio;
                    const stateClass = isMatched
                      ? 'is-matched'
                      : isMismatch
                        ? 'is-mismatch'
                        : isSelected
                          ? 'is-selected'
                          : '';
                    return (
                      <button
                        key={`left-${item.wordId}`}
                        type="button"
                        className={`pair-match-btn is-hanzi ${stateClass} ${isPlaying ? 'is-playing' : ''}`}
                        disabled={isMatched || answeredCorrect !== null}
                        aria-pressed={isSelected}
                        onClick={() => {
                          if (isMatched || answeredCorrect !== null) return;
                          if (selectedLeftId === item.wordId) {
                            setSelectedLeftId(null);
                          } else if (selectedRightId !== null) {
                            if (item.audio) {
                              audioPlayer.play(item.audio, item.hanzi);
                            }
                            resolvePairAttempt(item.wordId, selectedRightId);
                          } else {
                            if (item.audio) {
                              audioPlayer.play(item.audio, item.hanzi);
                            }
                            setSelectedLeftId(item.wordId);
                          }
                        }}
                      >
                        <span className="pair-match-hanzi-row">
                          <span>{item.hanzi}</span>
                          <Volume2 size={14} aria-hidden="true" className="pair-match-audio-icon" />
                        </span>
                        {isMatched && <span className="pair-match-sub">{item.pinyin}</span>}
                      </button>
                    );
                  })}
                </div>

                <div className="pair-match-col" role="group" aria-label="Traductions françaises">
                  {currentQuestion.matchPairs.rightOrder.map((item) => {
                    const isMatched = matchedIds.includes(item.wordId);
                    const isSelected = selectedRightId === item.wordId;
                    const isMismatch = mismatchPair?.rightId === item.wordId;
                    const stateClass = isMatched
                      ? 'is-matched'
                      : isMismatch
                        ? 'is-mismatch'
                        : isSelected
                          ? 'is-selected'
                          : '';
                    return (
                      <button
                        key={`right-${item.wordId}`}
                        type="button"
                        className={`pair-match-btn is-fr ${stateClass}`}
                        disabled={isMatched || answeredCorrect !== null}
                        aria-pressed={isSelected}
                        onClick={() => {
                          if (isMatched || answeredCorrect !== null) return;
                          if (selectedRightId === item.wordId) {
                            setSelectedRightId(null);
                          } else if (selectedLeftId !== null) {
                            resolvePairAttempt(selectedLeftId, item.wordId);
                          } else {
                            setSelectedRightId(item.wordId);
                          }
                        }}
                      >
                        <span>{item.fr}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {currentQuestion.kind === 'sentence-order' && currentQuestion.shuffledTokens && (
            <div>
              <div className="token-answer-tray" aria-label="Phrase construite">
                {pickedTokens.length === 0 ? (
                  <span className="page-desc">Clique sur les mots ci-dessous dans le bon ordre…</span>
                ) : (
                  pickedTokens.map((tokIdx, pos) => {
                    const tok = currentQuestion.shuffledTokens![tokIdx];
                    const posStateClass =
                      answeredCorrect === null
                        ? ''
                        : currentQuestion.orderedTokens?.[pos] === tok
                          ? 'is-correct'
                          : 'is-wrong';
                    return (
                      <button
                        key={`${tokIdx}-${pos}`}
                        type="button"
                        className={`token-chip ${posStateClass}`}
                        disabled={answeredCorrect !== null}
                        onClick={() => setPickedTokens((prev) => prev.filter((_, p) => p !== pos))}
                      >
                        {tok}
                      </button>
                    );
                  })
                )}
              </div>

              <div className="token-bank">
                {currentQuestion.shuffledTokens.map((tok, idx) => {
                  const used = pickedTokens.includes(idx);
                  return (
                    <button
                      key={`${tok}-${idx}`}
                      type="button"
                      className={`token-chip ${used ? 'is-used' : ''}`}
                      disabled={used || answeredCorrect !== null}
                      onClick={() => setPickedTokens((prev) => [...prev, idx])}
                    >
                      {tok}
                    </button>
                  );
                })}
              </div>

              {answeredCorrect === null && (
                <div className="toolbar-row section-gap">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={pickedTokens.length !== currentQuestion.shuffledTokens.length}
                    onClick={handleValidateSentenceOrder}
                  >
                    Valider la phrase
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setPickedTokens([])}
                  >
                    Effacer
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={handleSkipQuestion}
                    title="Passer cette phrase sans aucun impact sur ta série ni ta progression"
                  >
                    Passer la phrase
                  </button>
                </div>
              )}
            </div>
          )}

          {answeredCorrect !== null && (
            <div className={`alert-banner section-gap quiz-feedback-dock ${answeredCorrect ? 'is-success' : 'is-error'}`}>
              <div className="level-row-head">
                <div className="toolbar-row" style={{ marginBottom: 0 }}>
                  {answeredCorrect ? <CheckCircle2 size={18} /> : <XCircle size={18} />}
                  <strong>
                    {answeredCorrect ? 'Bonne réponse' : 'À retravailler'} : {currentQuestion.word.hanzi} ({currentQuestion.word.pinyin}) = {currentQuestion.word.fr}
                  </strong>
                </div>
                {statusShift && (
                  <span className={`status-badge status-${statusShift.next}`}>
                    {STATUS_NAMES[statusShift.prev]} vers {STATUS_NAMES[statusShift.next]}
                  </span>
                )}
              </div>
              {currentQuestion.kind === 'char-build' && (
                <div className="char-breakdown-hint">
                  {getWordChars(currentQuestion.word).map((ch) => (
                    <span key={ch.char} className="word-chip">
                      <span className="word-chip-hanzi">{ch.char}</span>
                      <span>
                        {ch.pinyin} — {ch.fr}
                      </span>
                    </span>
                  ))}
                </div>
              )}
              {(currentQuestion.sentence ||
                (currentQuestion.word.sentenceId
                  ? sentencesById.get(currentQuestion.word.sentenceId)
                  : undefined)) && (
                <ExampleSentenceBlock
                  sentence={
                    (currentQuestion.sentence ||
                      sentencesById.get(currentQuestion.word.sentenceId!))!
                  }
                  targetWord={currentQuestion.word}
                  playingPath={playingPath}
                  compact
                />
              )}
              <div style={{ marginTop: 12 }}>
                <button type="button" className="btn btn-primary" onClick={handleNextQuestion}>
                  {qIndex + 1 < questions.length ? 'Question suivante' : 'Voir le bilan'}
                </button>
              </div>
            </div>
          )}
        </article>
      </div>
    );
  }

  const unitWithInterleaveCount =
    compatiblePool.length +
    Math.min(
      compatiblePrevPool.length,
      Math.max(3, Math.round(compatiblePool.length * 0.35))
    );
  const effectiveUnitAllCount =
    interleaveUnit && activeUnitMeta.order > 1 && compatiblePrevPool.length > 0
      ? Math.max(
          unitWithInterleaveCount,
          Math.min(10, compatiblePool.length + compatiblePrevPool.length)
        )
      : compatiblePool.length;

  const rawCount =
    sourceMode === 'unit' && lengthMode === 'unit-all'
      ? effectiveUnitAllCount
      : lengthMode === 'unit-all'
        ? 10
        : Number(lengthMode);

  const effectiveCount =
    (sourceMode === 'due' || sourceMode === 'errors') && compatiblePool.length > 0
      ? Math.min(rawCount, compatiblePool.length * 2)
      : rawCount;

  const toggleTheme = (catId: string) => {
    setSelectedThemeIds((prev) =>
      prev.includes(catId) ? prev.filter((id) => id !== catId) : [...prev, catId]
    );
  };

  const toggleExercise = (exId: SelectableExerciseId) => {
    setSelectedExercises((prev) =>
      prev.includes(exId) ? prev.filter((id) => id !== exId) : [...prev, exId]
    );
  };

  const handleLaunchConfigured = () => {
    if (compatiblePool.length === 0 || enabledKinds.length === 0) return;
    startSession(candidateSource, 'mix', effectiveCount, enabledKinds);
  };

  const handleCreateQuickNote = () => {
    const id = `note_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const catId = sourceMode === 'unit' ? activeUnitMeta.categoryId : selectedThemeIds[0] || 'general';
    const catLabel = categoriesById.get(catId)?.short || 'Général';
    onSaveNote({
      id,
      title: `Fiche ${catLabel}`,
      content: '# À retenir\n- **Mot** : ==signification ou astuce==',
      categoryId: catId,
      level: sourceMode === 'unit' ? activeUnitMeta.level : selectedLevel,
      pinned: false,
    });
    onOpenNotes(id);
  };

  const canLaunch =
    enabledKinds.length > 0 &&
    compatiblePool.length > 0 &&
    !(sourceMode === 'level' && selectedThemeIds.length === 0) &&
    !(sourceMode === 'due' && dueIds.length === 0) &&
    !(sourceMode === 'errors' && errorIds.length === 0);

  return (
    <div className="quiz-shell">
      <div className="page-head">
        <div>
          <h1 className="page-title">Centre d’exercices</h1>
          <p className="page-desc">
            Choisis un palier ou un niveau avec tes thèmes, puis coche exactement les types d’exercices à travailler.
          </p>
        </div>
      </div>

      <section className="surface-panel form-stack" style={{ marginBottom: 20 }}>
        <div>
          <p className="section-heading">1. Cible du quiz (Palier, Niveau & Thèmes)</p>
          <div className="seg-group" role="group" aria-label="Mode d'exercice">
            <button
              type="button"
              className={`seg-btn ${sourceMode === 'unit' ? 'is-active' : ''}`}
              onClick={() => {
                setSourceMode('unit');
                setLengthMode('unit-all');
              }}
            >
              Par palier
            </button>
            <button
              type="button"
              className={`seg-btn ${sourceMode === 'level' ? 'is-active' : ''}`}
              onClick={() => {
                setSourceMode('level');
                if (lengthMode === 'unit-all') setLengthMode('10');
              }}
            >
              Niveau & thèmes
            </button>
            <button
              type="button"
              className={`seg-btn ${sourceMode === 'due' ? 'is-active' : ''}`}
              onClick={() => {
                setSourceMode('due');
                if (lengthMode === 'unit-all') setLengthMode('20');
              }}
            >
              À réviser ({dueIds.length})
            </button>
            <button
              type="button"
              className={`seg-btn ${sourceMode === 'errors' ? 'is-active' : ''}`}
              onClick={() => {
                setSourceMode('errors');
                if (lengthMode === 'unit-all') setLengthMode('10');
              }}
            >
              Erreurs ({errorIds.length})
            </button>
            <button
              type="button"
              className={`seg-btn ${sourceMode === 'review' ? 'is-active' : ''}`}
              onClick={() => {
                setSourceMode('review');
                if (lengthMode === 'unit-all') setLengthMode('10');
              }}
            >
              Mes acquis
            </button>
            <button
              type="button"
              className={`seg-btn ${sourceMode === 'adaptive' ? 'is-active' : ''}`}
              onClick={() => {
                setSourceMode('adaptive');
                if (lengthMode === 'unit-all') setLengthMode('10');
              }}
            >
              Parcours IA
            </button>
          </div>
        </div>

        {sourceMode === 'unit' && (
          <div className="form-stack">
            <div className="seg-group" role="group" aria-label="Niveau des paliers">
              {([1, 2, 3] as HskLevel[]).map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  className={`seg-btn ${unitLevel === lvl ? 'is-active' : ''}`}
                  onClick={() => {
                    setUnitLevel(lvl);
                    const firstInLevel = HSK_UNITS.find((u) => u.level === lvl);
                    if (firstInLevel) setSelectedUnitId(firstInLevel.id);
                  }}
                >
                  HSK {lvl}
                </button>
              ))}
            </div>

            <div className="quiz-paliers-grid" role="group" aria-label="Choisir un palier">
              {unitsForLevel.map((u) => {
                const words = getWordsForUnit(u.id);
                const counts = countWordStatuses(words, progress);
                const cat = categoriesById.get(u.categoryId);
                const match = u.id.match(/-(\d+)$/);
                const pCode = `P${match ? match[1] : '1'}`;
                const isSelected = u.id === activeUnitMeta.id;
                return (
                  <button
                    key={u.id}
                    type="button"
                    aria-pressed={isSelected}
                    className={`quiz-palier-chip ${isSelected ? 'is-checked' : ''}`}
                    onClick={() => setSelectedUnitId(u.id)}
                  >
                    <strong>
                      {pCode} {cat ? cat.short : u.title}
                    </strong>
                    <span className="page-desc tabular-num">
                      {counts[3]}/{words.length} connus
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="alert-banner">
              <span>
                Palier sélectionné : <strong>HSK {activeUnitMeta.level} / {activeUnitMeta.title}</strong> ({candidatePool.length} mots)
              </span>
            </div>

            {activeUnitMeta.order > 1 && (
              <button
                type="button"
                aria-pressed={interleaveUnit}
                className={`quiz-exercise-toggle ${interleaveUnit ? 'is-checked' : ''}`}
                onClick={() => setInterleaveUnit((v) => !v)}
              >
                <span className="quiz-check-box" aria-hidden="true">
                  {interleaveUnit && <Check size={12} />}
                </span>
                <span>
                  <strong>Mélanger ~30 % de rappel des paliers précédents</strong>
                  <span className="page-desc" style={{ display: 'block' }}>
                    Inclut des mots déjà vus (même thème en priorité) et tes erreurs pour éviter le par cœur en boucle
                  </span>
                </span>
              </button>
            )}
          </div>
        )}

        {sourceMode === 'level' && (
          <div className="form-stack">
            <div className="seg-group" role="group" aria-label="Niveau HSK cible">
              {([1, 2, 3, 'all'] as const).map((lvl) => (
                <button
                  key={String(lvl)}
                  type="button"
                  className={`seg-btn ${selectedLevel === lvl ? 'is-active' : ''}`}
                  onClick={() => setSelectedLevel(lvl)}
                >
                  {lvl === 'all' ? 'HSK 1 à 3' : `HSK ${lvl}`}
                </button>
              ))}
            </div>

            <div className="level-row-head" style={{ marginBottom: 0 }}>
              <span className="field-label">
                Thèmes inclus ({selectedThemeIds.length} sur {CATEGORIES.length})
              </span>
              <div className="toolbar-row" style={{ marginBottom: 0 }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setSelectedThemeIds(CATEGORIES.map((c) => c.id))}
                >
                  Tous les thèmes
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setSelectedThemeIds([])}
                >
                  Aucun
                </button>
              </div>
            </div>

            <div className="quiz-themes-grid" role="group" aria-label="Thèmes du quiz">
              {CATEGORIES.map((c) => {
                const checked = selectedThemeIds.includes(c.id);
                return (
                  <button
                    key={c.id}
                    type="button"
                    aria-pressed={checked}
                    className={`quiz-check-chip ${checked ? 'is-checked' : ''}`}
                    onClick={() => toggleTheme(c.id)}
                  >
                    {checked && <Check size={13} aria-hidden="true" />}
                    <span>{c.short}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {sourceMode === 'due' && dueIds.length === 0 && (
          <div className="alert-banner is-success">
            <Clock size={15} style={{ verticalAlign: 'middle', marginRight: 6 }} />
            <span>Tous tes mots vus sont à jour ! Aucun mot en attente de révision espacée pour l’instant.</span>
          </div>
        )}

        {sourceMode === 'errors' && errorIds.length === 0 && (
          <div className="alert-banner is-success">
            <AlertTriangle size={15} style={{ verticalAlign: 'middle', marginRight: 6 }} />
            <span>Aucune erreur passée en attente de révision pour ce profil.</span>
          </div>
        )}

        <div className="quiz-quick-start-bar mobile-only">
          <button
            type="button"
            className="btn btn-primary quiz-quick-start-btn"
            aria-label="Lancer rapidement"
            disabled={!canLaunch}
            onClick={handleLaunchConfigured}
          >
            <Play size={16} />
            <span>Lancer la session ({effectiveCount} questions)</span>
          </button>
        </div>

        <div className="divider-band form-stack">
          <div className="level-row-head" style={{ marginBottom: 0 }}>
            <p className="section-heading" style={{ marginBottom: 0 }}>
              2. Types d’exercices à travailler
            </p>
            <span className="page-desc tabular-num">
              {selectedExercises.length} sur {EXERCISE_TYPE_CATALOG.length} actifs
            </span>
          </div>

          <button
            type="button"
            className="btn btn-sm quiz-formats-accordion-btn mobile-only"
            aria-expanded={formatsExpanded}
            onClick={() => setFormatsExpanded((v) => !v)}
          >
            <span>
              {formatsExpanded
                ? 'Masquer les 14 formats'
                : `Personnaliser les 14 formats (${selectedExercises.length}/${EXERCISE_TYPE_CATALOG.length})`}
            </span>
          </button>

          <div className={`quiz-exercises-collapse ${formatsExpanded ? 'is-expanded' : ''}`}>
            <div className="quiz-presets-row">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setSelectedExercises(ALL_SELECTABLE_EXERCISES);
                  setFormatsExpanded(true);
                }}
              >
                Tout cocher (Mix)
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setSelectedExercises(['audio-to-pinyin', 'audio-to-hanzi', 'audio-to-fr']);
                  setFormatsExpanded(true);
                }}
              >
                Audio uniquement
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setSelectedExercises(['sentence-cloze', 'sentence-order', 'dialogue']);
                  setFormatsExpanded(true);
                }}
              >
                Phrases uniquement
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setSelectedExercises(['hanzi-to-pinyin', 'hanzi-to-fr', 'fr-to-hanzi']);
                  setFormatsExpanded(true);
                }}
              >
                Caractères & Pinyin
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setSelectedExercises(['pair-match', 'char-build', 'tone-pick', 'true-false', 'dialogue']);
                  setFormatsExpanded(true);
                }}
              >
                Jeux & Défis
              </button>
            </div>

            <div className="quiz-exercises-grid" role="group" aria-label="Types d'exercices">
              {EXERCISE_TYPE_CATALOG.map((item) => {
                const checked = selectedExercises.includes(item.id);
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={checked}
                    className={`quiz-exercise-toggle ${checked ? 'is-checked' : ''}`}
                    onClick={() => toggleExercise(item.id)}
                  >
                    <span className="quiz-check-box" aria-hidden="true">
                      {checked && <Check size={12} />}
                    </span>
                    <span>
                      <strong>{item.label}</strong>
                      <span className="page-desc" style={{ display: 'block' }}>
                        {item.desc}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="divider-band form-stack">
          <span className="field-label">3. Nombre de questions</span>
          <div className="seg-group" role="group" aria-label="Nombre de questions">
            {sourceMode === 'unit' && (
              <button
                type="button"
                className={`seg-btn ${lengthMode === 'unit-all' ? 'is-active' : ''}`}
                onClick={() => setLengthMode('unit-all')}
              >
                {interleaveUnit && activeUnitMeta.order > 1
                  ? `Tout le palier + rappel (${effectiveUnitAllCount})`
                  : `Tout le palier (${compatiblePool.length})`}
              </button>
            )}
            {(['10', '20', '30'] as const).map((cnt) => (
              <button
                key={cnt}
                type="button"
                className={`seg-btn ${lengthMode === cnt ? 'is-active' : ''}`}
                onClick={() => setLengthMode(cnt)}
              >
                {cnt} questions
              </button>
            ))}
          </div>
        </div>

        {selectedExercises.length === 0 && (
          <div className="alert-banner is-error">
            <span>Coche au moins un type d’exercice pour démarrer le quiz.</span>
          </div>
        )}

        {sourceMode === 'level' && selectedThemeIds.length === 0 && (
          <div className="alert-banner is-error">
            <span>Sélectionne au moins un thème pour ce niveau HSK.</span>
          </div>
        )}

        {selectedExercises.length > 0 &&
          !(sourceMode === 'level' && selectedThemeIds.length === 0) &&
          candidatePool.length > 0 &&
          compatiblePool.length === 0 && (
            <div className="alert-banner is-error">
              <span>
                Aucun mot de cette sélection n’est compatible avec les formats cochés.
              </span>
            </div>
          )}

        <div>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!canLaunch}
            onClick={handleLaunchConfigured}
          >
            <Play size={16} />
            <span>Démarrer le quiz ({effectiveCount} questions)</span>
          </button>
        </div>
      </section>

      <section className="surface-panel form-stack">
        <div className="level-row-head">
          <div>
            <h2 className="section-heading" style={{ marginBottom: 4 }}>
              Mes petites fiches de notes
            </h2>
            <p className="page-desc">
              Choisis une fiche pour la relire ou ouvre le menu en haut à droite pendant tes leçons et exercices.
            </p>
          </div>
          <button type="button" className="btn btn-sm" onClick={handleCreateQuickNote}>
            <Plus size={14} />
            <span>Nouvelle fiche</span>
          </button>
        </div>

        {notes.length === 0 ? (
          <p className="page-desc">
            Aucune petite fiche créée pour l’instant. Crée une fiche pour noter des règles, du gras et du surlignage sur tes leçons.
          </p>
        ) : (
          <div className="notes-home-grid">
            {notes.slice(0, 6).map((n) => {
              const cat = categoriesById.get(n.categoryId);
              return (
                <button
                  key={n.id}
                  type="button"
                  className="note-home-tile"
                  onClick={() => onOpenNotes(n.id)}
                >
                  <strong>{n.title || 'Sans titre'}</strong>
                  <span className="page-desc">
                    {n.pinned ? 'Épinglée ' : ''}
                    {n.level !== 'all' ? `HSK ${n.level} ` : ''}
                    {cat ? cat.short : 'Général'}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
