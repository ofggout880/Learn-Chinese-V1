import { ArrowLeft, BookMarked, CheckCircle2, ChevronLeft, ChevronRight, Play, RefreshCw, Sparkles, Volume2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ExampleSentenceBlock } from '../components/ExampleSentenceBlock';
import type { DetailTarget } from '../components/WordDetailModal';
import { audioPlayer } from '../services/audioPlayer';
import {
  CATEGORIES,
  HSK_UNITS,
  HSK_WORDS,
  categoriesById,
  getResumeUnitInfo,
  getSentenceForWord,
  getWordChars,
  getWordsForUnit,
  saveLastUnitId,
} from '../services/hskCatalog';
import { countWordStatuses, getActiveStudyNotes, getWordStatus } from '../services/progressionEngine';
import {
  bootstrapAdaptiveModelFromProgress,
  getAdaptiveDiagnostics,
  getAdaptiveProfileSummary,
} from '../services/adaptiveLearner';
import { SKILL_LABELS } from '../services/skillAxes';
import type { QuizFormatFilter, QuizSource } from '../services/quizGenerator';
import type { HskLevel, HskUnit, MasteryStatus, ProfileProgressState } from '../types/learning';

export function getUnitPalierCode(unit: HskUnit): string {
  const match = unit.id.match(/-(\d+)$/);
  return `P${match ? match[1] : '1'}`;
}

export function getUnitSeriesInfo(unit: HskUnit): {
  seriesUnits: HskUnit[];
  palierIndex: number;
  totalPaliers: number;
  isLastOfMultiSeries: boolean;
} {
  const seriesUnits = HSK_UNITS.filter(
    (u) => u.level === unit.level && u.categoryId === unit.categoryId
  );
  const idx = seriesUnits.findIndex((u) => u.id === unit.id);
  const totalPaliers = seriesUnits.length;
  return {
    seriesUnits,
    palierIndex: idx >= 0 ? idx + 1 : 1,
    totalPaliers,
    isLastOfMultiSeries: totalPaliers >= 2 && idx === totalPaliers - 1,
  };
}

export function getUnitCheckpointInfo(unit: HskUnit): {
  levelUnits: HskUnit[];
  lessonNumber: number;
  last5UnitIds: string[];
  last5Range: string;
  last10UnitIds: string[] | null;
  last10Range: string | null;
} | null {
  const levelUnits = HSK_UNITS.filter((u) => u.level === unit.level);
  const idx = levelUnits.findIndex((u) => u.id === unit.id);
  if (idx < 0) return null;
  const lessonNumber = idx + 1;
  if (lessonNumber % 5 !== 0) return null;

  const start5 = Math.max(0, lessonNumber - 5);
  const last5UnitIds = levelUnits.slice(start5, lessonNumber).map((u) => u.id);
  const last5Range = `${start5 + 1}–${lessonNumber}`;

  const has10 = lessonNumber >= 10 && lessonNumber % 10 === 0;
  const start10 = has10 ? lessonNumber - 10 : 0;
  const last10UnitIds = has10 ? levelUnits.slice(start10, lessonNumber).map((u) => u.id) : null;
  const last10Range = has10 ? `${start10 + 1}–${lessonNumber}` : null;

  return { levelUnits, lessonNumber, last5UnitIds, last5Range, last10UnitIds, last10Range };
}

