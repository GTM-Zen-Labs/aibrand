import { LanguageSwitch, useLocale } from "../locales";
import type { NavTab } from "../types";

interface SidebarProps {
  activeTab: NavTab;
  userEmail: string;
  onSelectTab: (tab: NavTab) => void;
  onLogout: () => void;
}

export function Sidebar({
  activeTab,
  userEmail,
  onSelectTab,
  onLogout
}: SidebarProps) {
  const { t } = useLocale();
  const navItems: Array<{ id: NavTab; label: string }> = [
    { id: "dashboard", label: t.nav.dashboard },
    { id: "profiles", label: t.nav.profiles }
  ];

  return (
    <aside className="sidebar">
      <div className="sidebar-brand">Radar App</div>
      <nav className="sidebar-nav" aria-label="Main navigation">
        {navItems.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`nav-item${activeTab === item.id ? " active" : ""}`}
            onClick={() => onSelectTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>
      <div className="sidebar-footer">
        <LanguageSwitch />
        <div className="sidebar-user" title={userEmail}>
          {userEmail}
        </div>
        <button type="button" className="btn-danger" onClick={onLogout}>
          {t.nav.logout}
        </button>
      </div>
    </aside>
  );
}
