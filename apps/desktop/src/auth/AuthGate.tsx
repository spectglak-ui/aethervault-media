//! Gate d'authentification (Étape 6c) : intro animée (fond sombre + logo
//! centré + transition douce, skippable, reduced-motion respecté via
//! MotionConfig), puis soit l'assistant de premier démarrage (aucun
//! profil en base), soit la sélection de profil avec mot de passe
//! optionnel + récupération par code. Tant que le gate n'a pas rendu la
//! main, AUCUN provider métier ni route n'est monté : le shell ne peut
//! pas interroger de commandes métier sans profil actif.
//!
//! 0.6.3 : fond animé « champ d'étoiles » (mockup vidéo) derrière toutes
//! les étapes du gate — `<StarfieldBackdrop />` (canvas fixed, zIndex 0)
//! + contenu remonté en zIndex 1 via `.avm-auth__inner`, fond du
//! conteneur forcé en noir pur (le gris d'origine masquait les étoiles).
import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties, FormEvent, ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { ArrowLeft, Check, Copy, Globe, Lock, UserPlus } from "lucide-react";
import logoUrl from "../assets/logo.png";
import { applyNearMax } from "../window/nearMax";
import { metadataApi } from "../features/settings/api";
import { StarfieldBackdrop } from "../components/StarfieldBackdrop";
import { playUiSound } from "../features/sound/uiSounds";
import { RecoveryCodeBox } from "../features/profile/RecoveryCodeBox";
import { SecretFields } from "../features/profile/SecretFields";
import {
  SUPPORTED_LOCALES,
  detectSystemLocale,
  hasChosenLocale,
  useI18n,
  type Locale,
} from "../i18n";
import {
  EMPTY_SECRET_FORM,
  kindOfProfile,
  secretLabel,
  secretPayload,
  validateSecret,
  validateSecretForm,
  type SecretFormState,
  type SecretKind,
} from "../features/profile/secret";
import "./auth.css";

interface LoginProfile {
  id: number;
  name: string;
  profile_type: string;
  password_hash: string | null;
  /** `"password"` | `"pin"` | `null` (compte sans protection). */
  auth_kind?: string | null;
}

interface LoginState {
  profiles: LoginProfile[];
  is_first_run: boolean;
}

const authApi = {
  getLoginState: () => invoke<LoginState>("get_login_state"),
  login: (profileId: number, password?: string, recoveryCode?: string) =>
    invoke<LoginProfile>("login_profile", {
      profileId,
      password: password ?? null,
      recoveryCode: recoveryCode ?? null,
    }),
  // FONCTIONNALITÉ (Accès rapide) : lu avant toute connexion — voir
  // commands::settings::get_quick_access_enabled côté Rust, qui est le
  // seul endroit habilité à modifier ce réglage (paramètres, une fois
  // connecté).
  getQuickAccessEnabled: () => invoke<boolean>("get_quick_access_enabled"),
  quickLogin: (profileId: number) =>
    invoke<LoginProfile>("quick_login_profile", { profileId }),
  setupFirstAdmin: (name: string, password?: string, kind?: SecretKind) =>
    invoke<[LoginProfile, string | null]>("setup_first_admin", {
      name,
      password: password ?? null,
      kind: kind ?? null,
    }),
  /** Crée le compte AVEC son secret (validé avant toute écriture) et renvoie son
   * code de récupération. */
  createProfileWithSecret: (
    name: string,
    profileType: string,
    secret: string | null,
    kind: SecretKind | null
  ) =>
    invoke<[LoginProfile, string | null]>("create_profile_with_secret", {
      name,
      profileType,
      permissions: null,
      secret,
      secretKind: kind,
    }),
  setProfilePassword: (profileId: number, password: string) =>
    invoke<string | null>("admin_reset_password", {
      targetProfileId: profileId,
      newPassword: password,
    }),
  recover: (profileId: number, recoveryCode: string, newPassword?: string, kind?: SecretKind) =>
    invoke<string | null>("recover_with_code", {
      profileId,
      recoveryCode,
      newPassword: newPassword ?? null,
      kind: kind ?? null,
    }),
};

const AVATAR_GRADIENTS: [string, string][] = [
  ["#f6a13c", "#e2574b"],
  ["#7c5cff", "#3aa6ff"],
  ["#22c48a", "#0ea5e9"],
  ["#ff6b9d", "#c86bff"],
  ["#facc15", "#84cc16"],
];

