import {
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  Eye,
  GraduationCap,
  Play,
  RotateCcw,
  Sparkles,
  Volume2,
  XCircle,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ExampleSentenceBlock } from '../components/ExampleSentenceBlock';
import type { DetailTarget } from '../components/WordDetailModal';
import { audioPlayer } from '../services/audioPlayer';
import { getOutOfLevelChars } from '../services/charGlossary';
import { HSK_UNITS, HSK_WORDS, categoriesById } from '../services/hskCatalog';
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
  pickRecommendedHsk1Unit,
  recordCompletedLessonInCheckpoint,
  type GeneratedLesson,
  type LessonCheckpointState,
  type LessonExerciseStep,
  type PinyinPolicy,
} from '../services/lessonGenerator';
import { countWordStatuses, getWordStatus } from '../services/progressionEngine';
import type { QuestionKind, QuizOption } from '../services/quizGenerator';
import type { MasteryStatus, ProfileId, ProfileProgressState } from '../types/learning';

interface LessonViewProps {
  profileId: ProfileId;
  progress: ProfileProgressState;
  autoStart?: boolean;
  onConsumeAutoStart?: () => void;
  onSessionActiveChange?: (active: boolean) => void;
  onDiscoverWord: (wordId: number) => void;
  onSetWordStatus: (wordId: number, status: MasteryStatus) => void;
  onAnswerWord: (
    wordId: number,
    isCorrect: boolean,
    kind: QuestionKind,
    capAtLearning: boolean
  ) => { prevStatus: MasteryStatus; nextStatus: MasteryStatus };
  onCompleteSession: () => void;
  onNavigateDashboard: () => void;
  onOpenDetail: (target: DetailTarget) => void;
}

interface RetryItem {
  step: LessonExerciseStep;
  attempts: number;
  angleLabel: string;
}

interface WordRetryTracker {
  consecutiveOk: number;
  errors: number;
  previousKinds: QuestionKind[];
  previousPolicies: PinyinPolicy[];
}

const STATUS_LABEL: Record<MasteryStatus, string> = {
  0: 'À voir',
  1: 'Découvert',
  2: 'En cours',
  3: 'Connu 100 %',
};

const HSK1_UNITS = HSK_UNITS.filter((u) => u.level === 1);
const HSK1_WORDS = HSK_WORDS.filter((w) => w.level === 1);

