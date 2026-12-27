import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { listen } from "@tauri-apps/api/event";
import {
  Building2,
  CalendarDays,
  ChevronLeft,
  Clapperboard,
  Dices,
  Film,
  MonitorPlay,
  Star,
  Tag,
  Users,
} from "lucide-react";
import { Button, EmptyState } from "@aethervault/ui-kit";
import type {
  Category,
  SagaStatus,
  SmartCollection,
  SmartCollectionKind,
  TitleSummary,
} from "@aethervault/shared-types";
import { titleApi } from "../title/api";
import { assetUrl } from "../../lib/assetUrl";
import { playOrOpenTitle } from "../../lib/playOrOpenTitle";
import { usePlayer } from "../../player/PlayerContext";
import { TitleRoulette } from "../../components/TitleRoulette";
import { translate, useI18n } from "../../i18n";
import "./smart.css";

const KINDS: { kind: SmartCollectionKind; labelKey: `library.smartCollections.${SmartCollectionKind}`; icon: typeof Film }[] = [
  { kind: "saga", labelKey: "library.smartCollections.saga", icon: Film },
  { kind: "genre", labelKey: "library.smartCollections.genre", icon: Tag },
  { kind: "director", labelKey: "library.smartCollections.director", icon: Clapperboard },
  { kind: "actor", labelKey: "library.smartCollections.actor", icon: Users },
  { kind: "studio", labelKey: "library.smartCollections.studio", icon: Building2 },
  { kind: "decade", labelKey: "library.smartCollections.decade", icon: CalendarDays },
  { kind: "quality", labelKey: "library.smartCollections.quality", icon: MonitorPlay },
  { kind: "rating", labelKey: "library.smartCollections.rating", icon: Star },
];

function displayName(collection: SmartCollection): string {
  return collection.kind === "quality"
    ? translate("library.smartCollections.qualityTitle", { name: collection.name })
    : collection.name;
}

function Mosaic({ posters }: { posters: string[] }) {
  const shown = posters.slice(0, 4);
  const urls = shown.map((path) => assetUrl(path)).filter((url): url is string => Boolean(url));
  if (urls.length === 0) {
    return (
      <div className="avm-smart-card__mosaic avm-smart-card__mosaic--1">
        <div className="avm-smart-card__placeholder" aria-hidden="true" />
      </div>
    );
  }
  const layout = urls.length >= 4 ? "4" : urls.length >= 2 ? "2" : "1";
  return (
    <div className={`avm-smart-card__mosaic avm-smart-card__mosaic--${layout}`} aria-hidden="true">
      {urls.slice(0, layout === "4" ? 4 : layout === "2" ? 2 : 1).map((url) => (
        <img key={url} src={url} alt="" loading="lazy" />
      ))}
    </div>
  );
}

/**
 * Collections intelligentes : calculées automatiquement à partir du
 * catalogue (aucune saisie) — sagas (TMDB), genres, réalisateurs, acteurs,
 * studios, décennies, qualité d'image, mieux notés. Elles se mettent à jour
 * seules à chaque scan ; les sagas des films déjà présents sont détectées en
 * tâche de fond au premier affichage (si TMDB est configuré).
 */
