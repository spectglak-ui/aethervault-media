import { useActiveProfile } from "../../profile/ActiveProfileContext";
import { ProfileSecurityPanel } from "./ProfileSecurityPanel";
import { useI18n } from "../../i18n";

/** Paramètres → Mon compte : mot de passe ou code PIN du profil connecté. */
export function AccountSecuritySection() {
  const { t } = useI18n();
  const { activeProfile } = useActiveProfile();
  if (!activeProfile) return null;
  return (
    <section className="avm-settings-section">
      <h2>{t("settingsFull.accountSecurity.title")}</h2>
      <p className="avm-settings-muted">
        {t("settingsFull.accountSecurity.description")}
      </p>
      <ProfileSecurityPanel profile={activeProfile} isSelf />
    </section>
  );
}
