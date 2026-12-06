import { useState, type FormEvent } from "react";
import { Button, Modal } from "@aethervault/ui-kit";
import type { PrivateLibraryKind } from "@aethervault/shared-types";
import { privacyApi } from "./api";
import { useI18n } from "../../i18n";

interface CreatePrivateLibraryModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}

/**
 * Une bibliothèque privée de l'Étape 6a est un simple conteneur (nom +
 * type Images/Vidéos), sans association de dossier ni scan — voir doc
 * §6.4, encart "Étape 6a (livrée) vs. Étape 6b (à venir)".
 */
export function CreatePrivateLibraryModal({ open, onClose, onCreated }: CreatePrivateLibraryModalProps) {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<PrivateLibraryKind>("images");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError(t("privateReading.vault.createNameRequired"));
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      await privacyApi.createLibrary(kind, trimmed);
      setName("");
      onCreated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("privateReading.vault.setupCreateErr"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title={t("privateReading.vault.createModalTitle")}>
      <form onSubmit={handleSubmit} className="avm-create-library-form">
        <label className="avm-form-field">
          <span>{t("privateReading.vault.createNameLabel")}</span>
          <input
            type="text"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={t("privateReading.vault.createNamePlaceholder")}
            autoFocus
          />
        </label>

        <label className="avm-form-field">
          <span>{t("privateReading.vault.createTypeLabel")}</span>
          <select value={kind} onChange={(event) => setKind(event.target.value as PrivateLibraryKind)}>
            <option value="images">{t("privateReading.vault.createTypeImages")}</option>
            <option value="videos">{t("privateReading.vault.createTypeVideos")}</option>
          </select>
        </label>

        {error && <p className="avm-settings-error">{error}</p>}

        <div className="avm-form-actions">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("privateReading.vault.createCancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={submitting}>
            {submitting ? t("privateReading.vault.setupCreating") : t("privateReading.vault.createBtn")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
