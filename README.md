<div align="center">

![AetherVault Media](https://github.com/user-attachments/assets/7e06c1df-64e5-432f-8955-c7d7f95c328f)

# AetherVault Media

**Le centre multimédia personnel local-first : cinéma, séries, anime, musique, TV en direct, lecture numérique, diffusion sur TV et coffre chiffré — réunis dans une seule application.**

[![Site officiel](https://img.shields.io/badge/Site%20officiel-aethervault-7c5cff?style=for-the-badge)](https://spectglak-ui.github.io/aethervault-website/#/)
[![Dernière version](https://img.shields.io/github/v/release/spectglak-ui/aethervault-media?style=for-the-badge&label=release&color=5b6cff)](https://github.com/spectglak-ui/aethervault-media/releases/latest)
[![Licence AGPL-3.0](https://img.shields.io/badge/Licence-AGPL--3.0-f5b841?style=for-the-badge)](LICENSE.txt)
![Plateformes](https://img.shields.io/badge/Windows%20%7C%20macOS%20%7C%20Linux-1f2937?style=for-the-badge)

[![Rust](https://img.shields.io/badge/Backend-Rust%20%2B%20Tauri%202-CE422B?logo=rust&logoColor=white)](https://tauri.app/)
[![React](https://img.shields.io/badge/Frontend-React%2018%20%2B%20TypeScript-3178C6?logo=react&logoColor=white)](https://react.dev/)
[![SQLite](https://img.shields.io/badge/Base%20locale-SQLite%20WAL-003B57?logo=sqlite&logoColor=white)](https://www.sqlite.org/)

[Présentation](#-présentation) · [Téléchargement](#-téléchargement--écosystème) · [Fonctionnalités complètes](#-fonctionnalités-complètes) · [Architecture](#️-architecture--stack-technique) · [Développement](#-développement) · [Licence](#-licence)

</div>

---

## ✨ Présentation

**AetherVault Media** est une application de bureau conçue selon une philosophie **100 % local-first** : vos films, séries, animés, documentaires, musiques, chaînes TV, livres/mangas et archives privées restent sur votre machine, sans compte obligatoire ni dépendance au cloud.

Propulsée par **Rust + Tauri 2** en backend et **React + TypeScript** en frontend, l'application combine la fluidité d'un lecteur natif accéléré au GPU, la richesse d'un serveur multimédia domestique avec transcodage à la volée, et un niveau avancé de personnalisation et de confidentialité.

### Pourquoi AetherVault Media ?

- 🔒 **Souveraineté des données** : base SQLite locale (mode WAL), aucun traçage, aucune inscription imposée.
- 🎬 **Médiathèque unifiée** : Films, Séries, Animés, Documentaires, Musique & Vidéos en ligne, IPTV, Lecture numérique et Coffre privé chiffré.
- 🚀 **Moteur de lecture hybride** : lecture GPU HTML5/HLS avec bascule transparente vers **libmpv** (`hwdec`) et égaliseur audio 10 bandes intégré.
- 📺 **Serveur « Diffuser » intégré** : affichez et pilotez votre médiathèque depuis le navigateur d'une Smart TV, d'un smartphone ou de l'application Android compagnon, avec remux/transcodage **ffmpeg** automatique.
- 👥 **Multi-profils & Coffre chiffré** : sessions séparées par mot de passe ou code PIN, et coffre fort Argon2id + AES-256-GCM pour les photos et vidéos sensibles.
- 🎨 **Identité visuelle soignée** : écran d'accueil 3D interactif (Three.js), thèmes transparents configurables, fonds animés intégrés, sons d'interface synthétisés et support bilingue **Français / Anglais**.

<div align="center">

<img width="1914" height="1032" alt="Capture d'écran d'AetherVault Media : page d'accueil avec la bibliothèque" src="https://github.com/user-attachments/assets/5f57929d-74e4-4baf-8b9d-9108865f2f29" />

</div>

---

## 📦 Téléchargement & Écosystème

### Installateurs Desktop

Les paquets prêts à l'emploi sont publiés à chaque version sur la page [**Releases**](https://github.com/spectglak-ui/aethervault-media/releases/latest) et depuis le [**site officiel**](https://spectglak-ui.github.io/aethervault-website/#/).

| Plateforme | Format | Détails |
|---|---|---|
| **Windows** | `.exe` (NSIS) | Installateur complet + mise à jour intégrée |
| **macOS** | `.dmg` | Binaire universel (Apple Silicon & Intel) |
| **Linux** | `.deb` / `.AppImage` | Paquet Debian/Ubuntu & binaire portable |

### Écosystème & Prérequis runtime

- **Application compagnon Android** : [**AetherVault Diffusion Android**](https://github.com/spectglak-ui/aethervault-diffusion-android) permet d'utiliser la fonction **Diffuser** directement depuis un appareil Android ou Android TV.
- **libmpv** : requis pour le décodage matériel complet des formats complexes (H.265 10-bit, sous-titres PGS/ASS, audio multicanal).
- **ffmpeg / ffprobe** *(optionnel, installable en un clic sous Windows dans Paramètres → Diffuser)* : active le remux HLS, la conversion HDR → SDR et le transcodage à la volée vers les navigateurs et téléviseurs.

<div align="center">

<img width="6912" height="1659" alt="AetherVault Vault Banner" src="https://github.com/user-attachments/assets/8553bb9b-df3f-4db4-b7be-3d08f04d8f39" />

</div>

---

## 🚀 Fonctionnalités complètes

<details open>
<summary><strong>1. Bibliothèque locale, métadonnées & découverte intelligente</strong></summary>

- **Organisation multi-catégories** : **Films**, **Séries**, **Animés** et **Documentaires**, avec reconnaissance automatique des saisons, épisodes, vignettes en grille ou liste et fiches détaillées.
- **Importation & surveillance temps réel** : ajout de dossiers locaux ou de partages réseau **NAS SMB/CIFS** (stockage sécurisé des identifiants via le Gestionnaire d'identification Windows), scan automatique au démarrage/changement de fichiers (`notify`).
- **Booster de fin de scan** : présentation interactive des nouveaux films, séries, animés ou documentaires ajoutés sous forme de boosters / tickets à collectionner dès la fin d'une analyse.
- **Enrichissement TMDB & personnalisation** :
  - Récupération des synopsis, distributions, réalisateurs, notes et sagas.
  - **Sélecteur d'affiche TMDB** : remplacez librement l'affiche d'un titre parmi les visuels disponibles.
  - **Sélecteur de bande-annonce YouTube** : choisissez la bande-annonce associée à chaque œuvre (et activez leur lecture en arrière-plan dans le Héro d'accueil).
- **Roulette multi-catégories** : page **Roulette** dédiée regroupant **Films**, **Séries**, **Animés** et **Documentaires** avec sélection manuelle des titres à inclure, recherche avancée, tri et tirage aléatoire (aussi disponible dans **Collections** et **Watchlist**).
- **Recherche avancée à facettes** : filtrage multicritère en direct avec compteurs (type, genre, année ou décennie, acteur, réalisateur, saga, résolution, codec vidéo, langue audio) + recherche instantanée dans la barre globale.
- **Collections & Collections intelligentes** : création de collections manuelles + collections dynamiques générées automatiquement par **saga, genre, réalisateur, acteur, studio, décennie, qualité d'image et mieux notés**.

</details>

<details open>
<summary><strong>2. Suivi de visionnage, Watchlist synchronisée, profils & Time Capsule</strong></summary>

- **Multi-profils isolés** : chaque utilisateur dispose de sa propre progression, ses favoris, sa Watchlist, ses notes et ses statistiques, avec protection optionnelle par **mot de passe** ou **code PIN**.
- **Statuts intelligents (`À voir` / `En cours` / `Vu`)** :
  - Reprise exacte à la seconde près (bouton adaptatif *Lecture / Reprendre / Épisode suivant*).
  - **Détection intelligente de fin** (`intro_detector`) : bascule automatiquement en « Vu » à l'approche du générique de fin ou en fin de lecture, sans jamais rétrograder un média déjà vu.
  - Bascule manuelle *Marquer comme vu / non vu* sur un film, un épisode ou une saison/série complète.
- **Watchlist synchronisée & Notation** : onglets **À voir / En cours / Vu** automatiquement synchronisés avec l'état réel de lecture des médias, filtrables par catégorie et triables, avec notes de **0,5 à 5 étoiles** et tirage à la **Roulette** par profil.
- **Time Capsule (Statistiques)** : heures regardées, top annuel, genres préférés, comparatifs historiques et sessions de lecture.
- **Amis locaux** : ajout de profils en amis et suivi de l'activité de visionnage récente.

</details>

<details open>
<summary><strong>3. Lecteur Vidéo & Audio haute performance</strong></summary>

- **Architecture hybride GPU + `libmpv`** :
  - Lecture native HTML5/HLS accélérée matériellement lorsque le flux est compatible pour minimiser la charge CPU/RAM.
  - Bascule automatique et transparente vers **libmpv** (`hwdec`) si le conteneur, le codec ou un sous-titre image (PGS/VobSub) l'exige.
- **Contrôles de lecture complets** :
  - Fenêtre de lecteur indépendante ou intégrée, **mode Picture-in-Picture (PiP)**, bouton manuel pour réduire/abaisser la barre de contrôle.
  - Sélection des pistes audio et sous-titres (dont extraction WebVTT à la volée), modes d'affichage (*Contenir*, *Couvrir*, *Étirer*, *Original*), vitesse de lecture, capture d'écran, filtres image post-traitement (*shaders*).
  - **Préchargement du média suivant** (configurable par type de contenu) et enchaînement automatique d'épisodes.
- **Suite Audio & Égaliseur 10 bandes intégré** :
  - **Égaliseur 10 bandes** (`62 Hz` à `13 kHz`) + réglages **Clarté**, **Ambiance**, **Son surround**, **Boost dynamique** et **Amplification des basses**.
  - Création, sauvegarde et suppression de profils audio personnalisés dans les Paramètres, avec **raccourci direct dans les lecteurs** vidéo et musique pour changer de profil en un clic.
  - **Spatialisation à 4 niveaux** et **Ambiance cinéma** avec comparaison instantanée **A/B** en cours d'écoute.

</details>

<details open>
<summary><strong>4. AetherFy (Vidéo & Musique) et TV en direct</strong></summary>

- **AetherFy Vidéo** :
  - Espace streaming inspiré de YouTube intégré à l'esthétique transparente d'AetherVault : *Accueil*, *Tendances*, *Abonnements*, *À regarder plus tard*, *Historique*, *Vidéos aimées* et *Playlists* locales.
  - Pages de chaînes organisées en onglets (**Vidéos**, **Shorts**, **Playlists**), sélection de qualité jusqu'à **1080p**, file de lecture fenêtrée performante pour plusieurs milliers d'éléments, barre de préchargement avec indicateur d'avance du tampon et mode PiP.
  - Résolution accélérée des flux avec cache qualité/flux et chargement asynchrone non bloquant.
- **AetherFy Musique** :
  - Lecteur audio dédié avec recherche multi-onglets (*Titres*, *Artistes*, *Albums*, *Playlists*), fiches **Artiste** et **Album**, gestion des abonnements et suppression en un clic des playlists/abonnements.
  - Lecture continue en arrière-plan avec barre mini-lecteur persistante et raccourci égaliseur.
- **TV en direct (IPTV)** :
  - Importation asynchrone de listes **M3U** (URL distante ou fichier local), grille de chaînes dédiée et lecteur TV proxyfié avec gestion propre des flux HLS.

</details>

<details open>
<summary><strong>5. Lecture numérique (Livres, Mangas & BD)</strong></summary>

- **Formats pris en charge** : archives **CBZ / ZIP**, livres **EPUB**, documents **PDF** (`pdfjs-dist`), sous-dossiers d'images et images en vrac (`JPG`, `PNG`, `WebP`, `GIF`, `BMP`, `AVIF`).
- **Lecteur immersif plein écran** : scène dédiée hors barre latérale conservant uniquement le fond visuel choisi, modes d'affichage adaptés (simple page, double page, effet tourne-page `page-flip`, défilement vertical/manga), navigation clavier/souris.
- **Performances & Cache intelligent** :
  - Extraction des pages à la demande par fenêtre glissante pour ouvrir instantanément de très gros volumes.
  - **Cache disque auto-régulé (LRU plafonné à 1,5 Go)** afin d'éviter toute saturation du stockage, avec suivi de progression *Continuer la lecture*.

</details>

<details open>
<summary><strong>6. Mode « Diffuser », Tunnel HTTPS, Télécommande mobile & Partage P2P</strong></summary>

- **Diffuser (Streaming sur TV, Téléphone & Navigateurs)** :
  - Diffuse l'interface d'AetherVault Media sur votre réseau local **et à distance** via le **Tunnel HTTPS intégré (`cloudflared`)** généré en un clic (adresse `https://….trycloudflare.com` sans compte ni ouverture de port, avec plafond de qualité configurable à distance `480p` / `720p` / `1080p` / illimité), ou via une URL personnalisée, vers n'importe quel téléviseur (**Samsung Tizen**, **LG webOS**, **Android TV**, **Fire TV**), smartphone, tablette ou l'application Android dédiée.
  - **Sécurité & Confidentialité** :
    - Code d'appairage à **6 chiffres** (limitation anti-bruteforce), session liée au profil actif du PC (révoquée si le profil change), **catégorie Privé et administration strictement bloquées**.
    - **Protection de l'adresse IP** : présentation prioritaire d'une adresse masquée (**Tunnel HTTPS**, **mDNS `.local`** ou **URL personnalisée** éliminant l'avertissement de connexion non sécurisée), l'IP directe restant cachée par défaut.
  - **Interface adaptée + 3 modes d'économie/apparence à l'entrée** :
    - Choix du format d'appareil (**Télé** ou **Téléphone**, mise en page dédiée optimisée mobile), séparé des 3 modes d'affichage :
    1. **Clone** : interface strictement identique au PC.
    2. **Modéré** : active automatiquement le fond animé léger *Ciel de carrés*.
    3. **Économie de données simple** : désactive les animations de fond, applique le fond statique *Voie lactée* et passe l'opacité des panneaux à 100 % pour maximiser la fluidité sur TV d'entrée de gamme.
  - **Adaptation automatique `ffmpeg` (HLS fMP4)** :
    - Décision en temps réel par flux selon les capacités du navigateur : **Lecture directe** → **Remux HLS** (vidéo recopiée, audio converti en AAC) → **Transcodage H.264 8-bit SDR** (matériel **NVENC / Quick Sync / AMF / VideoToolbox** ou logiciel `x264` avec tonemapping HDR → SDR).
    - **Auto-guérison sur TV** : en cas d'erreur de décodeur MSE (`bufferAppendError`), bascule automatiquement vers un flux universel H.264 + AAC sans couper l'utilisateur.
    - Prise en charge sur TV et mobile des **Bibliothèques**, **Sous-titres WebVTT**, **Bandes-annonces**, **Égaliseur Web Audio**, **TV en direct**, **AetherFy Vidéo & Musique** et **Lecture numérique**.
- **Télécommande mobile** :
  - Appairage instantané par **QR code** (WebSocket temps réel), compatible LAN et **Tunnel HTTPS à distance**, URL protégée sans exposer l'IP par défaut, bascule directe de cible entre le **PC** et chaque **TV connectée via Diffuser**.
  - **Diagnostic & correctif pare-feu Windows** intégré (détection des réseaux Wi-Fi « Public » et création automatique de règle réseau avec élévation).
- **Partage chiffré entre amis** :
  - Partagez un film ou épisode via un code éphémère `AVM-…` (valable 10 min, usage unique, transfert chiffré **AES-256-GCM**, mode *LAN uniquement* disponible).

</details>

<details open>
<summary><strong>7. Torrent fournisseurs, Coffre Privé chiffré, Sécurité & Personnalisation</strong></summary>

- **Torrent fournisseurs (Multi-API & Téléchargement sur disque)** :
  - Connectez plusieurs API Torrent en parallèle (**Decypharr** configuré par défaut, **Torznab** pour Prowlarr/Jackett, et **REST JSON** personnalisé / APIBay).
  - Recherche unifiée, téléchargement direct vers le dossier disque de votre choix (via résolution **Decypharr / WebDAV** ou URL HTTP directe / lien **Magnet**), suivi de progression temps réel, et bouton **Doc / Wiki** intégré pour guider les débutants pas à pas.
- **Fournisseurs web** : accès rapide aux plateformes de streaming avec **Loadix** (`https://loadix.cc/`) préconfiguré et ordre personnalisable.
- **Coffre Privé haute sécurité** :
  - Chiffrement authentifié **Argon2id + AES-256-GCM** de bout en bout pour vos **albums, images et vidéos privées**.
  - Scan incrémental non bloquant, génération rapide des vignettes vidéo/images (cache mémoire LRU côté interface), renommage d'albums/dossiers, suppression des métadonnées **EXIF GPS**, système de **tags privés** et verrouillage automatique indépendant du profil principal.
- **Personnalisation avancée** :
  - **Thème Transparent** : personnalisation de la couleur d'accentuation, de la teinte et de l'opacité globale/panneaux/sidebar, **7 ambiances prêtes à l'emploi**, contrôle de lisibilité, import/export JSON et réglages typographiques.
  - **Fonds d'écran & animations** : fonds intégrés (*Voie lactée*, *Ciel de carrés* animé en CSS/WebGL économe) + bibliothèque personnelle de fonds vidéo/animés.
  - **Ambiance sonore** : 19 effets sonores synthétisés en pur Web Audio (atténués automatiquement pendant la lecture d'un média).
  - **Mises à jour intégrées** : détection automatique des nouvelles versions GitHub Releases, aperçu des notes de version dans un pop-up dédié, téléchargement et lancement de l'installateur.

</details>

---

## 🛠️ Architecture & Stack technique

Le projet est structuré en monorepo **pnpm workspaces** autour d'un noyau **Rust / Tauri 2** et d'une interface **React / TypeScript** :

```text
aethervault-media/
├── apps/
│   └── desktop/
│       ├── src/                        # Application React 18 + TypeScript + Vite 5
│       │   ├── auth/                   # Écran de démarrage 3D Three.js & connexion profil
│       │   ├── features/               # Modules métier (aetherfy, music, diffuser, remote,
│       │   │                           # reading, tv, player, playerSettings, privacy, share, updater...)
│       │   ├── pages/                  # Routes principales & lecteurs (code-splitting React.lazy)
│       │   ├── player/                 # Pont de lecture hybride GPU + libmpv & file d'attente
│       │   └── theme/                  # Moteur de thèmes transparents & fonds dynamiques
│       └── src-tauri/                  # Backend natif Rust (Edition 2021, MSRV 1.85)
│           ├── src/commands/           # Commandes IPC Tauri (auth, library, music, reading, vault...)
│           ├── src/db/                 # Pool SQLite WAL + migrations & repositories
│           ├── src/diffuser/           # Serveur HTTP/WS Axum, auth, probe, plan & séances ffmpeg HLS
│           ├── src/security/           # Argon2id, AES-256-GCM, gestion du coffre & anti-bruteforce
│           ├── src/services/           # Scanners, watcher, intro_detector, playback_engine, TMDB, mDNS
│           ├── src/remote.rs           # Serveur WebSocket télécommande mobile & diagnostic pare-feu
│           └── src/updater.rs          # Vérification & téléchargement des mises à jour GitHub
├── packages/
│   ├── shared-types/                   # Contrats TypeScript partagés
│   ├── ui-kit/                         # Bibliothèque de composants UI réutilisables
│   └── plugin-sdk/                     # Socle réservé aux futures extensions
├── assets/branding/                    # Identité visuelle, icônes et logo
├── docs/                               # Documentation technique détaillée
└── .github/workflows/                  # CI & publication automatisée des releases multi-OS
```

### Tableau des technologies

| Couche | Technologies clés |
|---|---|
| **Application Bureau** | Tauri 2, Rust 2021 (`1.85+`), Tokio, Axum 0.8 (HTTP + WebSocket) |
| **Interface Utilisateur** | React 18, TypeScript 5, Vite 5 (manualChunks + `React.lazy`), Framer Motion, Three.js |
| **Base de données** | SQLite embarqué (`rusqlite` + `r2d2`), mode WAL, migrations incrémentales |
| **Vidéo & Audio** | `libmpv`, `hls.js`, `ffmpeg` / `ffprobe`, `symphonia`, `rustfft`, Web Audio API |
| **Lecture Numérique** | `pdfjs-dist` (PDF), `epubjs` (EPUB), `page-flip`, `zip`, `avif-decode`, `image` |
| **Sécurité & Réseau** | `argon2`, `aes-gcm`, `sha2`, `kamadak-exif`, `igd`, mDNS |

---

## 💻 Développement

### Prérequis

- **Rust** `1.85` ou supérieur (`rustup`)
- **Node.js** `20 LTS` ou supérieur
- **pnpm** `9` (`corepack enable`)
- Dépendances système Tauri 2 pour votre OS : [Windows](https://v2.tauri.app/start/prerequisites/#windows) · [macOS](https://v2.tauri.app/start/prerequisites/#macos) · [Linux](https://v2.tauri.app/start/prerequisites/#linux)
- *(Pour la lecture vidéo complète)* Placez la bibliothèque dynamique **libmpv** correspondante dans `apps/desktop/src-tauri/libs/` :
  - Windows : `libmpv-2.dll`
  - macOS : `libmpv.dylib`
  - Linux : `libmpv.so`

### Installation & lancement

À la racine du dépôt :

```bash
# 1. Installer les dépendances JS/TS
pnpm install

# 2. Lancer en mode développement (Tauri + Vite HMR)
pnpm dev

# 3. Compiler le frontend uniquement
pnpm --filter @aethervault/desktop build

# 4. Générer les installateurs de production
pnpm build
```

### Tests & vérifications

```bash
# Tests unitaires Rust (dont la suite diffuser avec remux/transcodage)
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml

# Vérification rapide sans édition de liens complète
cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml --tests
```

Les binaires et installateurs compilés sont générés dans `apps/desktop/src-tauri/target/release/bundle/`.

---

## 📜 Licence

**AetherVault Media** — Copyright © 2026 [@spectglak-ui](https://github.com/spectglak-ui).  
Ce projet est distribué sous licence **GNU Affero General Public License v3.0 (`AGPL-3.0`)** (voir [LICENSE.txt](LICENSE.txt)).

- **Logiciel libre & partage réseau** : toute modification distribuée ou exploitée via un service réseau (y compris *Diffuser* ou la *Télécommande*) doit rester disponible sous licence `AGPL-3.0` avec accès au code source complet.
- **Marque & identité visuelle** : le nom *AetherVault* / *AetherVault Media* ainsi que les logos et icônes ([assets/branding](assets/branding/README.md)) ne sont pas concédés pour promouvoir des versions modifiées tierces sans autorisation.
- **Licence commerciale** : pour tout usage propriétaire, redistribution fermée ou hébergement sans obligation AGPL-3.0, une licence commerciale dédiée peut être accordée sur demande auprès de l'auteur.
- **Composants tiers** : les bibliothèques et outils externes intégrés ou appelés à l'exécution (`libmpv`, `ffmpeg`, `yt-dlp`, `cloudflared`, `hls.js`, etc.) restent soumis à leurs licences respectives — consultez la [documentation technique](docs/AetherVault-Media-Documentation-Technique.md) pour plus de détails.

---

<div align="center">

**Conçu avec Rust, TypeScript et passion**  
Maintenu par [@spectglak-ui](https://github.com/spectglak-ui)

</div>
