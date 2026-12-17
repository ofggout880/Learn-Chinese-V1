import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  ChevronDown,
  ChevronUp,
  Clock,
  Gamepad2,
  GraduationCap,
  Grid3X3,
  Play,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import type { DetailTarget } from '../components/WordDetailModal';
import { CATEGORIES, HSK_WORDS, getResumeUnitInfo } from '../services/hskCatalog';
import { pickRecommendedHsk1Unit } from '../services/lessonGenerator';
import {
  computeSkillCoverage,
  countWordStatuses,
  getActiveErrorWordIds,
  getDueReviewWordIds,
  getWordStatus,
} from '../services/progressionEngine';
import type { QuizFormatFilter, QuizSource } from '../services/quizGenerator';
import { SKILL_AXES, SKILL_LABELS } from '../services/skillAxes';
import type { AppTab, HskLevel, MasteryStatus, ProfileId, ProfileProgressState } from '../types/learning';

interface DashboardViewProps {
  profileId: ProfileId;
  progress: ProfileProgressState;
  onNavigateTab: (tab: AppTab) => void;
  onLaunchQuiz: (source: QuizSource, format?: QuizFormatFilter) => void;
  onOpenDetail: (target: DetailTarget) => void;
  onOpenTetraHsk?: () => void;
  onStartLesson?: () => void;
}

const STATUS_LABELS: Record<MasteryStatus, string> = {
  0: 'Blanc (Non appris)',
  1: 'Rouge (Découvert)',
  2: 'Orange (En cours)',
  3: 'Vert (Connu 100 %)',
};

