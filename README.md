# AetherVault Media

<div align="center">

![AetherVault Media](https://github.com/user-attachments/assets/7e06c1df-64e5-432f-8955-c7d7f95c328f)

**Votre médiathèque personnelle, locale et sous votre contrôle**

[![Dernière version](https://img.shields.io/github/v/release/spectglak-ui/aethervault-media?label=version&color=7c5cff)](https://github.com/spectglak-ui/aethervault-media/releases/latest)
[![Licence MIT](https://img.shields.io/badge/Licence-MIT-yellow.svg)](LICENSE.txt)
![Plateformes](https://img.shields.io/badge/Plateformes-Windows%20%7C%20macOS%20%7C%20Linux-informational)
[![Rust](https://img.shields.io/badge/Backend-Rust-CE422B?logo=rust)](https://www.rust-lang.org/)
[![TypeScript](https://img.shields.io/badge/Frontend-TypeScript-3178C6?logo=typescript)](https://www.typescriptlang.org/)
[![Tauri](https://img.shields.io/badge/Framework-Tauri%202-FFC131?logo=tauri)](https://tauri.app/)

[Télécharger](#télécharger) · [Fonctionnalités](#fonctionnalités) · [Développement](#développement) · [Contribuer](#contribuer)

</div>

---

## Présentation

**AetherVault Media** est une application de bureau qui réunit films, séries, anime, documentaires, musique, TV en direct et lecture numérique dans une seule interface moderne. Votre bibliothèque reste sur votre machine : pas de compte obligatoire, pas de cloud imposé.

- **Local d'abord** : base SQLite embarquée, aucune inscription requise
- **Tout-en-un** : bibliothèque, lecteurs vidéo / audio / lecture numérique, TV en direct, musique et vidéos en ligne
- **Pensée pour plusieurs personnes** : profils avec mot de passe ou PIN, progression et notes par profil
- **Confidentialité** : coffre privé chiffré (Argon2id + AES-256-GCM)
- **Se pilote de partout** : télécommande sur téléphone, diffusion de l'interface sur la télé
- **Multiplateforme** : Windows, macOS et Linux, interface en français et en anglais

<img width="1914" height="1032" alt="Capture d'écran d'AetherVault Media : page d'accueil avec la bibliothèque" src="https://github.com/user-attachments/assets/5f57929d-74e4-4baf-8b9d-9108865f2f29" />

## Télécharger

Les installateurs sont publiés pour chaque version sur la page des [**Releases**](https://github.com/spectglak-ui/aethervault-media/releases/latest).

| Système | Installateur |
|---|---|
| Windows | `.exe` (NSIS) |
| macOS | `.dmg` (universel : Intel et Apple Silicon) |
| Linux | `.deb` ou `.AppImage` |

Nous avons un autre projet en lien direct avec AetherVault Média : il s'agit de sa version « Diffusion » adaptée pour Android. https://github.com/spectglak-ui/aethervault-diffusion-android

<img width="6912" height="1631" alt="Design sans titre (2)" src="https://github.com/user-attachments/assets/e2000cac-6f8a-407e-b2cf-67fd941ca782" />

Pour la lecture vidéo complète, l'application s'appuie sur **libmpv** (voir [Prérequis](#prérequis)). Les nouveautés de chaque version sont détaillées dans le [changelog](CHANGELOG.md).

## Fonctionnalités

### Bibliothèque et découverte

- Catégories Films, Séries, Animés, Documentaires, avec détection des saisons, épisodes, tomes et chapitres
- Importation et surveillance des dossiers : les nouveaux fichiers sont repérés automatiquement
- Métadonnées, affiches et illustrations issues de sources en ligne ou locales (certaines fonctions, comme les sagas, demandent une clé API TMDB)
- **Recherche avancée** : filtres par type, genre, année ou décennie, acteur, réalisateur, saga, résolution, codec et langue audio, avec compteurs en direct
- **Collections intelligentes** créées et tenues à jour automatiquement (saga, genre, réalisateur, acteur, studio, décennie, qualité d'image, mieux notés)

### Suivi de visionnage

- Statuts automatiques **À voir / En cours / Vu**, par profil, avec reprise à la position exacte
- Détection du générique de fin pour décider intelligemment quand un épisode est « Vu »
- **Watchlist** et **notes de 0,5 à 5 étoiles** par profil
- **Time Capsule** : statistiques de visionnage (heures regardées, top annuel, comparaison avec l'an dernier)

### Lecture

- Lecture vidéo avec **libmpv** et accélération matérielle lorsqu'elle est disponible
- Lecture audio avec **spatialisation à quatre niveaux** et **ambiance cinéma** (graves, voix, réverbération), comparables en A/B
- Fenêtre de lecteur séparée et mode image dans l'image (PiP)
- Lecture numérique (dont CBZ) avec reprise et suivi de progression
- Préchargement du média suivant, enchaînement automatique, barre de progression

> **Conseil audio (Windows)** : pour une expérience sonore optimale, essayez [FxSound](https://github.com/fxsound2/fxsound-app), un égaliseur et amplificateur audio open-source.

### AetherFy : vidéos et musique en ligne

- Navigation par chaînes (vidéos, Shorts, playlists), recherche et abonnements
- Playlists locales, file de lecture, mode PiP, barre de préchargement
- Lecteur musique dédié avec suivi de playlist

### TV en direct

- Chaînes IPTV à partir de listes M3U, avec grille de chaînes et lecteur dédié

### Partage, télécommande et diffusion

- **Partage par code** : sélectionnez un film ou un épisode, envoyez le code `AVM-…` à un ami (valable 10 minutes, usage unique, flux chiffré AES-256-GCM). Le transfert se fait en pair à pair, avec une option « LAN uniquement » qui n'expose rien sur Internet.
- **Télécommande mobile** : appairage par QR code, pilotage depuis le téléphone sur le réseau local.
- **Diffuser** : affichez l'interface sur le navigateur de votre télé et pilotez la lecture à distance. ffmpeg convertit à la volée les formats que la télé ne sait pas lire.

> Sous Windows, un réseau Wi-Fi classé « Public » peut bloquer la télé et la télécommande à cause du pare-feu. Un diagnostic réseau est intégré aux Paramètres.

### Personnalisation

- Thème Transparent entièrement configurable : couleur d'accentuation, teinte et opacité, 7 ambiances prêtes à l'emploi, aperçu en direct
- Fonds intégrés (« Voie lactée », « Ciel de carrés » animé) ou vos propres fonds
- Sons d'interface synthétisés (19 effets), réglables ou désactivables
- Bandes-annonces dans le héro de l'accueil (optionnel)

### Confidentialité et sécurité

- Application de bureau locale, sans compte de service obligatoire
- Profils protégés par mot de passe ou PIN
- **Coffre privé** chiffré avec Argon2id et AES-256-GCM (albums, images et vidéos)
- Métadonnées EXIF GPS exclues lors du traitement des images
- Les services de métadonnées en ligne ne nécessitent une connexion que lorsqu'ils sont utilisés

## Développement

### Prérequis

- **Rust** 1.85 ou plus récent
- **Node.js** 20 LTS ou plus récent
- **pnpm** 9 (`corepack enable` permet de l'activer)
- Les outils de compilation natifs requis par Tauri pour votre système : [Windows](https://v2.tauri.app/start/prerequisites/#windows), [macOS](https://v2.tauri.app/start/prerequisites/#macos) ou [Linux](https://v2.tauri.app/start/prerequisites/#linux)

Pour la lecture vidéo complète, installez une version compatible de **libmpv**. En développement, placez le binaire dans `apps/desktop/src-tauri/libs/` : `libmpv-2.dll` sous Windows, `libmpv.dylib` sous macOS ou `libmpv.so` sous Linux.

### Lancer et compiler

À la racine du dépôt :

```bash
pnpm install
pnpm dev     # application Tauri en mode développement, avec rechargement du frontend
pnpm build   # compile l'application et produit les installateurs de votre plateforme
```

Les artefacts sont générés sous `apps/desktop/src-tauri/target/release/bundle/`.

### Publier une version

Pousser un tag `vX.Y.Z` déclenche le workflow [Release](.github/workflows/release.yml) : il compile l'application sur Windows, Linux et macOS, puis crée la release GitHub avec les installateurs.

### Architecture

Le dépôt est un monorepo pnpm :

```text
aethervault-media/
├── apps/
│   └── desktop/
│       ├── src/                 # Interface React et TypeScript
│       └── src-tauri/           # Application et backend Rust/Tauri
├── packages/
│   ├── shared-types/            # Types partagés
│   ├── ui-kit/                  # Composants d'interface réutilisables
│   └── plugin-sdk/              # Futur SDK de plugins (réservé)
├── assets/branding/             # Logo et sources graphiques
├── docs/                        # Documentation technique
└── pnpm-workspace.yaml
```

| Partie | Technologies |
|---|---|
| Interface | React 18, TypeScript 5, Vite 5 |
| Application de bureau | Tauri 2, Rust 2021 |
| Lecture vidéo | libmpv |
| Données | SQLite embarqué |
| Gestion des dépendances | pnpm 9 workspaces |

La [documentation technique](docs/AetherVault-Media-Documentation-Technique.md) détaille l'architecture, les choix techniques et la feuille de route.

## Feuille de route

- Stabilisation des scans et de la surveillance des dossiers
- Enrichissement des fournisseurs de métadonnées et cache local
- Extensibilité par plugins
- Amélioration du système de partage

## Contribuer

Les contributions, rapports de bugs et suggestions sont bienvenus. Avant de proposer un changement, consultez la documentation technique et ouvrez une [issue](https://github.com/spectglak-ui/aethervault-media/issues) pour discuter des changements importants.

## Licence

AetherVault Media est distribué sous licence [MIT](LICENSE.txt). Certaines dépendances, notamment libmpv, peuvent être soumises à leurs propres licences ; consultez la documentation technique pour les détails.

<div align="center">

**Fabriqué avec Rust, TypeScript et ❤️**

Maintenu par [@spectglak-ui](https://github.com/spectglak-ui)

</div>
