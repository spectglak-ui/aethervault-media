import { useActiveProfile } from "../../profile/ActiveProfileContext";
import { useI18n } from "../../i18n";

/** Bandeau d'accueil : salutation selon l'heure + date du jour. */
export function HomeWelcome() {
  const { dateLocale, t } = useI18n();
  const { activeProfile } = useActiveProfile();
  const now = new Date();
  const hour = now.getHours();
  const greeting =
    hour >= 5 && hour < 12
      ? t("pages.home.greetingMorning")
      : hour >= 12 && hour < 18
        ? t("pages.home.greetingAfternoon")
        : t("pages.home.greetingEvening");
  const date = now.toLocaleDateString(dateLocale, {
    weekday: "long",
    day: "numeric",
    month: "long",
  });

  return (
    <div className="avm-hx-welcome">
      <span className="avm-hx-kicker">{date}</span>
      <div className="avm-hx-welcome__title">
        {greeting}
        {activeProfile ? (
          <>
            , <span className="avm-hx-welcome__name">{activeProfile.name}</span>
          </>
        ) : null}
      </div>
      <span className="avm-hx-welcome__sub">{t("pages.home.welcomeSub")}</span>
    </div>
  );
}
