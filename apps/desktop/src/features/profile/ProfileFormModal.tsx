import { useEffect, useState, type FormEvent } from "react";
import { Button, Modal } from "@aethervault/ui-kit";
import type { Profile, ProfilePermissions, ProfileType } from "@aethervault/shared-types";
import { useActiveProfile } from "../../profile/ActiveProfileContext";
import { profileApi } from "./api";
import { ProfileSecurityPanel } from "./ProfileSecurityPanel";
import { RecoveryCodeBox } from "./RecoveryCodeBox";
import { SecretFields } from "./SecretFields";
import {
  EMPTY_SECRET_FORM,
  secretPayload,
  validateSecretForm,
  type SecretFormState,
} from "./secret";
import { useI18n } from "../../i18n";

const TYPE_LABEL_KEYS: Record<
  ProfileType,
  | "socialTv.profiles.typeAdmin"
  | "socialTv.profiles.typeUser"
  | "socialTv.profiles.typeGuest"
  | "socialTv.profiles.typeChild"
  | "socialTv.profiles.typeCustom"
> = {
  admin: "socialTv.profiles.typeAdmin",
  user: "socialTv.profiles.typeUser",
  guest: "socialTv.profiles.typeGuest",
  child: "socialTv.profiles.typeChild",
  custom: "socialTv.profiles.typeCustom",
};

/** Miroir de `security::permissions::defaults_for` côté Rust — uniquement
 * pour pré-remplir le formulaire de création ; la source de vérité reste
 * le backend, qui recalculerait les mêmes valeurs si `permissions` n'était
 * pas transmis. */
const TYPE_DEFAULT_PERMISSIONS: Record<ProfileType, ProfilePermissions> = {
  admin: { can_access_private: true, can_manage_global_settings: true, can_manage_profiles: true },
  user: { can_access_private: false, can_manage_global_settings: false, can_manage_profiles: false },
  guest: { can_access_private: false, can_manage_global_settings: false, can_manage_profiles: false },
  child: { can_access_private: false, can_manage_global_settings: false, can_manage_profiles: false },
  custom: { can_access_private: false, can_manage_global_settings: false, can_manage_profiles: false },
};

interface ProfileFormModalProps {
  open: boolean;
  /** `null` = création ; sinon édition (nom + permissions uniquement — le
   * type n'est qu'un réglage initial, doc §6.5, jamais modifié ensuite). */
  profile: Profile | null;
  onClose: () => void;
  onSaved: () => void;
}