/** Lien vers la création de clé API TMDB (v3) — affiché avec bouton
copier dans le tuto de bienvenue (Étape 8). */
const TMDB_API_URL = "https://www.themoviedb.org/settings/api";

function avatarStyle(name: string): CSSProperties {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const [a, b] = AVATAR_GRADIENTS[h % AVATAR_GRADIENTS.length];
  return { background: `linear-gradient(135deg, ${a}, ${b})` };
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0][0] ?? "?";
  const last = parts.length > 1 ? parts[parts.length - 1][0] ?? "" : "";
  return (first + last).toUpperCase();
}

/** Intro : fond sombre, halo discret, logo centré, nom en dessous.
~2,6 s, skippable d'un clic ou d'une touche. Les animations sont des
composants framer-motion : `MotionConfig reducedMotion="user"` (App)
les désactive automatiquement si l'OS le demande. */
function Intro({ onDone }: { onDone: () => void }) {
  useEffect(() => {
    const timer = window.setTimeout(onDone, 2600);
    window.addEventListener("keydown", onDone);
    window.addEventListener("pointerdown", onDone);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onDone);
      window.removeEventListener("pointerdown", onDone);
    };
  }, [onDone]);
  return (
    <motion.div
      className="avm-intro"
      exit={{ opacity: 0, transition: { duration: 0.5, ease: "easeInOut" } }}
    >
      <div className="avm-intro__halo" />
      <motion.img
        src={logoUrl}
        alt="AetherVault Media"
        className="avm-intro__logo"
        initial={{ opacity: 0, scale: 0.92 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.7, ease: "easeOut" }}
      />
      <motion.p
  className="avm-intro__name avm-brand-app"
  initial={{ opacity: 0, y: 8 }}
  animate={{ opacity: 1, y: 0 }}
  transition={{ delay: 0.35, duration: 0.6, ease: "easeOut" }}
>
  AetherVault <span style={{ color: "var(--color-accent-2, #2ec4b6)" }}>Media</span>
</motion.p>
    </motion.div>
  );
}

function LanguageSetup({ onDone }: { onDone: () => void }) {
  const { locale, setLocale, t } = useI18n();
  const suggested = detectSystemLocale();
  const [selected, setSelected] = useState<Locale>(() =>
    SUPPORTED_LOCALES.some((item) => item.code === locale) ? locale : suggested
  );

  const choose = (code: Locale) => {
    setSelected(code);
    setLocale(code);
  };

  const confirm = () => {
    setLocale(selected);
    onDone();
  };

  return (
    <div className="avm-auth__card">
      <div className="avm-auth__form">
        <div style={{ display: "flex", alignItems: "center", gap: 10, justifyContent: "center" }}>
          <Globe size={22} style={{ color: "var(--color-accent, #7c5cff)" }} />
          <h1 className="avm-auth__title" style={{ margin: 0 }}>
            {t("auth.languagePicker.title")}
          </h1>
        </div>
        <p className="avm-auth__hint" style={{ textAlign: "center", marginTop: 8 }}>
          {t("auth.languagePicker.subtitle")}
        </p>
        <div style={{ display: "grid", gap: 10, marginTop: 14 }}>
          {SUPPORTED_LOCALES.map((item) => {
            const active = selected === item.code;
            return (
              <button
                key={item.code}
                type="button"
                onClick={() => choose(item.code)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "12px 14px",
                  borderRadius: 10,
                  border: active
                    ? "2px solid var(--color-accent, #7c5cff)"
                    : "1px solid var(--color-border, #2c2c33)",
                  background: active
                    ? "rgba(124, 92, 255, 0.14)"
                    : "rgba(255, 255, 255, 0.03)",
                  color: "var(--color-text, #f2f2f5)",
                  cursor: "pointer",
                  font: "inherit",
                  textAlign: "left",
                }}
              >
                <span>
                  <strong style={{ display: "block", fontSize: 15 }}>{item.nativeName}</strong>
                  <span style={{ fontSize: 12, color: "var(--color-text-muted, #9a9aa3)" }}>
                    {item.code === "fr" ? "Interface en français" : "English interface"}
                  </span>
                </span>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  {item.code === suggested && (
                    <span
                      style={{
                        fontSize: 11,
                        padding: "2px 8px",
                        borderRadius: 999,
                        background: "rgba(255,255,255,0.08)",
                        color: "var(--color-text-muted, #9a9aa3)",
                      }}
                    >
                      {t("auth.languagePicker.suggested")}
                    </span>
                  )}
                  {active && <Check size={18} style={{ color: "var(--color-accent, #7c5cff)" }} />}
                </span>
              </button>
            );
          })}
        </div>
        <div className="avm-auth__actions" style={{ marginTop: 16 }}>
          <button className="avm-btn avm-btn--primary" type="button" onClick={confirm}>
            {t("auth.languagePicker.continue")}
          </button>
        </div>
      </div>
    </div>
  );
}

