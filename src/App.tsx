import { useCallback, useEffect, useRef, useState } from 'react';
import { AppHeader } from './components/AppHeader';
import { QuickMenuDrawer } from './components/QuickMenuDrawer';
import { StudyNotesDrawer } from './components/StudyNotesDrawer';
import { SupabaseSyncModal } from './components/SupabaseSyncModal';
import { WordDetailModal, type DetailTarget } from './components/WordDetailModal';
import { wordsById } from './services/hskCatalog';
import {
  deleteStudyNote,
  getActiveErrorWordIds,
  getActiveStudyNotes,
  getCharStatus,
  getWordStatus,
  incrementCompletedSessions,
  markWordDiscovered,
  mergeProfileStates,
  recordExerciseAnswer,
  setCharStatusManual,
  setWordStatusManual,
  setWordsStatusBatch,
  upsertStudyNote,
} from './services/progressionEngine';
import type { QuizFormatFilter, QuizSource } from './services/quizGenerator';
import {
  loadActiveProfileId,
  loadLocalProfilesStore,
  saveActiveProfileId,
  saveLocalProfilesStore,
  setProfileDirty,
  syncProfileWithSupabase,
  type SyncStateStatus,
} from './services/syncService';
import type {
  AppTab,
  HskChar,
  MasteryStatus,
  ProfileId,
  ProfileProgressState,
  ProfilesStore,
} from './types/learning';
import { DashboardView } from './views/DashboardView';
import { ExercisesView } from './views/ExercisesView';
import { MapView } from './views/MapView';
import { ParcoursView } from './views/ParcoursView';

