import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { listen } from "@tauri-apps/api/event";
import { Library as LibraryIcon } from "lucide-react";
import { Card, EmptyState, PageHeader } from "@aethervault/ui-kit";
import type { Category, Library } from "@aethervault/shared-types";
import { libraryApi } from "../features/library/api";
import { categoryApi } from "../features/category/api";
import { getLibraryIcon } from "../features/library/mediaTypePresets";
import { useI18n } from "../i18n";
import "./pages.css";

/**
 * Vue d'administration transverse (toutes bibliothèques, toutes
 * catégories confondues) — utile pour la maintenance (dossiers,
 * disponibilité, scan manuel), mais plus le point d'entrée principal de
 * navigation depuis l'Étape 4 : celui-ci est désormais l'Accueil (tuiles
 * de catégories, doc §6.7). La création d'une bibliothèque se fait
 * depuis une `CategoryPage` précise (la catégorie de destination y est
 * déjà déterminée par le contexte), plus depuis cette page.
 */
export function LibraryPage() {
  const navigate = useNavigate();
  const { t, translateCategory } = useI18n();
  const [libraries, setLibraries] = useState<Library[] | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);

  const refresh = useCallback(() => {
    libraryApi
      .list()
      .then(setLibraries)
      .catch(() => setLibraries([]));
    categoryApi
      .list()
      .then(setCategories)
      .catch(() => setCategories([]));
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Émis par le Filesystem Watcher (Étape 2b) dès qu'un fichier est ajouté,
  // modifié ou supprimé dans une bibliothèque surveillée — la grille reste
  // à jour sans que l'utilisateur ait besoin de rouvrir la page.
  useEffect(() => {
    const unlisten = listen<number>("library:updated", () => refresh());
    return () => {
      unlisten.then((stop) => stop());
    };
  }, [refresh]);

  const categoryName = (categoryId: number | null) => {
    const found = categories.find((category) => category.id === categoryId);
    return found ? translateCategory(found.key, found.name) : t("library.libraries.unknownCategory");
  };

  return (
    <div>
      <PageHeader
        title={t("library.libraries.pageTitle")}
        description={t("library.libraries.pageDesc")}
      />

      {libraries === null && <p>{t("library.common.loading")}</p>}

      {libraries !== null && libraries.length === 0 && (
        <EmptyState
          icon={<LibraryIcon size={32} />}
          title={t("library.libraries.emptyTitle")}
          description={t("library.libraries.emptyDesc")}
        />
      )}

      {libraries !== null && libraries.length > 0 && (
        <div className="avm-library-grid">
          {libraries.map((lib) => {
            const Icon = getLibraryIcon(lib.icon);
            return (
              <Card
                key={lib.id}
                title={lib.name}
                subtitle={t("library.libraries.cardSubtitle", {
                  category: categoryName(lib.category_id),
                  media: lib.media_count,
                  folders: lib.folder_count,
                })}
                onClick={() => navigate(`/libraries/${lib.id}`)}
              >
                <div className="avm-card__icon-row">
                  <Icon size={18} color={lib.accent_color ?? undefined} />
                  {lib.unavailable_folder_count > 0 && (
                    <span className="avm-badge avm-badge--warning">{t("library.libraries.unavailable")}</span>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
