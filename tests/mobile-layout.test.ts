import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { AppHeader } from '../src/components/AppHeader';
import { QuickMenuDrawer, stripPinyinTones } from '../src/components/QuickMenuDrawer';
import { HSK_UNITS, getWordsForUnit } from '../src/services/hskCatalog';
import { createEmptyProfileState, setWordStatusManual, upsertStudyNote } from '../src/services/progressionEngine';
import { DashboardView } from '../src/views/DashboardView';
import { MapView, getMahjongLevelNumeral } from '../src/views/MapView';
import { ParcoursView, getUnitPalierCode } from '../src/views/ParcoursView';

describe('Refonte mobile (tuiles 3 colonnes, header, quiz fiches & CSS)', () => {
  it('extrait correctement les codes paliers P1, P2, P3 sur les unités HSK', () => {
    expect(getUnitPalierCode(HSK_UNITS[0])).toBe('P1');
    expect(getUnitPalierCode(HSK_UNITS[1])).toBe('P2');
    expect(getUnitPalierCode(HSK_UNITS[2])).toBe('P3');

    const singleFood = HSK_UNITS.find((u) => u.id === 'hsk1-food-1');
    expect(singleFood).toBeDefined();
    expect(getUnitPalierCode(singleFood!)).toBe('P1');
  });

  it('affiche les tuiles compactes HSK 1 / Salutations / P1-P3 et ouvre le palier au clic', () => {
    const { container } = render(
      createElement(ParcoursView, {
        progress: createEmptyProfileState('matthieu'),
        onDiscoverWord: vi.fn(),
        onSetWordStatus: vi.fn(),
        onLaunchQuiz: vi.fn(),
        onOpenDetail: vi.fn(),
        onOpenNotes: vi.fn(),
        onSaveNote: vi.fn(),
      })
    );

    const tileGrid = container.querySelector('.units-tiles-mobile');
    expect(tileGrid).not.toBeNull();
    const tiles = container.querySelectorAll('.unit-tile-btn');
    expect(tiles.length).toBeGreaterThan(3);

    expect(tiles[0].textContent).toContain('HSK 1');
    expect(tiles[0].textContent).toContain('P1');
    expect(tiles[0].textContent).toContain('Salutations');
    expect(tiles[1].textContent).toContain('P2');
    expect(tiles[2].textContent).toContain('P3');

    fireEvent.click(tiles[1]);
    expect(screen.getByText(/Salutations — Palier 2/i)).toBeDefined();
  });

  it('affiche le profil actif cliquable et remplace Cloud actif par le bouton Menu avec pastille dans AppHeader', () => {
    const onToggleQuickMenu = vi.fn();
    const onProfileChange = vi.fn();
    const { container } = render(
      createElement(AppHeader, {
        activeTab: 'dashboard',
        onTabChange: vi.fn(),
        activeProfile: 'matthieu',
        onProfileChange,
        syncStatus: 'synced',
        quickMenuOpen: false,
        onToggleQuickMenu,
      })
    );

    expect(screen.queryByText(/Cloud actif/i)).toBeNull();
    const profileBtn = screen.getByRole('button', { name: /Profil actif : Matthieu/i });
    fireEvent.click(profileBtn);
    expect(onProfileChange).toHaveBeenCalledWith('agathe');

    const menuBtn = screen.getByRole('button', { name: /Ouvrir le menu/i });
    expect(menuBtn.querySelector('.menu-sync-dot.is-synced')).not.toBeNull();
    fireEvent.click(menuBtn);
    expect(onToggleQuickMenu).toHaveBeenCalledTimes(1);

    const mobileLabels = Array.from(container.querySelectorAll('.mobile-nav-label')).map(
      (el) => el.textContent
    );
    expect(mobileLabels).toEqual(['Dashboard', 'Leçon', 'Parcours', 'Exercices', 'Map']);
  });

  it('regroupe dictionnaire éclair, fiches, erreurs, thème nuit et sync dans QuickMenuDrawer', () => {
    expect(stripPinyinTones('nǐ hǎo')).toBe('nihao');

    const onClose = vi.fn();
    const onOpenDetail = vi.fn();
    const onOpenNotes = vi.fn();
    const onCreateQuickNote = vi.fn();
    const onLaunchErrorsQuiz = vi.fn();
    const onThemeChange = vi.fn();
    const onTriggerSync = vi.fn();
    const onOpenSyncModal = vi.fn();

    const state = upsertStudyNote(
      createEmptyProfileState('matthieu'),
      {
        id: 'n_menu',
        title: 'Fiche Grammaire',
        content: '**的**',
        categoryId: 'grammar',
        level: 1,
      },
      1000
    );

    render(
      createElement(QuickMenuDrawer, {
        open: true,
        onClose,
        activeProfile: 'matthieu',
        onProfileChange: vi.fn(),
        theme: 'light',
        onThemeChange,
        progress: state,
        notes: Object.values(state.notes),
        errorCount: 3,
        syncStatus: 'synced',
        onOpenNotes,
        onCreateQuickNote,
        onLaunchErrorsQuiz,
        onOpenDetail,
        onTriggerSync,
        onOpenSyncModal,
      })
    );

    // Recherche éclair sans tons ("nihao")
    const searchInput = screen.getByPlaceholderText(/Chercher hanzi, pinyin/i);
    fireEvent.change(searchInput, { target: { value: 'nihao' } });
    const nihaoResult = screen.getByText('你好');
    fireEvent.click(nihaoResult);
    expect(onOpenDetail).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'word',
        word: expect.objectContaining({ hanzi: '你好' }),
      })
    );

    fireEvent.click(screen.getByRole('button', { name: /Ouvrir mes fiches \(1\)/i }));
    expect(onOpenNotes).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Nouvelle fiche/i }));
    expect(onCreateQuickNote).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Erreurs passées \(3\)/i }));
    expect(onLaunchErrorsQuiz).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Mode Nuit/i }));
    expect(onThemeChange).toHaveBeenCalledWith('dark');

    fireEvent.click(screen.getByRole('button', { name: /^Synchroniser$/i }));
    expect(onTriggerSync).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Configurer & JSON/i }));
    expect(onOpenSyncModal).toHaveBeenCalledTimes(1);
  });

  it('applique data-theme="dark" sur documentElement via le menu rapide dans App', () => {
    window.localStorage.removeItem('carnet_hsk_theme_v1');
    const appRender = render(createElement(App));
    expect(document.documentElement.dataset.theme).toBe('light');

    fireEvent.click(screen.getByRole('button', { name: /Ouvrir le menu/i }));
    fireEvent.click(screen.getByRole('button', { name: /Mode Nuit/i }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(window.localStorage.getItem('carnet_hsk_theme_v1')).toBe('dark');

    appRender.unmount();
    document.documentElement.dataset.theme = 'light';
  });

  it('applique la règle mobile de dégagement bas de .app-main après la règle desktop', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/app.css'), 'utf8');
    const desktopAppMainIdx = css.indexOf('/* Main Layout */\n.app-main');
    const mobileSectionIdx = css.indexOf('Refonte Mobile (<= 820px)');
    expect(desktopAppMainIdx).toBeGreaterThan(-1);
    expect(mobileSectionIdx).toBeGreaterThan(desktopAppMainIdx);

    const mobileBlock = css.slice(mobileSectionIdx);
    expect(mobileBlock).toContain('.app-main');
    expect(mobileBlock).toContain('env(safe-area-inset-bottom');
    expect(mobileBlock).toContain('.notes-pull-tab');
    expect(mobileBlock).toContain('.units-tiles-mobile');

    // Vérifie que .meter-track et .meter-fill sont en display: block (span visible sur mobile)
    expect(css).toMatch(/\.meter-track\s*\{[^}]*display:\s*block;/);
    expect(css).toMatch(/\.meter-fill\s*\{[^}]*display:\s*block;/);
    // Vérifie que .level-actions-row existe aussi hors media query pour l'espacement desktop
    expect(css.slice(0, mobileSectionIdx)).toMatch(/\.level-actions-row\s*\{[^}]*margin-top:\s*var\(--space-4\);/);
  });

  it('applique la classe is-progress et un scaleX > 0 sur les tuiles partiellement connues', () => {
    const firstUnitWords = getWordsForUnit(HSK_UNITS[0].id);
    let progress = createEmptyProfileState('matthieu');
    progress = setWordStatusManual(progress, firstUnitWords[0].id, 3);
    progress = setWordStatusManual(progress, firstUnitWords[1].id, 3);

    const { container } = render(
      createElement(ParcoursView, {
        progress,
        onDiscoverWord: vi.fn(),
        onSetWordStatus: vi.fn(),
        onLaunchQuiz: vi.fn(),
        onOpenDetail: vi.fn(),
        onOpenNotes: vi.fn(),
        onSaveNote: vi.fn(),
      })
    );

    const firstTile = container.querySelector('.units-tiles-mobile .unit-tile-btn');
    expect(firstTile?.classList.contains('is-progress')).toBe(true);
    const fill = firstTile?.querySelector('.meter-fill') as HTMLElement | null;
    expect(fill).not.toBeNull();
    expect(fill!.style.transform).toContain('scaleX(');
    expect(fill!.style.transform).not.toBe('scaleX(0)');
  });

  it('transforme les tuiles de MapView en tuiles de mahjong épurées avec socle distinct du vert validé', () => {
    expect(getMahjongLevelNumeral(1)).toBe('一');
    expect(getMahjongLevelNumeral(2)).toBe('二');
    expect(getMahjongLevelNumeral(3)).toBe('三');

    const { container } = render(
      createElement(MapView, {
        progress: createEmptyProfileState('matthieu'),
        onOpenDetail: vi.fn(),
        onSetWordStatus: vi.fn(),
        onSetWordsStatusBatch: vi.fn(),
        onSetCharStatus: vi.fn(),
        onRestoreProfileSnapshot: vi.fn(),
      })
    );

    const tiles = container.querySelectorAll('.map-grid .map-tile');
    expect(tiles.length).toBeGreaterThan(100);
    expect(tiles[0].querySelector('.map-tile-numeral')?.textContent).toBe('一');
    expect(tiles[0].querySelector('.map-tile-pip')).toBeNull();

    const longTile = container.querySelector('.map-tile-hanzi.is-hanzi-3, .map-tile-hanzi.is-hanzi-4');
    expect(longTile).not.toBeNull();

    const css = readFileSync(resolve(process.cwd(), 'src/styles/app.css'), 'utf8');
    expect(css).toContain('.map-tile::before');
    expect(css).toContain('border-bottom: 5px solid var(--color-mahjong-base)');
  });

  it('ouvre la Map directement sur HSK 1 et affiche le total et le pourcentage de chaque étape jusqu’à HSK 3', () => {
    const { container } = render(
      createElement(MapView, {
        progress: createEmptyProfileState('matthieu'),
        onOpenDetail: vi.fn(),
        onSetWordStatus: vi.fn(),
        onSetWordsStatusBatch: vi.fn(),
        onSetCharStatus: vi.fn(),
        onRestoreProfileSnapshot: vi.fn(),
      })
    );

    // Plus de titre ni d'intro en haut de la Map
    expect(screen.queryByRole('heading', { name: /Map interactive/i })).toBeNull();
    expect(screen.queryByText(/Clique sur n’importe quel mot/i)).toBeNull();

    // Un seul sélecteur de niveau unifié : Tous + HSK 1 + HSK 2 + HSK 3
    expect(container.querySelectorAll('[aria-label="Filtrer par niveau HSK"]')).toHaveLength(1);

    // Ouverture directe sur HSK 1 (300 mots)
    expect(container.querySelectorAll('.map-grid .map-tile')).toHaveLength(300);
    const overview = container.querySelector('[aria-label="Répartition HSK 1 à 3"]')!;
    expect(overview).not.toBeNull();
    expect(overview.textContent).toContain('HSK 1 · 300 mots (30 %)');
    expect(overview.textContent).toContain('Total HSK 1–3 : 1000 mots');
    expect(overview.textContent).toContain('30 %');
    expect(overview.textContent).toContain('20 %');
    expect(overview.textContent).toContain('50 %');
    expect(overview.textContent).toContain('cumul 30 %');
    expect(overview.textContent).toContain('cumul 50 %');
    expect(overview.textContent).toContain('cumul 100 %');

    // Clic sur l'étape HSK 2
    const stepBtns = Array.from(overview.querySelectorAll('.map-share-step')) as HTMLButtonElement[];
    expect(stepBtns).toHaveLength(4);
    fireEvent.click(stepBtns[2]);
    expect(container.querySelectorAll('.map-grid .map-tile')).toHaveLength(200);
    expect(overview.textContent).toContain('HSK 2 · 200 mots (20 %)');
    expect(overview.textContent).toContain('Cumul 1–2 : 500 (50 %)');

    // Clic sur HSK 3
    fireEvent.click(stepBtns[3]);
    expect(container.querySelectorAll('.map-grid .map-tile')).toHaveLength(500);
    expect(overview.textContent).toContain('HSK 3 · 500 mots (50 %)');
    expect(overview.textContent).toContain('Cumul 1–3 : 1000 (100 %)');

    // Clic sur Tous
    fireEvent.click(stepBtns[0]);
    expect(container.querySelectorAll('.map-grid .map-tile')).toHaveLength(1000);
    expect(overview.textContent).toContain('HSK 1 à 3 · 1000 mots (100 %)');

    // Bascule sur Caractères uniques
    fireEvent.click(screen.getByRole('button', { name: /Caractères uniques/i }));
    expect(overview.textContent).toContain('Total HSK 1–3 : 655 caractères');
    expect(overview.textContent).toContain('38 %');
    expect(overview.textContent).toContain('19 %');
    expect(overview.textContent).toContain('43 %');

    // Vérifie la présence des règles CSS mobiles
    const css = readFileSync(resolve(process.cwd(), 'src/styles/app.css'), 'utf8');
    expect(css).toContain('.map-hsk-overview');
    expect(css).toContain('.map-share-steps');
    expect(css).toContain('.map-share-bar');
  });

  it('compacte le Dashboard mobile : 3 actions en ligne, HSK 1 et Compétences dépliables, 2 box côte à côte', () => {
    const { container } = render(
      createElement(DashboardView, {
        profileId: 'matthieu',
        progress: createEmptyProfileState('matthieu'),
        onNavigateTab: vi.fn(),
        onLaunchQuiz: vi.fn(),
        onOpenDetail: vi.fn(),
      })
    );

    // 1. Plus de titre "Tableau de bord de", bouton héros "Faire une leçon" + grille 2x2 de 4 actions
    expect(screen.queryByText(/Tableau de bord de/i)).toBeNull();
    const heroLessonBtn = container.querySelector('.dashboard-lesson-hero-btn');
    expect(heroLessonBtn).not.toBeNull();
    expect(heroLessonBtn?.textContent).toContain('Faire une leçon');

    const ctaBtns = Array.from(container.querySelectorAll('.dashboard-quad-grid .btn'));
    expect(ctaBtns).toHaveLength(4);
    expect(ctaBtns.some((b) => b.classList.contains('desktop-only'))).toBe(false);
    expect(ctaBtns.map((b) => b.textContent)).toEqual([
      expect.stringContaining('Continuer le parcours'),
      expect.stringContaining('Erreurs passées'),
      expect.stringContaining('Tetra HSK'),
      expect.stringContaining('À réviser'),
    ]);
    expect(screen.queryByText(/Réviser mes mots dus/i)).toBeNull();

    // 2. Avancement mobile : HSK 1 visible seul, clic déplie HSK 2 et HSK 3
    const mobileAvancement = container.querySelector('[aria-label="Avancement HSK mobile"]')!;
    expect(mobileAvancement).not.toBeNull();
    expect(mobileAvancement.textContent).toContain('HSK 1');
    expect(mobileAvancement.textContent).toContain('0 / 300 connus');
    expect(mobileAvancement.textContent).not.toContain('Exercice HSK 2');

    const toggleAvancement = mobileAvancement.querySelector('.mobile-collapse-btn') as HTMLButtonElement;
    fireEvent.click(toggleAvancement);
    expect(mobileAvancement.textContent).toContain('Exercice HSK 2');
    expect(mobileAvancement.textContent).toContain('Exercice HSK 3');

    // 3. Compétences mobile : HSK 1 visible directement, clic déplie HSK 2 et HSK 3
    const mobileSkills = container.querySelector('[aria-label="Compétences HSK mobile"]')!;
    expect(mobileSkills).not.toBeNull();
    expect(mobileSkills.textContent).toContain('Compétences · HSK 1');
    expect(mobileSkills.querySelectorAll('.skill-level-card')).toHaveLength(0);

    const toggleSkills = mobileSkills.querySelector('.mobile-collapse-btn') as HTMLButtonElement;
    fireEvent.click(toggleSkills);
    expect(mobileSkills.querySelectorAll('.skill-level-card')).toHaveLength(2);

    // 4. Deux petites box côte à côte pour Catégories thématiques et Mes mots par statut
    const miniBoxes = Array.from(container.querySelectorAll('.mobile-dual-boxes .mobile-mini-box')) as HTMLButtonElement[];
    expect(miniBoxes).toHaveLength(2);
    expect(miniBoxes[0].textContent).toContain('Catégories thématiques');
    expect(miniBoxes[1].textContent).toContain('Mes mots par statut');

    const bottomSection = container.querySelector('[aria-label="Accès rapide catégories et mots"]')!;
    expect(bottomSection.querySelector('.mobile-cat-list')).toBeNull();
    fireEvent.click(miniBoxes[0]);
    expect(bottomSection.querySelector('.mobile-cat-list')).not.toBeNull();

    fireEvent.click(miniBoxes[1]);
    expect(bottomSection.querySelector('.mobile-cat-list')).toBeNull();
    expect(bottomSection.querySelector('[aria-label="Filtrer par statut mobile"]')).not.toBeNull();
  });

  it('affiche le bouton héros Faire une leçon et la grille 2x2 réactive sur le Dashboard', () => {
    // 1. Sans mot dû : Faire une leçon est is-hero-cta et À réviser est désactivé
    const emptyRender = render(
      createElement(DashboardView, {
        profileId: 'matthieu',
        progress: createEmptyProfileState('matthieu'),
        onNavigateTab: vi.fn(),
        onLaunchQuiz: vi.fn(),
        onOpenDetail: vi.fn(),
      })
    );
    const lessonBtn = screen.getByRole('button', { name: /Faire une leçon/i });
    expect(lessonBtn.classList.contains('is-hero-cta')).toBe(true);
    expect((screen.getByRole('button', { name: /À réviser \(0\)/i }) as HTMLButtonElement).disabled).toBe(true);
    emptyRender.unmount();

    // 2. Avec un mot dû : À réviser devient actif dans la grille 2x2
    const dueState = createEmptyProfileState('matthieu');
    dueState.words['1'] = {
      status: 2,
      streak: 1,
      correct: 1,
      wrong: 0,
      updatedAt: Date.now() - 10_000,
      nextReviewAt: Date.now() - 5_000,
    };
    const dueRender = render(
      createElement(DashboardView, {
        profileId: 'matthieu',
        progress: dueState,
        onNavigateTab: vi.fn(),
        onLaunchQuiz: vi.fn(),
        onOpenDetail: vi.fn(),
      })
    );
    const dueBtn = screen.getByRole('button', { name: /À réviser \(1\)/i }) as HTMLButtonElement;
    expect(dueBtn.disabled).toBe(false);
    dueRender.unmount();

    // 3. ParcoursView : carte Reprendre + swipe gauche/droite sur flashcard
    const parcoursRender = render(
      createElement(ParcoursView, {
        progress: createEmptyProfileState('matthieu'),
        onDiscoverWord: vi.fn(),
        onSetWordStatus: vi.fn(),
        onLaunchQuiz: vi.fn(),
        onOpenDetail: vi.fn(),
        onOpenNotes: vi.fn(),
        onSaveNote: vi.fn(),
      })
    );
    expect(screen.getByLabelText('Reprendre le palier en cours')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /Reprendre les fiches/i }));
    expect(screen.getByText(/1 sur /i)).toBeDefined();

    const card = document.querySelector('.flashcard-card-anim')!;
    fireEvent.touchStart(card, { touches: [{ clientX: 220, clientY: 100 }] });
    fireEvent.touchEnd(card, { changedTouches: [{ clientX: 80, clientY: 105 }] });
    expect(screen.getByText(/2 sur /i)).toBeDefined();
    parcoursRender.unmount();

    // 4. Mode Focus Quiz dans App : .app-shell reçoit is-quiz-focus quand une session démarre
    window.location.hash = '#/exercices';
    const appRender = render(createElement(App));
    expect(document.querySelector('.app-shell')?.classList.contains('is-quiz-focus')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /Lancer rapidement/i }));
    expect(document.querySelector('.app-shell')?.classList.contains('is-quiz-focus')).toBe(true);
    appRender.unmount();
    window.location.hash = '#/dashboard';
  });

  it('vérifie que Continuer le parcours, À réviser et Erreurs passées mènent bien aux vues et quiz attendus dans App', () => {
    const dueAndErrState = createEmptyProfileState('matthieu');
    // Mot 1 : erreur active -> uniquement dans Erreurs passées
    dueAndErrState.words['1'] = {
      status: 2,
      streak: 0,
      correct: 1,
      wrong: 1,
      updatedAt: Date.now() - 10_000,
      lastErrorAt: Date.now() - 10_000,
      nextReviewAt: Date.now() - 5_000,
    };
    // Mot 2 : acquis Vert sans erreur active mais échéance SRS dépassée -> uniquement dans À réviser
    dueAndErrState.words['2'] = {
      status: 3,
      streak: 4,
      correct: 4,
      wrong: 0,
      updatedAt: Date.now() - 7 * 86400_000,
      nextReviewAt: Date.now() - 5_000,
    };
    window.localStorage.setItem(
      'learn_chinese_profiles_v1',
      JSON.stringify({ matthieu: dueAndErrState, agathe: createEmptyProfileState('agathe') })
    );

    window.location.hash = '#/dashboard';
    const appRender = render(createElement(App));

    // 1. Continuer le parcours -> ouvre Parcours & Fiches thématiques
    fireEvent.click(screen.getByRole('button', { name: /Continuer le parcours/i }));
    expect(screen.getByText(/Parcours & Fiches thématiques/i)).toBeDefined();

    // Retour Dashboard puis clic sur À réviser (1) -> lance directement le quiz
    fireEvent.click(screen.getAllByRole('button', { name: /Dashboard/i })[0]);
    fireEvent.click(screen.getByRole('button', { name: /À réviser \(1\)/i }));
    expect(screen.getByText(/Question 1 sur /i)).toBeDefined();
    expect(screen.getByText(/À réviser \(SRS\)/i)).toBeDefined();

    // Quitter puis retour Dashboard puis clic sur Erreurs passées (1) -> lance directement le quiz
    fireEvent.click(screen.getByRole('button', { name: /Quitter la session/i }));
    fireEvent.click(screen.getAllByRole('button', { name: /Dashboard/i })[0]);
    fireEvent.click(screen.getByRole('button', { name: /Erreurs passées \(1\)/i }));
    expect(screen.getByText(/Question 1 sur /i)).toBeDefined();
    expect(screen.getByText(/Erreurs passées/i)).toBeDefined();

    appRender.unmount();
    window.localStorage.removeItem('learn_chinese_profiles_v1');
    window.location.hash = '#/dashboard';
  });
});