function parseTabFromHash(): AppTab {
  const hash = window.location.hash.replace(/^#\/?/, '').toLowerCase();
  if (hash === 'parcours' || hash === 'exercices' || hash === 'map' || hash === 'dashboard') {
    return hash;
  }
  return 'dashboard';
}

const THEME_STORAGE_KEY = 'carnet_hsk_theme_v1';

export function App() {
  const [activeTab, setActiveTab] = useState<AppTab>(() => parseTabFromHash());
  const [activeProfile, setActiveProfile] = useState<ProfileId>(() => loadActiveProfileId());
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      return window.localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });
  const [store, setStore] = useState<ProfilesStore>(() => loadLocalProfilesStore());
  const [syncStatus, setSyncStatus] = useState<SyncStateStatus>('local');
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [syncModalOpen, setSyncModalOpen] = useState(false);
  const [quickMenuOpen, setQuickMenuOpen] = useState(false);
  const [detailTarget, setDetailTarget] = useState<DetailTarget | null>(null);
  const [pendingQuiz, setPendingQuiz] = useState<{ source: QuizSource; format: QuizFormatFilter } | null>(null);
  const [notesDrawerOpen, setNotesDrawerOpen] = useState(false);
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [quizFocusActive, setQuizFocusActive] = useState(false);

  useEffect(() => {
    if (activeTab !== 'exercices') {
      setQuizFocusActive(false);
    }
  }, [activeTab]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore storage quota errors
    }
  }, [theme]);

  const syncTimerRef = useRef<number | null>(null);
  const storeRef = useRef<ProfilesStore>(store);
  storeRef.current = store;
  const inFlightRef = useRef<Record<ProfileId, boolean>>({ matthieu: false, agathe: false });
  const queuedSyncRef = useRef<Record<ProfileId, boolean>>({ matthieu: false, agathe: false });
  const lastVisibilitySyncRef = useRef<number>(0);

  const currentProgress = store[activeProfile];

  useEffect(() => {
    const onHash = () => setActiveTab(parseTabFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const handleTabChange = (tab: AppTab) => {
    setActiveTab(tab);
    window.location.hash = `#/${tab}`;
  };

  const runCloudSync = useCallback(async (profile: ProfileId) => {
    if (inFlightRef.current[profile]) {
      queuedSyncRef.current[profile] = true;
      return;
    }

    inFlightRef.current[profile] = true;
    queuedSyncRef.current[profile] = false;
    setSyncStatus('syncing');

    try {
      const snapshot = storeRef.current[profile];
      const res = await syncProfileWithSupabase(profile, snapshot);
      setSyncStatus(res.status);
      setSyncMessage(res.message || null);

      if (res.mergedState) {
        setStore((prev) => {
          const reconciled = mergeProfileStates(prev[profile], res.mergedState!);
          const next = { ...prev, [profile]: reconciled };
          storeRef.current = next;
          saveLocalProfilesStore(next);
          return next;
        });
      }
    } finally {
      inFlightRef.current[profile] = false;
      if (queuedSyncRef.current[profile]) {
        queuedSyncRef.current[profile] = false;
        void runCloudSync(profile);
      }
    }
  }, []);

  // Sync au chargement et au changement de profil
  useEffect(() => {
    void runCloudSync(activeProfile);
  }, [activeProfile, runCloudSync]);

  // Sync quand la connexion internet revient ou quand l'onglet redevient visible
  useEffect(() => {
    const onOnline = () => {
      void runCloudSync(activeProfile);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        const now = Date.now();
        if (now - lastVisibilitySyncRef.current > 15_000) {
          lastVisibilitySyncRef.current = now;
          void runCloudSync(activeProfile);
        }
      }
    };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [activeProfile, runCloudSync]);

  const updateCurrentProfile = useCallback(
    (updater: (prev: ProfileProgressState) => ProfileProgressState) => {
      setStore((prevStore) => {
        const prevProfileState = prevStore[activeProfile];
        const nextProfileState = updater(prevProfileState);
        if (nextProfileState === prevProfileState) return prevStore;

        const nextStore: ProfilesStore = {
          ...prevStore,
          [activeProfile]: nextProfileState,
        };
        storeRef.current = nextStore;
        saveLocalProfilesStore(nextStore);
        setProfileDirty(activeProfile, true);

        if (syncTimerRef.current) {
          window.clearTimeout(syncTimerRef.current);
        }
        const targetProfile = activeProfile;
        syncTimerRef.current = window.setTimeout(() => {
          void runCloudSync(targetProfile);
        }, 800);

        return nextStore;
      });
    },
    [activeProfile, runCloudSync]
  );

  const handleProfileChange = (nextProfile: ProfileId) => {
    setActiveProfile(nextProfile);
    saveActiveProfileId(nextProfile);
    setDetailTarget(null);
    setSelectedNoteId(null);
  };

  const handleOpenNotesDrawer = (noteId?: string | null) => {
    if (noteId !== undefined) {
      setSelectedNoteId(noteId);
    }
    setNotesDrawerOpen(true);
  };

  const handleLaunchQuiz = (source: QuizSource, format: QuizFormatFilter = 'mix') => {
    setPendingQuiz({ source, format });
    handleTabChange('exercices');
  };

  const detailStatus: MasteryStatus = detailTarget
    ? detailTarget.kind === 'word'
      ? getWordStatus(currentProgress, detailTarget.word.id)
      : getCharStatus(currentProgress, detailTarget.charEntry, wordsById)
    : 0;

  const activeNotes = getActiveStudyNotes(currentProgress);
  const errorIds = getActiveErrorWordIds(currentProgress);

  const handleCreateQuickNoteFromMenu = () => {
    const id = `note_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    updateCurrentProfile((prev) =>
      upsertStudyNote(prev, {
        id,
        title: 'Nouvelle fiche',
        content: '# À retenir\n- **Mot** : ==signification ou astuce==',
        categoryId: 'general',
        level: 'all',
        pinned: false,
      })
    );
    setSelectedNoteId(id);
    setNotesDrawerOpen(true);
  };

  return (
    <div className={`app-shell ${quizFocusActive && activeTab === 'exercices' ? 'is-quiz-focus' : ''}`}>
      <AppHeader
        activeTab={activeTab}
        onTabChange={handleTabChange}
        activeProfile={activeProfile}
        onProfileChange={handleProfileChange}
        syncStatus={syncStatus}
        quickMenuOpen={quickMenuOpen}
        onToggleQuickMenu={() => setQuickMenuOpen((v) => !v)}
      />

      <main className="app-main">
        {activeTab === 'dashboard' && (
          <DashboardView
            profileId={activeProfile}
            progress={currentProgress}
            onNavigateTab={handleTabChange}
            onLaunchQuiz={handleLaunchQuiz}
            onOpenDetail={setDetailTarget}
          />
        )}

        {activeTab === 'parcours' && (
          <ParcoursView
            progress={currentProgress}
            onDiscoverWord={(wordId) =>
              updateCurrentProfile((prev) => markWordDiscovered(prev, wordId))
            }
            onSetWordStatus={(wordId, status) =>
              updateCurrentProfile((prev) => setWordStatusManual(prev, wordId, status))
            }
            onLaunchQuiz={handleLaunchQuiz}
            onOpenDetail={setDetailTarget}
            onOpenNotes={handleOpenNotesDrawer}
            onSaveNote={(input) =>
              updateCurrentProfile((prev) => upsertStudyNote(prev, input))
            }
          />
        )}

        {activeTab === 'exercices' && (
          <ExercisesView
            progress={currentProgress}
            pendingRequest={pendingQuiz}
            onConsumePendingRequest={() => setPendingQuiz(null)}
            onSessionActiveChange={setQuizFocusActive}
            onAnswerWord={(wordId, isCorrect, kind) => {
              let shift = { prevStatus: 0 as MasteryStatus, nextStatus: 0 as MasteryStatus };
              updateCurrentProfile((prev) => {
                const res = recordExerciseAnswer(prev, wordId, isCorrect, Date.now(), kind);
                shift = { prevStatus: res.prevStatus, nextStatus: res.nextStatus };
                return res.nextState;
              });
              return shift;
            }}
            onCompleteSession={() =>
              updateCurrentProfile((prev) => incrementCompletedSessions(prev))
            }
            onOpenNotes={handleOpenNotesDrawer}
            onSaveNote={(input) =>
              updateCurrentProfile((prev) => upsertStudyNote(prev, input))
            }
          />
        )}

        {activeTab === 'map' && (
          <MapView
            progress={currentProgress}
            onOpenDetail={setDetailTarget}
            onSetWordStatus={(wordId, status) =>
              updateCurrentProfile((prev) => setWordStatusManual(prev, wordId, status))
            }
            onSetWordsStatusBatch={(wordIds, status) =>
              updateCurrentProfile((prev) => setWordsStatusBatch(prev, wordIds, status))
            }
            onSetCharStatus={(charEntry: HskChar, status) =>
              updateCurrentProfile((prev) => setCharStatusManual(prev, charEntry, status, wordsById))
            }
            onRestoreProfileSnapshot={(snapshot) => updateCurrentProfile(() => snapshot)}
          />
        )}
      </main>

      <WordDetailModal
        target={detailTarget}
        status={detailStatus}
        onClose={() => setDetailTarget(null)}
        onSetWordStatus={(wordId, status) =>
          updateCurrentProfile((prev) => setWordStatusManual(prev, wordId, status))
        }
        onSetCharStatus={(charEntry, status) =>
          updateCurrentProfile((prev) => setCharStatusManual(prev, charEntry, status, wordsById))
        }
        onSelectTarget={setDetailTarget}
      />

      <SupabaseSyncModal
        open={syncModalOpen}
        syncStatus={syncStatus}
        syncMessage={syncMessage}
        store={store}
        onClose={() => setSyncModalOpen(false)}
        onConnectAndSync={async () => {
          await runCloudSync('matthieu');
          await runCloudSync('agathe');
        }}
        onImportStore={(nextStore) => {
          storeRef.current = nextStore;
          setStore(nextStore);
          saveLocalProfilesStore(nextStore);
          void runCloudSync('matthieu').then(() => runCloudSync('agathe'));
        }}
      />

      <QuickMenuDrawer
        open={quickMenuOpen}
        onClose={() => setQuickMenuOpen(false)}
        activeProfile={activeProfile}
        onProfileChange={handleProfileChange}
        theme={theme}
        onThemeChange={setTheme}
        progress={currentProgress}
        notes={activeNotes}
        errorCount={errorIds.length}
        syncStatus={syncStatus}
        onOpenNotes={handleOpenNotesDrawer}
        onCreateQuickNote={handleCreateQuickNoteFromMenu}
        onLaunchErrorsQuiz={() => handleLaunchQuiz({ type: 'errors' }, 'mix')}
        onOpenDetail={setDetailTarget}
        onTriggerSync={() => {
          void runCloudSync(activeProfile);
        }}
        onOpenSyncModal={() => setSyncModalOpen(true)}
      />

      <StudyNotesDrawer
        notes={activeNotes}
        open={notesDrawerOpen}
        selectedNoteId={selectedNoteId}
        onOpenChange={setNotesDrawerOpen}
        onSelectNoteId={setSelectedNoteId}
        onSaveNote={(input) => updateCurrentProfile((prev) => upsertStudyNote(prev, input))}
        onDeleteNote={(noteId) => updateCurrentProfile((prev) => deleteStudyNote(prev, noteId))}
      />
    </div>
  );
}

export default App;
