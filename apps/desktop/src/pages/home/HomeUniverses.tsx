import type { CSSProperties, MouseEvent, ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowUpRight, BookmarkCheck, Dices, FolderHeart, Magnet, Tv } from "lucide-react";
import type { Category } from "@aethervault/shared-types";
import { assetUrl } from "../../lib/assetUrl";
import { categoryIcon } from "../../lib/categoryIcon";
import { categoryRoute } from "../../lib/categoryRoute";
import { PAGE_TINTS } from "../../components/ModernPageHeader";
import { CountUp } from "./CountUp";
import { tintFor } from "./homeTheme";
import { useI18n, type TranslationKey } from "../../i18n";

/** 0.4.0 : détection tolérante de la catégorie Animés. */
function isAnimeCategory(c: Category): boolean {
  return c.key === "animes" || c.key === "anime" || c.name.toLowerCase().includes("anim");
}

interface Portal {
  id: string;
  route: string;
  name: string;
  tint: string;
  icon: ReactNode;
  /** Grande icône décorative affichée quand il n'y a pas de bannière. */
  ghost?: ReactNode;
  banner?: string;
  /** `undefined` : pas de compteur ; `null` : catégorie verrouillée (Privé). */
  count?: number | null;
  subtitle?: string;
  badge?: string;
  variant?: "aetherfy" | "tv";
}

function buildPortals(
  categories: Category[],
  hidePrivate: boolean,
  t: (key: TranslationKey) => string,
  translateCategory: (key: string, fallback: string) => string,
): Portal[] {
  const aetherfy: Portal = {
    id: "aetherfy",
    route: "/vaulttube",
    name: t("nav.aetherfy"),
    tint: tintFor("aetherfy"),
    icon: null,
    subtitle: t("pages.home.onlineStreaming"),
    badge: "Alpha",
    variant: "aetherfy",
  };
  const tv: Portal = {
    id: "tv",
    route: "/tv",
    name: t("nav.tv"),
    tint: tintFor("tv"),
    icon: <Tv size={18} />,
    ghost: <Tv size={120} />,
    subtitle: t("pages.home.liveChannels"),
    variant: "tv",
  };
  // 0.7.8 : portails Collections & Watchlist — mêmes teintes que leurs pages
  // (PAGE_TINTS de ModernPageHeader) pour une identité visuelle cohérente.
  const collections: Portal = {
    id: "collections",
    route: "/collections",
    name: t("nav.collections"),
    tint: PAGE_TINTS.collections,
    icon: <FolderHeart size={18} />,
    ghost: <FolderHeart size={120} />,
    subtitle: t("pages.home.customLists"),
  };
  const watchlist: Portal = {
    id: "watchlist",
    route: "/watchlist",
    name: t("nav.watchlist"),
    tint: PAGE_TINTS.watchlist,
    icon: <BookmarkCheck size={18} />,
    ghost: <BookmarkCheck size={120} />,
    subtitle: t("pages.home.watchLater"),
  };
  const roulette: Portal = {
    id: "roulette",
    route: "/roulette",
    name: t("nav.roulette"),
    tint: PAGE_TINTS.roulette,
    icon: <Dices size={18} />,
    ghost: <Dices size={120} />,
    subtitle: t("pages.home.rouletteSubtitle"),
  };
  const torrentProviders: Portal = {
    id: "torrent-providers",
    route: "/torrent-providers",
    name: t("nav.torrentProviders"),
    tint: PAGE_TINTS.torrentProviders,
    icon: <Magnet size={18} />,
    ghost: <Magnet size={120} />,
    subtitle: t("pages.home.torrentProvidersSubtitle"),
  };

  // Tuile TV : après Privé, ou à la place d'une éventuelle catégorie « tv »
  // (même règle qu'avant la refonte) ; sinon en dernier recours à la fin.
  const hasTvCategory = categories.some((c) => c.key === "tv");
  const out: Portal[] = [];
  let tvPlaced = false;
  const placeTv = () => {
    if (!tvPlaced) {
      out.push(tv);
      tvPlaced = true;
    }
  };
  for (const category of categories) {
    if (category.key === "tv") {
      placeTv();
      continue;
    }
    if (!(category.key === "private" && hidePrivate)) {
      out.push({
        id: `category-${category.id}`,
        route: categoryRoute(category),
        name: translateCategory(category.key, category.name),
        tint: tintFor(category.key),
        icon: categoryIcon(category.key, 18),
        ghost: categoryIcon(category.key, 120),
        banner: assetUrl(category.banner) ?? undefined,
        count: category.title_count,
      });
    }
    if (isAnimeCategory(category)) out.push(aetherfy);
    if (category.key === "private" && !hasTvCategory) placeTv();
  }
  if (!categories.some(isAnimeCategory)) out.push(aetherfy);
  placeTv();

  // Ajoute Collections, Watchlist, Roulette et Torrent fournisseurs à la fin
  out.push(collections);
  out.push(watchlist);
  out.push(roulette);
  out.push(torrentProviders);

  return out;
}

