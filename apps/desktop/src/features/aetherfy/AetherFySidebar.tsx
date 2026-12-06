import { useLocation, useNavigate } from "react-router-dom";
import {
  Home,
  Flame,
  Users,
  Library,
  History,
  Clock,
  Heart,
  Music,
  Radio,
  Sparkles,
} from "lucide-react";
import { useI18n } from "../../i18n";

interface NavEntry {
  path: string;
  labelKey:
    | "aetherfy.sidebar.home"
    | "aetherfy.sidebar.trending"
    | "aetherfy.sidebar.subscriptions"
    | "aetherfy.sidebar.library"
    | "aetherfy.sidebar.history"
    | "aetherfy.sidebar.watchLater"
    | "aetherfy.sidebar.liked"
    | "aetherfy.sidebar.music"
    | "aetherfy.sidebar.live";
  icon: typeof Home;
}

const PRIMARY_NAV: NavEntry[] = [
  { path: "/aetherfy", labelKey: "aetherfy.sidebar.home", icon: Home },
  { path: "/aetherfy/trending", labelKey: "aetherfy.sidebar.trending", icon: Flame },
  { path: "/aetherfy/subscriptions", labelKey: "aetherfy.sidebar.subscriptions", icon: Users },
  { path: "/aetherfy/library", labelKey: "aetherfy.sidebar.library", icon: Library },
];

const SECONDARY_NAV: NavEntry[] = [
  { path: "/aetherfy/history", labelKey: "aetherfy.sidebar.history", icon: History },
  { path: "/aetherfy/watch-later", labelKey: "aetherfy.sidebar.watchLater", icon: Clock },
  { path: "/aetherfy/liked", labelKey: "aetherfy.sidebar.liked", icon: Heart },
];

const EXPLORE_NAV: NavEntry[] = [
  { path: "/aetherfy/music", labelKey: "aetherfy.sidebar.music", icon: Music },
  { path: "/aetherfy/live", labelKey: "aetherfy.sidebar.live", icon: Radio },
];

export function AetherFySidebar() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const location = useLocation();
  const isActive = (path: string) =>
    path === "/aetherfy" ? location.pathname === "/aetherfy" : location.pathname.startsWith(path);

  const renderSection = (label: string, items: NavEntry[]) => (
    <>
      <div className="afy-sidebar__section-label">{label}</div>
      {items.map((item) => {
        const Icon = item.icon;
        return (
          <button
            key={item.path}
            type="button"
            className={`afy-nav-item${isActive(item.path) ? " afy-nav-item--active" : ""}`}
            onClick={() => navigate(item.path)}
          >
            <Icon size={18} className="afy-nav-item__icon" />
            <span className="afy-nav-item__label">{t(item.labelKey)}</span>
          </button>
        );
      })}
    </>
  );

  return (
    <aside className="afy-sidebar">
      <div className="afy-sidebar__brand">
        <div className="afy-sidebar__logo">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
            <path d="M8 5v14l11-7z" fill="#fff" />
          </svg>
        </div>
         <div>
          <div className="afy-sidebar__title">
            <span className="avm-brand-aetherfy">AetherFy</span>
            <span className="afy-sidebar__badge">Dream</span>
          </div>
        </div>
      </div>

      {renderSection("", PRIMARY_NAV)}
      {renderSection(t("aetherfy.sidebar.librarySection"), SECONDARY_NAV)}
      {renderSection(t("aetherfy.sidebar.exploreSection"), EXPLORE_NAV)}

      <div className="afy-ambient-card">
        <div className="afy-ambient-card__head">
          <Sparkles size={16} color="#ff9f1c" />
          <span className="afy-ambient-card__title">{t("aetherfy.sidebar.ambientMode")}</span>
        </div>
        <div className="afy-ambient-card__sub">{t("aetherfy.sidebar.ambientSub")}</div>
        <button type="button" className="afy-ambient-toggle">
          <span>{t("aetherfy.sidebar.ambientActive")}</span>
          <span className="afy-ambient-toggle__knob" />
        </button>
      </div>
    </aside>
  );
}