export function DashboardView({
  profileId,
  progress,
  onNavigateTab,
  onLaunchQuiz,
  onOpenDetail,
  onOpenTetraHsk,
  onStartLesson,
}: DashboardViewProps) {
  const [wordFilter, setWordFilter] = useState<'learned' | 'learning' | 'discovered'>('learned');
  const [search, setSearch] = useState('');
  const [mobileLevelsOpen, setMobileLevelsOpen] = useState(false);
  const [mobileSkillsOpen, setMobileSkillsOpen] = useState(false);
  const [mobileBottomBox, setMobileBottomBox] = useState<'categories' | 'words' | null>(null);

  const globalCounts = useMemo(() => countWordStatuses(HSK_WORDS, progress), [progress]);
  const errorIds = useMemo(() => getActiveErrorWordIds(progress), [progress]);
  const dueIds = useMemo(() => getDueReviewWordIds(progress), [progress]);
  const resumeUnit = useMemo(() => getResumeUnitInfo(progress, profileId), [progress, profileId]);
  const recommendedHsk1Unit = useMemo(
    () => pickRecommendedHsk1Unit(progress, profileId),
    [progress, profileId]
  );

  const levelStats = useMemo(() => {
    return ([1, 2, 3] as HskLevel[]).map((lvl) => {
      const words = HSK_WORDS.filter((w) => w.level === lvl);
      const counts = countWordStatuses(words, progress);
      const skills = computeSkillCoverage(words, progress);
      const known = counts[3];
      const active = counts[1] + counts[2] + counts[3];
      const pctKnown = words.length ? known / words.length : 0;
      return { level: lvl, words, counts, skills, known, active, pctKnown };
    });
  }, [progress]);

  const categoryRows = useMemo(() => {
    return CATEGORIES.map((cat) => {
      const words = HSK_WORDS.filter((w) => w.categoryId === cat.id);
      const counts = countWordStatuses(words, progress);
      const ratio = words.length ? counts[3] / words.length : 0;
      return { cat, counts, ratio };
    });
  }, [progress]);

  const filteredWords = useMemo(() => {
    const targetStatus: MasteryStatus =
      wordFilter === 'learned' ? 3 : wordFilter === 'learning' ? 2 : 1;
    const q = search.trim().toLowerCase();
    return HSK_WORDS.filter((w) => {
      if (getWordStatus(progress, w.id) !== targetStatus) return false;
      if (!q) return true;
      return (
        w.hanzi.includes(q) ||
        w.pinyin.toLowerCase().includes(q) ||
        w.fr.toLowerCase().includes(q)
      );
    }).slice(0, 48);
  }, [progress, wordFilter, search]);

  const hsk1Mastered = levelStats[0].known;
  const hsk2CumulMastered = levelStats[0].known + levelStats[1].known;
  const hsk3CumulMastered = globalCounts[3];
  const accuracy =
    progress.totalAnswers > 0
      ? Math.round((progress.totalCorrect / progress.totalAnswers) * 100)
      : 0;
  const globalPct = Math.round((globalCounts[3] / 1000) * 100);
  const ringRadius = 22;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset = ringCircumference * (1 - globalCounts[3] / 1000);

  return (
    <div>
      <div className="dashboard-top-actions">
        <button
          type="button"
          className="btn btn-primary is-hero-cta dashboard-lesson-hero-btn"
          onClick={() => {
            if (onStartLesson) {
              onStartLesson();
            } else {
              onNavigateTab('lecon');
            }
          }}
        >
          <GraduationCap size={20} />
          <span className="dashboard-lesson-hero-copy">
            <strong>Faire une leçon</strong>
            <span className="dashboard-lesson-hero-sub">
              HSK 1 · {recommendedHsk1Unit.title} · 15 exercices
            </span>
          </span>
        </button>

        <div className="dashboard-quad-grid" role="group" aria-label="Actions rapides">
          <button
            type="button"
            className="btn is-secondary-cta dashboard-quad-btn"
            onClick={() => onNavigateTab('parcours')}
          >
            <BookOpen size={16} />
            <span>
              Continuer le parcours{resumeUnit ? ` · ${resumeUnit.code}` : ''}
            </span>
          </button>

          <button
            type="button"
            className="btn is-secondary-cta dashboard-quad-btn"
            disabled={errorIds.length === 0}
            onClick={() => onLaunchQuiz({ type: 'errors' }, 'mix')}
          >
            <AlertTriangle size={16} />
            <span>Erreurs passées ({errorIds.length})</span>
          </button>

          <button
            type="button"
            className="btn is-secondary-cta dashboard-quad-btn"
            onClick={() => {
              if (onOpenTetraHsk) {
                onOpenTetraHsk();
              } else {
                window.location.hash = '#/jeu-video';
              }
            }}
          >
            <Gamepad2 size={16} />
            <span>Tetra HSK</span>
          </button>

          <button
            type="button"
            className="btn is-secondary-cta dashboard-quad-btn"
            disabled={dueIds.length === 0}
            onClick={() => onLaunchQuiz({ type: 'due' }, 'mix')}
          >
            <Clock size={16} />
            <span>À réviser ({dueIds.length})</span>
          </button>
        </div>
      </div>

      <section className="mobile-only mobile-essential-wrap" aria-label="Essentiel mobile">
        <div className="surface-panel mobile-essential-panel mobile-hero-card">
          <div className="mobile-hero-top">
            <div>
              <span className="mobile-hero-badge">Session du jour</span>
              <div className="mobile-hero-title tabular-num">
                {globalCounts[3]} / 1 000 mots connus
              </div>
              <div className="tabular-num page-desc">
                {accuracy}% précision ({progress.sessionsCompleted} sessions)
              </div>
            </div>
            <div className="mobile-hero-ring" aria-hidden="true">
              <svg width="54" height="54" viewBox="0 0 54 54">
                <circle className="mobile-hero-ring-bg" cx="27" cy="27" r={ringRadius} />
                <circle
                  className="mobile-hero-ring-fill"
                  cx="27"
                  cy="27"
                  r={ringRadius}
                  strokeDasharray={ringCircumference}
                  strokeDashoffset={ringOffset}
                />
              </svg>
              <span className="mobile-hero-ring-pct tabular-num">{globalPct}%</span>
            </div>
          </div>
          <div
            className="meter-track"
            role="progressbar"
            aria-valuenow={globalPct}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div className="meter-fill" style={{ transform: `scaleX(${globalCounts[3] / 1000})` }} />
          </div>
        </div>

        <div className="mobile-status-quad" aria-label="Résumé des statuts">
          <div className="mobile-quad-cell status-3">
            <span className="mobile-quad-val">{globalCounts[3]}</span>
            <span className="mobile-quad-lbl">Connus</span>
          </div>
          <div className="mobile-quad-cell status-2">
            <span className="mobile-quad-val">{globalCounts[2]}</span>
            <span className="mobile-quad-lbl">En cours</span>
          </div>
          <div className="mobile-quad-cell status-1">
            <span className="mobile-quad-val">{globalCounts[1]}</span>
            <span className="mobile-quad-lbl">Découverts</span>
          </div>
          <div className="mobile-quad-cell status-0">
            <span className="mobile-quad-val">{globalCounts[0]}</span>
            <span className="mobile-quad-lbl">À voir</span>
          </div>
        </div>
      </section>

      <section className="stats-strip desktop-only" aria-label="Compteurs globaux">
        <div className="stat-cell status-3">
          <div className="stat-value">{globalCounts[3]}</div>
          <div className="stat-label">{STATUS_LABELS[3]}</div>
        </div>
        <div className="stat-cell status-2">
          <div className="stat-value">{globalCounts[2]}</div>
          <div className="stat-label">{STATUS_LABELS[2]}</div>
        </div>
        <div className="stat-cell status-1">
          <div className="stat-value">{globalCounts[1]}</div>
          <div className="stat-label">{STATUS_LABELS[1]}</div>
        </div>
        <div className="stat-cell status-0">
          <div className="stat-value">{globalCounts[0]}</div>
          <div className="stat-label">{STATUS_LABELS[0]}</div>
        </div>
        <div className="stat-cell">
          <div className="stat-value">{accuracy}%</div>
          <div className="stat-label">
            Précision ({progress.sessionsCompleted} sessions)
          </div>
        </div>
      </section>

      <section className="surface-panel section-gap desktop-only" aria-label="Progression par palier HSK">
        <h2 className="section-heading">Avancement par niveau HSK 3.0</h2>
        <div className="hsk-levels-grid">
          {levelStats.map((st) => {
            const cumulKnown =
              st.level === 1
                ? hsk1Mastered
                : st.level === 2
                  ? hsk2CumulMastered
                  : hsk3CumulMastered;
            const cumulTarget = st.level === 1 ? 300 : st.level === 2 ? 500 : 1000;
            return (
              <div key={st.level}>
                <div className="level-row-head">
                  <span className="level-name">HSK {st.level}</span>
                  <span className="tabular-num page-desc">
                    {st.known} / {st.words.length} connus
                    <span className="desktop-only"> (cumulé {cumulKnown} / {cumulTarget})</span>
                  </span>
                </div>
                <div className="meter-track" role="progressbar" aria-valuenow={Math.round(st.pctKnown * 100)} aria-valuemin={0} aria-valuemax={100}>
                  <div className="meter-fill" style={{ transform: `scaleX(${st.pctKnown})` }} />
                </div>
                <div className="toolbar-row level-actions-row">
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onLaunchQuiz({ type: 'level', level: st.level }, 'mix')}
                  >
                    <Play size={14} />
                    <span>Exercice HSK {st.level}</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm desktop-only"
                    onClick={() => onNavigateTab('map')}
                  >
                    <Grid3X3 size={14} />
                    <span>Voir sur la Map</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <section className="surface-panel section-gap mobile-only" aria-label="Avancement HSK mobile">
        <button
          type="button"
          className="mobile-collapse-btn"
          aria-expanded={mobileLevelsOpen}
          onClick={() => setMobileLevelsOpen((v) => !v)}
        >
          <span className="level-name">HSK 1</span>
          <span className="mobile-collapse-meta tabular-num">
            <span>
              {levelStats[0].known} / {levelStats[0].words.length} connus
            </span>
            {mobileLevelsOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          </span>
        </button>
        <div
          className="meter-track"
          style={{ marginTop: 8 }}
          role="progressbar"
          aria-valuenow={Math.round(levelStats[0].pctKnown * 100)}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div className="meter-fill" style={{ transform: `scaleX(${levelStats[0].pctKnown})` }} />
        </div>
        <div className="toolbar-row level-actions-row">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => onLaunchQuiz({ type: 'level', level: 1 }, 'mix')}
          >
            <Play size={14} />
            <span>Exercice HSK 1</span>
          </button>
        </div>

        {mobileLevelsOpen && (
          <div className="mobile-unfolded-stack">
            {levelStats.slice(1).map((st) => (
              <div key={st.level}>
                <div className="level-row-head">
                  <span className="level-name">HSK {st.level}</span>
                  <span className="tabular-num page-desc">
                    {st.known} / {st.words.length} connus
                  </span>
                </div>
                <div
                  className="meter-track"
                  role="progressbar"
                  aria-valuenow={Math.round(st.pctKnown * 100)}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <div className="meter-fill" style={{ transform: `scaleX(${st.pctKnown})` }} />
                </div>
                <div className="toolbar-row level-actions-row">
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onLaunchQuiz({ type: 'level', level: st.level }, 'mix')}
                  >
                    <Play size={14} />
                    <span>Exercice HSK {st.level}</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="surface-panel section-gap desktop-only" aria-label="Compétences par niveau HSK">
        <h2 className="section-heading">Compétences par niveau HSK</h2>
        <p className="page-desc" style={{ marginBottom: 14 }}>
          Calculé à partir de tes réponses aux quiz : un mot est validé sur une compétence après 2 bonnes réponses d’affilée dans ce type d’exercice.
        </p>
        <div className="skills-levels-grid">
          {levelStats.map((st) => (
            <div key={st.level} className="skill-level-card">
              <div className="level-row-head">
                <span className="level-name">HSK {st.level}</span>
                <span className="tabular-num page-desc">{st.words.length} mots</span>
              </div>
              <div className="skill-rows">
                {SKILL_AXES.map((axis) => {
                  const cov = st.skills[axis];
                  const meta = SKILL_LABELS[axis];
                  return (
                    <div key={axis} className="skill-row-wrap">
                      <div className="skill-row">
                        <span className="skill-label" title={meta.desc}>
                          {meta.label}
                        </span>
                        <span
                          className="meter-track"
                          role="progressbar"
                          aria-label={`${meta.label} HSK ${st.level}`}
                          aria-valuenow={cov.pct}
                          aria-valuemin={0}
                          aria-valuemax={100}
                        >
                          <span className="meter-fill" style={{ transform: `scaleX(${cov.pct / 100})` }} />
                        </span>
                        <span className="skill-pct tabular-num">{cov.pct} %</span>
                      </div>
                      <div className="page-desc skill-sub tabular-num">
                        {cov.validated} / {cov.total} mots validés
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="surface-panel section-gap mobile-only" aria-label="Compétences HSK mobile">
        <button
          type="button"
          className="mobile-collapse-btn"
          aria-expanded={mobileSkillsOpen}
          onClick={() => setMobileSkillsOpen((v) => !v)}
        >
          <span className="level-name">Compétences · HSK 1</span>
          <span className="mobile-collapse-meta">
            <span>HSK 2 & 3</span>
            {mobileSkillsOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          </span>
        </button>
        <div className="skill-rows" style={{ marginTop: 10 }}>
          {SKILL_AXES.map((axis) => {
            const cov = levelStats[0].skills[axis];
            const meta = SKILL_LABELS[axis];
            return (
              <div key={axis} className="skill-row-wrap">
                <div className="skill-row">
                  <span className="skill-label" title={meta.desc}>
                    {meta.label}
                  </span>
                  <span
                    className="meter-track"
                    role="progressbar"
                    aria-label={`${meta.label} HSK 1 mobile`}
                    aria-valuenow={cov.pct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                  >
                    <span className="meter-fill" style={{ transform: `scaleX(${cov.pct / 100})` }} />
                  </span>
                  <span className="skill-pct tabular-num">{cov.pct} %</span>
                </div>
                <div className="page-desc skill-sub tabular-num">
                  {cov.validated} / {cov.total} mots validés
                </div>
              </div>
            );
          })}
        </div>

        {mobileSkillsOpen && (
          <div className="mobile-unfolded-stack">
            {levelStats.slice(1).map((st) => (
              <div key={st.level} className="skill-level-card">
                <div className="level-row-head">
                  <span className="level-name">HSK {st.level}</span>
                  <span className="tabular-num page-desc">{st.words.length} mots</span>
                </div>
                <div className="skill-rows">
                  {SKILL_AXES.map((axis) => {
                    const cov = st.skills[axis];
                    const meta = SKILL_LABELS[axis];
                    return (
                      <div key={axis} className="skill-row-wrap">
                        <div className="skill-row">
                          <span className="skill-label" title={meta.desc}>
                            {meta.label}
                          </span>
                          <span
                            className="meter-track"
                            role="progressbar"
                            aria-label={`${meta.label} HSK ${st.level} mobile`}
                            aria-valuenow={cov.pct}
                            aria-valuemin={0}
                            aria-valuemax={100}
                          >
                            <span className="meter-fill" style={{ transform: `scaleX(${cov.pct / 100})` }} />
                          </span>
                          <span className="skill-pct tabular-num">{cov.pct} %</span>
                        </div>
                        <div className="page-desc skill-sub tabular-num">
                          {cov.validated} / {cov.total} mots validés
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="section-gap mobile-only" aria-label="Accès rapide catégories et mots">
        <div className="mobile-dual-boxes">
          <button
            type="button"
            className={`mobile-mini-box ${mobileBottomBox === 'categories' ? 'is-active' : ''}`}
            aria-expanded={mobileBottomBox === 'categories'}
            onClick={() =>
              setMobileBottomBox((prev) => (prev === 'categories' ? null : 'categories'))
            }
          >
            <div className="mobile-mini-box-top">
              <strong>Catégories thématiques</strong>
              {mobileBottomBox === 'categories' ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
            </div>
            <span className="page-desc tabular-num">{CATEGORIES.length} thèmes suivis</span>
          </button>

          <button
            type="button"
            className={`mobile-mini-box ${mobileBottomBox === 'words' ? 'is-active' : ''}`}
            aria-expanded={mobileBottomBox === 'words'}
            onClick={() => setMobileBottomBox((prev) => (prev === 'words' ? null : 'words'))}
          >
            <div className="mobile-mini-box-top">
              <strong>Mes mots par statut</strong>
              {mobileBottomBox === 'words' ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
            </div>
            <span className="page-desc tabular-num">
              {globalCounts[3]} connus · {globalCounts[2]} en cours
            </span>
          </button>
        </div>

        {mobileBottomBox === 'categories' && (
          <div className="surface-panel" style={{ marginTop: 10 }}>
            <div className="level-row-head">
              <strong className="level-name">Catégories thématiques</strong>
              <button type="button" className="btn btn-sm" onClick={() => onNavigateTab('parcours')}>
                <span>Paliers</span>
                <ArrowRight size={14} />
              </button>
            </div>
            <div className="mobile-cat-list">
              {categoryRows.map(({ cat, counts, ratio }) => (
                <div key={cat.id} className="mobile-cat-row">
                  <div className="mobile-cat-info">
                    <div className="mobile-cat-top">
                      <strong>{cat.short}</strong>
                      <span className="tabular-num page-desc">
                        {counts[3]} / {counts.total} connus
                      </span>
                    </div>
                    <div className="meter-track">
                      <div className="meter-fill" style={{ transform: `scaleX(${ratio})` }} />
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      onLaunchQuiz({ type: 'category', categoryId: cat.id, level: 'all' }, 'mix')
                    }
                  >
                    Quiz
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {mobileBottomBox === 'words' && (
          <div className="surface-panel" style={{ marginTop: 10 }}>
            <div className="toolbar-row mobile-full-toolbar">
              <div className="seg-group mobile-seg-3" role="group" aria-label="Filtrer par statut mobile">
                <button
                  type="button"
                  className={`seg-btn ${wordFilter === 'learned' ? 'is-active' : ''}`}
                  onClick={() => setWordFilter('learned')}
                >
                  Connus ({globalCounts[3]})
                </button>
                <button
                  type="button"
                  className={`seg-btn ${wordFilter === 'learning' ? 'is-active' : ''}`}
                  onClick={() => setWordFilter('learning')}
                >
                  En cours ({globalCounts[2]})
                </button>
                <button
                  type="button"
                  className={`seg-btn ${wordFilter === 'discovered' ? 'is-active' : ''}`}
                  onClick={() => setWordFilter('discovered')}
                >
                  Découverts ({globalCounts[1]})
                </button>
              </div>
              <input
                type="search"
                className="input-control mobile-search-full"
                placeholder="Filtrer (hanzi, pinyin, français)"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>

            {filteredWords.length === 0 ? (
              <p className="page-desc">
                Aucun mot dans cette catégorie pour l’instant.
              </p>
            ) : (
              <div className="word-chip-list">
                {filteredWords.map((w) => (
                  <button
                    key={w.id}
                    type="button"
                    className={`word-chip status-${getWordStatus(progress, w.id)}`}
                    onClick={() => onOpenDetail({ kind: 'word', word: w })}
                  >
                    <span className="word-chip-hanzi">{w.hanzi}</span>
                    <span>{w.pinyin}</span>
                    <span>({w.fr})</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      <section className="surface-panel section-gap desktop-only" aria-label="Progression par catégorie thématique">
        <div className="level-row-head">
          <h2 className="section-heading">Catégories thématiques suivies</h2>
          <button type="button" className="btn btn-sm" onClick={() => onNavigateTab('parcours')}>
            <span>Ouvrir les paliers</span>
            <ArrowRight size={14} />
          </button>
        </div>
        <div className="mobile-cat-list mobile-only">
          {categoryRows.map(({ cat, counts, ratio }) => (
            <div key={cat.id} className="mobile-cat-row">
              <div className="mobile-cat-info">
                <div className="mobile-cat-top">
                  <strong>{cat.short}</strong>
                  <span className="tabular-num page-desc">
                    {counts[3]} / {counts.total} connus
                  </span>
                </div>
                <div className="meter-track">
                  <div className="meter-fill" style={{ transform: `scaleX(${ratio})` }} />
                </div>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  onLaunchQuiz({ type: 'category', categoryId: cat.id, level: 'all' }, 'mix')
                }
              >
                Quiz
              </button>
            </div>
          ))}
        </div>

        <div className="desktop-only" style={{ overflowX: 'auto' }}>
          <table className="category-table">
            <thead>
              <tr>
                <th>Catégorie</th>
                <th>Connu (Vert)</th>
                <th>En cours (Orange)</th>
                <th>Découvert (Rouge)</th>
                <th>Total mots</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {categoryRows.map(({ cat, counts, ratio }) => (
                <tr key={cat.id}>
                  <td>
                    <div>
                      <strong>{cat.label}</strong>
                    </div>
                    <div className="meter-track" style={{ marginTop: 4, maxWidth: 220 }}>
                      <div className="meter-fill" style={{ transform: `scaleX(${ratio})` }} />
                    </div>
                  </td>
                  <td className="tabular-num">{counts[3]}</td>
                  <td className="tabular-num">{counts[2]}</td>
                  <td className="tabular-num">{counts[1]}</td>
                  <td className="tabular-num">{counts.total}</td>
                  <td>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        onLaunchQuiz({ type: 'category', categoryId: cat.id, level: 'all' }, 'mix')
                      }
                    >
                      S’entraîner
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="surface-panel section-gap desktop-only" aria-label="Liste des mots appris">
        <div className="level-row-head mobile-stack-head">
          <h2 className="section-heading">Mes mots par statut</h2>
          <div className="toolbar-row mobile-full-toolbar">
            <div className="seg-group mobile-seg-3" role="group" aria-label="Filtrer par statut">
              <button
                type="button"
                className={`seg-btn ${wordFilter === 'learned' ? 'is-active' : ''}`}
                onClick={() => setWordFilter('learned')}
              >
                Connus ({globalCounts[3]})
              </button>
              <button
                type="button"
                className={`seg-btn ${wordFilter === 'learning' ? 'is-active' : ''}`}
                onClick={() => setWordFilter('learning')}
              >
                En cours ({globalCounts[2]})
              </button>
              <button
                type="button"
                className={`seg-btn ${wordFilter === 'discovered' ? 'is-active' : ''}`}
                onClick={() => setWordFilter('discovered')}
              >
                Découverts ({globalCounts[1]})
              </button>
            </div>
            <input
              type="search"
              className="input-control mobile-search-full"
              placeholder="Filtrer (hanzi, pinyin, français)"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>

        {filteredWords.length === 0 ? (
          <p className="page-desc">
            Aucun mot dans cette catégorie pour l’instant. Explore un palier dans Parcours ou coche tes acquis sur la Map.
          </p>
        ) : (
          <div className="word-chip-list">
            {filteredWords.map((w) => (
              <button
                key={w.id}
                type="button"
                className={`word-chip status-${getWordStatus(progress, w.id)}`}
                onClick={() => onOpenDetail({ kind: 'word', word: w })}
              >
                <span className="word-chip-hanzi">{w.hanzi}</span>
                <span>{w.pinyin}</span>
                <span>({w.fr})</span>
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
