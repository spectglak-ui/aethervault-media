import { useCallback, useEffect, useState, type FormEvent, type MouseEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, FolderPlus, Images, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { Button, EmptyState, IconButton, Modal } from "@aethervault/ui-kit";
import type { PrivateImageFolder } from "@aethervault/shared-types";
import { libraryApi } from "../features/library/api";
import { privacyApi } from "../features/privacy/api";
import { privateImageApi } from "../features/privateImage/api";
import { PrivateThumbnailImage } from "../features/privateImage/PrivateThumbnailImage";
import { invalidatePrivateThumbPrefix } from "../features/privateImage/privateThumbCache";
import { PrivateScanProgressBar } from "../components/PrivateScanProgressBar";
import { translate, useI18n } from "../i18n";
import "./privateGallery.css";
import "./private-modern.css";

function describeSummary(summary: {
  added: number;
  updated: number;
  removed: number;
  failed: number;
}): string {
  const base = translate("privateReading.vault.summaryBase", {
    added: summary.added,
    updated: summary.updated,
    removed: summary.removed,
  });
  return summary.failed > 0
    ? translate("privateReading.vault.summaryFailed", { base, failed: summary.failed })
    : base;
}

function folderDisplayName(path: string): string {
  const normalized = path.replace(/[\/]+$/, "");
  const parts = normalized.split(/[\/]/);
  return parts[parts.length - 1] || path;
}

interface AlbumCard {
  folder: PrivateImageFolder;
  count: number;
}

export function PrivateImageLibraryPage() {
  const { t } = useI18n();
  const { id } = useParams<{ id: string }>();
  const privateLibraryId = Number(id);
  const navigate = useNavigate();
  const [libraryName, setLibraryName] = useState<string | null>(null);
  const [albums, setAlbums] = useState<AlbumCard[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastSummary, setLastSummary] = useState<string | null>(null);
  const [scanGeneration, setScanGeneration] = useState(0);
  const [renameModal, setRenameModal] = useState<{ folder: PrivateImageFolder; value: string } | null>(null);
  const [deleteLibModalOpen, setDeleteLibModalOpen] = useState(false);
  const [modalBusy, setModalBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const [libraries, folderList] = await Promise.all([
        privacyApi.listLibraries(),
        privateImageApi.listFolders(privateLibraryId),
      ]);
      const library = libraries.find((c) => c.id === privateLibraryId) ?? null;
      if (!library) {
        setError(t("privateReading.vault.libNotFound"));
        setLibraryName(null);
        return;
      }
      setLibraryName(library.name);
      const withCounts = await Promise.all(
        folderList.map(async (folder): Promise<AlbumCard> => {
          const files = await privateImageApi.listFiles(folder.id);
          return { folder, count: files.length };
        })
      );
      setAlbums(withCounts);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("privateReading.vault.loadErr"));
    }
  }, [privateLibraryId, t]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleAddFolder = async () => {
    const path = await libraryApi.pickFolder();
    if (!path) return;
    setBusy(true);
    setError(null);
    try {
      const summary = await privateImageApi.addFolder(privateLibraryId, path);
      invalidatePrivateThumbPrefix("img:");
      invalidatePrivateThumbPrefix("album:");
      setLastSummary(describeSummary(summary));
      setScanGeneration((g) => g + 1);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("privateReading.vault.addFolderErr"));
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveFolder = async (event: MouseEvent, folderId: number) => {
    event.stopPropagation();
    setBusy(true);
    setError(null);
    try {
      await privateImageApi.removeFolder(folderId);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("privateReading.vault.removeAlbumErr"));
    } finally {
      setBusy(false);
    }
  };

  const handleRenameFolder = (event: MouseEvent, folder: PrivateImageFolder) => {
    event.stopPropagation();
    setRenameModal({ folder, value: folderDisplayName(folder.path) });
  };

  const submitRenameFolder = async (e: FormEvent) => {
    e.preventDefault();
    if (!renameModal) return;
    const trimmed = renameModal.value.trim();
    if (!trimmed || trimmed === folderDisplayName(renameModal.folder.path)) {
      setRenameModal(null);
      return;
    }
    setModalBusy(true);
    setError(null);
    try {
      await privateImageApi.renameFolder(renameModal.folder.id, trimmed);
      setRenameModal(null);
      setScanGeneration((g) => g + 1);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("privateReading.vault.renameErr"));
    } finally {
      setModalBusy(false);
    }
  };

  const handleScan = async () => {
    setBusy(true);
    setError(null);
    try {
      const summary = await privateImageApi.scan(privateLibraryId);
      invalidatePrivateThumbPrefix("img:");
      invalidatePrivateThumbPrefix("album:");
      setLastSummary(describeSummary(summary));
      setScanGeneration((g) => g + 1);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("privateReading.vault.scanErr"));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteLibrary = () => {
    if (!libraryName) return;
    setDeleteLibModalOpen(true);
  };

  const confirmDeleteLibrary = async () => {
    setModalBusy(true);
    try {
      await privacyApi.removeLibrary(privateLibraryId);
      navigate("/private");
    } catch (err) {
      setError(err instanceof Error ? err.message : t("privateReading.vault.deleteErr"));
      setModalBusy(false);
      setDeleteLibModalOpen(false);
    }
  };

  if (libraryName === null && !error) {
    return <p>{t("privateReading.vault.loading")}</p>;
  }

  return (
    <div className="pvg-sub">
      <nav className="pvg-crumb">
        <Link to="/private">
          <ArrowLeft size={15} /> {t("privateReading.vault.gateTitle")}
        </Link>
        <span> / </span>
        <span>{libraryName ?? t("privateReading.vault.navPhotos")}</span>
      </nav>
      <div className="pvg-sub__head">
        <div>
          <h1 className="pvg-header__title">{libraryName ?? t("privateReading.vault.libNotFoundTitle")}</h1>
          <div className="pvg-header__sub">{t("privateReading.vault.imageHeaderSub", { count: albums.length })}</div>
        </div>
        <div className="pvg-sub__actions">
          <button type="button" className="pvg-btn-soft" onClick={handleAddFolder} disabled={busy}>
            <FolderPlus size={15} /> {t("privateReading.vault.addAlbumBtn")}
          </button>
          <button
            type="button"
            className="pvg-btn-soft"
            onClick={handleScan}
            disabled={busy || albums.length === 0}
          >
            <RefreshCw size={15} /> {busy ? t("privateReading.vault.scanningBtn") : t("privateReading.vault.scanBtn")}
          </button>
          <button
            type="button"
            className="pvg-btn-soft"
            onClick={handleDeleteLibrary}
            style={{ color: "#fb7185" }}
          >
            <Trash2 size={15} /> {t("privateReading.vault.deleteBtn")}
          </button>
        </div>
      </div>
      <PrivateScanProgressBar privateLibraryId={privateLibraryId} />
      {error && <p className="avm-settings-error">{error}</p>}
      {lastSummary && !error && <p className="avm-settings-muted">{lastSummary}</p>}
      {albums.length === 0 ? (
        <EmptyState
          icon={<Images size={32} />}
          title={t("privateReading.vault.noAlbumTitle")}
          description={t("privateReading.vault.noAlbumDesc")}
        />
      ) : (
        <div className="pvg-grid" key={scanGeneration}>
          {albums.map(({ folder, count }) => (
            <div className="pvg-card" key={folder.id}>
              <button
                type="button"
                className="pvg-card__open"
                title={folderDisplayName(folder.path)}
                onClick={() =>
                  navigate(`/private/images/${privateLibraryId}/albums/${folder.id}`)
                }
              >
                <div className="pvg-card__media">
                  <PrivateThumbnailImage
                    cacheKey={`album:${folder.id}`}
                    fetchThumbnail={() => privateImageApi.getAlbumCover(folder.id)}
                    alt={folderDisplayName(folder.path)}
                  />
                  <div className="pvg-card__shade" />
                  <span className="pvg-card__count">{count}</span>
                </div>
                <div className="pvg-card__meta">
                  <span className="pvg-card__title">{folderDisplayName(folder.path)}</span>
                  <span className="pvg-card__sub">{t("privateReading.vault.albumPhotoCount", { count })}</span>
                </div>
              </button>
              <div className="pvg-card__footer">
                <span className="pvg-card__sub">{folder.path}</span>
                {/* ← AJOUT : boutons Renommer + Retirer */}
                <IconButton
                  label={t("privateReading.vault.renameAlbumLabel")}
                  onClick={(event) => handleRenameFolder(event, folder)}
                >
                  <Pencil size={14} />
                </IconButton>
                <IconButton
                  label={t("privateReading.vault.removeAlbumLabel")}
                  onClick={(event) => handleRemoveFolder(event, folder.id)}
                >
                  <Trash2 size={14} />
                </IconButton>
              </div>
            </div>
          ))}
        </div>
      )}
      <Modal
        open={renameModal !== null}
        onClose={() => {
          if (!modalBusy) setRenameModal(null);
        }}
        title={
          renameModal
            ? t("privateReading.vault.renameModalTitle", {
                name: folderDisplayName(renameModal.folder.path),
              })
            : ""
        }
      >
        <form onSubmit={(e) => void submitRenameFolder(e)} className="avm-create-library-form">
          <label className="avm-form-field">
            <span>{t("privateReading.vault.newAlbumNamePrompt")}</span>
            <input
              type="text"
              value={renameModal?.value ?? ""}
              onChange={(e) =>
                setRenameModal((prev) => (prev ? { ...prev, value: e.target.value } : null))
              }
              autoFocus
            />
          </label>
          <div className="avm-form-actions">
            <Button type="button" variant="ghost" disabled={modalBusy} onClick={() => setRenameModal(null)}>
              {t("privateReading.vault.createCancel")}
            </Button>
            <Button type="submit" variant="primary" disabled={modalBusy || !renameModal?.value.trim()}>
              {t("privateReading.vault.confirmBtn")}
            </Button>
          </div>
        </form>
      </Modal>
      <Modal
        open={deleteLibModalOpen}
        onClose={() => {
          if (!modalBusy) setDeleteLibModalOpen(false);
        }}
        title={t("privateReading.vault.deleteModalTitle", { name: libraryName ?? "" })}
      >
        <p>
          {t("privateReading.vault.deleteModalBody")}{" "}
          <strong>{t("privateReading.vault.deleteModalDisk")}</strong>
        </p>
        <p>{t("privateReading.vault.deleteModalIrreversible")}</p>
        <div className="avm-form-actions">
          <Button variant="ghost" onClick={() => setDeleteLibModalOpen(false)} disabled={modalBusy}>
            {t("privateReading.vault.createCancel")}
          </Button>
          <Button variant="danger" onClick={() => void confirmDeleteLibrary()} disabled={modalBusy}>
            {modalBusy ? t("privateReading.vault.deleting") : t("privateReading.vault.deleteForever")}
          </Button>
        </div>
      </Modal>
    </div>
  );
}