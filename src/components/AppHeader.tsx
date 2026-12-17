import { BookOpen, Compass, GraduationCap, Grid3X3, LayoutDashboard, Menu, Target, User } from 'lucide-react';
import type { SyncStateStatus } from '../services/syncService';
import type { AppTab, ProfileId } from '../types/learning';

interface AppHeaderProps {
  activeTab: AppTab;
  onTabChange: (tab: AppTab) => void;
  activeProfile: ProfileId;
  onProfileChange: (profile: ProfileId) => void;
  syncStatus: SyncStateStatus;
  quickMenuOpen: boolean;
  onToggleQuickMenu: () => void;
}

const NAV_ITEMS: Array<{ id: AppTab; label: string; mobileLabel: string; icon: typeof LayoutDashboard }> = [
  { id: 'dashboard', label: 'Dashboard', mobileLabel: 'Dashboard', icon: LayoutDashboard },
  { id: 'lecon', label: 'Leçon', mobileLabel: 'Leçon', icon: GraduationCap },
  { id: 'parcours', label: 'Parcours & Fiches', mobileLabel: 'Parcours', icon: BookOpen },
  { id: 'exercices', label: 'Exercices', mobileLabel: 'Exercices', icon: Target },
  { id: 'map', label: 'Map HSK', mobileLabel: 'Map', icon: Grid3X3 },
];

export function AppHeader({
  activeTab,
  onTabChange,
  activeProfile,
  onProfileChange,
  syncStatus,
  quickMenuOpen,
  onToggleQuickMenu,
}: AppHeaderProps) {
  const nextProfile: ProfileId = activeProfile === 'matthieu' ? 'agathe' : 'matthieu';
  const activeProfileLabel = activeProfile === 'matthieu' ? 'Matthieu' : 'Agathe';
  const nextProfileLabel = nextProfile === 'matthieu' ? 'Matthieu' : 'Agathe';

  return (
    <>
      <header className="app-header">
        <div className="header-inner">
          <div className="brand-block">
            <span className="brand-seal" aria-hidden="true">汉</span>
            <div>
              <p className="brand-title">Carnet HSK</p>
              <p className="brand-subtitle">Chinois HSK 1 à 3 (1 000 mots)</p>
            </div>
          </div>

          <nav className="main-nav" aria-label="Navigation principale">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`nav-tab ${activeTab === item.id ? 'is-active' : ''}`}
                  onClick={() => onTabChange(item.id)}
                  aria-current={activeTab === item.id ? 'page' : undefined}
                >
                  <Icon size={16} aria-hidden="true" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="header-controls">
            <button
              type="button"
              className={`profile-btn active-profile-pill ${
                activeProfile === 'matthieu' ? 'is-active-matthieu' : 'is-active-agathe'
              }`}
              onClick={() => onProfileChange(nextProfile)}
              aria-label={`Profil actif : ${activeProfileLabel} (cliquer pour passer sur ${nextProfileLabel})`}
              title={`Passer au profil ${nextProfileLabel}`}
            >
              {activeProfile === 'matthieu' ? (
                <User size={14} className="profile-btn-icon" aria-hidden="true" />
              ) : (
                <Compass size={14} className="profile-btn-icon" aria-hidden="true" />
              )}
              <span>{activeProfileLabel}</span>
            </button>

            <button
              type="button"
              className="header-menu-btn"
              onClick={onToggleQuickMenu}
              aria-expanded={quickMenuOpen}
              aria-label="Ouvrir le menu"
              title="Menu rapide (fiches, dictionnaire, erreurs, synchronisation)"
            >
              <Menu size={18} aria-hidden="true" />
              <span className="desktop-only">Menu</span>
              <span className={`menu-sync-dot is-${syncStatus}`} aria-hidden="true" />
            </button>
          </div>
        </div>
      </header>

      <nav className="mobile-bottom-nav" aria-label="Navigation mobile">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              className={`mobile-nav-btn ${activeTab === item.id ? 'is-active' : ''}`}
              onClick={() => onTabChange(item.id)}
              aria-current={activeTab === item.id ? 'page' : undefined}
            >
              <Icon size={18} aria-hidden="true" />
              <span className="mobile-nav-label">{item.mobileLabel}</span>
            </button>
          );
        })}
      </nav>
    </>
  );
}