export function LessonView({
  profileId,
  progress,
  autoStart = false,
  onConsumeAutoStart,
  onSessionActiveChange,
  onDiscoverWord,
  onSetWordStatus,
  onAnswerWord,
  onCompleteSession,
  onNavigateDashboard,
  onOpenDetail,
}: LessonViewProps) {
  const [playingPath, setPlayingPath] = useState<string | null>(null);

  useEffect(() => audioPlayer.subscribe(setPlayingPath), []);

  const [screen, setScreen] = useState<'hub' | 'running' | 'summary'>('hub');
  const [lesson, setLesson] = useState<GeneratedLesson | null>(null);
  const [checkpointState, setCheckpointState] = useState<LessonCheckpointState>(() =>
    loadLessonCheckpointState(profileId)
  );
  const [stepIdx, setStepIdx] = useState(0);
  const [retryQueue, setRetryQueue] = useState<RetryItem[]>([]);
  const [activeRetry, setActiveRetry] = useState<RetryItem | null>(null);
  const [firstTryCorrect, setFirstTryCorrect] = useState(0);
  const [initialStatuses, setInitialStatuses] = useState<Record<number, MasteryStatus>>({});

  // État d'interaction de l'exercice courant
  const [answeredCorrect, setAnsweredCorrect] = useState<boolean | null>(null);
  const [selectedOptId, setSelectedOptId] = useState<string | null>(null);
  const [showHintPinyin, setShowHintPinyin] = useState(false);
  const [pickedTokens, setPickedTokens] = useState<number[]>([]);
  const [pickedTones, setPickedTones] = useState<Record<number, number>>({});
  const [selectedLeftId, setSelectedLeftId] = useState<number | null>(null);
  const [matchedIds, setMatchedIds] = useState<number[]>([]);
  const [pairMistakes, setPairMistakes] = useState(0);
  const [pairMistakeWordIds, setPairMistakeWordIds] = useState<number[]>([]);
  const [mismatchPair, setMismatchPair] = useState<[number, number] | null>(null);

  const mismatchTimerRef = useRef<number | null>(null);
  const completedSessionRef = useRef(false);
  const retryTrackerRef = useRef<Map<number, WordRetryTracker>>(new Map());
  const retrySeqRef = useRef(0);

  const hsk1Counts = useMemo(() => countWordStatuses(HSK1_WORDS, progress), [progress]);
  const recommendedUnit = useMemo(
    () => pickRecommendedHsk1Unit(progress, profileId),
    [progress, profileId]
  );

  const resetExerciseState = () => {
    setAnsweredCorrect(null);
    setSelectedOptId(null);
    setShowHintPinyin(false);
    setPickedTokens([]);
    setPickedTones({});
    setSelectedLeftId(null);
    setMatchedIds([]);
    setPairMistakes(0);
    setPairMistakeWordIds([]);
    setMismatchPair(null);
    if (mismatchTimerRef.current !== null) {
      window.clearTimeout(mismatchTimerRef.current);
      mismatchTimerRef.current = null;
    }
  };

  useEffect(() => {
    setCheckpointState(loadLessonCheckpointState(profileId));
  }, [profileId]);

  const startLesson = (unitId?: string) => {
    const generated = generateHsk1Lesson({ progress, unitId, profileId });
    const snapshot: Record<number, MasteryStatus> = {};
    for (const w of generated.selection.allLessonWords) {
      snapshot[w.id] = getWordStatus(progress, w.id);
    }
    setInitialStatuses(snapshot);
    setLesson(generated);
    setStepIdx(0);
    setRetryQueue([]);
    setActiveRetry(null);
    retryTrackerRef.current = new Map();
    retrySeqRef.current = 0;
    setFirstTryCorrect(0);
    completedSessionRef.current = false;
    resetExerciseState();
    setScreen('running');
  };

  const startCheckpointQuiz = () => {
    const cp = loadLessonCheckpointState(profileId);
    const generated = generateLessonCheckpointQuiz({
      progress,
      profileId,
      wordIds: cp.recentWordIds,
      questionCount: CHECKPOINT_QUESTION_COUNT,
    });
    const snapshot: Record<number, MasteryStatus> = {};
    for (const w of generated.selection.allLessonWords) {
      snapshot[w.id] = getWordStatus(progress, w.id);
    }
    setInitialStatuses(snapshot);
    setLesson(generated);
    setStepIdx(0);
    setRetryQueue([]);
    setActiveRetry(null);
    retryTrackerRef.current = new Map();
    retrySeqRef.current = 0;
    setFirstTryCorrect(0);
    completedSessionRef.current = false;
    resetExerciseState();
    setScreen('running');
  };

  useEffect(() => {
    if (autoStart) {
      onConsumeAutoStart?.();
      const cp = loadLessonCheckpointState(profileId);
      if (cp.lessonsSinceCheckpoint >= CHECKPOINT_EVERY_LESSONS) {
        startCheckpointQuiz();
      } else {
        startLesson();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart]);

  useEffect(() => {
    onSessionActiveChange?.(screen === 'running');
  }, [screen, onSessionActiveChange]);

  useEffect(() => {
    return () => {
      onSessionActiveChange?.(false);
      if (mismatchTimerRef.current !== null) {
        window.clearTimeout(mismatchTimerRef.current);
      }
    };
  }, [onSessionActiveChange]);

  const currentStep =
    screen === 'running' && lesson
      ? activeRetry
        ? activeRetry.step
        : lesson.steps[stepIdx] ?? null
      : null;

  // Auto-découverte + audio sur une Fiche Découverte
  useEffect(() => {
    if (screen !== 'running' || !currentStep || currentStep.type !== 'teach') return;
    if (getWordStatus(progress, currentStep.word.id) === 0) {
      onDiscoverWord(currentStep.word.id);
    }
    void audioPlayer.play(currentStep.word.audio, currentStep.word.hanzi);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen, currentStep?.uid]);

  // Auto-lecture sur les questions audio
  useEffect(() => {
    if (screen !== 'running' || !currentStep || currentStep.type !== 'exercise') return;
    const q = currentStep.question;
    if (q.kind.startsWith('audio-to-') && q.audioPath) {
      void audioPlayer.play(q.audioPath, q.word.hanzi);
    }
  }, [screen, currentStep]);

  const finalizeExercise = (ok: boolean, audioText?: string) => {
    if (!currentStep || currentStep.type !== 'exercise' || !lesson) return;
    const q = currentStep.question;
    const wordId = q.word.id;
    setAnsweredCorrect(ok);

    const enqueueVariant = (forceHiddenPinyin: boolean, nextAttempts: number) => {
      const tracker = retryTrackerRef.current.get(wordId);
      if (!tracker) return;
      retrySeqRef.current += 1;
      const variant = buildRetryVariantStep({
        word: q.word,
        pool: lesson.selection.allLessonWords,
        previousKinds: tracker.previousKinds,
        previousPolicies: tracker.previousPolicies,
        forceHiddenPinyin,
        uidSuffix: String(retrySeqRef.current),
      });
      tracker.previousKinds.push(variant.step.question.kind);
      tracker.previousPolicies.push(variant.step.pinyinPolicy);
      setRetryQueue((prev) => [
        ...prev,
        { step: variant.step, attempts: nextAttempts, angleLabel: variant.angleLabel },
      ]);
    };

    if (!activeRetry) {
      const cap = lesson.startedUnseenIds.has(wordId);
      onAnswerWord(wordId, ok, q.kind, cap);
      if (ok) {
        setFirstTryCorrect((c) => c + 1);
      } else {
        const existing = retryTrackerRef.current.get(wordId);
        if (existing) {
          existing.consecutiveOk = 0;
          existing.errors += 1;
          existing.previousKinds.push(q.kind);
          existing.previousPolicies.push(currentStep.pinyinPolicy);
        } else {
          retryTrackerRef.current.set(wordId, {
            consecutiveOk: 0,
            errors: 1,
            previousKinds: [q.kind],
            previousPolicies: [currentStep.pinyinPolicy],
          });
          enqueueVariant(false, 1);
        }
      }
    } else {
      const tracker = retryTrackerRef.current.get(wordId) || {
        consecutiveOk: 0,
        errors: 1,
        previousKinds: [q.kind],
        previousPolicies: [currentStep.pinyinPolicy],
      };
      retryTrackerRef.current.set(wordId, tracker);

      if (ok) {
        tracker.consecutiveOk += 1;
        // Exige 2 bonnes réponses variées consécutives (la 2e sans pinyin) pour valider le mot
        if (tracker.consecutiveOk < 2) {
          enqueueVariant(true, activeRetry.attempts + 1);
        }
      } else {
        tracker.consecutiveOk = 0;
        tracker.errors += 1;
        enqueueVariant(false, activeRetry.attempts + 1);
      }
    }

    if (q.audioPath) {
      void audioPlayer.play(q.audioPath, audioText ?? q.word.hanzi);
    }
  };

  const finalizeCompletedLessonOrCheckpoint = () => {
    if (!lesson || completedSessionRef.current) return;
    completedSessionRef.current = true;
    onCompleteSession();
    if (lesson.isCheckpoint) {
      setCheckpointState(markCheckpointQuizCompleted(profileId));
    } else {
      setCheckpointState(
        recordCompletedLessonInCheckpoint(
          profileId,
          lesson.selection.allLessonWords.map((w) => w.id),
          lesson.selection.unit.id
        )
      );
    }
  };

  const handleAdvance = () => {
    if (!lesson) return;
    resetExerciseState();

    if (activeRetry) {
      if (retryQueue.length > 0) {
        const [nextRetry, ...rest] = retryQueue;
        setRetryQueue(rest);
        setActiveRetry(nextRetry);
      } else {
        setActiveRetry(null);
        finalizeCompletedLessonOrCheckpoint();
        setScreen('summary');
      }
      return;
    }

    if (stepIdx + 1 < lesson.steps.length) {
      setStepIdx((i) => i + 1);
      return;
    }

    if (retryQueue.length > 0) {
      const [firstRetry, ...rest] = retryQueue;
      setRetryQueue(rest);
      setActiveRetry(firstRetry);
      return;
    }

    finalizeCompletedLessonOrCheckpoint();
    setScreen('summary');
  };

  const handleSelectOption = (opt: QuizOption) => {
    if (answeredCorrect !== null) return;
    setSelectedOptId(opt.id);
    finalizeExercise(opt.isCorrect);
  };

  const handleValidateTokens = () => {
    if (
      answeredCorrect !== null ||
      !currentStep ||
      currentStep.type !== 'exercise' ||
      !currentStep.question.shuffledTokens ||
      !currentStep.question.orderedTokens
    ) {
      return;
    }
    const q = currentStep.question;
    const built = pickedTokens.map((idx) => q.shuffledTokens![idx]).join('');
    const expected = q.orderedTokens!.join('');
    finalizeExercise(built === expected, q.sentence?.hanzi);
  };

  const handleValidateTonePick = () => {
    if (
      answeredCorrect !== null ||
      !currentStep ||
      currentStep.type !== 'exercise' ||
      !currentStep.question.toneSyllables
    ) {
      return;
    }
    const ok = currentStep.question.toneSyllables.every(
      (s, idx) => pickedTones[idx] === s.correctTone
    );
    finalizeExercise(ok);
  };

  const resolvePairAttempt = (leftId: number, rightId: number) => {
    if (
      answeredCorrect !== null ||
      !currentStep ||
      currentStep.type !== 'exercise' ||
      !currentStep.question.matchPairs
    ) {
      return;
    }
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
      const totalPairs = currentStep.question.matchPairs.leftOrder.length;
      if (nextMatched.length === totalPairs) {
        if (!activeRetry && lesson) {
          for (const pairItem of currentStep.question.matchPairs.leftOrder) {
            if (pairItem.wordId === currentStep.question.word.id) continue;
            const hadMistake = pairMistakeWordIds.includes(pairItem.wordId);
            const cap = lesson.startedUnseenIds.has(pairItem.wordId);
            onAnswerWord(pairItem.wordId, !hadMistake, currentStep.question.kind, cap);
          }
        }
        finalizeExercise(pairMistakes === 0);
      }
    } else {
      setPairMistakes((m) => m + 1);
      setPairMistakeWordIds((prev) => (prev.includes(leftId) ? prev : [...prev, leftId]));
      setMismatchPair([leftId, rightId]);
      setSelectedLeftId(null);
      mismatchTimerRef.current = window.setTimeout(() => {
        setMismatchPair(null);
        mismatchTimerRef.current = null;
      }, 650);
    }
  };

  if (screen === 'hub') {
    const valveActive = hsk1Counts[1] > RED_BACKLOG_VALVE_THRESHOLD;
    const isCheckpointDue = checkpointState.lessonsSinceCheckpoint >= CHECKPOINT_EVERY_LESSONS;
    const lessonsProgressDisplay = Math.min(
      CHECKPOINT_EVERY_LESSONS,
      checkpointState.lessonsSinceCheckpoint
    );
    return (
      <div className="lesson-shell">
        <section className="surface-panel lesson-hero-card">
          <div className="lesson-hero-head">
            <div>
              <span className={`status-badge ${isCheckpointDue ? 'status-3' : 'status-2'}`}>
                {isCheckpointDue
                  ? `Bilan disponible · ${CHECKPOINT_EVERY_LESSONS} leçons terminées`
                  : `Leçon guidée · HSK 1`}
              </span>
              <h1 className="page-title" style={{ marginTop: 8 }}>
                {isCheckpointDue
                  ? `Grand Quiz Bilan (${CHECKPOINT_QUESTION_COUNT} questions)`
                  : recommendedUnit.title}
              </h1>
              <p className="page-desc">
                {isCheckpointDue
                  ? `Tu as enchaîné ${CHECKPOINT_EVERY_LESSONS} leçons (${checkpointState.recentWordIds.length} mots travaillés) : place au grand quiz récapitulatif avant le prochain cycle.`
                  : `Fiches découverte + 15 exercices progressifs (ancrage, usage en contexte, puis lecture sans pinyin).`}
              </p>
            </div>
            {isCheckpointDue ? (
              <button
                type="button"
                className="btn btn-primary is-hero-cta"
                onClick={startCheckpointQuiz}
              >
                <Play size={16} />
                <span>Lancer le Grand Quiz ({CHECKPOINT_QUESTION_COUNT} questions)</span>
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary is-hero-cta"
                onClick={() => startLesson(recommendedUnit.id)}
              >
                <Play size={16} />
                <span>Commencer la leçon (15 exercices)</span>
              </button>
            )}
          </div>

          <div className="lesson-stats-row">
            <span className={`status-badge ${isCheckpointDue ? 'status-3' : 'status-2'} tabular-num`}>
              Grand quiz : {lessonsProgressDisplay} / {CHECKPOINT_EVERY_LESSONS} leçons
            </span>
            <span className="status-badge status-0">{hsk1Counts[0]} À voir</span>
            <span className="status-badge status-1">{hsk1Counts[1]} Découverts</span>
            <span className="status-badge status-2">{hsk1Counts[2]} En cours</span>
            <span className="status-badge status-3">{hsk1Counts[3]} Connus</span>
          </div>

          {isCheckpointDue && (
            <div style={{ marginTop: 10 }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => startLesson(recommendedUnit.id)}
              >
                <span>Passer et faire la leçon {recommendedUnit.title}</span>
              </button>
            </div>
          )}

          {valveActive && !isCheckpointDue && (
            <p className="page-desc" style={{ marginTop: 10 }}>
              Soupape active ({hsk1Counts[1]} mots Découverts) : cette leçon renforce 3 mots fragiles avec 2 nouveaux mots.
            </p>
          )}
        </section>

        <section className="surface-panel section-gap" aria-label="Thèmes HSK 1">
          <h2 className="section-heading">Choisir un thème HSK 1</h2>
          <div className="lesson-unit-grid">
            {HSK1_UNITS.map((u) => {
              const unitWords = HSK1_WORDS.filter((w) => w.unitId === u.id);
              const counts = countWordStatuses(unitWords, progress);
              const ratio = unitWords.length > 0 ? counts[3] / unitWords.length : 0;
              const filledBars =
                counts[3] === 0 ? 0 : Math.min(5, Math.ceil(ratio * 5));
              const isRec = u.id === recommendedUnit.id;
              return (
                <button
                  key={u.id}
                  type="button"
                  className={`lesson-unit-card ${isRec ? 'is-recommended' : ''}`}
                  onClick={() => startLesson(u.id)}
                >
                  <div className="lesson-unit-card-top">
                    <strong>{u.title}</strong>
                    {isRec && <span className="status-badge status-2">Suggéré</span>}
                  </div>
                  <div className="lesson-unit-card-bottom">
                    <span className="page-desc tabular-num">
                      {counts[0]} à voir · {counts[3]} / {unitWords.length} connus
                    </span>
                    <span
                      className="lesson-signal-bars"
                      role="img"
                      aria-label={`${filledBars} sur 5 barres (${counts[3]} sur ${unitWords.length} mots connus)`}
                    >
                      {[1, 2, 3, 4, 5].map((bar) => (
                        <span
                          key={bar}
                          className={`lesson-signal-bar ${bar <= filledBars ? 'is-filled' : ''}`}
                        />
                      ))}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      </div>
    );
  }

  if (screen === 'summary' && lesson) {
    const totalEx = lesson.totalExercises ?? LESSON_EXERCISE_COUNT;
    const pct = Math.round((firstTryCorrect / totalEx) * 100);
    const isCheckpointNowDue =
      !lesson.isCheckpoint && checkpointState.lessonsSinceCheckpoint >= CHECKPOINT_EVERY_LESSONS;
    return (
      <div className="lesson-shell">
        <section className="surface-panel">
          <div className="lesson-summary-head">
            <span className="status-badge status-3">
              <Sparkles size={14} />{' '}
              {lesson.isCheckpoint ? 'Grand Quiz Bilan terminé' : 'Leçon terminée'}
            </span>
            <h1 className="page-title" style={{ marginTop: 8 }}>
              {firstTryCorrect} / {totalEx} du premier coup ({pct} %)
            </h1>
            <p className="page-desc">
              {lesson.isCheckpoint
                ? `Bilan des ${CHECKPOINT_EVERY_LESSONS} dernières leçons validé ! Nouveau cycle de ${CHECKPOINT_EVERY_LESSONS} leçons démarré.`
                : `Palier : ${lesson.selection.unit.title} (HSK 1) · Progression vers le Grand Quiz : ${Math.min(
                    CHECKPOINT_EVERY_LESSONS,
                    checkpointState.lessonsSinceCheckpoint
                  )} / ${CHECKPOINT_EVERY_LESSONS} leçons`}
            </p>
          </div>

          <div className="divider-band">
            <h2 className="section-heading">
              {lesson.isCheckpoint ? 'Évolution des mots du bilan' : 'Évolution des mots de la leçon'}
            </h2>
            <div className="lesson-summary-list">
              {lesson.selection.allLessonWords.map((w) => {
                const before = initialStatuses[w.id] ?? 0;
                const after = getWordStatus(progress, w.id);
                return (
                  <div key={w.id} className="lesson-summary-row">
                    <div className="lesson-summary-word">
                      <span className="word-chip-hanzi">{w.hanzi}</span>
                      <span>{w.pinyin}</span>
                      <span className="page-desc">({w.fr})</span>
                    </div>
                    <div className="toolbar-row" style={{ margin: 0 }}>
                      <span className={`status-badge status-${before}`}>{STATUS_LABEL[before]}</span>
                      <ChevronRight size={14} />
                      <span className={`status-badge status-${after}`}>{STATUS_LABEL[after]}</span>
                      <button
                        type="button"
                        className={`icon-audio-btn ${playingPath === w.audio ? 'is-playing' : ''}`}
                        aria-label={`Écouter ${w.hanzi}`}
                        onClick={() => audioPlayer.play(w.audio, w.hanzi)}
                      >
                        <Volume2 size={14} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="toolbar-row section-gap">
            {isCheckpointNowDue ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={startCheckpointQuiz}
              >
                <Play size={16} />
                <span>Lancer le Grand Quiz Bilan ({CHECKPOINT_QUESTION_COUNT} questions)</span>
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => startLesson()}
              >
                <RotateCcw size={16} />
                <span>Leçon suivante</span>
              </button>
            )}
            <button type="button" className="btn" onClick={onNavigateDashboard}>
              <ArrowLeft size={16} />
              <span>Retour au Dashboard</span>
            </button>
          </div>
        </section>
      </div>
    );
  }

  if (!lesson || !currentStep) return null;

  const totalEx = lesson.totalExercises ?? LESSON_EXERCISE_COUNT;
  const completedExercisesCount =
    currentStep.type === 'exercise'
      ? currentStep.exerciseIndex - 1 + (answeredCorrect !== null ? 1 : 0)
      : lesson.steps
          .slice(0, stepIdx)
          .filter((s) => s.type === 'exercise').length;
  const progressRatio = activeRetry
    ? 1
    : Math.min(1, completedExercisesCount / totalEx);

  const phaseBadge = activeRetry
    ? `Rattrapage · ${activeRetry.angleLabel}`
    : currentStep.type === 'teach'
      ? 'Fiche Découverte'
      : lesson.isCheckpoint
        ? `Grand Quiz Bilan · Phase ${currentStep.phase}`
        : currentStep.phase === 1
          ? 'Phase 1 · Ancrage'
          : currentStep.phase === 2
            ? 'Phase 2 · Usage & Contexte'
            : 'Phase 3 · Sans pinyin';

  const counterLabel = activeRetry
    ? `Rattrapage (${retryQueue.length + 1} restant)`
    : currentStep.type === 'exercise'
      ? `Exercice ${currentStep.exerciseIndex} / ${totalEx}`
      : lesson.selection.unit.title;

  return (
    <div className="lesson-shell">
      <div className="lesson-topbar">
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => {
            resetExerciseState();
            setScreen('hub');
          }}
        >
          <ArrowLeft size={15} />
          <span>Quitter</span>
        </button>
        <span className="status-badge status-2">{phaseBadge}</span>
        <span className="page-desc tabular-num">{counterLabel}</span>
      </div>

      <div className="meter-track" style={{ margin: '10px 0 16px' }}>
        <div className="meter-fill" style={{ transform: `scaleX(${progressRatio})` }} />
      </div>

      {currentStep.type === 'teach' ? (
        <article className="surface-panel flashcard-card-anim">
          <div className="flashcard-body">
            <div>
              <h1 className="hanzi-hero">{currentStep.word.hanzi}</h1>
              <p className="pinyin-lead">{currentStep.word.pinyin}</p>
              <p className="fr-lead">{currentStep.word.fr}</p>
              <div className="toolbar-row" style={{ marginTop: 8, marginBottom: 0 }}>
                <span className={`status-badge status-${getWordStatus(progress, currentStep.word.id)}`}>
                  {STATUS_LABEL[getWordStatus(progress, currentStep.word.id)]}
                </span>
                <span className="status-badge">
                  {categoriesById.get(currentStep.word.categoryId)?.label || 'HSK 1'}
                </span>
              </div>

              <div className="toolbar-row section-gap">
                <button
                  type="button"
                  className={`icon-audio-btn ${playingPath === currentStep.word.audio ? 'is-playing' : ''}`}
                  onClick={() => audioPlayer.play(currentStep.word.audio, currentStep.word.hanzi)}
                >
                  <Volume2 size={16} />
                  <span>Écouter (MP3)</span>
                </button>
                <button
                  type="button"
                  className={`btn btn-sm ${getWordStatus(progress, currentStep.word.id) === 3 ? 'status-3' : ''}`}
                  onClick={() => onSetWordStatus(currentStep.word.id, 3)}
                >
                  <CheckCircle2 size={15} />
                  <span>Déjà connu</span>
                </button>
              </div>
            </div>
          </div>

          {currentStep.chars.length > 0 && (
            <div className="divider-band">
              <p className="section-heading">Caractères du mot</p>
              <div className="char-breakdown-grid">
                {currentStep.chars.map((c) => (
                  <div key={c.char} className="char-pill-btn">
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => onOpenDetail({ kind: 'char', charEntry: c })}
                    >
                      <span className="word-chip-hanzi">{c.char}</span>
                    </button>
                    <div>
                      <div>{c.pinyin}</div>
                      <div className="page-desc">{c.fr}</div>
                    </div>
                    <button
                      type="button"
                      className={`icon-audio-btn ${playingPath === c.audio ? 'is-playing' : ''}`}
                      onClick={() => audioPlayer.play(c.audio, c.char)}
                      aria-label={`Écouter ${c.char}`}
                    >
                      <Volume2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {currentStep.relatedWords.length > 0 && (
            <div className="divider-band">
              <p className="section-heading">Exemples de mots liés (HSK 1)</p>
              <div className="lesson-related-row">
                {currentStep.relatedWords.map((rw) => (
                  <button
                    key={rw.id}
                    type="button"
                    className="word-chip"
                    onClick={() => onOpenDetail({ kind: 'word', word: rw })}
                  >
                    <span className="word-chip-hanzi">{rw.hanzi}</span>
                    <span>{rw.pinyin}</span>
                    <span className="page-desc">({rw.fr})</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="divider-band">
            <div className="lesson-usage-box">
              <div className="section-heading" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <BookOpen size={15} />
                <span>Où et comment l’utiliser ?</span>
              </div>
              <p className="page-desc" style={{ marginTop: 6 }}>
                {currentStep.usageTip}
              </p>
            </div>
          </div>

          {currentStep.sentence && (
            <div className="divider-band">
              <ExampleSentenceBlock
                sentence={currentStep.sentence}
                targetWord={currentStep.word}
                playingPath={playingPath}
              />
            </div>
          )}

          <div className="toolbar-row section-gap" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn btn-primary" onClick={handleAdvance}>
              <GraduationCap size={16} />
              <span>Continuer</span>
              <ChevronRight size={16} />
            </button>
          </div>
        </article>
      ) : (
        (() => {
          const q = currentStep.question;
          const outOfLevelChars =
            q.kind === 'dialogue' && q.dialogue
              ? getOutOfLevelChars(
                  [`${q.dialogue.speakerA.hanzi}${q.dialogue.speakerB.hanzi}`],
                  q.word.level
                )
              : q.sentence
                ? getOutOfLevelChars([q.sentence.hanzi], q.word.level)
                : [];
          const hasOutOfLevel = outOfLevelChars.length > 0;
          const unknownCharSet = new Set(outOfLevelChars.map((c) => c.char));
          const highlightUnknown = (text: string) =>
            Array.from(text).map((ch, idx) =>
              unknownCharSet.has(ch) ? (
                <span key={idx} className="char-unknown-orange">
                  {ch}
                </span>
              ) : (
                ch
              )
            );
          const canShowHintBtn =
            currentStep.pinyinPolicy === 'hint' &&
            Boolean(q.hintPinyin) &&
            answeredCorrect === null &&
            !showHintPinyin;

          return (
            <article className="surface-panel">
              {q.kind !== 'pair-match' &&
                q.kind !== 'dialogue' &&
                !q.kind.startsWith('audio-to-') && (
                  <h2
                    className={
                      q.kind === 'fr-to-hanzi' ||
                      q.kind === 'sentence-order' ||
                      q.kind === 'char-build' ||
                      q.kind === 'usage-context'
                        ? 'fr-lead'
                        : q.kind === 'sentence-cloze'
                          ? 'sentence-hanzi'
                          : 'hanzi-hero'
                    }
                  >
                    {q.kind === 'sentence-cloze' && hasOutOfLevel
                      ? highlightUnknown(q.promptMain)
                      : q.promptMain}
                  </h2>
                )}

              <p className="page-desc">{q.promptTitle}</p>

              {q.kind === 'dialogue' && q.dialogue && (
                <div className="dialogue-stage">
                  <span className="status-badge dialogue-context-badge">
                    Situation : {q.dialogue.contextFr}
                  </span>
                  {(['A', 'B'] as const).map((turnKey) => {
                    const d = q.dialogue!;
                    const turn = turnKey === 'A' ? d.speakerA : d.speakerB;
                    const isMissing = d.missingTurn === turnKey;
                    const showBubblePinyin =
                      currentStep.pinyinPolicy === 'visible' ||
                      showHintPinyin ||
                      answeredCorrect !== null;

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
                                ? highlightUnknown(turn.hanzi)
                                : turn.hanzi}
                            </div>
                            {showBubblePinyin && (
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

              {q.promptSub && q.kind !== 'dialogue' && (
                <p className="page-desc" style={{ marginTop: 6 }}>
                  {q.promptSub}
                </p>
              )}

              {canShowHintBtn && (
                <div className="toolbar-row" style={{ marginTop: 8 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setShowHintPinyin(true)}
                  >
                    <Eye size={14} />
                    <span>Indice pinyin</span>
                  </button>
                </div>
              )}

              {showHintPinyin && q.hintPinyin && answeredCorrect === null && (
                <p className="pinyin-lead" style={{ marginTop: 6 }}>
                  {q.hintPinyin}
                </p>
              )}

              {hasOutOfLevel && (
                <div className="unknown-chars-glossary" aria-label="Lexique des caractères hors niveau">
                  <div className="unknown-chars-glossary-title">
                    Aide — Caractères hors HSK {q.word.level} :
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

              {q.audioPath && (
                <div className="toolbar-row" style={{ marginTop: 12 }}>
                  <button
                    type="button"
                    className={`icon-audio-btn ${playingPath === q.audioPath ? 'is-playing' : ''}`}
                    onClick={() => audioPlayer.play(q.audioPath!, q.word.hanzi)}
                  >
                    <Volume2 size={16} />
                    <span>Écouter la piste MP3</span>
                  </button>
                </div>
              )}

              {q.options && (
                <div className="quiz-options-grid">
                  {q.options.map((opt) => {
                    let stateClass = '';
                    if (answeredCorrect !== null) {
                      if (opt.isCorrect) stateClass = 'is-correct';
                      else if (opt.id === selectedOptId) stateClass = 'is-wrong';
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
                            q.kind === 'dialogue'
                              ? 'dialogue-option-hanzi'
                              : q.kind.endsWith('-to-fr') ||
                                  q.kind.endsWith('-to-pinyin') ||
                                  q.kind === 'true-false' ||
                                  q.kind === 'usage-context'
                                ? 'fr-lead'
                                : 'quiz-option-hanzi'
                          }
                        >
                          {opt.label}
                        </span>
                        {opt.sublabel && <span className="page-desc">{opt.sublabel}</span>}
                      </button>
                    );
                  })}
                </div>
              )}

              {(q.kind === 'sentence-order' || q.kind === 'char-build') &&
                q.shuffledTokens &&
                q.orderedTokens && (
                  <div>
                    <div className="token-answer-tray" aria-label="Réponse construite">
                      {pickedTokens.length === 0 ? (
                        <span className="page-desc">
                          Clique sur les tuiles ci-dessous dans le bon ordre…
                        </span>
                      ) : (
                        pickedTokens.map((tokIdx, pos) => {
                          const tok = q.shuffledTokens![tokIdx];
                          const posStateClass =
                            answeredCorrect === null
                              ? ''
                              : q.orderedTokens![pos] === tok
                                ? 'is-correct'
                                : 'is-wrong';
                          return (
                            <button
                              key={`${tokIdx}-${pos}`}
                              type="button"
                              className={`token-chip ${posStateClass}`}
                              disabled={answeredCorrect !== null}
                              onClick={() =>
                                setPickedTokens((prev) => prev.filter((_, p) => p !== pos))
                              }
                            >
                              {tok}
                            </button>
                          );
                        })
                      )}
                    </div>

                    <div className="token-bank">
                      {q.shuffledTokens.map((tok, idx) => {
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
                          disabled={pickedTokens.length !== q.orderedTokens.length}
                          onClick={handleValidateTokens}
                        >
                          Valider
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

              {q.kind === 'tone-pick' && q.toneSyllables && (
                <div>
                  <div className="tone-pick-rows">
                    {q.toneSyllables.map((syl, idx) => {
                      const chosen = pickedTones[idx];
                      return (
                        <div key={`${syl.base}-${idx}`} className="tone-pick-row">
                          <div className="tone-pick-head">
                            <span className="tone-hanzi-seg">{syl.hanziSegment}</span>
                            <span className="page-desc">Syllabe « {syl.base} »</span>
                          </div>
                          <div className="tone-choices-row">
                            {([1, 2, 3, 4, 0] as const).map((toneVal) => {
                              const isChosen = chosen === toneVal;
                              let cls = '';
                              if (answeredCorrect !== null) {
                                if (toneVal === syl.correctTone) cls = 'is-correct';
                                else if (isChosen) cls = 'is-wrong';
                              } else if (isChosen) {
                                cls = 'is-selected';
                              }
                              return (
                                <button
                                  key={toneVal}
                                  type="button"
                                  className={`tone-choice-btn ${cls}`}
                                  aria-pressed={isChosen}
                                  disabled={answeredCorrect !== null}
                                  onClick={() =>
                                    setPickedTones((prev) => ({ ...prev, [idx]: toneVal }))
                                  }
                                >
                                  {toneVal === 0 ? 'Neutre' : `Ton ${toneVal}`}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  {answeredCorrect === null && (
                    <div className="toolbar-row section-gap">
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={
                          Object.keys(pickedTones).length < q.toneSyllables.length
                        }
                        onClick={handleValidateTonePick}
                      >
                        Valider les tons
                      </button>
                    </div>
                  )}
                </div>
              )}

              {q.kind === 'pair-match' && q.matchPairs && (
                <div>
                  <p className="page-desc tabular-num" style={{ marginTop: 8 }}>
                    Paires reliées : {matchedIds.length} sur {q.matchPairs.leftOrder.length}
                    {pairMistakes > 0
                      ? ` · ${pairMistakes} erreur${pairMistakes > 1 ? 's' : ''}`
                      : ''}
                  </p>
                  <div className="pair-match-board">
                    <div className="pair-match-col" role="group" aria-label="Mots chinois">
                      {q.matchPairs.leftOrder.map((item) => {
                        const isMatched = matchedIds.includes(item.wordId);
                        const isSelected = selectedLeftId === item.wordId;
                        const isMismatch = mismatchPair?.[0] === item.wordId;
                        const isPlaying = playingPath === item.audio;
                        return (
                          <button
                            key={item.wordId}
                            type="button"
                            disabled={isMatched || answeredCorrect !== null}
                            className={`pair-match-btn is-hanzi ${isMatched ? 'is-matched' : ''} ${
                              isSelected ? 'is-selected' : ''
                            } ${isMismatch ? 'is-mismatch' : ''} ${isPlaying ? 'is-playing' : ''}`}
                            onClick={() => {
                              if (isMatched || answeredCorrect !== null) return;
                              if (item.audio) {
                                void audioPlayer.play(item.audio, item.hanzi);
                              }
                              setSelectedLeftId(item.wordId);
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
                      {q.matchPairs.rightOrder.map((item) => {
                        const isMatched = matchedIds.includes(item.wordId);
                        const isMismatch = mismatchPair?.[1] === item.wordId;
                        return (
                          <button
                            key={item.wordId}
                            type="button"
                            disabled={isMatched || selectedLeftId === null || answeredCorrect !== null}
                            className={`pair-match-btn is-fr ${isMatched ? 'is-matched' : ''} ${
                              isMismatch ? 'is-mismatch' : ''
                            }`}
                            onClick={() => {
                              if (selectedLeftId !== null) {
                                resolvePairAttempt(selectedLeftId, item.wordId);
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

              {answeredCorrect !== null && (
                <div className="divider-band">
                  <div className={`alert-banner ${answeredCorrect ? 'is-ok' : 'is-error'}`}>
                    {answeredCorrect ? <CheckCircle2 size={18} /> : <XCircle size={18} />}
                    <div>
                      <strong>{answeredCorrect ? 'Exact !' : 'À retenir'}</strong>
                      <div className="page-desc" style={{ marginTop: 2 }}>
                        <strong>{q.word.hanzi}</strong> · {q.word.pinyin} — {q.word.fr}
                      </div>
                      {q.sentence && (
                        <div className="page-desc" style={{ marginTop: 2 }}>
                          {q.sentence.hanzi} ({q.sentence.pinyin}) : {q.sentence.fr}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="toolbar-row section-gap" style={{ justifyContent: 'flex-end' }}>
                    <button type="button" className="btn btn-primary" onClick={handleAdvance}>
                      <span>
                        {!activeRetry &&
                        stepIdx + 1 >= lesson.steps.length &&
                        retryQueue.length === 0
                          ? 'Voir le bilan'
                          : 'Continuer'}
                      </span>
                      <ChevronRight size={16} />
                    </button>
                  </div>
                </div>
              )}
            </article>
          );
        })()
      )}
    </div>
  );
}