interface ParcoursViewProps {
  progress: ProfileProgressState;
  onDiscoverWord: (wordId: number) => void;
  onSetWordStatus: (wordId: number, status: MasteryStatus) => void;
  onLaunchQuiz: (source: QuizSource, format?: QuizFormatFilter) => void;
  onOpenDetail: (target: DetailTarget) => void;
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

export function ParcoursView({
  progress,
  onDiscoverWord,
  onSetWordStatus,
  onLaunchQuiz,
  onOpenDetail,
  onOpenNotes,
  onSaveNote,
}: ParcoursViewProps) {
  const [selectedLevel, setSelectedLevel] = useState<HskLevel>(1);
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [activeUnit, setActiveUnit] = useState<HskUnit | null>(null);
  const [cardIndex, setCardIndex] = useState(0);
  const [playingPath, setPlayingPath] = useState<string | null>(null);
  const [showMlInspector, setShowMlInspector] = useState(false);
  const [mlRefreshTick, setMlRefreshTick] = useState(0);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    return audioPlayer.subscribe(setPlayingPath);
  }, []);

  const units = useMemo(() => {
    return HSK_UNITS.filter(
      (u) => u.level === selectedLevel && (selectedCategory === 'all' || u.categoryId === selectedCategory)
    );
  }, [selectedLevel, selectedCategory]);

  const unitWords = useMemo(() => {
    return activeUnit ? getWordsForUnit(activeUnit.id) : [];
  }, [activeUnit]);

  const currentWord = unitWords[cardIndex] || null;

  useEffect(() => {
    if (activeUnit) {
      saveLastUnitId(progress.profileId, activeUnit.id);
    }
    if (activeUnit && currentWord) {
      onDiscoverWord(currentWord.id);
    }
  }, [activeUnit, currentWord?.id, progress.profileId]);

  const activeNotes = useMemo(() => getActiveStudyNotes(progress), [progress]);

  const resumeUnitInfo = useMemo(
    () => getResumeUnitInfo(progress, progress.profileId),
    [progress]
  );

  const adaptiveSummary = useMemo(
    () => getAdaptiveProfileSummary(progress, HSK_WORDS),
    [progress, mlRefreshTick]
  );

  const isMatthieu = progress.profileId === 'matthieu';
  const adaptiveDiagnostics = useMemo(
    () => (showMlInspector && isMatthieu ? getAdaptiveDiagnostics(progress, HSK_WORDS) : null),
    [showMlInspector, isMatthieu, progress, mlRefreshTick]
  );

  if (activeUnit && currentWord) {
    const status = getWordStatus(progress, currentWord.id);
    const sentence = getSentenceForWord(currentWord);
    const chars = getWordChars(currentWord);
    const cat = categoriesById.get(currentWord.categoryId);
    const palierCode = getUnitPalierCode(activeUnit);
    const seriesInfo = getUnitSeriesInfo(activeUnit);
    const checkpointInfo = getUnitCheckpointInfo(activeUnit);

    const handleAddWordToNote = () => {
      const existing = activeNotes.find((n) => n.categoryId === currentWord.categoryId);
      const line = `- **${currentWord.hanzi}** (${currentWord.pinyin}) : ${currentWord.fr}`;
      if (existing) {
        if (!existing.content.includes(`**${currentWord.hanzi}**`)) {
          onSaveNote({
            id: existing.id,
            title: existing.title,
            content: existing.content.trimEnd() ? `${existing.content.trimEnd()}\n${line}` : line,
            categoryId: existing.categoryId,
            level: existing.level,
            pinned: existing.pinned,
          });
        }
        onOpenNotes(existing.id);
        return;
      }

      const id = `note_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      onSaveNote({
        id,
        title: `Fiche ${cat?.short || 'Vocabulaire'}`,
        content: `# ${cat?.label || 'Vocabulaire'}\n${line}`,
        categoryId: currentWord.categoryId,
        level: currentWord.level,
        pinned: false,
      });
      onOpenNotes(id);
    };

    return (
      <div className="flashcard-stage">
        <div className="toolbar-row flashcard-topbar">
          <button type="button" className="btn btn-sm" onClick={() => setActiveUnit(null)}>
            <ArrowLeft size={15} />
            <span>
              Retour<span className="desktop-only"> aux paliers</span>
            </span>
          </button>
          <span className="page-desc flashcard-progress-text tabular-num">
            <span className="desktop-only">
              HSK {activeUnit.level} / {activeUnit.title} (
            </span>
            {cardIndex + 1} sur {unitWords.length}
            <span className="desktop-only">)</span>
          </span>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => onLaunchQuiz({ type: 'unit', unitId: activeUnit.id }, 'mix')}
          >
            <Play size={14} />
            <span>
              Quiz <span className="mobile-only-inline">{palierCode}</span>
              <span className="desktop-only">ce palier</span>
            </span>
          </button>
          {activeUnit.order > 1 && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() =>
                onLaunchQuiz({ type: 'unit', unitId: activeUnit.id, interleave: true }, 'mix')
              }
            >
              <Play size={14} />
              <span>Quiz + rappel</span>
            </button>
          )}
          {seriesInfo.isLastOfMultiSeries && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() =>
                onLaunchQuiz(
                  { type: 'series', level: activeUnit.level, categoryId: activeUnit.categoryId },
                  'mix'
                )
              }
            >
              <Play size={14} />
              <span>Quiz P1 à P{seriesInfo.totalPaliers}</span>
            </button>
          )}
        </div>

        <article
          key={currentWord.id}
          className="surface-panel flashcard-card-anim"
          onTouchStart={(e) => {
            const t = e.touches[0];
            if (t) touchStartRef.current = { x: t.clientX, y: t.clientY };
          }}
          onTouchEnd={(e) => {
            const start = touchStartRef.current;
            touchStartRef.current = null;
            const t = e.changedTouches[0];
            if (!start || !t) return;
            const dx = t.clientX - start.x;
            const dy = t.clientY - start.y;
            if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.3) {
              if (dx < 0 && cardIndex < unitWords.length - 1) {
                setCardIndex((i) => Math.min(unitWords.length - 1, i + 1));
              } else if (dx > 0 && cardIndex > 0) {
                setCardIndex((i) => Math.max(0, i - 1));
              }
            }
          }}
        >
          <p className="page-desc mobile-only flashcard-swipe-hint">
            Glisse à gauche ou à droite pour changer de fiche
          </p>
          <div className="flashcard-body">
            <div>
              <h1 className="hanzi-hero">{currentWord.hanzi}</h1>
              <p className="pinyin-lead">{currentWord.pinyin}</p>
              <p className="fr-lead">{currentWord.fr}</p>
              {currentWord.frAlt.length > 0 && (
                <p className="page-desc">Autres sens : {currentWord.frAlt.join(', ')}</p>
              )}
              <div className="toolbar-row" style={{ marginTop: 8, marginBottom: 0 }}>
                <span className={`status-badge status-${status}`}>
                  {status === 0
                    ? 'Blanc (Non appris)'
                    : status === 1
                      ? 'Rouge (Découvert)'
                      : status === 2
                        ? 'Orange (En cours)'
                        : 'Vert (Connu 100 %)'}
                </span>
                {cat && <span className="status-badge">{cat.label}</span>}
              </div>

              <div className="toolbar-row section-gap">
                <button
                  type="button"
                  className={`icon-audio-btn ${playingPath === currentWord.audio ? 'is-playing' : ''}`}
                  onClick={() => audioPlayer.play(currentWord.audio, currentWord.hanzi)}
                >
                  <Volume2 size={16} />
                  <span>Écouter (MP3)</span>
                </button>
                <button
                  type="button"
                  className={`btn btn-sm ${status === 3 ? 'status-3' : ''}`}
                  onClick={() => onSetWordStatus(currentWord.id, status === 3 ? 2 : 3)}
                >
                  <CheckCircle2 size={15} />
                  <span>{status === 3 ? 'Connu à 100 %' : 'Marquer déjà connu'}</span>
                </button>
                <button type="button" className="btn btn-sm" onClick={handleAddWordToNote}>
                  <BookMarked size={15} />
                  <span>Ajouter à une fiche</span>
                </button>
              </div>
            </div>
          </div>

          {chars.length > 0 && (
            <div className="divider-band">
              <p className="section-heading">Caractères du mot</p>
              <div className="char-breakdown-grid">
                {chars.map((c) => (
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

          {sentence && (
            <div className="divider-band">
              <ExampleSentenceBlock
                sentence={sentence}
                targetWord={currentWord}
                playingPath={playingPath}
              />
            </div>
          )}

          <div className="divider-band level-row-head flashcard-nav-row">
            <button
              type="button"
              className="btn"
              disabled={cardIndex === 0}
              onClick={() => setCardIndex((i) => Math.max(0, i - 1))}
            >
              <ChevronLeft size={16} />
              <span>Précédent</span>
            </button>

            <button
              type="button"
              className={`icon-audio-btn mobile-only-inline ${playingPath === currentWord.audio ? 'is-playing' : ''}`}
              aria-label="Écouter la fiche"
              onClick={() => audioPlayer.play(currentWord.audio, currentWord.hanzi)}
            >
              <Volume2 size={16} />
            </button>

            {cardIndex < unitWords.length - 1 ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setCardIndex((i) => Math.min(unitWords.length - 1, i + 1))}
              >
                <span>Mot suivant</span>
                <ChevronRight size={16} />
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => onLaunchQuiz({ type: 'unit', unitId: activeUnit.id }, 'mix')}
              >
                <Play size={16} />
                <span>Tester le palier</span>
              </button>
            )}
          </div>

          {seriesInfo.isLastOfMultiSeries && (
            <div className="divider-band level-row-head">
              <span className="page-desc">
                Fin de série ({cat ? cat.short : activeUnit.title} P1 à P{seriesInfo.totalPaliers})
              </span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  onLaunchQuiz(
                    { type: 'series', level: activeUnit.level, categoryId: activeUnit.categoryId },
                    'mix'
                  )
                }
              >
                <Play size={14} />
                <span>
                  Quiz complet {cat ? cat.short : activeUnit.title} (P1 à P{seriesInfo.totalPaliers})
                </span>
              </button>
            </div>
          )}

          {checkpointInfo && (
            <div className="divider-band level-row-head">
              <span className="page-desc">
                Jalon atteint — Leçon {checkpointInfo.lessonNumber} (HSK {activeUnit.level})
              </span>
              <div className="toolbar-row" style={{ marginBottom: 0 }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() =>
                    onLaunchQuiz(
                      {
                        type: 'checkpoint',
                        level: activeUnit.level,
                        unitIds: checkpointInfo.last5UnitIds,
                        label: `Quiz bilan HSK ${activeUnit.level} (leçons ${checkpointInfo.last5Range})`,
                      },
                      'mix'
                    )
                  }
                >
                  <Play size={14} />
                  <span>Quiz leçons {checkpointInfo.last5Range}</span>
                </button>
                {checkpointInfo.last10UnitIds && checkpointInfo.last10Range && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      onLaunchQuiz(
                        {
                          type: 'checkpoint',
                          level: activeUnit.level,
                          unitIds: checkpointInfo.last10UnitIds!,
                          label: `Grand bilan HSK ${activeUnit.level} (leçons ${checkpointInfo.last10Range})`,
                        },
                        'mix'
                      )
                    }
                  >
                    <Play size={14} />
                    <span>Bilan {checkpointInfo.last10Range}</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </article>

        <section className="surface-panel section-gap" aria-label="Tous les mots de ce palier">
          <h2 className="section-heading">Aperçu du palier</h2>
          <div className="word-chip-list">
            {unitWords.map((w, idx) => (
              <button
                key={w.id}
                type="button"
                className={`word-chip status-${getWordStatus(progress, w.id)}`}
                onClick={() => setCardIndex(idx)}
              >
                <span className="word-chip-hanzi">{w.hanzi}</span>
                <span>{w.fr}</span>
              </button>
            ))}
          </div>
        </section>
      </div>
    );
  }

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-title">Parcours & Fiches thématiques</h1>
          <p className="page-desc desktop-only">
            Découvre les mots HSK 1, 2 et 3 palier par palier avec leur piste MP3, décomposition et phrase d’exemple avant de passer aux exercices.
          </p>
        </div>
      </div>

      <section className="surface-panel adaptive-ml-card" aria-label="Parcours personnalisé ML">
        <div className="adaptive-ml-info">
          {isMatthieu ? (
            <button
              type="button"
              className="adaptive-ml-badge adaptive-ml-badge-secret"
              onClick={() => setShowMlInspector(true)}
              aria-label="Ouvrir l’inspecteur ML de Matthieu"
            >
              <Sparkles size={12} aria-hidden="true" />
              <span>IA locale · Matthieu</span>
            </button>
          ) : (
            <span className="adaptive-ml-badge">
              <Sparkles size={12} aria-hidden="true" />
              <span>IA locale · Agathe</span>
            </span>
          )}
          <strong className="adaptive-ml-title">Parcours 100 % personnalisé</strong>
          <p className="page-desc" style={{ margin: 0 }}>
            {adaptiveSummary.focusReasonFr}
            {adaptiveSummary.avgValidResponseMs !== null
              ? ` · Temps actif moyen : ${(adaptiveSummary.avgValidResponseMs / 1000).toFixed(1)} s`
              : ''}
            {adaptiveSummary.sampleCount > 0
              ? ` (${adaptiveSummary.sampleCount} réponses apprises)`
              : ''}
          </p>
        </div>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => onLaunchQuiz({ type: 'adaptive' }, 'mix')}
        >
          <Play size={14} />
          <span>Lancer mon parcours personnalisé</span>
        </button>
      </section>

      {resumeUnitInfo && (
        <section className="surface-panel parcours-resume-card" aria-label="Reprendre le palier en cours">
          <div className="parcours-resume-info">
            <span className="mobile-hero-badge">En cours</span>
            <strong className="parcours-resume-title">
              HSK {resumeUnitInfo.unit.level} · {resumeUnitInfo.unit.title}
            </strong>
            <span className="page-desc tabular-num">
              {resumeUnitInfo.known}/{resumeUnitInfo.total} mots connus
            </span>
          </div>
          <div className="parcours-resume-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => {
                setActiveUnit(resumeUnitInfo.unit);
                setCardIndex(0);
              }}
            >
              Reprendre les fiches
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => onLaunchQuiz({ type: 'unit', unitId: resumeUnitInfo.unit.id }, 'mix')}
            >
              <Play size={14} />
              <span>Quiz</span>
            </button>
          </div>
        </section>
      )}

      <div className="toolbar-row parcours-filter-row">
        <div className="seg-group parcours-level-seg" role="group" aria-label="Niveau HSK">
          {([1, 2, 3] as HskLevel[]).map((lvl) => (
            <button
              key={lvl}
              type="button"
              className={`seg-btn ${selectedLevel === lvl ? 'is-active' : ''}`}
              onClick={() => setSelectedLevel(lvl)}
            >
              HSK {lvl}
              <span className="desktop-only">
                {' '}({lvl === 1 ? '300' : lvl === 2 ? '+200' : '+500'} mots)
              </span>
            </button>
          ))}
        </div>

        <select
          className="select-control"
          aria-label="Filtrer par thème"
          value={selectedCategory}
          onChange={(e) => setSelectedCategory(e.target.value)}
        >
          <option value="all">Tous les thèmes</option>
          {CATEGORIES.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
      </div>

      <div className="units-tiles-mobile mobile-only" aria-label="Grille rapide des paliers">
        {units.flatMap((unit, idx) => {
          const words = getWordsForUnit(unit.id);
          const counts = countWordStatuses(words, progress);
          const ratio = words.length ? counts[3] / words.length : 0;
          const cat = categoriesById.get(unit.categoryId);
          const palierCode = getUnitPalierCode(unit);
          const isMastered = words.length > 0 && counts[3] === words.length;
          const hasKnown = counts[3] > 0;
          const isStarted = counts[1] + counts[2] > 0;
          const checkpoint = selectedCategory === 'all' ? getUnitCheckpointInfo(unit) : null;

          const items = [
            <button
              key={unit.id}
              type="button"
              className={`unit-tile-btn ${isMastered ? 'is-mastered' : hasKnown ? 'is-progress' : isStarted ? 'is-started' : ''}`}
              aria-label={`HSK ${unit.level} ${cat ? cat.short : unit.title} ${palierCode} (${counts[3]} sur ${words.length} connus)`}
              onClick={() => {
                setActiveUnit(unit);
                setCardIndex(0);
              }}
            >
              <span className="unit-tile-top">
                <span className="unit-tile-lvl">HSK {unit.level}</span>
                <span className="unit-tile-code">{palierCode}</span>
              </span>
              <strong className="unit-tile-cat">{cat ? cat.short : unit.title}</strong>
              <span className="unit-tile-bottom">
                <span className="unit-tile-ratio tabular-num">
                  {counts[3]}/{words.length}
                </span>
                <span className="meter-track unit-tile-meter">
                  <span className="meter-fill" style={{ transform: `scaleX(${ratio})` }} />
                </span>
              </span>
            </button>,
          ];

          if (checkpoint && idx >= 4) {
            items.push(
              <button
                key={`checkpoint-m-${unit.id}`}
                type="button"
                className="unit-tile-btn is-checkpoint"
                aria-label={`Quiz bilan HSK ${unit.level} leçons ${checkpoint.last5Range}`}
                onClick={() =>
                  onLaunchQuiz(
                    {
                      type: 'checkpoint',
                      level: unit.level,
                      unitIds: checkpoint.last5UnitIds,
                      label: `Quiz bilan HSK ${unit.level} (leçons ${checkpoint.last5Range})`,
                    },
                    'mix'
                  )
                }
              >
                <span className="unit-tile-top">
                  <span className="unit-tile-lvl">QUIZ</span>
                  <span className="unit-tile-code">L{checkpoint.last5Range}</span>
                </span>
                <strong className="unit-tile-cat">Bilan 5 leçons</strong>
                <span className="unit-tile-bottom">
                  <Play size={13} />
                  <span>Lancer</span>
                </span>
              </button>
            );
          }

          return items;
        })}
      </div>

      <div className="units-grid desktop-only">
        {units.flatMap((unit) => {
          const words = getWordsForUnit(unit.id);
          const counts = countWordStatuses(words, progress);
          const ratio = words.length ? counts[3] / words.length : 0;
          const cat = categoriesById.get(unit.categoryId);
          const seriesInfo = getUnitSeriesInfo(unit);
          const checkpoint = selectedCategory === 'all' ? getUnitCheckpointInfo(unit) : null;

          const cards = [
            <article key={unit.id} className="unit-card">
              <div>
                <div className="level-row-head">
                  <span className="status-badge">HSK {unit.level}</span>
                  <span className="unit-meta tabular-num">
                    {counts[3]} / {words.length} connus
                  </span>
                </div>
                <h2 className="unit-title" style={{ marginTop: 8 }}>
                  {unit.title}
                </h2>
                {cat && <p className="unit-meta">{cat.desc}</p>}
              </div>

              <div>
                <div className="meter-track" style={{ marginBottom: 12 }}>
                  <div className="meter-fill" style={{ transform: `scaleX(${ratio})` }} />
                </div>
                <div className="toolbar-row" style={{ marginBottom: 0 }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => {
                      setActiveUnit(unit);
                      setCardIndex(0);
                    }}
                  >
                    Ouvrir les fiches
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onLaunchQuiz({ type: 'unit', unitId: unit.id }, 'mix')}
                  >
                    <Play size={14} />
                    <span>Quiz</span>
                  </button>
                  {unit.order > 1 && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        onLaunchQuiz({ type: 'unit', unitId: unit.id, interleave: true }, 'mix')
                      }
                    >
                      <Play size={14} />
                      <span>Quiz + rappel</span>
                    </button>
                  )}
                  {seriesInfo.isLastOfMultiSeries && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        onLaunchQuiz(
                          { type: 'series', level: unit.level, categoryId: unit.categoryId },
                          'mix'
                        )
                      }
                    >
                      <Play size={14} />
                      <span>Quiz P1 à P{seriesInfo.totalPaliers}</span>
                    </button>
                  )}
                </div>
              </div>
            </article>,
          ];

          if (checkpoint) {
            cards.push(
              <article key={`checkpoint-d-${unit.id}`} className="unit-card unit-card-checkpoint">
                <div>
                  <div className="level-row-head">
                    <span className="status-badge status-2">Quiz bilan · HSK {unit.level}</span>
                    <span className="unit-meta tabular-num">
                      Leçons {checkpoint.last5Range}
                    </span>
                  </div>
                  <h2 className="unit-title" style={{ marginTop: 8 }}>
                    Révision des 5 dernières leçons
                  </h2>
                  <p className="unit-meta">
                    Teste tous les mots vus entre la leçon {checkpoint.last5Range.replace('–', ' et la leçon ')}.
                  </p>
                </div>

                <div className="toolbar-row" style={{ marginBottom: 0 }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() =>
                      onLaunchQuiz(
                        {
                          type: 'checkpoint',
                          level: unit.level,
                          unitIds: checkpoint.last5UnitIds,
                          label: `Quiz bilan HSK ${unit.level} (leçons ${checkpoint.last5Range})`,
                        },
                        'mix'
                      )
                    }
                  >
                    <Play size={14} />
                    <span>Quiz leçons {checkpoint.last5Range}</span>
                  </button>
                  {checkpoint.last10UnitIds && checkpoint.last10Range && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        onLaunchQuiz(
                          {
                            type: 'checkpoint',
                            level: unit.level,
                            unitIds: checkpoint.last10UnitIds!,
                            label: `Grand bilan HSK ${unit.level} (leçons ${checkpoint.last10Range})`,
                          },
                          'mix'
                        )
                      }
                    >
                      <Play size={14} />
                      <span>Bilan 10 leçons ({checkpoint.last10Range})</span>
                    </button>
                  )}
                </div>
              </article>
            );
          }

          return cards;
        })}
      </div>

      {showMlInspector && isMatthieu && adaptiveDiagnostics && (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowMlInspector(false);
          }}
        >
          <section
            className="modal-panel ml-inspector-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Mini-dashboard ML — Matthieu"
          >
            <div className="modal-head">
              <div>
                <span className="adaptive-ml-badge">
                  <Sparkles size={12} aria-hidden="true" />
                  <span>Inspecteur ML · Matthieu</span>
                </span>
                <h2 className="section-heading" style={{ marginTop: '6px', marginBottom: 0 }}>
                  Modèle adaptatif & prédictions
                </h2>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setShowMlInspector(false)}
                aria-label="Fermer l’inspecteur ML"
              >
                <X size={16} />
              </button>
            </div>

            <div className="ml-inspector-section">
              <div className="ml-inspector-section-head">
                <h3>1. Données collectées (Supabase + Live)</h3>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    bootstrapAdaptiveModelFromProgress(progress, HSK_WORDS, true);
                    setMlRefreshTick((n) => n + 1);
                  }}
                >
                  <RefreshCw size={13} />
                  <span>Recalibrer</span>
                </button>
              </div>
              <div className="ml-kpi-grid">
                <div className="ml-kpi-box">
                  <span className="ml-kpi-val tabular-num">{adaptiveDiagnostics.dataStats.wordsPracticed}</span>
                  <span className="ml-kpi-lbl">Mots pratiqués</span>
                </div>
                <div className="ml-kpi-box">
                  <span className="ml-kpi-val tabular-num">{adaptiveDiagnostics.dataStats.historicalAnswers}</span>
                  <span className="ml-kpi-lbl">Réponses Supabase</span>
                </div>
                <div className="ml-kpi-box">
                  <span className="ml-kpi-val tabular-num">{adaptiveDiagnostics.dataStats.liveSampleCount}</span>
                  <span className="ml-kpi-lbl">Obs. chronométrées</span>
                </div>
                <div className="ml-kpi-box">
                  <span className="ml-kpi-val tabular-num">
                    {adaptiveDiagnostics.dataStats.avgValidResponseMs !== null
                      ? `${(adaptiveDiagnostics.dataStats.avgValidResponseMs / 1000).toFixed(1)} s`
                      : '—'}
                  </span>
                  <span className="ml-kpi-lbl">Temps actif moyen</span>
                </div>
              </div>
              <p className="page-desc" style={{ marginTop: '8px', marginBottom: 0 }}>
                Sinogrammes connus : <strong>{adaptiveDiagnostics.dataStats.knownCharsCount}</strong> · Outliers distraction filtrés :{' '}
                <strong>{adaptiveDiagnostics.dataStats.outlierFilteredCount}</strong> · Indices utilisés :{' '}
                <strong>{adaptiveDiagnostics.dataStats.hintCountTotal}</strong>
              </p>
            </div>

            <div className="ml-inspector-section">
              <h3>2. Entraînement du modèle</h3>
              <p className="page-desc" style={{ marginBottom: '8px' }}>
                <strong>{adaptiveDiagnostics.trainingStats.algorithm}</strong> ·{' '}
                {adaptiveDiagnostics.trainingStats.featureCount} variables ·{' '}
                <strong>{adaptiveDiagnostics.trainingStats.sampleCount}</strong> exemples appris (
                {adaptiveDiagnostics.trainingStats.historicalSampleCount} Supabase +{' '}
                {adaptiveDiagnostics.trainingStats.liveSampleCount} live)
              </p>
              <div className="ml-weights-list">
                {adaptiveDiagnostics.trainingStats.weights.map((w) => (
                  <div key={w.key} className="ml-weight-row">
                    <span className="ml-weight-label">{w.labelFr}</span>
                    <span className="ml-weight-vals tabular-num">
                      <strong>{w.weight >= 0 ? `+${w.weight.toFixed(2)}` : w.weight.toFixed(2)}</strong>
                      <span className={`ml-weight-delta ${w.delta >= 0 ? 'pos' : 'neg'}`}>
                        ({w.delta >= 0 ? `+${w.delta.toFixed(2)}` : w.delta.toFixed(2)})
                      </span>
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="ml-inspector-section">
              <h3>3. Résultats & prédictions produites</h3>
              <p className="page-desc" style={{ marginBottom: '8px' }}>
                Rappel moyen prédit sur vos mots vus :{' '}
                <strong>
                  {adaptiveDiagnostics.predictions.avgPredictedRecall !== null
                    ? `${Math.round(adaptiveDiagnostics.predictions.avgPredictedRecall * 100)} %`
                    : '—'}
                </strong>{' '}
                · Axe prioritaire : <strong>{adaptiveDiagnostics.predictions.focusAxisLabel}</strong>
              </p>

              <div className="ml-axis-grid">
                {adaptiveDiagnostics.predictions.axisBreakdown.map((ax) => (
                  <div key={ax.axis} className="ml-axis-box">
                    <div className="ml-axis-top">
                      <strong>{ax.label}</strong>
                      <span className="tabular-num">
                        {ax.avgPredictedRecall !== null ? `${Math.round(ax.avgPredictedRecall * 100)} %` : '—'}
                      </span>
                    </div>
                    <div className="ml-axis-sub tabular-num">
                      Réel : {ax.observedAccuracy !== null ? `${Math.round(ax.observedAccuracy * 100)} %` : '—'} ({ax.attempts} essais) · w=
                      {ax.modelWeight >= 0 ? `+${ax.modelWeight.toFixed(2)}` : ax.modelWeight.toFixed(2)}
                    </div>
                  </div>
                ))}
              </div>

              {adaptiveDiagnostics.predictions.fragileWords.length > 0 && (
                <div style={{ marginTop: '12px' }}>
                  <strong className="ml-subhead">Top 5 mots fragiles (rappel prédit le plus bas)</strong>
                  <div className="ml-word-pred-list">
                    {adaptiveDiagnostics.predictions.fragileWords.map((item) => (
                      <div key={item.word.id} className="ml-word-pred-row">
                        <span>
                          <strong>{item.word.hanzi}</strong> <span className="page-desc">({item.word.pinyin})</span>
                        </span>
                        <span className="tabular-num ml-pred-meta">
                          {SKILL_LABELS[item.weakestAxis].label} · <strong>{Math.round(item.minP * 100)} %</strong>
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {adaptiveDiagnostics.predictions.recommendedNext.length > 0 && (
                <div style={{ marginTop: '12px' }}>
                  <strong className="ml-subhead">Prochains mots choisis par le parcours IA</strong>
                  <div className="ml-word-pred-list">
                    {adaptiveDiagnostics.predictions.recommendedNext.map((item) => (
                      <div key={item.word.id} className="ml-word-pred-row">
                        <span>
                          <strong>{item.word.hanzi}</strong> <span className="page-desc">({item.word.fr})</span>
                        </span>
                        <span className="tabular-num ml-pred-meta">
                          {item.bucket} · <strong>{Math.round(item.minP * 100)} %</strong>
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
