import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { FolderOpen, FlaskConical } from "lucide-react";
import { PageHeader, Button, EmptyState } from "@aethervault/ui-kit";
import { ExperimentalVideoPlayer } from "../player/experimental/ExperimentalVideoPlayer";
import { useI18n } from "../i18n";

/**
 * Page de validation ciblée — Phase 1 du plan de migration `<video>` + MSE
 * (voir le rapport d'évaluation associé). Entièrement indépendante du
 * lecteur principal (`PlayerContext`/`PlayerSurface`/`playback_engine`) :
 * aucun fichier de ce dernier n'a été modifié pour construire cette page.
 *
 * But unique : choisir manuellement un fichier vidéo et vérifier si sa
 * lecture via l'élément `<video>` natif du navigateur (plutôt que via
 * mpv + copie de pixels) résout la désynchronisation observée sur le
 * lecteur actuel — pour un fichier déjà dans un conteneur/codec que le
 * navigateur sait lire nativement (MP4/H.264, WebM...). Un fichier MKV
 * avec des codecs non pris en charge affichera une erreur explicite
 * (`MEDIA_ERR_SRC_NOT_SUPPORTED`, voir `ExperimentalVideoPlayer.tsx`) —
 * c'est attendu, pas un bug : c'est exactement ce que la Phase 2
 * (remuxage à la volée, pas encore implémentée) devra résoudre.
 *
 * Accessible depuis `/experimental-player` — volontairement pas mis en
 * avant dans la navigation principale (voir `SettingsPage.tsx` pour son
 * seul point d'entrée), le temps que la validation soit faite.
 */
export function ExperimentalPlayerPage() {
  const { t } = useI18n();
  const [filePath, setFilePath] = useState<string | null>(null);
  const [pickError, setPickError] = useState<string | null>(null);

  const pickFile = async () => {
    setPickError(null);
    try {
      const selected = await open({
        multiple: false,
        filters: [
          {
            name: t("socialTv.playerExtra.expFileFilterVideo"),
            extensions: ["mp4", "m4v", "mkv", "webm", "mov", "avi"],
          },
        ],
      });
      if (typeof selected === "string") {
        setFilePath(selected);
      }
    } catch (err) {
      setPickError(String(err));
    }
  };

  return (
    <div>
      <PageHeader
        title={t("socialTv.playerExtra.expPageTitle")}
        description={t("socialTv.playerExtra.expPageDesc")}
        actions={
          <Button onClick={() => void pickFile()}>
            <FolderOpen size={16} />
            {t("socialTv.playerExtra.expChooseFile")}
          </Button>
        }
      />

      {pickError && (
        <div className="avm-experimental-player__pick-error" role="alert">
          {t("socialTv.playerExtra.expPickError", { err: pickError })}
        </div>
      )}

      {!filePath && !pickError && (
        <EmptyState
          icon={<FlaskConical size={32} />}
          title={t("socialTv.playerExtra.expNoFileTitle")}
          description={t("socialTv.playerExtra.expNoFileDesc")}
        />
      )}

      {filePath && (
        <>
          <p className="avm-experimental-player__path">{filePath}</p>
          <ExperimentalVideoPlayer filePath={filePath} />
        </>
      )}
    </div>
  );
}