function Login({ profiles, onDone }: { profiles: LoginProfile[]; onDone: () => void }) {
  const { t } = useI18n();
  const [selected, setSelected] = useState<LoginProfile | null>(null);
  const [password, setPassword] = useState("");
  const [recovering, setRecovering] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  // Nouveau code de récupération remis après une récupération d'accès réussie.
  const [recoveredCode, setRecoveredCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [avatars, setAvatars] = useState<Record<number, string>>({});
  // FONCTIONNALITÉ (Accès rapide).
  const [quickAccessEnabled, setQuickAccessEnabled] = useState(false);

  useEffect(() => {
    authApi
      .getQuickAccessEnabled()
      .then(setQuickAccessEnabled)
      .catch(() => setQuickAccessEnabled(false));
  }, []);

  const handleProfileClick = (p: LoginProfile) => {
    if (quickAccessEnabled) {
      setBusy(true);
      setError(null);
      authApi
        .quickLogin(p.id)
        .then(onDone)
        .catch((err) => setError(String(err)))
        .finally(() => setBusy(false));
      return;
    }
    setSelected(p);
    setPassword("");
    setError(null);
    setRecovering(false);
  };

  useEffect(() => {
    let cancelled = false;
    Promise.all(
      profiles.map((p) =>
        invoke<string | null>("get_profile_avatar", { profileId: p.id })
          .then((path) => ({ id: p.id, url: path ? convertFileSrc(path) : null }))
          .catch(() => ({ id: p.id, url: null }))
      )
    ).then((entries) => {
      if (cancelled) return;
      const map: Record<number, string> = {};
      for (const entry of entries) if (entry.url) map[entry.id] = entry.url;
      setAvatars(map);
    });
    return () => {
      cancelled = true;
    };
  }, [profiles]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!selected || busy) return;
    setBusy(true);
    setError(null);
    try {
      const kind = kindOfProfile(selected);
      if (recovering) {
        // Le nouveau secret garde le type de l'ancien (PIN reste PIN).
        if (newPassword && kind) {
          const problem = validateSecret(kind, newPassword);
          if (problem) {
            setError(problem);
            setBusy(false);
            return;
          }
        }
        const newCode = await authApi.recover(
          selected.id,
          recoveryCode.trim(),
          newPassword || undefined,
          newPassword && kind ? kind : undefined
        );
        if (newCode) {
          setRecoveredCode(newCode);
          return;
        }
      } else {
        await authApi.login(selected.id, kind ? password : undefined);
      }
      onDone();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  if (recoveredCode) {
    return (
      <div className="avm-auth__card">
        <RecoveryCodeBox
          variant="auth"
          code={recoveredCode}
          profileName={selected?.name}
          onDone={onDone}
        />
      </div>
    );
  }

  const selectedKind: SecretKind | null = selected ? kindOfProfile(selected) : null;
  const pinMode = selectedKind === "pin";
  const secretName =
    selectedKind === "pin" ? t("auth.login.secretWordPin") : t("auth.login.secretWordPassword");

  return (
    <div className="avm-auth__card">
      {!selected ? (
        <>
          <h1 className="avm-auth__title">{t("auth.login.whoAreYou")}</h1>
          {error && <p className="avm-auth__error">{error}</p>}
          <div className="avm-auth__profiles">
            {profiles.map((p) => (
              <button
                key={p.id}
                className="avm-auth__profile"
                disabled={busy}
                onClick={() => handleProfileClick(p)}
              >
                <span className="avm-auth__avatar" style={avatarStyle(p.name)}>
                  {avatars[p.id] ? (
                    <img
                      src={avatars[p.id]}
                      alt=""
                      style={{ width: "100%", height: "100%", borderRadius: "50%", objectFit: "cover" }}
                    />
                  ) : (
                    initials(p.name)
                  )}
                  {p.password_hash && <Lock size={14} className="avm-auth__lock" />}
                </span>
                <span className="avm-auth__profile-name">{p.name}</span>
              </button>
            ))}
          </div>
        </>
      ) : (
        <form onSubmit={submit} className="avm-auth__form">
          <button
            type="button"
            className="avm-auth__back"
            onClick={() => {
              setSelected(null);
              setError(null);
            }}
          >
            <ArrowLeft size={14} /> {t("auth.login.profilesBack")}
          </button>
          <span className="avm-auth__avatar avm-auth__avatar--big" style={avatarStyle(selected.name)}>
            {avatars[selected.id] ? (
              <img
                src={avatars[selected.id]}
                alt=""
                style={{ width: "100%", height: "100%", borderRadius: "50%", objectFit: "cover" }}
              />
            ) : (
              initials(selected.name)
            )}
          </span>
          <h2 className="avm-auth__subtitle">{selected.name}</h2>
          {recovering ? (
            <>
              <label className="avm-auth__label">
                {t("auth.login.recoveryCode")}
                <input
                  className="avm-auth__input"
                  value={recoveryCode}
                  onChange={(e) => setRecoveryCode(e.target.value)}
                  placeholder="XXXX-XXXX-XXXX-XXXX"
                  autoFocus
                />
              </label>
              <label className="avm-auth__label">
                {t("auth.login.newSecretOptional", { secret: secretName })}
                <input
                  className="avm-auth__input"
                  type="password"
                  inputMode={pinMode ? "numeric" : undefined}
                  maxLength={pinMode ? 8 : undefined}
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) =>
                    setNewPassword(pinMode ? e.target.value.replace(/\D/g, "").slice(0, 8) : e.target.value)
                  }
                />
              </label>
              <p className="avm-auth__hint">
                {t("auth.login.secretClearedHint")}
              </p>
            </>
          ) : (
            selectedKind && (
              <label className="avm-auth__label">
                {pinMode ? t("auth.login.pinCode") : t("auth.login.password")}
                <input
                  className="avm-auth__input"
                  type="password"
                  inputMode={pinMode ? "numeric" : undefined}
                  maxLength={pinMode ? 8 : undefined}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) =>
                    setPassword(pinMode ? e.target.value.replace(/\D/g, "").slice(0, 8) : e.target.value)
                  }
                  autoFocus
                />
              </label>
            )
          )}
          {error && <p className="avm-auth__error">{error}</p>}
          <div className="avm-auth__actions">
            <button className="avm-btn avm-btn--primary" type="submit" disabled={busy}>
              {recovering ? t("auth.login.recoverAccess") : t("auth.login.enter")}
            </button>
            {selectedKind && !recovering && (
              <button
                className="avm-btn avm-btn--ghost"
                type="button"
                onClick={() => setRecovering(true)}
              >
                {pinMode ? t("auth.login.forgotPin") : t("auth.login.forgotPassword")}
              </button>
            )}
            {recovering && (
              <button
                className="avm-btn avm-btn--ghost"
                type="button"
                onClick={() => setRecovering(false)}
              >
                {t("auth.login.back")}
              </button>
            )}
          </div>
        </form>
      )}
    </div>
  );
}

