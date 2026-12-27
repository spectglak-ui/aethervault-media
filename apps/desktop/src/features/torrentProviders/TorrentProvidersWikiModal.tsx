import { useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Compass,
  ExternalLink,
  HardDrive,
  Layers,
  Magnet,
  PlugZap,
  Search,
  Wrench,
} from "lucide-react";
import { Button, Modal } from "@aethervault/ui-kit";
import { useI18n } from "../../i18n";

type WikiTab = "overview" | "steps" | "examples" | "troubleshooting";

interface TorrentProvidersWikiModalProps {
  open: boolean;
  onClose: () => void;
}

export function TorrentProvidersWikiModal({
  open,
  onClose,
}: TorrentProvidersWikiModalProps) {
  const { locale, t } = useI18n();
  const [tab, setTab] = useState<WikiTab>("overview");
  const isFr = locale === "fr";

  const tabs: { id: WikiTab; label: string; icon: JSX.Element }[] = [
    {
      id: "overview",
      label: isFr ? "Comprendre" : "How it works",
      icon: <Compass size={14} />,
    },
    {
      id: "steps",
      label: isFr ? "Guide pas à pas" : "Step-by-step",
      icon: <Layers size={14} />,
    },
    {
      id: "examples",
      label: isFr ? "Exemples & Nyaa.si" : "Examples & Nyaa.si",
      icon: <PlugZap size={14} />,
    },
    {
      id: "troubleshooting",
      label: isFr ? "Dépannage" : "Troubleshooting",
      icon: <Wrench size={14} />,
    },
  ];

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t("torrentProviders.wikiModalTitle")}
      size="lg"
      portal
    >
      <div className="avm-tp-wiki">
        <div className="avm-tp-wiki__tabs" role="tablist">
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              className={[
                "avm-tp-wiki__tab",
                tab === item.id ? "avm-tp-wiki__tab--active" : "",
              ].join(" ")}
              onClick={() => setTab(item.id)}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </div>

        {tab === "overview" && (
          <div className="avm-tp-wiki__body">
            <div className="avm-tp-wiki__callout avm-tp-wiki__callout--info">
              <BookOpen size={18} style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                <strong>
                  {isFr
                    ? "En résumé : à quoi sert « Torrent fournisseurs » ?"
                    : "In short: what is \"Torrent providers\" for?"}
                </strong>
                <p>
                  {isFr
                    ? "Cette page permet de rechercher des médias depuis plusieurs API Torrent puis de les enregistrer directement en fichiers vidéo/audio sur votre disque dur — sans navigateur externe."
                    : "This page lets you search media across multiple Torrent APIs and save files directly onto your hard drive — without juggling external downloaders."}
                </p>
              </div>
            </div>

            <div className="avm-tp-wiki__cards">
              <div className="avm-tp-wiki__card">
                <div className="avm-tp-wiki__card-head">
                  <Search size={16} color="#38bdf8" />
                  <span>
                    {isFr ? "1. Chercher (Indexeurs)" : "1. Search (Indexers)"}
                  </span>
                </div>
                <p>
                  {isFr
                    ? "Connectez Prowlarr, Jackett (format Torznab) ou une API JSON (ex. APIBay) pour trouver des torrents (films, séries, animés…)."
                    : "Connect Prowlarr, Jackett (Torznab format), or a JSON REST API (such as APIBay) to find torrents across sites."}
                </p>
              </div>

              <div className="avm-tp-wiki__card">
                <div className="avm-tp-wiki__card-head">
                  <Magnet size={16} color="#10b981" />
                  <span>
                    {isFr
                      ? "2. Débrider (Decypharr)"
                      : "2. Resolve & Debrid (Decypharr)"}
                  </span>
                </div>
                <p>
                  {isFr
                    ? "AetherVault n'utilise pas de téléchargement P2P classique tout seul : il envoie le lien magnet ou .torrent à Decypharr (relié à votre débrideur) qui prépare le vrai fichier vidéo."
                    : "AetherVault does not run a standalone P2P BitTorrent client: it sends magnet/.torrent links to Decypharr (connected to your debrid service), which exposes the real media file via WebDAV."}
                </p>
              </div>

              <div className="avm-tp-wiki__card">
                <div className="avm-tp-wiki__card-head">
                  <HardDrive size={16} color="#a78bfa" />
                  <span>
                    {isFr ? "3. Sauvegarder sur disque" : "3. Save to disk"}
                  </span>
                </div>
                <p>
                  {isFr
                    ? "AetherVault récupère le fichier depuis WebDAV (ou un lien HTTP direct) et l'écrit dans le dossier de votre choix, prêt à être scanné dans votre bibliothèque."
                    : "AetherVault streams the file from WebDAV (or a direct HTTP link) straight into your chosen disk folder so your library can scan it."}
                </p>
              </div>
            </div>

            <div className="avm-tp-wiki__callout avm-tp-wiki__callout--warn">
              <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                <strong>
                  {isFr
                    ? "Point important pour les débutants"
                    : "Important note for beginners"}
                </strong>
                <p>
                  {isFr
                    ? "Decypharr est un outil externe qui doit être installé et lancé sur votre PC (souvent avec Docker sur le port 8282) pour pouvoir transformer un lien magnet en fichier téléchargeable."
                    : "Decypharr is an external service that must be installed and running on your machine or NAS (usually on port 8282) to turn magnet links into downloadable files."}
                </p>
              </div>
            </div>
          </div>
        )}

        {tab === "steps" && (
          <div className="avm-tp-wiki__body">
            <ol className="avm-tp-wiki__steps">
              <li>
                <strong>
                  {isFr
                    ? "Installer et démarrer Decypharr"
                    : "Install and start Decypharr"}
                </strong>
                <p>
                  {isFr
                    ? "Récupérez Decypharr depuis GitHub (bouton ci-dessous), configurez votre service de débridage (Real-Debrid, AllDebrid, TorBox…) et vérifiez qu'il tourne (par exemple sur http://127.0.0.1:8282)."
                    : "Get Decypharr from GitHub (link below), configure your debrid provider (Real-Debrid, AllDebrid, TorBox…), and make sure its web server is running (typically at http://127.0.0.1:8282)."}
                </p>
              </li>
              <li>
                <strong>
                  {isFr
                    ? "Tester la connexion dans AetherVault"
                    : "Test the connection in AetherVault"}
                </strong>
                <p>
                  {isFr
                    ? "Sur la carte « Decypharr (Défaut) », cliquez sur Tester. Si Decypharr tourne sur un autre port ou une autre machine (ex. un NAS), cliquez sur Modifier pour changer l'adresse URL et renseigner vos identifiants si nécessaire."
                    : "On the \"Decypharr (Default)\" card, click Test. If Decypharr runs on another port or NAS IP, click Edit to update the Base URL and optional credentials."}
                </p>
              </li>
              <li>
                <strong>
                  {isFr
                    ? "Ajouter au moins un indexeur de recherche"
                    : "Add at least one search indexer"}
                </strong>
                <p>
                  {isFr
                    ? "Cliquez sur + Ajouter une API : choisissez « Torznab (Jackett / Prowlarr) » pour connecter vos indexeurs (Nyaa.si, trackers…), ou « APIBay (JSON) » pour faire une recherche publique immédiate sans installer d'indexeur."
                    : "Click + Add API: pick \"Torznab (Jackett / Prowlarr)\" to connect your favorite indexers (including Nyaa.si), or \"APIBay (JSON)\" for instant public search without extra setup."}
                </p>
              </li>
              <li>
                <strong>
                  {isFr
                    ? "Choisir le dossier de destination sur votre disque"
                    : "Pick your destination folder on disk"}
                </strong>
                <p>
                  {isFr
                    ? "Cliquez sur « Choisir un dossier sur un disque » (astuce : choisissez directement le dossier surveillé par votre bibliothèque Films, Séries ou Animés pour un ajout automatique après téléchargement)."
                    : "Click \"Pick folder on disk\" (tip: select a folder already watched by your Movies, Series, or Anime library for automatic detection)."}
                </p>
              </li>
              <li>
                <strong>
                  {isFr
                    ? "Rechercher ou coller un Magnet et télécharger"
                    : "Search or paste a Magnet and download"}
                </strong>
                <p>
                  {isFr
                    ? "Tapez un titre dans la barre de recherche puis cliquez sur « Télécharger sur disque ». Vous pouvez aussi cliquer sur « Lien direct / Magnet » en haut pour coller directement un lien magnet:? ou une URL HTTP."
                    : "Type a title in the search bar and click \"Download to disk\". You can also use \"Direct link / Magnet\" at the top to paste a magnet:? link or direct HTTP file URL."}
                </p>
              </li>
            </ol>

            <div className="avm-tp-wiki__links">
              <Button
                variant="secondary"
                onClick={() =>
                  void openUrl("https://github.com/sirrobot01/decypharr")
                }
              >
                <ExternalLink size={14} style={{ marginRight: 6 }} />
                Decypharr (GitHub)
              </Button>
              <Button
                variant="secondary"
                onClick={() => void openUrl("https://prowlarr.com/")}
              >
                <ExternalLink size={14} style={{ marginRight: 6 }} />
                Prowlarr
              </Button>
              <Button
                variant="secondary"
                onClick={() =>
                  void openUrl("https://github.com/Jackett/Jackett")
                }
              >
                <ExternalLink size={14} style={{ marginRight: 6 }} />
                Jackett
              </Button>
            </div>
          </div>
        )}

        {tab === "examples" && (
          <div className="avm-tp-wiki__body">
            <div className="avm-tp-wiki__example">
              <div className="avm-tp-wiki__example-head">
                <CheckCircle2 size={15} color="#10b981" />
                <strong>Decypharr (Docker / Local)</strong>
              </div>
              <ul>
                <li>
                  {isFr ? "Type d'API" : "API type"} :{" "}
                  <code>Decypharr</code>
                </li>
                <li>
                  URL : <code>http://127.0.0.1:8282</code>{" "}
                  {isFr ? "(ou IP du serveur)" : "(or server IP)"}
                </li>
                <li>
                  {isFr ? "URL WebDAV (si différente)" : "WebDAV URL (if custom)"} :{" "}
                  <code>http://127.0.0.1:8282/webdav</code>
                </li>
              </ul>
            </div>

            <div className="avm-tp-wiki__example">
              <div className="avm-tp-wiki__example-head">
                <CheckCircle2 size={15} color="#38bdf8" />
                <strong>
                  {isFr
                    ? "Prowlarr ou Jackett (y compris pour Nyaa.si)"
                    : "Prowlarr or Jackett (including Nyaa.si)"}
                </strong>
              </div>
              <p style={{ margin: "4px 0 8px", fontSize: "0.86rem" }}>
                {isFr
                  ? "Le site https://nyaa.si/ n'a pas d'API Torznab ou JSON native. Pour chercher sur Nyaa.si dans AetherVault, ajoutez l'indexeur Nyaa.si dans Prowlarr ou Jackett puis copiez son lien Torznab ici :"
                  : "https://nyaa.si/ does not expose a native Torznab or JSON API. To search Nyaa.si inside AetherVault, add the Nyaa.si indexer in Prowlarr or Jackett and paste its Torznab URL here:"}
              </p>
              <ul>
                <li>
                  {isFr ? "Type d'API" : "API type"} :{" "}
                  <code>Torznab (Jackett / Prowlarr)</code>
                </li>
                <li>
                  Prowlarr : <code>http://127.0.0.1:9696/1/api</code>{" "}
                  {isFr ? "(remplacez 1 par l'ID de l'indexeur)" : "(replace 1 with indexer ID)"}
                </li>
                <li>
                  Jackett :{" "}
                  <code>
                    http://127.0.0.1:9117/api/v2.0/indexers/nyaasi/results/torznab
                  </code>
                </li>
                <li>
                  {isFr ? "Clé API" : "API key"} :{" "}
                  {isFr
                    ? "Clé API affichée dans Paramètres → Général de Prowlarr / Jackett"
                    : "API Key copied from Prowlarr / Jackett settings"}
                </li>
              </ul>
            </div>

            <div className="avm-tp-wiki__example">
              <div className="avm-tp-wiki__example-head">
                <CheckCircle2 size={15} color="#a78bfa" />
                <strong>{isFr ? "API JSON REST personnalisée" : "Custom JSON REST API"}</strong>
              </div>
              <ul>
                <li>
                  {isFr ? "Type d'API" : "API type"} :{" "}
                  <code>API JSON REST (&#123;query&#125;)</code>
                </li>
                <li>
                  URL : <code>https://apibay.org/q.php?q=&#123;query&#125;</code>{" "}
                  {isFr
                    ? "(remplace automatiquement {query} par votre recherche)"
                    : "(automatically replaces {query} with your search terms)"}
                </li>
              </ul>
            </div>
          </div>
        )}

        {tab === "troubleshooting" && (
          <div className="avm-tp-wiki__body">
            <div className="avm-tp-wiki__faq">
              <div>
                <strong>
                  {isFr
                    ? "Erreur « Aucune connexion n'a pu être établie (os error 10061) »"
                    : "Error: \"No connection could be made (os error 10061)\""}
                </strong>
                <p>
                  {isFr
                    ? "Le service ciblé (Decypharr, Prowlarr ou Jackett) n'est pas lancé sur votre PC, ou le port indiqué dans l'URL est différent. Démarrez le programme / conteneur Docker puis recliquez sur Tester."
                    : "The target service (Decypharr, Prowlarr, or Jackett) is not running, or the port in the Base URL does not match. Start the service/Docker container and click Test again."}
                </p>
              </div>

              <div>
                <strong>
                  {isFr
                    ? "Erreur « Aucune API Decypharr active pour résoudre ce lien magnet »"
                    : "Error: \"No active Decypharr API to resolve this magnet\""}
                </strong>
                <p>
                  {isFr
                    ? "Les indexeurs (Torznab, APIBay) renvoient des liens magnet / .torrent, mais seul Decypharr sait les convertir en fichiers téléchargeables sur disque. Assurez-vous qu'une carte Decypharr est cochée et joignable."
                    : "Indexers (Torznab, APIBay) return magnet/.torrent links, and Decypharr is required to resolve them into downloadable files on disk. Make sure a Decypharr card is enabled and reachable."}
                </p>
              </div>

              <div>
                <strong>
                  {isFr
                    ? "Erreur HTTP 401 ou 403 lors du test"
                    : "HTTP 401 or 403 when testing"}
                </strong>
                <p>
                  {isFr
                    ? "Votre clé API, nom d'utilisateur ou mot de passe est manquant ou erroné. Ouvrez Modifier sur la carte de l'API et vérifiez les champs."
                    : "Your API key, username, or password is missing or invalid. Click Edit on the API card and double-check those fields."}
                </p>
              </div>

              <div>
                <strong>
                  {isFr
                    ? "Le téléchargement reste bloqué sur « Résolution Decypharr / WebDAV »"
                    : "Download stays stuck on \"Resolving Decypharr / WebDAV\""}
                </strong>
                <p>
                  {isFr
                    ? "Vérifiez que WebDAV est activé dans Decypharr (ex. /webdav) et que le torrent est bien complété/en cache chez votre débrideur. Si l'URL WebDAV utilise un autre port ou chemin, renseignez « URL WebDAV personnalisée »."
                    : "Check that WebDAV is enabled in Decypharr (e.g. /webdav) and that the torrent is cached/completed in your debrid account. If WebDAV uses a custom path or port, fill in \"Custom WebDAV URL\"."}
                </p>
              </div>
            </div>
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 6 }}>
          <Button variant="primary" onClick={onClose}>
            {t("common.close")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