/**
 * « Vos univers » : les fonctionnalités principales sous forme de
 * portails — catégories (avec leur bannière), AetherFy et TV. Mêmes
 * destinations qu'avant ; Privé reste masquable depuis les Paramètres.
 */
export function HomeUniverses({
  categories,
  hidePrivate,
}: {
  categories: Category[];
  hidePrivate: boolean;
}) {
  const { t, translateCategory } = useI18n();
  const navigate = useNavigate();
  const portals = buildPortals(categories, hidePrivate, t, translateCategory);

  // Projecteur qui suit le curseur (variables lues par la feuille de style).
  const trackPointer = (e: MouseEvent<HTMLButtonElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    e.currentTarget.style.setProperty("--mx", `${e.clientX - rect.left}px`);
    e.currentTarget.style.setProperty("--my", `${e.clientY - rect.top}px`);
  };

  return (
    <section className="avm-hx-section" aria-label={t("pages.home.yourUniverses")}>
      <div className="avm-hx-head">
        <span className="avm-hx-kicker">{t("pages.home.navigateKicker")}</span>
        <h2>{t("pages.home.yourUniverses")}</h2>
      </div>
      <div className="avm-hx-universes">
        {portals.map((portal) => (
          <button
            key={portal.id}
            type="button"
            className={`avm-hx-portal${portal.variant ? ` avm-hx-portal--${portal.variant}` : ""}`}
            style={{ "--tint": portal.tint } as CSSProperties}
            onMouseMove={trackPointer}
            onClick={() => navigate(portal.route)}
          >
            {portal.banner ? (
              <img className="avm-hx-portal__img" src={portal.banner} alt="" loading="lazy" />
            ) : (
              <span className="avm-hx-portal__ghost" aria-hidden="true">
                {portal.ghost}
              </span>
            )}
            {portal.variant === "aetherfy" && (
              <span className="avm-hx-portal__waves" aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
            )}
            <span className="avm-hx-portal__shade" aria-hidden="true" />

            <span className="avm-hx-portal__top">
              {portal.icon && <span className="avm-hx-portal__chip">{portal.icon}</span>}
              {portal.badge && <span className="avm-hx-portal__badge">{portal.badge}</span>}
              <ArrowUpRight className="avm-hx-portal__arrow" size={18} aria-hidden="true" />
            </span>

            <span className="avm-hx-portal__bottom">
              <span className="avm-hx-portal__name">
                {portal.variant === "aetherfy" ? (
                  <span className="avm-brand-aetherfy">AetherFy</span>
                ) : (
                  portal.name
                )}
              </span>
              <span className="avm-hx-portal__count">
                {portal.subtitle ??
                  (portal.count === null || portal.count === undefined ? (
                    "🔒"
                  ) : (
                    <>
                      <CountUp value={portal.count} />{" "}
                      {portal.count > 1 ? t("pages.home.titleMany") : t("pages.home.titleOne")}
                    </>
                  ))}
              </span>
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}