function Onboarding({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const [step, setStep] = useState<"admin" | "code" | "extra">("admin");
  const [name, setName] = useState("");
  const [secretForm, setSecretForm] = useState<SecretFormState>(EMPTY_SECRET_FORM);
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [ack, setAck] = useState(false);
  const [extras, setExtras] = useState<LoginProfile[]>([]);
  const [extraName, setExtraName] = useState("");
  const [extraType, setExtraType] = useState("Utilisateur");
  const [extraSecret, setExtraSecret] = useState<SecretFormState>(EMPTY_SECRET_FORM);
  // Codes de récupération des comptes ajoutés (à noter : montrés une seule fois).
  const [extraCodes, setExtraCodes] = useState<{ name: string; code: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submitAdmin = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !name.trim()) return;
    const problem = validateSecretForm(secretForm);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { secret, kind } = secretPayload(secretForm);
      const [, code] = await authApi.setupFirstAdmin(
        name.trim(),
        secret ?? undefined,
        kind ?? undefined
      );
      if (code) {
        setRecoveryCode(code);
        setStep("code");
      } else {
        setStep("extra");
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const addExtra = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !extraName.trim()) return;
    const problem = validateSecretForm(extraSecret);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // Secret validé AVANT la création : un secret refusé ne laisse pas un compte
      // à moitié créé.
      const { secret, kind } = secretPayload(extraSecret);
      const [created, code] = await authApi.createProfileWithSecret(
        extraName.trim(),
        extraType,
        secret,
        kind
      );
      setExtras((list) => [...list, created]);
      if (code) setExtraCodes((list) => [...list, { name: created.name, code }]);
      setExtraName("");
      setExtraSecret(EMPTY_SECRET_FORM);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const copyCode = async () => {
    if (!recoveryCode) return;
    try {
      await navigator.clipboard.writeText(recoveryCode);
      playUiSound("copy");
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // best-effort
    }
  };

  return (
    <div className="avm-auth__card">
      {step === "admin" && (
        <form onSubmit={submitAdmin} className="avm-auth__form">
          <h1 className="avm-auth__title">{t("auth.onboarding.welcomeTitle")}</h1>
          <label className="avm-auth__label">
            {t("auth.onboarding.accountName")}
            <input
              className="avm-auth__input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("auth.onboarding.accountPlaceholder")}
              autoFocus
            />
          </label>
          <p className="avm-auth__hint">
            {t("auth.onboarding.accountHint")}
          </p>
          <SecretFields variant="auth" value={secretForm} onChange={setSecretForm} disabled={busy} />
          {error && <p className="avm-auth__error">{error}</p>}
          <div className="avm-auth__actions">
            <button className="avm-btn avm-btn--primary" type="submit" disabled={busy}>
              {t("auth.onboarding.continue")}
            </button>
          </div>
        </form>
      )}
      {step === "code" && (
        <div className="avm-auth__form">
          <h1 className="avm-auth__title">{t("auth.onboarding.recoveryTitle")}</h1>
          <p className="avm-auth__hint">
            {t("auth.onboarding.recoveryHint")}
          </p>
          <div className="avm-auth__code">
            <code>{recoveryCode}</code>
            <button className="avm-btn avm-btn--ghost" type="button" onClick={() => void copyCode()}>
              {copied ? <Check size={14} /> : <Copy size={14} />}
            </button>
          </div>
          <label className="avm-auth__check">
            <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
            {t("auth.onboarding.recoveryAck")}
          </label>
          <div className="avm-auth__actions">
            <button
              className="avm-btn avm-btn--primary"
              type="button"
              disabled={!ack}
              onClick={() => setStep("extra")}
            >
              {t("auth.onboarding.continue")}
            </button>
          </div>
        </div>
      )}
      {step === "extra" && (
        <div className="avm-auth__form">
          <h1 className="avm-auth__title">{t("auth.onboarding.addExtraTitle")}</h1>
          {extras.length > 0 && (
            <ul className="avm-auth__extra-list">
              {extras.map((p) => (
                <li key={p.id}>
                  {p.name} ({p.profile_type})
                  {p.auth_kind === "pin"
                    ? t("auth.onboarding.extraPinSuffix")
                    : p.auth_kind === "password"
                      ? t("auth.onboarding.extraPasswordSuffix")
                      : ""}
                </li>
              ))}
            </ul>
          )}
          {extraCodes.length > 0 && (
            <div className="avm-auth__extra-codes">
              <p className="avm-auth__hint">
                {t("auth.onboarding.extraCodesHint")}
              </p>
              {extraCodes.map((entry) => (
                <p key={entry.name + entry.code} className="avm-auth__hint">
                  <strong>{entry.name}</strong> : <code>{entry.code}</code>
                </p>
              ))}
            </div>
          )}
          <form onSubmit={addExtra} className="avm-auth__extra-form">
            <input
              className="avm-auth__input"
              value={extraName}
              onChange={(e) => setExtraName(e.target.value)}
              placeholder={t("auth.onboarding.extraPlaceholder")}
            />
            <select
              className="avm-auth__input"
              value={extraType}
              onChange={(e) => setExtraType(e.target.value)}
            >
              <option value="Utilisateur">{t("auth.onboarding.roleUser")}</option>
              <option value="Invité">{t("auth.onboarding.roleGuest")}</option>
              <option value="Enfant">{t("auth.onboarding.roleChild")}</option>
              <option value="Administrateur">{t("auth.onboarding.roleAdmin")}</option>
            </select>
            <SecretFields
              variant="auth"
              value={extraSecret}
              onChange={setExtraSecret}
              disabled={busy}
            />
            <button className="avm-btn avm-btn--ghost" type="submit" disabled={busy}>
              <UserPlus size={14} /> {t("auth.onboarding.add")}
            </button>
          </form>
          {error && <p className="avm-auth__error">{error}</p>}
          <div className="avm-auth__actions">
            <button className="avm-btn avm-btn--primary" type="button" onClick={onDone}>
              {t("auth.onboarding.enterApp")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Tuto de bienvenue TMDB (Étape 8) : affiché à chaque connexion si
aucune clé API n'est configurée. Si l'utilisateur clique "Passer",
la modale réapparaîtra à la prochaine connexion (pas de flag localStorage).
Si l'utilisateur enregistre une clé, la modale ne s'affichera plus. */
function TmdbWelcomeModal() {
  const { t } = useI18n();
  const [visible, setVisible] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [saving, setSaving] = useState(false);
  const modalRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // 0.4.1 : détection via la VRAIE API (metadataApi.getSettings → api_key).
  // La modale ne s'affiche QUE si aucune clé n'est configurée.
  useEffect(() => {
    metadataApi
      .getSettings()
      .then((settings) => {
        if (!settings.api_key || !settings.api_key.trim()) setVisible(true);
      })
      .catch(() => {
        // En cas d'erreur, ne pas bloquer l'utilisateur avec la modale.
      });
  }, []);

  // « Passer » : ferme sans mémoriser → reviendra à la prochaine connexion.
  const close = () => setVisible(false);

  // « Activer » : enregistre la clé (en conservant langue + auto_enrich).
  const save = async () => {
    if (!apiKey.trim()) {
      close();
      return;
    }
    setSaving(true);
    try {
      const settings = await metadataApi.getSettings();
      await metadataApi.saveSettings({ ...settings, api_key: apiKey.trim() });
      close();
    } catch (err) {
      console.error("[tmdb] sauvegarde clé échouée :", err);
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    if (!visible) return;
    const focusTimer = window.setTimeout(() => inputRef.current?.focus(), 100);
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    const handleTab = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || !modalRef.current) return;
      const focusable = modalRef.current.querySelectorAll(
        'button, input, [tabindex]:not([tabindex="-1"])'
      );
      if (focusable.length === 0) return;
      const first = focusable[0] as HTMLElement;
      const last = focusable[focusable.length - 1] as HTMLElement;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("keydown", handleTab);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("keydown", handleTab);
    };
  }, [visible]);

  if (!visible) return null;
  return (
    <div
      ref={modalRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="tmdb-welcome-title"
      aria-describedby="tmdb-welcome-desc"
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0, 0, 0, 0.75)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 2000,
      }}
    >
      <div
        className="avm-tmdb-welcome-card"
        style={{
          background: "var(--color-surface, #1b1b21)",
          borderRadius: 12,
          padding: 32,
          maxWidth: 500,
          width: "90%",
        }}
      >
        <h1 id="tmdb-welcome-title" style={{ margin: "0 0 12px", fontSize: 20 }}>
          {t("auth.tmdb.title")}
        </h1>
        <p
          id="tmdb-welcome-desc"
          style={{ marginTop: 0, fontSize: 14, color: "var(--color-text-muted, #9a9aa3)" }}
        >
          {t("auth.tmdb.description")}
        </p>
        <input
          ref={inputRef}
          className="avm-auth__input"
          type="text"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          placeholder={t("auth.tmdb.placeholder")}
          onKeyDown={(e) => {
            if (e.key === "Enter") save();
          }}
          style={{
            width: "100%",
            padding: "10px 12px",
            marginTop: 16,
            border: "1px solid var(--color-border, #2c2c33)",
            borderRadius: 6,
            background: "var(--color-bg, #0f0f14)",
            color: "var(--color-text, #f2f2f5)",
            fontSize: 14,
          }}
        />
        <p style={{ fontSize: 12, color: "var(--color-text-muted, #9a9aa3)", marginTop: 8 }}>
          {t("auth.tmdb.freeKeyPrefix")}{" "}
          <a
            href={TMDB_API_URL}
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: "var(--color-accent, #7c5cff)" }}
          >
            themoviedb.org
          </a>
        </p>
        <div style={{ display: "flex", gap: 8, marginTop: 24, justifyContent: "flex-end" }}>
          <button
            onClick={close}
            style={{
              padding: "10px 20px",
              border: "1px solid var(--color-border, #2c2c33)",
              borderRadius: 6,
              background: "transparent",
              color: "var(--color-text, #f2f2f5)",
              cursor: "pointer",
              fontSize: 14,
            }}
          >
            {t("auth.tmdb.skip")}
          </button>
          <button
            onClick={save}
            disabled={saving}
            style={{
              padding: "10px 20px",
              border: "none",
              borderRadius: 6,
              background: "var(--color-accent, #7c5cff)",
              color: "#fff",
              cursor: "pointer",
              fontSize: 14,
              fontWeight: 600,
              opacity: saving ? 0.6 : 1,
            }}
          >
            {saving ? t("auth.tmdb.saving") : t("auth.tmdb.activate")}
          </button>
        </div>
      </div>
    </div>
  );
}

