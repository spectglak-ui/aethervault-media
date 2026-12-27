import { useCallback, useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  Home,
  Dices,
  Layers,
  Bookmark,
  Users,
  Settings,
  Share2,
  BarChart3,
  PanelLeftClose,
  PanelLeft,
  Youtube,
  Music,
  Tv,
  Library,
  Menu,
  X,
  MonitorSmartphone,
  Magnet,
} from "lucide-react";
import { NavItem, IconButton } from "@aethervault/ui-kit";
import type { Category } from "@aethervault/shared-types";
import { categoryApi } from "../features/category/api";
import { categoryRoute } from "../lib/categoryRoute";
import { categoryIcon } from "../lib/categoryIcon";
import {
  reopenDiffuserModeGate,
  useDiffuserDeviceLayout,
} from "../features/diffuser/DiffuserEntryGate";
import { useI18n } from "../i18n";
import logoUrl from "../assets/logo-small.png";

const SECONDARY_NAV_ITEMS = [
  { path: "/collections", label: "Collections", icon: Layers },
  { path: "/watchlist", label: "Watchlist", icon: Bookmark },
  { path: "/share", label: "Partage", icon: Share2 },
  { path: "/stats", label: "Time Capsule", icon: BarChart3 },
  { path: "/profiles", label: "Profils", icon: Users },
  { path: "/settings", label: "Paramètres", icon: Settings },
] as const;

interface SidebarProps {
  collapsed: boolean;
  /** Faux quand la réduction est forcée par l'étroitesse de la fenêtre :
      inutile de proposer un bouton qui ne pourrait rien déplier. */
  canToggle: boolean;
  onToggleCollapsed: () => void;
}

