import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { AnimatePresence, motion } from "framer-motion";
import { AVM_POPOVER_VARIANTS, AvmActivePill } from "../../components/motionTransitions";
import {
  ArrowLeft,
  Bell,
  Clock,
  Flame,
  Heart,
  History,
  Home,
  Library,
  Music2,
  Plus,
  Radio,
  Search,
  Users,
  X,
} from "lucide-react";
import { useI18n } from "../../i18n";
import { useActiveProfile } from "../../profile/ActiveProfileContext";
import { addSubscriptionInMode } from "../vaulttube/followMode";
import { AetherFyNotifications } from "./AetherFyNotifications";
import { AetherFyAccountMenu, getAfyAccount } from "./AetherFyAccountMenu";
import {
  AFY_DATA_EVENT,
  getCachedVideoFeed,
  invalidateVideoFeedCache,
  loadVideoFeed,
} from "./aetherfyCache";

interface NavPill {
  path: string;
  labelKey:
    | "aetherfy.videoHub.nav.home"
    | "aetherfy.videoHub.nav.subscriptions"
    | "aetherfy.videoHub.nav.library"
    | "aetherfy.videoHub.nav.live"
    | "aetherfy.videoHub.nav.trending";
  icon: typeof Home;
  exact?: boolean;
}

const NAV_PILLS: NavPill[] = [
  { path: "/aetherfy", labelKey: "aetherfy.videoHub.nav.home", icon: Home, exact: true },
  { path: "/aetherfy/subscriptions", labelKey: "aetherfy.videoHub.nav.subscriptions", icon: Users },
  { path: "/aetherfy/library", labelKey: "aetherfy.videoHub.nav.library", icon: Library },
  { path: "/aetherfy/live", labelKey: "aetherfy.videoHub.nav.live", icon: Radio },
  { path: "/aetherfy/trending", labelKey: "aetherfy.videoHub.nav.trending", icon: Flame },
];