export function ProfileFormModal({ open, profile, onClose, onSaved }: ProfileFormModalProps) {
  const { t } = useI18n();
  const isEditing = profile !== null;
  const { activeProfile } = useActiveProfile();
  // Protection du nouveau compte (création) et code de récupération à montrer.
  const [secretForm, setSecretForm] = useState<SecretFormState>(EMPTY_SECRET_FORM);
  const [createdRecovery, setCreatedRecovery] = useState<{ code: string; name: string } | null>(null);
  const [name, setName] = useState("");
  const [profileType, setProfileType] = useState<ProfileType>("user");
  const [permissions, setPermissions] = useState<ProfilePermissions>(TYPE_DEFAULT_PERMISSIONS.user);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    if (profile) {
      setName(profile.name);
      setProfileType(profile.profile_type);
      setPermissions({
        can_access_private: profile.can_access_private,
        can_manage_global_settings: profile.can_manage_global_settings,
        can_manage_profiles: profile.can_manage_profiles,
      });
    } else {
      setName("");
      setProfileType("user");
      setPermissions(TYPE_DEFAULT_PERMISSIONS.user);
    }
    setError(null);
    setSecretForm(EMPTY_SECRET_FORM);
    setCreatedRecovery(null);
  }, [open, profile]);

  const handleTypeChange = (nextType: ProfileType) => {
    setProfileType(nextType);
    // Uniquement en création : en édition, changer le libellé de type
    // n'écrase jamais des permissions déjà réglées individuellement.
    if (!isEditing) {
      setPermissions(TYPE_DEFAULT_PERMISSIONS[nextType]);
    }
  };

  const togglePermission = (key: keyof ProfilePermissions) => {
    setPermissions((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError(t("socialTv.profiles.formNameRequired"));
      return;
    }

    if (!isEditing) {
      const problem = validateSecretForm(secretForm);
      if (problem) {
        setError(problem);
        return;
      }
    }

    setSubmitting(true);
    setError(null);

    try {
      if (isEditing && profile) {
        if (trimmed !== profile.name) {
          await profileApi.rename(profile.id, trimmed);
        }
        await profileApi.updatePermissions(profile.id, permissions);
      } else {
        const { secret, kind } = secretPayload(secretForm);
        const [, recoveryCode] = await profileApi.createWithSecret(
          trimmed,
          profileType,
          permissions,
          secret,
          kind
        );
        if (recoveryCode) {
          // Le code de récupération n'est montré qu'une fois : on garde la fenêtre
          // ouverte jusqu'à ce que l'utilisateur confirme l'avoir noté.
          onSaved();
          setCreatedRecovery({ code: recoveryCode, name: trimmed });
          return;
        }
      }
      onSaved();
      onClose();
    } catch (err) {
      setError(
        typeof err === "string"
          ? err
          : err instanceof Error
            ? err.message
            : t("socialTv.profiles.formSaveFailed")
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (createdRecovery) {
    return (
      <Modal open={open} onClose={onClose} title={t("socialTv.profiles.formCreatedTitle")}>
        <RecoveryCodeBox
          code={createdRecovery.code}
          profileName={createdRecovery.name}
          onDone={() => {
            setCreatedRecovery(null);
            onClose();
          }}
        />
      </Modal>
    );
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={isEditing ? t("socialTv.profiles.formEditTitle") : t("socialTv.profiles.formCreateTitle")}
    >
      <form onSubmit={handleSubmit} className="avm-profile-form">
        <label className="avm-form-field">
          <span>{t("socialTv.profiles.formNameLabel")}</span>
          <input
            type="text"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={t("socialTv.profiles.formNamePlaceholder")}
            autoFocus
          />
        </label>

        {!isEditing && (
          <label className="avm-form-field">
            <span>{t("socialTv.profiles.formTypeLabel")}</span>
            <select
              value={profileType}
              onChange={(event) => handleTypeChange(event.target.value as ProfileType)}
            >
              {(Object.entries(TYPE_LABEL_KEYS) as Array<[ProfileType, typeof TYPE_LABEL_KEYS[ProfileType]]>).map(
                ([value, key]) => (
                  <option key={value} value={value}>
                    {t(key)}
                  </option>
                )
              )}
            </select>
          </label>
        )}

        {!isEditing && (
          <fieldset className="avm-profile-form__secret">
            <legend>{t("socialTv.profiles.formSecretLegend")}</legend>
            <SecretFields value={secretForm} onChange={setSecretForm} disabled={submitting} />
          </fieldset>
        )}

        {isEditing && profile && (
          <fieldset className="avm-profile-form__secret">
            <legend>{t("socialTv.profiles.formEditSecretLegend")}</legend>
            <ProfileSecurityPanel
              profile={profile}
              isSelf={profile.id === activeProfile?.id}
              onChanged={onSaved}
            />
          </fieldset>
        )}

        <fieldset className="avm-profile-form__permissions">
          <legend>{t("socialTv.profiles.formPermissionsLegend")}</legend>
          <label>
            <input
              type="checkbox"
              checked={permissions.can_access_private}
              onChange={() => togglePermission("can_access_private")}
            />
            {t("socialTv.profiles.permPrivate")}
          </label>
          <label>
            <input
              type="checkbox"
              checked={permissions.can_manage_global_settings}
              onChange={() => togglePermission("can_manage_global_settings")}
            />
            {t("socialTv.profiles.permGlobalSettings")}
          </label>
          <label>
            <input
              type="checkbox"
              checked={permissions.can_manage_profiles}
              onChange={() => togglePermission("can_manage_profiles")}
            />
            {t("socialTv.profiles.permManageProfiles")}
          </label>
        </fieldset>

        {error && <p className="avm-settings-error">{error}</p>}

        <div className="avm-form-actions">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("socialTv.profiles.formCancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={submitting}>
            {submitting
              ? t("socialTv.profiles.formSaving")
              : isEditing
                ? t("socialTv.profiles.formSave")
                : t("socialTv.profiles.formCreate")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
