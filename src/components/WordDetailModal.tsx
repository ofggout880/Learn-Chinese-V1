import { Volume2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ExampleSentenceBlock } from './ExampleSentenceBlock';
import { audioPlayer } from '../services/audioPlayer';
import {
  categoriesById,
  charsByChar,
  getRelatedWordsForChar,
  getSentenceForWord,
  getWordChars,
} from '../services/hskCatalog';
import { SKILL_AXES, SKILL_LABELS } from '../services/skillAxes';
import type { HskChar, HskWord, MasteryStatus, WordProgress } from '../types/learning';

export type DetailTarget =
  | { kind: 'word'; word: HskWord }
  | { kind: 'char'; charEntry: HskChar };

interface WordDetailModalProps {
  target: DetailTarget | null;
  status: MasteryStatus;
  wordProgress?: WordProgress;
  onClose: () => void;
  onSetWordStatus: (wordId: number, status: MasteryStatus) => void;
  onSetCharStatus: (charEntry: HskChar, status: MasteryStatus) => void;
  onSelectTarget: (target: DetailTarget) => void;
}

const STATUS_CHOICES: Array<{ status: MasteryStatus; label: string }> = [
  { status: 0, label: 'Blanc (Non appris)' },
  { status: 1, label: 'Rouge (Découvert)' },
  { status: 2, label: 'Orange (En cours)' },
  { status: 3, label: 'Vert (Connu 100 %)' },
];

export function WordDetailModal({
  target,
  status,
  wordProgress,
  onClose,
  onSetWordStatus,
  onSetCharStatus,
  onSelectTarget,
}: WordDetailModalProps) {
  const [playingPath, setPlayingPath] = useState<string | null>(null);

  useEffect(() => {
    return audioPlayer.subscribe(setPlayingPath);
  }, []);

  useEffect(() => {
    if (!target) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [target, onClose]);

  if (!target) return null;

  if (target.kind === 'char') {
    const ch = target.charEntry;
    const related = getRelatedWordsForChar(ch);
    return (
      <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={`Caractère ${ch.char}`} onClick={onClose}>
        <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
          <div className="modal-head">
            <div>
              <h2 className="hanzi-hero">{ch.char}</h2>
              <p className="pinyin-lead">{ch.pinyin}</p>
              <p className="fr-lead">{ch.fr}</p>
              <div className="toolbar-row" style={{ marginBottom: 0 }}>
                <span className={`status-badge status-${status}`}>HSK {ch.level}</span>
              </div>
            </div>
            <button type="button" className="btn btn-sm" onClick={onClose} aria-label="Fermer">
              <X size={16} />
            </button>
          </div>

          <div className="toolbar-row">
            <button
              type="button"
              className={`icon-audio-btn ${playingPath === ch.audio ? 'is-playing' : ''}`}
              onClick={() => audioPlayer.play(ch.audio, ch.char)}
            >
              <Volume2 size={15} />
              <span>Écouter (MP3)</span>
            </button>
          </div>

          <div className="divider-band">
            <p className="section-heading">Statut sur la Map</p>
            <div className="toolbar-row">
              {STATUS_CHOICES.map((opt) => (
                <button
                  key={opt.status}
                  type="button"
                  className={`btn btn-sm status-${opt.status}`}
                  aria-pressed={status === opt.status}
                  onClick={() => onSetCharStatus(ch, opt.status)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="divider-band">
            <p className="section-heading">Mots HSK 1 à 3 utilisant ce caractère ({related.length})</p>
            <div className="word-chip-list">
              {related.map((rw) => (
                <button
                  key={rw.id}
                  type="button"
                  className="char-pill-btn"
                  onClick={() => onSelectTarget({ kind: 'word', word: rw })}
                >
                  <span className="word-chip-hanzi">{rw.hanzi}</span>
                  <span>{rw.pinyin}</span>
                  <span>({rw.fr})</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    );
  }

  const word = target.word;
  const cat = categoriesById.get(word.categoryId);
  const sentence = getSentenceForWord(word);
  const chars = getWordChars(word);

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={`Fiche ${word.hanzi}`} onClick={onClose}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h2 className="hanzi-hero">{word.hanzi}</h2>
            <p className="pinyin-lead">{word.pinyin}</p>
            <p className="fr-lead">{word.fr}</p>
            {word.frAlt.length > 0 && (
              <p className="page-desc">Autres sens : {word.frAlt.join(', ')}</p>
            )}
            <div className="toolbar-row" style={{ marginTop: 8, marginBottom: 0 }}>
              <span className={`status-badge status-${status}`}>HSK {word.level}</span>
              {cat && <span className="status-badge">{cat.label}</span>}
            </div>
          </div>
          <button type="button" className="btn btn-sm" onClick={onClose} aria-label="Fermer">
            <X size={16} />
          </button>
        </div>

        <div className="toolbar-row">
          <button
            type="button"
            className={`icon-audio-btn ${playingPath === word.audio ? 'is-playing' : ''}`}
            onClick={() => audioPlayer.play(word.audio, word.hanzi)}
          >
            <Volume2 size={15} />
            <span>Écouter le mot (MP3)</span>
          </button>
        </div>

        <div className="divider-band">
          <p className="section-heading">Niveau de maîtrise sur la Map</p>
          <div className="toolbar-row">
            {STATUS_CHOICES.map((opt) => (
              <button
                key={opt.status}
                type="button"
                className={`btn btn-sm status-${opt.status}`}
                aria-pressed={status === opt.status}
                onClick={() => onSetWordStatus(word.id, opt.status)}
              >
                {opt.label}
              </button>
            ))}
          </div>
          {wordProgress && (
            <div className="word-scoring-summary" aria-label="Détail du scoring de ce mot">
              <div className="toolbar-row" style={{ marginTop: 8, marginBottom: 6 }}>
                <span className="status-badge tabular-num">
                  Confiance : {wordProgress.confidenceScore ?? 0} %
                </span>
                <span className="status-badge tabular-num">
                  Série : {wordProgress.streak}
                </span>
                <span className="status-badge tabular-num">
                  {wordProgress.correct} OK / {wordProgress.wrong} KO
                </span>
              </div>
              <div className="toolbar-row" style={{ marginBottom: 4 }}>
                {SKILL_AXES.map((ax) => {
                  const st = wordProgress.skills?.[ax];
                  const validated = (st?.ok ?? 0) >= 1;
                  return (
                    <span
                      key={ax}
                      className={`status-badge ${validated ? 'status-3' : ''}`}
                      title={SKILL_LABELS[ax].desc}
                    >
                      {SKILL_LABELS[ax].label.split(' / ')[0]} : {st ? `${st.ok}/${st.ok + st.ko}` : '0'}
                    </span>
                  );
                })}
              </div>
              <p className="page-desc" style={{ marginTop: 4 }}>
                Pour passer Vert : série ≥ 4 (ou confiance ≥ 90 %) et au moins 2 compétences réussies.
              </p>
            </div>
          )}
        </div>

        {chars.length > 0 && (
          <div className="divider-band">
            <p className="section-heading">Décomposition par caractère</p>
            <div className="char-breakdown-grid">
              {chars.map((c) => {
                const entry = charsByChar.get(c.char) || c;
                return (
                  <div key={c.char} className="char-pill-btn">
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => onSelectTarget({ kind: 'char', charEntry: entry })}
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
                );
              })}
            </div>
          </div>
        )}

        {sentence && (
          <div className="divider-band">
            <ExampleSentenceBlock
              sentence={sentence}
              targetWord={word}
              playingPath={playingPath}
            />
          </div>
        )}
      </div>
    </div>
  );
}
