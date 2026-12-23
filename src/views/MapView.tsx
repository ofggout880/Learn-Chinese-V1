import { Brush, Eye, Undo2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { DetailTarget } from '../components/WordDetailModal';
import { CATEGORIES, HSK_CHARS, HSK_WORDS, wordsById } from '../services/hskCatalog';
import { getCharStatus, getWordStatus } from '../services/progressionEngine';
import type { HskChar, HskLevel, HskWord, MasteryStatus, ProfileProgressState } from '../types/learning';

export function getMahjongLevelNumeral(level: HskLevel): string {
  if (level === 1) return '一';
  if (level === 2) return '二';
  return '三';
}

interface MapViewProps {
  progress: ProfileProgressState;
  onOpenDetail: (target: DetailTarget) => void;
  onSetWordStatus: (wordId: number, status: MasteryStatus) => void;
  onSetWordsStatusBatch: (wordIds: number[], status: MasteryStatus) => void;
  onSetCharStatus: (charEntry: HskChar, status: MasteryStatus) => void;
  onRestoreProfileSnapshot: (snapshot: ProfileProgressState) => void;
}

const BRUSH_OPTIONS: Array<{ status: MasteryStatus; label: string }> = [
  { status: 3, label: 'Vert (Connu 100 %)' },
  { status: 2, label: 'Orange (En cours)' },
  { status: 1, label: 'Rouge (Découvert)' },
  { status: 0, label: 'Blanc (Non appris)' },
];

export function MapView({
  progress,
  onOpenDetail,
  onSetWordStatus,
  onSetWordsStatusBatch,
  onSetCharStatus,
  onRestoreProfileSnapshot,
}: MapViewProps) {
  const [unitMode, setUnitMode] = useState<'words' | 'chars'>('words');
  const [levelFilter, setLevelFilter] = useState<HskLevel | 'all'>(1);
  const [catFilter, setCatFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<MasteryStatus | 'all'>('all');
  const [search, setSearch] = useState('');
  const [showPinyin, setShowPinyin] = useState(true);

  const [interactionMode, setInteractionMode] = useState<'inspect' | 'paint'>('inspect');
  const [brushStatus, setBrushStatus] = useState<MasteryStatus>(3);
  const [undoSnapshot, setUndoSnapshot] = useState<ProfileProgressState | null>(null);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  const levelBreakdown = useMemo(() => {
    const items = unitMode === 'words' ? HSK_WORDS : HSK_CHARS;
    const total = items.length;
    const counts: Record<HskLevel, number> = { 1: 0, 2: 0, 3: 0 };
    for (const item of items) {
      counts[item.level] += 1;
    }

    let cumulative = 0;
    const steps = ([1, 2, 3] as const).map((level) => {
      const count = counts[level];
      cumulative += count;
      const pct = total > 0 ? Math.round((count / total) * 100) : 0;
      const cumulativePct = total > 0 ? Math.round((cumulative / total) * 100) : 0;
      return {
        level,
        count,
        pct,
        cumulative,
        cumulativePct,
      };
    });

    return { total, counts, steps };
  }, [unitMode]);

  const activeStepSummary = useMemo(() => {
    const unitLabel = unitMode === 'words' ? 'mots' : 'caractères';
    if (levelFilter === 'all') {
      return {
        label: 'HSK 1 à 3',
        count: levelBreakdown.total,
        pct: 100,
        cumulative: levelBreakdown.total,
        cumulativePct: 100,
        unitLabel,
      };
    }
    const step = levelBreakdown.steps.find((s) => s.level === levelFilter)!;
    return {
      label: `HSK ${step.level}`,
      count: step.count,
      pct: step.pct,
      cumulative: step.cumulative,
      cumulativePct: step.cumulativePct,
      unitLabel,
    };
  }, [levelBreakdown, levelFilter, unitMode]);

  const wordStatusCounts = useMemo(() => {
    const counts: Record<MasteryStatus, number> = { 0: 0, 1: 0, 2: 0, 3: 0 };
    for (const w of HSK_WORDS) {
      counts[getWordStatus(progress, w.id)] += 1;
    }
    return counts;
  }, [progress]);

  const charStatusCounts = useMemo(() => {
    const counts: Record<MasteryStatus, number> = { 0: 0, 1: 0, 2: 0, 3: 0 };
    for (const c of HSK_CHARS) {
      counts[getCharStatus(progress, c, wordsById)] += 1;
    }
    return counts;
  }, [progress]);

  const filteredWords = useMemo(() => {
    const q = search.trim().toLowerCase();
    return HSK_WORDS.filter((w) => {
      if (levelFilter !== 'all' && w.level !== levelFilter) return false;
      if (catFilter !== 'all' && w.categoryId !== catFilter) return false;
      const st = getWordStatus(progress, w.id);
      if (statusFilter !== 'all' && st !== statusFilter) return false;
      if (!q) return true;
      return w.hanzi.includes(q) || w.pinyin.toLowerCase().includes(q) || w.fr.toLowerCase().includes(q);
    });
  }, [levelFilter, catFilter, statusFilter, search, progress]);

  const filteredChars = useMemo(() => {
    const q = search.trim().toLowerCase();
    return HSK_CHARS.filter((c) => {
      if (levelFilter !== 'all' && c.level !== levelFilter) return false;
      const st = getCharStatus(progress, c, wordsById);
      if (statusFilter !== 'all' && st !== statusFilter) return false;
      if (!q) return true;
      return c.char.includes(q) || c.pinyin.toLowerCase().includes(q) || c.fr.toLowerCase().includes(q);
    });
  }, [levelFilter, statusFilter, search, progress]);

  const handleTileWordClick = (word: HskWord) => {
    if (interactionMode === 'paint') {
      setUndoSnapshot(progress);
      onSetWordStatus(word.id, brushStatus);
    } else {
      onOpenDetail({ kind: 'word', word });
    }
  };

  const handleTileCharClick = (charEntry: HskChar) => {
    if (interactionMode === 'paint') {
      setUndoSnapshot(progress);
      onSetCharStatus(charEntry, brushStatus);
    } else {
      onOpenDetail({ kind: 'char', charEntry });
    }
  };

  const handleMarkFilteredWords = () => {
    if (unitMode !== 'words' || filteredWords.length === 0) return;
    setUndoSnapshot(progress);
    onSetWordsStatusBatch(
      filteredWords.map((w) => w.id),
      brushStatus
    );
  };

  const activeCounts = unitMode === 'words' ? wordStatusCounts : charStatusCounts;

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-title">Map interactive HSK 1 à 3</h1>
          <p className="page-desc">
            Clique sur n’importe quel mot ou caractère pour consulter sa fiche, ou active le mode Marquage rapide pour cocher directement ce que tu connais déjà.
          </p>
        </div>

        <div className="seg-group" role="group" aria-label="Unité de la Map">
          <button
            type="button"
            className={`seg-btn ${unitMode === 'words' ? 'is-active' : ''}`}
            onClick={() => setUnitMode('words')}
          >
            Mots HSK ({HSK_WORDS.length})
          </button>
          <button
            type="button"
            className={`seg-btn ${unitMode === 'chars' ? 'is-active' : ''}`}
            onClick={() => setUnitMode('chars')}
          >
            Caractères uniques ({HSK_CHARS.length})
          </button>
        </div>
      </div>

      <section className="surface-panel">
        <div className="map-legend">
          <button
            type="button"
            className={`legend-item ${statusFilter === 0 ? 'status-0' : ''}`}
            onClick={() => setStatusFilter((s) => (s === 0 ? 'all' : 0))}
          >
            <span className="legend-swatch status-0" aria-hidden="true" />
            <span className="tabular-num">Blanc Non appris ({activeCounts[0]})</span>
          </button>
          <button
            type="button"
            className={`legend-item ${statusFilter === 1 ? 'status-1' : ''}`}
            onClick={() => setStatusFilter((s) => (s === 1 ? 'all' : 1))}
          >
            <span className="legend-swatch status-1" aria-hidden="true" />
            <span className="tabular-num">Rouge Découvert ({activeCounts[1]})</span>
          </button>
          <button
            type="button"
            className={`legend-item ${statusFilter === 2 ? 'status-2' : ''}`}
            onClick={() => setStatusFilter((s) => (s === 2 ? 'all' : 2))}
          >
            <span className="legend-swatch status-2" aria-hidden="true" />
            <span className="tabular-num">Orange En cours ({activeCounts[2]})</span>
          </button>
          <button
            type="button"
            className={`legend-item ${statusFilter === 3 ? 'status-3' : ''}`}
            onClick={() => setStatusFilter((s) => (s === 3 ? 'all' : 3))}
          >
            <span className="legend-swatch status-3" aria-hidden="true" />
            <span className="tabular-num">Vert Connu 100 % ({activeCounts[3]})</span>
          </button>
          {statusFilter !== 'all' && (
            <button type="button" className="btn btn-sm" onClick={() => setStatusFilter('all')}>
              Toutes les couleurs
            </button>
          )}
        </div>

        <div className="toolbar-row section-gap map-primary-bar">
          <div className="seg-group" role="group" aria-label="Filtrer par niveau HSK">
            {(['all', 1, 2, 3] as const).map((lvl) => (
              <button
                key={String(lvl)}
                type="button"
                className={`seg-btn ${levelFilter === lvl ? 'is-active' : ''}`}
                onClick={() => setLevelFilter(lvl)}
              >
                {lvl === 'all' ? 'Tous' : `HSK ${lvl}`}
              </button>
            ))}
          </div>

          <button
            type="button"
            className="btn btn-sm mobile-only-inline map-filters-toggle"
            aria-expanded={mobileFiltersOpen}
            onClick={() => setMobileFiltersOpen((v) => !v)}
          >
            {mobileFiltersOpen ? 'Masquer filtres' : 'Filtres & Marquage'}
          </button>
        </div>

        <div className="map-hsk-overview" aria-label="Répartition HSK 1 à 3">
          <div className="map-hsk-overview-head">
            <strong className="tabular-num">
              {activeStepSummary.label} · {activeStepSummary.count} {activeStepSummary.unitLabel} ({activeStepSummary.pct} %)
            </strong>
            <span className="map-hsk-overview-total tabular-num">
              Total HSK 1–3 : {levelBreakdown.total} {activeStepSummary.unitLabel}
              {levelFilter !== 'all' && levelFilter > 1
                ? ` · Cumul 1–${levelFilter} : ${activeStepSummary.cumulative} (${activeStepSummary.cumulativePct} %)`
                : ''}
            </span>
          </div>

          <div
            className="map-share-bar"
            role="presentation"
            aria-hidden="true"
          >
            {levelBreakdown.steps.map((step) => {
              const isSelected = levelFilter === 'all' || levelFilter === step.level;
              return (
                <span
                  key={step.level}
                  className={`map-share-seg ${isSelected ? 'is-active' : ''}`}
                  style={{ width: `${step.pct}%` }}
                />
              );
            })}
          </div>

          <div className="map-share-steps" role="group" aria-label="Poids de chaque étape jusqu'à HSK 3">
            {levelBreakdown.steps.map((step) => {
              const isSelected = levelFilter === step.level;
              return (
                <button
                  key={step.level}
                  type="button"
                  className={`map-share-step ${isSelected ? 'is-active' : ''}`}
                  aria-pressed={isSelected}
                  onClick={() => setLevelFilter(step.level)}
                >
                  <span className="map-share-step-top">
                    <span>HSK {step.level}</span>
                    <span className="tabular-num">{step.pct} %</span>
                  </span>
                  <span className="map-share-step-meta tabular-num">
                    {step.count} {activeStepSummary.unitLabel} · cumul {step.cumulativePct} %
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className={`map-secondary-controls ${mobileFiltersOpen ? 'is-expanded' : ''}`}>
          <div className="toolbar-row" style={{ marginTop: 8 }}>
            {unitMode === 'words' && (
              <select
                className="select-control"
                aria-label="Filtrer par catégorie"
                value={catFilter}
                onChange={(e) => setCatFilter(e.target.value)}
              >
                <option value="all">Toutes catégories</option>
                {CATEGORIES.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            )}

            <input
              type="search"
              className="input-control"
              placeholder="Rechercher hanzi, pinyin, français…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />

            <label className="legend-item">
              <input
                type="checkbox"
                checked={showPinyin}
                onChange={(e) => setShowPinyin(e.target.checked)}
              />
              <span>Afficher pinyin</span>
            </label>
          </div>

          <div className="divider-band toolbar-row" style={{ marginBottom: 0 }}>
          <div className="seg-group" role="group" aria-label="Mode d'interaction Map">
            <button
              type="button"
              className={`seg-btn ${interactionMode === 'inspect' ? 'is-active' : ''}`}
              onClick={() => setInteractionMode('inspect')}
            >
              <Eye size={14} style={{ marginRight: 6, verticalAlign: 'middle' }} />
              <span>Mode Fiche</span>
            </button>
            <button
              type="button"
              className={`seg-btn ${interactionMode === 'paint' ? 'is-active' : ''}`}
              onClick={() => setInteractionMode('paint')}
            >
              <Brush size={14} style={{ marginRight: 6, verticalAlign: 'middle' }} />
              <span>Marquage rapide</span>
            </button>
          </div>

          {interactionMode === 'paint' && (
            <>
              <div className="toolbar-row" style={{ marginBottom: 0 }}>
                {BRUSH_OPTIONS.map((opt) => (
                  <button
                    key={opt.status}
                    type="button"
                    className={`btn btn-sm status-${opt.status}`}
                    aria-pressed={brushStatus === opt.status}
                    onClick={() => setBrushStatus(opt.status)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              {unitMode === 'words' && filteredWords.length > 0 && (
                <button type="button" className="btn btn-sm" onClick={handleMarkFilteredWords}>
                  Tout marquer ({filteredWords.length})
                </button>
              )}
              {undoSnapshot && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    onRestoreProfileSnapshot(undoSnapshot);
                    setUndoSnapshot(null);
                  }}
                >
                  <Undo2 size={14} />
                  <span>Annuler</span>
                </button>
              )}
            </>
          )}
        </div>
        </div>
      </section>

      {unitMode === 'words' ? (
        <div className="map-grid" aria-label="Grille des mots HSK">
          {filteredWords.map((w) => {
            const st = getWordStatus(progress, w.id);
            const hanziSizeClass =
              w.hanzi.length >= 4 ? 'is-hanzi-4' : w.hanzi.length === 3 ? 'is-hanzi-3' : '';
            return (
              <button
                key={w.id}
                type="button"
                className={`map-tile status-${st}`}
                title={`${w.hanzi} (${w.pinyin}) : ${w.fr}`}
                onClick={() => handleTileWordClick(w)}
              >
                <span className="map-tile-numeral" aria-hidden="true">{getMahjongLevelNumeral(w.level)}</span>
                <span className={`map-tile-hanzi ${hanziSizeClass}`}>{w.hanzi}</span>
                {showPinyin && <span className="map-tile-pinyin">{w.pinyin}</span>}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="map-grid" aria-label="Grille des caractères uniques">
          {filteredChars.map((c) => {
            const st = getCharStatus(progress, c, wordsById);
            return (
              <button
                key={c.char}
                type="button"
                className={`map-tile status-${st}`}
                title={`${c.char} (${c.pinyin}) : ${c.fr}`}
                onClick={() => handleTileCharClick(c)}
              >
                <span className="map-tile-numeral" aria-hidden="true">{getMahjongLevelNumeral(c.level)}</span>
                <span className="map-tile-hanzi">{c.char}</span>
                {showPinyin && <span className="map-tile-pinyin">{c.pinyin}</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
