import { useState, type FormEvent } from "react";
import { Button, Modal } from "@aethervault/ui-kit";
import { libraryApi } from "./api";
import { useI18n } from "../../i18n";

interface CreateLibraryModalProps {
  open: boolean;
  /** La bibliothèque créée est toujours rattachée à cette catégorie (doc
   * §6.1) — cette modale s'ouvre depuis une `CategoryPage` précise,
   * jamais depuis un contexte ambigu, donc pas de sélecteur de catégorie
   * ici : la catégorie est déjà déterminée par où l'utilisateur se
   * trouve. */
  categoryId: number;
  onClose: () => void;
  onCreated: () => void;
}

export function CreateLibraryModal({ open, categoryId, onClose, onCreated }: CreateLibraryModalProps) {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError(t("library.libraries.createNameRequired"));
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      await libraryApi.create({ name: trimmedName, categoryId });
      setName("");
      onCreated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("library.libraries.createErr"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title={t("library.libraries.createModalTitle")}>
      <form onSubmit={handleSubmit} className="avm-create-library-form">
        <label className="avm-form-field">
          <span>{t("library.libraries.createNameLabel")}</span>
          <input
            type="text"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={t("library.libraries.createNamePlaceholder")}
            autoFocus
          />
        </label>

        {error && <p className="avm-settings-error">{error}</p>}

        <div className="avm-form-actions">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("library.common.cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={submitting}>
            {submitting ? t("library.libraries.creating") : t("library.libraries.createBtn")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