export function AuthGate({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  // 0.8.x — Diffuser : sur la télé, la session est déjà liée au profil actif du PC
  // (appairage par code) ; l'écran de connexion n'a pas lieu d'être.
  const isDiffuserClient = document.documentElement.getAttribute("data-diffuser") === "1";
  const [stage, setStage] = useState<"intro" | "gate">("intro");
  const [languageChosen, setLanguageChosen] = useState<boolean>(() =>
    isDiffuserClient || hasChosenLocale()
  );
  const [ready, setReady] = useState(false);
  const [loginState, setLoginState] = useState<LoginState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // 0.3.0 : fenêtre « quasi-max » dès le démarrage (l'écran de connexion
  // s'affiche avant l'AppShell — l'effet doit donc vivre ici).
  useEffect(() => {
    void applyNearMax();
  }, []);

  useEffect(() => {
    if (isDiffuserClient) return; // la télé n'a pas d'écran de connexion
    let cancelled = false;
    authApi
      .getLoginState()
      .then((state) => {
        if (!cancelled) setLoginState(state);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [isDiffuserClient]);

  const finishIntro = useCallback(() => setStage("gate"), []);
  const authenticated = useCallback(() => {
    playUiSound("welcome");
    setReady(true);
  }, []);

  useEffect(() => {
    if (!isDiffuserClient || stage !== "gate") return;
    let cancelled = false;
    invoke<unknown>("get_active_profile")
      .then(() => {
        if (!cancelled) authenticated();
      })
      .catch((err) => {
        if (!cancelled) setLoadError(String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [isDiffuserClient, stage, authenticated]);

  if (ready)
    return (
      <>
        {!isDiffuserClient && <TmdbWelcomeModal />}
        {children}
      </>
    );

  return (
    <AnimatePresence mode="wait">
      {stage === "intro" ? (
        <Intro key="intro" onDone={finishIntro} />
      ) : (
        <motion.div
          key="gate"
          className="avm-auth"
          /* 0.6.3 : noir pur — le fond gris d'origine masquait le canvas
             du champ d'étoiles placé juste derrière. */
          style={{ background: "#000" }}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.35 } }}
        >
          {/* 0.6.3 : fond animé (canvas fixed, zIndex 0, pointer-events
              none) derrière TOUTES les étapes du gate. */}
          <StarfieldBackdrop />
          {/* Wrapper de contenu : AU-DESSUS du canvas (zIndex 1). Sans
              lui, le canvas positionné se peindrait par-dessus les
              cartes et boutons statiques. */}
          <div
            style={{
              position: "relative",
              zIndex: 1,
              width: "100%",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {!languageChosen ? (
              <LanguageSetup onDone={() => setLanguageChosen(true)} />
            ) : loadError ? (
              <div className="avm-auth__card">
                <p className="avm-auth__error">{loadError}</p>
                <button className="avm-btn avm-btn--primary" onClick={() => window.location.reload()}>
                  {t("common.refresh")}
                </button>
              </div>
            ) : loginState === null || isDiffuserClient ? (
              <div className="avm-auth__card">
                <p className="avm-auth__hint">{t("common.loading")}</p>
              </div>
            ) : loginState.is_first_run ? (
              <Onboarding onDone={authenticated} />
            ) : (
              <Login profiles={loginState.profiles} onDone={authenticated} />
            )}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}