export function AetherFyTopbar() {
  const { t } = useI18n();
  const { activeProfile } = useActiveProfile();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();

  const urlQuery = location.pathname.startsWith("/aetherfy/search")
    ? searchParams.get("q") ?? ""
    : "";

  const [query, setQuery] = useState(urlQuery);
  const [notifOpen, setNotifOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [followOpen, setFollowOpen] = useState(false);
  const [followUrl, setFollowUrl] = useState("");
  const [following, setFollowing] = useState(false);
  const [followStatus, setFollowStatus] = useState<{ kind: "ok" | "err"; msg: string } | null>(null);
  const [accountTick, setAccountTick] = useState(0);
  const [notifDot, setNotifDot] = useState(false);
  const headerRef = useRef<HTMLDivElement>(null);
  const [summary, setSummary] = useState<{ channels: number; videos: number }>(() => {
    const cached = getCachedVideoFeed();
    return cached
      ? { channels: cached.subscriptions.length, videos: cached.videos.length }
      : { channels: 0, videos: 0 };
  });

  useEffect(() => {
    setQuery(urlQuery);
  }, [urlQuery]);

  // Fermer les panneaux (Notifications, Compte, + Suivre) au clic extérieur ou Échap
  useEffect(() => {
    if (!notifOpen && !accountOpen && !followOpen) return;
    const onDown = (e: MouseEvent) => {
      if (headerRef.current && !headerRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
        setAccountOpen(false);
        setFollowOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setNotifOpen(false);
        setAccountOpen(false);
        setFollowOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [notifOpen, accountOpen, followOpen]);

  const refreshSummary = useCallback((force = false) => {
    loadVideoFeed(force)
      .then((feed) => {
        setSummary({ channels: feed.subscriptions.length, videos: feed.videos.length });
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    refreshSummary(false);
    const onChange = () => refreshSummary(true);
    window.addEventListener(AFY_DATA_EVENT, onChange);
    return () => window.removeEventListener(AFY_DATA_EVENT, onChange);
  }, [refreshSummary]);

  // Pastille « nouvelles vidéos » : lecture légère (localStorage)
  useEffect(() => {
    const read = () => {
      try {
        setNotifDot(Number(localStorage.getItem("afy_notif_unseen") ?? 0) > 0);
      } catch {
        /* ignore */
      }
    };
    read();
    const timer = window.setInterval(read, 30_000);
    return () => window.clearInterval(timer);
  }, [notifOpen]);

  const greeting = useMemo(() => {
    const name = activeProfile?.name;
    if (!name) return t("aetherfy.musicHub.greetingGuest");
    const hour = new Date().getHours();
    if (hour < 12) return t("aetherfy.musicHub.greetingMorning", { name });
    if (hour < 18) return t("aetherfy.musicHub.greetingAfternoon", { name });
    return t("aetherfy.musicHub.greetingEvening", { name });
  }, [activeProfile?.name, t]);

  const isHome = location.pathname === "/aetherfy";
  const inLibrarySection =
    location.pathname.startsWith("/aetherfy/library") ||
    location.pathname.startsWith("/aetherfy/watch-later") ||
    location.pathname.startsWith("/aetherfy/liked") ||
    location.pathname.startsWith("/aetherfy/history") ||
    location.pathname.startsWith("/aetherfy/playlist/");

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;
    const scope = searchParams.get("scope") || "videos";
    navigate(`/aetherfy/search?q=${encodeURIComponent(trimmed)}&scope=${encodeURIComponent(scope)}`);
  };

  const handleFollowSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const url = followUrl.trim();
    if (!url || following) return;
    setFollowing(true);
    setFollowStatus(null);
    try {
      await addSubscriptionInMode(url, "video");
      setFollowUrl("");
      setFollowStatus({ kind: "ok", msg: t("aetherfy.videoHub.followSuccess") });
      invalidateVideoFeedCache();
    } catch (err) {
      setFollowStatus({
        kind: "err",
        msg: err instanceof Error ? err.message : t("aetherfy.videoHub.followError"),
      });
    } finally {
      setFollowing(false);
    }
  };

  void accountTick;
  const account = getAfyAccount();

  return (
    <div ref={headerRef} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <header className="avm-vh-topbar">
        <div className="avm-vh-topbar-left">
          <button
            type="button"
            className="avm-vh-icon-btn"
            onClick={() => (isHome ? navigate("/vaulttube") : navigate(-1))}
            title={isHome ? t("aetherfy.videoHub.backToChoice") : t("aetherfy.watch.back")}
            aria-label={isHome ? t("aetherfy.videoHub.backToChoice") : t("aetherfy.watch.back")}
          >
            <ArrowLeft size={16} />
          </button>

          <div className="avm-vh-greet">
            <div className="avm-vh-brand-row">
              <span className="avm-vh-brand-tag">
                <span className="avm-brand-aetherfy">AetherFy</span>{" "}
                {t("aetherfy.videoHub.titleSuffix")}
              </span>
              <span className="avm-vh-greet-sub">
                {summary.channels > 0
                  ? t("aetherfy.videoHub.subtitleSummary", {
                      channels: summary.channels,
                      videos: summary.videos,
                    })
                  : t("aetherfy.videoHub.modeTag")}
              </span>
            </div>
            <h1 className="avm-vh-greet-title">{greeting}</h1>
          </div>
        </div>

        <div className="avm-vh-topbar-right">
          <form className="avm-vh-search-wrap" onSubmit={handleSearch}>
            <Search size={15} className="avm-vh-search-ico" />
            <input
              type="text"
              className="avm-vh-search"
              placeholder={t("aetherfy.videoHub.searchPlaceholder")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button
                type="button"
                className="avm-vh-search-clear"
                title={t("aetherfy.videoHub.clearSearch")}
                aria-label={t("aetherfy.videoHub.clearSearch")}
                onClick={() => {
                  setQuery("");
                  if (location.pathname.startsWith("/aetherfy/search")) {
                    navigate("/aetherfy");
                  }
                }}
              >
                <X size={13} />
              </button>
            )}
          </form>

          <button
            type="button"
            className={`avm-vh-icon-btn${followOpen ? " is-active" : ""}`}
            title={t("aetherfy.videoHub.followQuickTitle")}
            aria-label={t("aetherfy.videoHub.followQuickTitle")}
            onClick={() => {
              setFollowOpen((v) => !v);
              setFollowStatus(null);
              setNotifOpen(false);
              setAccountOpen(false);
            }}
          >
            <Plus size={16} />
          </button>

          <button
            type="button"
            className={`avm-vh-icon-btn${notifOpen ? " is-active" : ""}`}
            title={t("aetherfy.topbar.notifications")}
            aria-label={t("aetherfy.topbar.notifications")}
            onClick={() => {
              setNotifOpen((o) => !o);
              setAccountOpen(false);
            }}
          >
            <Bell size={16} />
            {notifDot && <span className="afy-topbar__dot" />}
          </button>

          <button
            type="button"
            className="avm-vh-avatar-btn"
            title={account?.pseudo ?? t("aetherfy.topbar.accountFallback")}
            onClick={() => {
              setAccountOpen((o) => !o);
              setNotifOpen(false);
            }}
          >
            {account?.avatar ? (
              <img src={account.avatar} alt="" />
            ) : account?.pseudo ? (
              account.pseudo.slice(0, 2).toUpperCase()
            ) : (
              (activeProfile?.name ?? "AV").slice(0, 2).toUpperCase()
            )}
          </button>

          <AnimatePresence>
            {notifOpen && <AetherFyNotifications key="vh-notif" onClose={() => setNotifOpen(false)} />}
            {accountOpen && (
              <AetherFyAccountMenu
                key="vh-acct"
                onClose={() => setAccountOpen(false)}
                onChanged={() => setAccountTick((k) => k + 1)}
              />
            )}
          </AnimatePresence>
        </div>
      </header>

      <AnimatePresence>
        {followOpen && (
          <motion.form
            key="vh-follow"
            className="avm-vh-follow-pop"
            onSubmit={handleFollowSubmit}
            variants={AVM_POPOVER_VARIANTS}
            initial="initial"
            animate="animate"
            exit="exit"
          >
            <input
              type="url"
              value={followUrl}
              onChange={(e) => setFollowUrl(e.target.value)}
              placeholder={t("aetherfy.videoHub.followInputPlaceholder")}
              disabled={following}
              autoFocus
            />
            <button
              type="submit"
              className="avm-vh-btn avm-vh-btn--primary avm-vh-btn--small"
              disabled={!followUrl.trim() || following}
            >
              <Plus size={13} />
              {following ? t("aetherfy.videoHub.followAdding") : t("aetherfy.videoHub.followSubmit")}
            </button>
            <button
              type="button"
              className="avm-vh-btn avm-vh-btn--small"
              onClick={() => setFollowOpen(false)}
              aria-label={t("common.close")}
            >
              <X size={13} />
            </button>
            {followStatus && (
              <span className={followStatus.kind === "ok" ? "avm-vh-feedback-ok" : "avm-vh-feedback-err"}>
                {followStatus.msg}
              </span>
            )}
          </motion.form>
        )}
      </AnimatePresence>

      {/* ── Navigation horizontale éditoriale ────────────────────────────── */}
      <nav className="avm-vh-nav" aria-label={t("nav.aetherfy")}>
        {NAV_PILLS.map((pill) => {
          const Icon = pill.icon;
          const active = pill.exact
            ? location.pathname === pill.path
            : pill.path === "/aetherfy/library"
              ? inLibrarySection
              : pill.path === "/aetherfy/subscriptions"
                ? location.pathname.startsWith("/aetherfy/subscriptions") ||
                  location.pathname.startsWith("/aetherfy/subscription/")
                : location.pathname.startsWith(pill.path);
          return (
            <button
              key={pill.path}
              type="button"
              className={`avm-vh-tab avm-motion-tab${active ? " is-active" : ""}`}
              onClick={() => navigate(pill.path)}
            >
              {active && <AvmActivePill layoutId="avm-vh-nav-pill" variant="vh" />}
              <Icon size={14} />
              <span>{t(pill.labelKey)}</span>
              {pill.path === "/aetherfy/subscriptions" && summary.channels > 0 && (
                <span className="avm-vh-tab-count">{summary.channels}</span>
              )}
            </button>
          );
        })}

        {inLibrarySection && (
          <>
            <button
              type="button"
              className={`avm-vh-tab avm-motion-tab${location.pathname === "/aetherfy/watch-later" ? " is-active" : ""}`}
              onClick={() => navigate("/aetherfy/watch-later")}
            >
              {location.pathname === "/aetherfy/watch-later" && (
                <AvmActivePill layoutId="avm-vh-sub-pill" variant="vh" />
              )}
              <Clock size={13} />
              <span>{t("aetherfy.pages.watchLaterTitle")}</span>
            </button>
            <button
              type="button"
              className={`avm-vh-tab avm-motion-tab${location.pathname === "/aetherfy/liked" ? " is-active" : ""}`}
              onClick={() => navigate("/aetherfy/liked")}
            >
              {location.pathname === "/aetherfy/liked" && (
                <AvmActivePill layoutId="avm-vh-sub-pill" variant="vh" />
              )}
              <Heart size={13} />
              <span>{t("aetherfy.pages.likedTitle")}</span>
            </button>
            <button
              type="button"
              className={`avm-vh-tab avm-motion-tab${location.pathname === "/aetherfy/history" ? " is-active" : ""}`}
              onClick={() => navigate("/aetherfy/history")}
            >
              {location.pathname === "/aetherfy/history" && (
                <AvmActivePill layoutId="avm-vh-sub-pill" variant="vh" />
              )}
              <History size={13} />
              <span>{t("aetherfy.pages.historyTitle")}</span>
            </button>
          </>
        )}

        <button
          type="button"
          className="avm-vh-tab avm-vh-tab--switch"
          onClick={() => navigate("/vaulttube/music")}
        >
          <Music2 size={14} />
          <span>{t("aetherfy.videoHub.switchToMusic")}</span>
        </button>
      </nav>
    </div>
  );
}
