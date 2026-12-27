import type { NavigateFunction } from "react-router-dom";
import type { Category, TitleSummary } from "@aethervault/shared-types";
import { libraryApi } from "../features/library/api";
import { titleApi } from "../features/title/api";

type PlayFn = (media: { id: number; title: string; path: string; libraryId: number }) => void;

/**
 * Lance directement la lecture d'un film (ou ouvre la fiche du titre s'il s'agit
 * d'une série ou en cas d'impossibilité) après un tirage à la roulette.
 */
export async function playOrOpenTitle(
  title: TitleSummary,
  categories: Category[],
  play: PlayFn,
  navigate: NavigateFunction,
): Promise<void> {
  try {
    const details = await titleApi.getDetails(title.id);
    if (details.kind === "movie" && details.media_file_id !== null) {
      const file = await libraryApi.getMediaFile(details.media_file_id);
      play({ id: file.id, title: details.name, path: file.path, libraryId: file.library_id });
      return;
    }
  } catch {
    // Repli sur la fiche du titre
  }
  const category = categories.find((c) => c.id === title.category_id);
  if (category) {
    navigate(`/category/${category.key}/title/${title.id}`);
  }
}
