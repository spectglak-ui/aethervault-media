import { useCallback, useEffect, useState, type MouseEvent } from "react";
import { useNavigate, useParams } from "react-router-dom"; // ← useNavigate ajouté
import { Image as ImagePlaceholder, Pencil, RotateCcw, Star, Trash2 } from "lucide-react"; // ← Pencil + Trash2 ajoutés
import { EmptyState, IconButton } from "@aethervault/ui-kit";
import { ModernPageHeader } from "../components/ModernPageHeader";
import type { PrivateImageFile, PrivateImageFolder } from "@aethervault/shared-types";
import { privacyApi } from "../features/privacy/api"; // ← privacyApi ajouté
import { privateImageApi } from "../features/privateImage/api";
import { PrivateThumbnailImage } from "../features/privateImage/PrivateThumbnailImage";
import { ImageViewer } from "../features/privateImage/ImageViewer";
import { useImageViewer } from "../features/privateImage/useImageViewer";
import { useI18n } from "../i18n";
import "./pages.css";

function folderDisplayName(path: string): string {
  const normalized = path.replace(/[\/]+$/, "");
  const parts = normalized.split(/[\/]/);
  return parts[parts.length - 1] || path;
}

export function PrivateAlbumPage() {
  const { t } = useI18n();
  const { libraryId, folderId } = useParams<{ libraryId: string; folderId: string }>();
  const privateLibraryId = Number(libraryId);
  const privateFolderId = Number(folderId);
  const navigate = useNavigate(); // ← AJOUT
  const viewer = useImageViewer();
  const [folder, setFolder] = useState<PrivateImageFolder | null>(null);
  const [files, setFiles] = useState<PrivateImageFile[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [folders, fileList] = await Promise.all([
        privateImageApi.listFolders(privateLibraryId),
        privateImageApi.listFiles(privateFolderId),
      ]);
      const found = folders.find((candidate) => candidate.id === privateFolderId) ?? null;
      if (!found) {
        setError(t("privateReading.vault.albumNotFound"));
        setFolder(null);
        return;
      }
      setFolder(found);
      setFiles(fileList);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("privateReading.vault.loadErr"));
    }
  }, [privateLibraryId, privateFolderId, t]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const handleSetCover = async (event: MouseEvent, fileId: number) => {
    event.stopPropagation();
    try {
      await privateImageApi.setAlbumCover(privateFolderId, fileId);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("privateReading.vault.setCoverErr"));
    }
  };

  const handleResetCover = async () => {
    try {
      await privateImageApi.setAlbumCover(privateFolderId, null);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("privateReading.vault.resetCoverErr"));
    }
  };

  // ← AJOUT : renommer l'album depuis la vue détaillée
  const handleRename = async () => {
    if (!folder) return;
    const next = window.prompt(t("privateReading.vault.newAlbumNamePrompt"), folderDisplayName(folder.path));
    if (!next || next.trim() === folderDisplayName(folder.path)) return;
    try {
      await privateImageApi.renameFolder(folder.id, next.trim());
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("privateReading.vault.renameErr"));
    }
  };

  // ← AJOUT : supprimer l'album depuis la vue détaillée
  const handleDelete = async () => {
    if (!folder) return;
    if (!window.confirm(t("privateReading.vault.deleteAlbumConfirm", { name: folderDisplayName(folder.path) }))) {
      return;
    }
    try {
      await privateImageApi.removeFolder(folder.id);
      navigate(`/private/images/${privateLibraryId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("privateReading.vault.deleteErr"));
    }
  };

  if (folder === null && !error) {
    return <p>{t("privateReading.vault.loading")}</p>;
  }

  const availableFiles = files.filter((file) => file.is_available);

  return (
    <div>
      <ModernPageHeader
        icon={<ImagePlaceholder size={26} />}
        tint="148, 163, 184"
        kicker={t("privateReading.vault.albumKicker")}
        title={folder ? folderDisplayName(folder.path) : t("privateReading.vault.albumNotFound")}
        description={
          folder
            ? t("privateReading.vault.albumSub", { count: files.length, path: folder.path })
            : undefined
        }
        actions={
          folder ? (
            <div style={{ display: "flex", gap: 8 }}>
              {folder.cover_file_id && (
                <IconButton label={t("privateReading.vault.albumResetCoverLabel")} onClick={handleResetCover}>
                  <RotateCcw size={16} />
                </IconButton>
              )}
              {/* ← AJOUT : Renommer l'album */}
              <IconButton label={t("privateReading.vault.albumRenameLabel")} onClick={handleRename}>
                <Pencil size={16} />
              </IconButton>
              {/* ← AJOUT : Supprimer l'album */}
              <IconButton label={t("privateReading.vault.albumDeleteLabel")} onClick={handleDelete}>
                <Trash2 size={16} />
              </IconButton>
            </div>
          ) : undefined
        }
      />
      {error && <p className="avm-settings-error">{error}</p>}
      {files.length === 0 ? (
        <EmptyState
          icon={<ImagePlaceholder size={32} />}
          title={t("privateReading.vault.albumNoPhotoTitle")}
          description={t("privateReading.vault.albumNoPhotoDesc")}
        />
      ) : (
        <div className="avm-photo-grid">
          {files.map((file) => {
            const isCover = folder?.cover_file_id === file.id;
            return (
              <div key={file.id} className="avm-photo-card">
                <button
                  type="button"
                  className="avm-photo-card__open"
                  disabled={!file.is_available}
                  onClick={() => {
                    if (!file.is_available) return;
                    const startIndex = availableFiles.findIndex((candidate) => candidate.id === file.id);
                    if (startIndex === -1) return;
                    viewer.open(availableFiles, startIndex);
                  }}
                >
                  <PrivateThumbnailImage
                    fetchThumbnail={() => privateImageApi.getThumbnail(file.id)}
                    alt={file.file_name}
                    className="avm-photo-card__thumb"
                  />
                </button>
                {!file.is_available && (
                  <span className="avm-badge avm-badge--warning">{t("privateReading.vault.unavailable")}</span>
                )}
                <IconButton
                  label={
                    isCover
                      ? t("privateReading.vault.albumCurrentCoverLabel")
                      : t("privateReading.vault.setCoverLabel")
                  }
                  onClick={(event: React.MouseEvent) => handleSetCover(event, file.id)}
                  className={`avm-photo-card__cover-toggle${isCover ? " avm-photo-card__cover-toggle--active" : ""}`}
                >
                  <Star size={14} />
                </IconButton>
              </div>
            );
          })}
        </div>
      )}
      <ImageViewer controls={viewer} />
    </div>
  );
}