/**
  Depuis l'Étape 4, les catégories (doc §6.1) remplacent l'ancien lien
  générique "Bibliothèque" — cohérent avec l'Accueil (`HomePage`), qui
  suit la même logique de tuiles. Chargées dynamiquement plutôt que codées
  en dur : la structure reste ouverte à de futures catégories
  additionnelles (doc §6.1) sans modifier ce fichier.
  0.9.0 — entrée TV : chaînes de télévision via flux HLS/IPTV publics
  (pages TvPage / TvWatchPage, routes /tv et /tv/watch/:id).
*/
export function Sidebar({ collapsed, canToggle, onToggleCollapsed }: SidebarProps) {
  const { t, translateCategory } = useI18n();
  const location = useLocation();
  const navigate = useNavigate();
  const [categories, setCategories] = useState<Category[]>([]);
  const deviceLayout = useDiffuserDeviceLayout();
  const isDiffuser =
    typeof document !== "undefined" &&
    document.documentElement.getAttribute("data-diffuser") === "1";
  const isPhoneMode = isDiffuser && deviceLayout === "phone";
  const [mobileSheet, setMobileSheet] = useState<"none" | "library" | "more">("none");

  useEffect(() => {
    setMobileSheet("none");
  }, [location.pathname]);
  const secondaryNavItems = [
    { path: "/roulette", label: t("nav.roulette"), icon: Dices },
    { path: "/torrent-providers", label: t("nav.torrentProviders"), icon: Magnet },
    { path: "/collections", label: t("nav.collections"), icon: Layers },
    { path: "/watchlist", label: t("nav.watchlist"), icon: Bookmark },
    { path: "/share", label: t("nav.share"), icon: Share2 },
    { path: "/stats", label: t("nav.stats"), icon: BarChart3 },
    { path: "/profiles", label: t("nav.profiles"), icon: Users },
    { path: "/settings", label: t("nav.settings"), icon: Settings },
  ] as const;
  const refresh = useCallback(() => {
    categoryApi
      .list()
      .then(setCategories)
      .catch(() => setCategories([]));
  }, []);
  useEffect(() => {
    refresh();
  }, [refresh]);

  // "/" doit rester une correspondance exacte (tout chemin commence par
  // "/"), les autres sont préfixées : `/category/movies/title/12` doit
  // garder "Films" actif dans la barre latérale.
  const isActive = (path: string) =>
    path === "/" ? location.pathname === "/" : location.pathname.startsWith(path);

  if (isPhoneMode) {
    const libraryCategories = categories.filter((category) => category.key !== "tv");
    const isLibraryActive = isActive("/category") || isActive("/tv");
    const isAetherFyVideoActive = isActive("/aetherfy") || (isActive("/vaulttube") && !isActive("/vaulttube/music"));
    const isMoreActive = secondaryNavItems.some(({ path }) => isActive(path));

    const goMobile = (path: string) => {
      setMobileSheet("none");
      navigate(path);
    };

    return (
      <>
        {mobileSheet !== "none" && (
          <div
            className="avm-mobile-sheet-backdrop"
            onClick={() => setMobileSheet("none")}
          >
            <div
              className="avm-mobile-sheet"
              role="dialog"
              aria-modal="true"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="avm-mobile-sheet__handle" />
              <div className="avm-mobile-sheet__header">
                <h2 className="avm-mobile-sheet__title">
                  {mobileSheet === "library"
                    ? t("diffuser.mobileNavLibrary")
                    : t("diffuser.mobileNavMore")}
                </h2>
                <button
                  type="button"
                  className="avm-mobile-sheet__close"
                  aria-label={t("diffuser.mobileSheetClose")}
                  onClick={() => setMobileSheet("none")}
                >
                  <X size={18} />
                </button>
              </div>
              {mobileSheet === "library" ? (
                <div className="avm-mobile-sheet__grid">
                  {libraryCategories.map((category) => {
                    const route = categoryRoute(category);
                    return (
                      <button
                        key={category.id}
                        type="button"
                        className={`avm-mobile-sheet__item${isActive(route) ? " is-active" : ""}`}
                        onClick={() => goMobile(route)}
                      >
                        {categoryIcon(category.key)}
                        <span>{translateCategory(category.key, category.name)}</span>
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    className={`avm-mobile-sheet__item${isActive("/tv") ? " is-active" : ""}`}
                    onClick={() => goMobile("/tv")}
                  >
                    <Tv size={18} />
                    <span>{t("nav.tv")}</span>
                  </button>
                </div>
              ) : (
                <>
                  <div className="avm-mobile-sheet__grid">
                    {secondaryNavItems.map(({ path, label, icon: Icon }) => (
                      <button
                        key={path}
                        type="button"
                        className={`avm-mobile-sheet__item${isActive(path) ? " is-active" : ""}`}
                        onClick={() => goMobile(path)}
                      >
                        <Icon size={18} />
                        <span>{label}</span>
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="avm-mobile-sheet__mode-btn"
                    onClick={() => {
                      setMobileSheet("none");
                      reopenDiffuserModeGate();
                    }}
                  >
                    <MonitorSmartphone size={18} />
                    <span>{t("diffuser.mobileSwitchDisplayMode")}</span>
                  </button>
                </>
              )}
            </div>
          </div>
        )}
        <nav className="avm-mobile-nav" aria-label={t("nav.mainLabel")}>
          <button
            type="button"
            className={`avm-mobile-nav__btn${isActive("/") && mobileSheet === "none" ? " is-active" : ""}`}
            onClick={() => goMobile("/")}
          >
            <Home size={20} />
            <span>{t("nav.home")}</span>
          </button>
          <button
            type="button"
            className={`avm-mobile-nav__btn${mobileSheet === "library" || (mobileSheet === "none" && isLibraryActive) ? " is-active" : ""}`}
            onClick={() => setMobileSheet((s) => (s === "library" ? "none" : "library"))}
          >
            <Library size={20} />
            <span>{t("diffuser.mobileNavLibrary")}</span>
          </button>
          <button
            type="button"
            className={`avm-mobile-nav__btn${mobileSheet === "none" && isAetherFyVideoActive ? " is-active" : ""}`}
            onClick={() => goMobile("/aetherfy")}
          >
            <Youtube size={20} />
            <span>{t("nav.aetherfy")}</span>
          </button>
          <button
            type="button"
            className={`avm-mobile-nav__btn${mobileSheet === "none" && isActive("/vaulttube/music") ? " is-active" : ""}`}
            onClick={() => goMobile("/vaulttube/music")}
          >
            <Music size={20} />
            <span>{t("nav.categories.music")}</span>
          </button>
          <button
            type="button"
            className={`avm-mobile-nav__btn${mobileSheet === "more" || (mobileSheet === "none" && isMoreActive) ? " is-active" : ""}`}
            onClick={() => setMobileSheet((s) => (s === "more" ? "none" : "more"))}
          >
            <Menu size={20} />
            <span>{t("diffuser.mobileNavMore")}</span>
          </button>
        </nav>
      </>
    );
  }

  return (
    <nav className="avm-sidebar" aria-label={t("nav.mainLabel")}>
      <div className={`avm-sidebar__header${collapsed ? " avm-sidebar__header--collapsed" : ""}`}>
        <span className="avm-sidebar__brandwrap">
          <img src={logoUrl} alt="" className="avm-sidebar__logo" draggable={false} />
          {!collapsed && (
            <span className="avm-sidebar__brand avm-brand-app">
              AetherVault{" "}
              <span className="avm-sidebar__brand-media" style={{ color: "var(--color-accent-2, #2ec4b6)" }}>
                Media
              </span>
            </span>
          )}
        </span>
        {canToggle && (
          <IconButton
            label={collapsed ? t("nav.expandSidebar") : t("nav.collapseSidebar")}
            onClick={onToggleCollapsed}
          >
            {collapsed ? <PanelLeft size={18} /> : <PanelLeftClose size={18} />}
          </IconButton>
        )}
      </div>
      <ul className="avm-sidebar__list">
        <li>
          <NavItem
            icon={<Home size={18} />}
            label={t("nav.home")}
            collapsed={collapsed}
            active={isActive("/")}
            onClick={() => navigate("/")}
          />
        </li>
        {/* La catégorie « tv » (si elle existe en base) faisait doublon avec
            l'entrée TV ci-dessous et menait à `/category/tv` au lieu de la
            vraie page TV (`/tv`) : on ne l'affiche pas ici. */}
        {categories
          .filter((category) => category.key !== "tv")
          .map((category) => (
          <li key={category.id}>
            <NavItem
              icon={categoryIcon(category.key)}
              label={translateCategory(category.key, category.name)}
              collapsed={collapsed}
              active={isActive(categoryRoute(category))}
              onClick={() => navigate(categoryRoute(category))}
            />
          </li>
        ))}
        {/* FONCTIONNALITÉ (refonte UI AetherFy, Phase 1) : l'unique entrée
            "AetherFy" (route générique `/vaulttube`, non filtrée, conservée
            pour compatibilité) devient deux entrées dédiées — voir
            router.tsx et pages/VaultTubePage.tsx. */}
        <li>
          <NavItem
            icon={<Youtube size={18} />}
            label={<span className="avm-brand-aetherfy">{t("nav.aetherfy")}</span>}
            titleText={t("nav.aetherfy")}
            collapsed={collapsed}
            active={isActive("/aetherfy")}
            onClick={() => navigate("/aetherfy")}
          />
        </li>
        <li>
          <NavItem
            icon={<Music size={18} />}
            label={
              <>
                <span className="avm-brand-aetherfy">{t("nav.aetherfy")}</span>{" "}
                {t("nav.categories.music")}
              </>
            }
            titleText={t("nav.aetherfyMusic")}
            collapsed={collapsed}
            active={isActive("/vaulttube/music")}
            onClick={() => navigate("/vaulttube/music")}
          />
        </li>
        {/* 0.9.0 — Catégorie TV : chaînes de télévision (flux HLS/IPTV
            publics, import M3U, lecture live via libmpv). */}
        <li>
          <NavItem
            icon={<Tv size={18} />}
            label={t("nav.tv")}
            titleText={t("nav.tv")}
            collapsed={collapsed}
            active={isActive("/tv")}
            onClick={() => navigate("/tv")}
          />
        </li>
        {secondaryNavItems.map(({ path, label, icon: Icon }) => (
          <li key={path}>
            <NavItem
              icon={<Icon size={18} />}
              label={label}
              collapsed={collapsed}
              active={isActive(path)}
              onClick={() => navigate(path)}
            />
          </li>
        ))}
      </ul>
    </nav>
  );
}