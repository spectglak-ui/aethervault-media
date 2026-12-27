import { useCallback, useEffect, useState, type FormEvent, type MouseEvent } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Image as ImagePlaceholder, Pencil, RotateCcw, Star, Trash2 } from "lucide-react";
import { Button, EmptyState, IconButton, Modal } from "@aethervault/ui-kit";
import { ModernPageHeader } from "../components/ModernPageHeader";
import type { PrivateImageFile, PrivateImageFolder } from "@aethervault/shared-types";
import { privateImageApi } from "../features/privateImage/api";
import { PrivateThumbnailImage } from "../features/privateImage/PrivateThumbnailImage";
import { invalidatePrivateThumbKey } from "../features/privateImage/privateThumbCache";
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
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [modalBusy, setModalBusy] = useState(false);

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
      invalidatePrivateThumbKey(`album:${privateFolderId}`);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("privateReading.vault.setCoverErr"));
    }
  };

  const handleResetCover = async () => {
    try {
      await privateImageApi.setAlbumCover(privateFolderId, null);
      invalidatePrivateThumbKey(`album:${privateFolderId}`);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("privateReading.vault.resetCoverErr"));
    }
  };

  const handleRename = () => {
    if (!folder) return;
    setRenameValue(folderDisplayName(folder.path));
    setRenameOpen(true);
  };

  const submitRename = async (e: FormEvent) => {
    e.preventDefault();
    if (!folder) return;
    const trimmed = renameValue.trim();
    if (!trimmed || trimmed === folderDisplayName(folder.path)) {
      setRenameOpen(false);
      return;
    }
    setModalBusy(true);
    try {
      await privateImageApi.renameFolder(folder.id, trimmed);
      setRenameOpen(false);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("privateReading.vault.renameErr"));
    } finally {
      setModalBusy(false);
    }
  };

  const handleDelete = () => {
    if (!folder) return;
    setDeleteOpen(true);
  };

  const confirmDelete = async () => {
    if (!folder) return;
    setModalBusy(true);
    try {
      await privateImageApi.removeFolder(folder.id);
      navigate(`/private/images/${privateLibraryId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("privateReading.vault.deleteErr"));
      setModalBusy(false);
      setDeleteOpen(false);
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
                    cacheKey={`img:${file.id}`}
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
      <Modal
        open={renameOpen}
        onClose={() => {
          if (!modalBusy) setRenameOpen(false);
        }}
        title={
          folder
            ? t("privateReading.vault.renameModalTitle", {
                name: folderDisplayName(folder.path),
              })
            : ""
        }
      >
        <form onSubmit={(e) => void submitRename(e)} className="avm-create-library-form">
          <label className="avm-form-field">
            <span>{t("privateReading.vault.newAlbumNamePrompt")}</span>
            <input
              type="text"
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              autoFocus
            />
          </label>
          <div className="avm-form-actions">
            <Button type="button" variant="ghost" disabled={modalBusy} onClick={() => setRenameOpen(false)}>
              {t("privateReading.vault.createCancel")}
            </Button>
            <Button type="submit" variant="primary" disabled={modalBusy || !renameValue.trim()}>
              {t("privateReading.vault.confirmBtn")}
            </Button>
          </div>
        </form>
      </Modal>
      <Modal
        open={deleteOpen}
        onClose={() => {
          if (!modalBusy) setDeleteOpen(false);
        }}
        title={
          folder
            ? t("privateReading.vault.confirmDeleteAlbumTitle", {
                name: folderDisplayName(folder.path),
              })
            : ""
        }
      >
        <p>
          {folder
            ? t("privateReading.vault.deleteAlbumConfirm", {
                name: folderDisplayName(folder.path),
              })
            : ""}
        </p>
        <div className="avm-form-actions">
          <Button variant="ghost" disabled={modalBusy} onClick={() => setDeleteOpen(false)}>
            {t("privateReading.vault.createCancel")}
          </Button>
          <Button variant="danger" disabled={modalBusy} onClick={() => void confirmDelete()}>
            {modalBusy ? t("privateReading.vault.deleting") : t("privateReading.vault.deleteBtn")}
          </Button>
        </div>
      </Modal>
    </div>
  );
}