export function SmartCollectionsView({ categories }: { categories: Category[] }) {
  const navigate = useNavigate();
  const { play } = usePlayer();
  const { t } = useI18n();
  const [collections, setCollections] = useState<SmartCollection[] | null>(null);
  const [kind, setKind] = useState<SmartCollectionKind | null>(null);
  const [opened, setOpened] = useState<SmartCollection | null>(null);
  const [titles, setTitles] = useState<TitleSummary[] | null>(null);
  const [rouletteOpen, setRouletteOpen] = useState(false);
  const [saga, setSaga] = useState<SagaStatus | null>(null);
  const [progress, setProgress] = useState<{ processed: number; total: number } | null>(null);
  const detectionStarted = useRef(false);

  const reload = useCallback(() => {
    titleApi.smartCollections().then(setCollections).catch(() => setCollections([]));
    titleApi.sagaStatus().then(setSaga).catch(() => setSaga(null));
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  // Détection rétroactive des sagas : une seule fois par ouverture de page.
  useEffect(() => {
    if (!saga || detectionStarted.current) return;
    if (saga.unchecked > 0 && saga.tmdb_configured && !saga.running) {
      detectionStarted.current = true;
      setProgress({ processed: 0, total: saga.unchecked });
      titleApi.detectSagas().catch(() => setProgress(null));
    } else if (saga.running) {
      detectionStarted.current = true;
      setProgress({ processed: 0, total: saga.unchecked });
    }
  }, [saga]);

  useEffect(() => {
    const unlistenProgress = listen<{ processed: number; total: number }>(
      "collections:sagas-progress",
      (event) => setProgress(event.payload)
    );
    const unlistenDone = listen("collections:sagas-updated", () => {
      setProgress(null);
      reload();
    });
    // Un nouveau scan ou un nouvel appariement peut créer des collections.
    const unlistenScan = listen("library:scan-complete", () => reload());
    const unlistenMatch = listen("library:metadata-matched", () => reload());
    return () => {
      for (const unlisten of [unlistenProgress, unlistenDone, unlistenScan, unlistenMatch]) {
        unlisten.then((stop) => stop());
      }
    };
  }, [reload]);

  // Onglet par défaut : le premier type qui contient quelque chose.
  useEffect(() => {
    if (!collections || kind !== null) return;
    const first = KINDS.find((k) => collections.some((c) => c.kind === k.kind));
    setKind(first ? first.kind : "saga");
  }, [collections, kind]);

  useEffect(() => {
    if (!opened) {
      setTitles(null);
      return;
    }
    setTitles(null);
    titleApi
      .smartCollectionTitles(opened.kind, opened.key)
      .then(setTitles)
      .catch(() => setTitles([]));
  }, [opened]);

  if (collections === null) return <p>{t("library.common.loading")}</p>;

  const categoryKeyOf = (title: TitleSummary) =>
    categories.find((category) => category.id === title.category_id)?.key;

  if (opened) {
    const handleRoulettePlay = async (title: TitleSummary) => {
      setRouletteOpen(false);
      await playOrOpenTitle(title, categories, play, navigate);
    };

    return (
      <div>
        <div className="avm-smart-detail__head">
          <Button variant="ghost" onClick={() => setOpened(null)}>
            <ChevronLeft size={16} style={{ verticalAlign: "text-bottom" }} /> {t("library.smartCollections.back")}
          </Button>
          <h2 className="avm-smart-detail__title">{displayName(opened)}</h2>
          <span className="avm-settings-muted">
            {t(opened.count > 1 ? "library.common.titleCountMany" : "library.common.titleCountOne", {
              count: opened.count,
            })}
          </span>
          {titles && titles.length > 0 && (
            <div style={{ marginLeft: "auto" }}>
              <Button variant="secondary" onClick={() => setRouletteOpen(true)}>
                <Dices size={15} style={{ marginRight: 6, verticalAlign: "text-bottom" }} />
                {t("library.roulette.launchButton", { count: titles.length })}
              </Button>
            </div>
          )}
        </div>
        {titles === null ? (
          <p>{t("library.common.loading")}</p>
        ) : titles.length === 0 ? (
          <EmptyState
            title={t("library.smartCollections.emptyTitle")}
            description={t("library.smartCollections.emptyDesc")}
          />
        ) : (
          <div className="avm-category-grid avm-category-grid--posters">
            {titles.map((title) => {
              const categoryKey = categoryKeyOf(title);
              return (
                <button
                  key={title.id}
                  className="avm-explore-card"
                  disabled={!categoryKey}
                  onClick={() => categoryKey && navigate(`/category/${categoryKey}/title/${title.id}`)}
                >
                  {assetUrl(title.poster) ? (
                    <img src={assetUrl(title.poster)} alt="" />
                  ) : (
                    <div className="avm-card__placeholder" aria-hidden="true" />
                  )}
                  <span className="avm-explore-card__name">{title.name}</span>
                  <span className="avm-card__subtitle">{title.year ? String(title.year) : ""}</span>
                </button>
              );
            })}
          </div>
        )}
        {rouletteOpen && titles && titles.length > 0 && (
          <TitleRoulette
            titles={titles}
            categoryName={displayName(opened)}
            onClose={() => setRouletteOpen(false)}
            onPlay={(title) => void handleRoulettePlay(title)}
          />
        )}
      </div>
    );
  }

  const available = KINDS.filter(
    (k) => collections.some((c) => c.kind === k.kind) || (k.kind === "saga" && progress !== null)
  );
  const current = collections.filter((c) => c.kind === kind);
  const sagaHint =
    kind === "saga" && current.length === 0
      ? saga && !saga.tmdb_configured
        ? t("library.smartCollections.sagaMissingTmdb")
        : progress === null
          ? t("library.smartCollections.sagaNoneYet")
          : null
      : null;

  return (
    <div>
      {progress && (
        <p className="avm-smart-banner" role="status">
          {t("library.smartCollections.sagaDetecting", {
            processed: progress.processed,
            total: progress.total,
          })}
        </p>
      )}
      {available.length === 0 ? (
        <EmptyState
          title={t("library.smartCollections.noneTitle")}
          description={t("library.smartCollections.noneDesc")}
        />
      ) : (
        <>
          <div className="avm-smart-tabs" role="tablist" aria-label={t("library.smartCollections.tabsAria")}>
            {available.map(({ kind: k, labelKey, icon: Icon }) => (
              <button
                key={k}
                role="tab"
                aria-selected={kind === k}
                className={kind === k ? "avm-chip avm-chip--active" : "avm-chip"}
                onClick={() => setKind(k)}
              >
                <Icon size={14} style={{ marginRight: 6, verticalAlign: "text-bottom" }} />
                {t(labelKey)}
                <span className="avm-smart-tabs__count">
                  {collections.filter((c) => c.kind === k).length}
                </span>
              </button>
            ))}
          </div>
          {sagaHint && <p className="avm-settings-muted">{sagaHint}</p>}
          <div className="avm-smart-grid">
            {current.map((collection) => (
              <button
                key={`${collection.kind}-${collection.key}`}
                className="avm-smart-card"
                onClick={() => setOpened(collection)}
              >
                <Mosaic posters={collection.posters} />
                <span className="avm-smart-card__body">
                  <span className="avm-smart-card__name">{displayName(collection)}</span>
                  <span className="avm-smart-card__count">
                    {t(collection.count > 1 ? "library.common.titleCountMany" : "library.common.titleCountOne", {
                      count: collection.count,
                    })}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
