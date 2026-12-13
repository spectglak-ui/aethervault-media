export const settingsFullFr = {
  kicker: "Configuration",
  profileAvatar: {
    title: "Image de profil",
    description: "Personnalise l'avatar du compte actif (écran de connexion et barre du haut).",
    alt: "Avatar actuel",
    choose: "Choisir une image",
    remove: "Retirer",
    saveErr: "Enregistrement impossible.",
    deleteErr: "Suppression impossible.",
  },
  quickAccess: {
    title: "Accès rapide",
    label: "Se connecter en un clic, sans mot de passe",
    description:
      "Une fois activé, cliquer sur un profil à l'écran de connexion ouvre directement la session, sans demander le mot de passe. Le Coffre privé n'est jamais concerné : il continue d'exiger sa propre phrase secrète, indépendamment de ce réglage.",
    saveErr: "Impossible d'enregistrer ce réglage.",
  },
  homeBackdrop: {
    title: "Fond de la page d'accueil",
    description:
      "Image personnelle en arrière-plan de l'Accueil, assombrie pour garder les cartes lisibles.",
    builtinsAria: "Fonds intégrés",
    defaultLabel: "Par défaut",
    alt: "Fond actuel",
    choose: "Choisir une image",
    remove: "Retirer",
    saveErr: "Enregistrement impossible.",
    deleteErr: "Suppression impossible.",
    changeErr: "Changement impossible.",
  },
  animatedBackdrop: {
    title: "Fond animé",
    description:
      "Remplace le fond image par une vidéo en boucle, partout dans le logiciel (pas seulement l'Accueil). Choisissez un fond intégré ci-dessous, ou ajoutez vos propres vidéos dans la bibliothèque personnelle — la vidéo qui y est sélectionnée est prioritaire sur tout le reste.",
    builtinsAria: "Fonds animés intégrés",
    remove: "Retirer",
    enableLabel: "Utiliser le fond animé (remplace le fond image partout, tant qu'il est activé)",
    customPriority:
      "Une vidéo de votre bibliothèque personnelle est sélectionnée : elle est prioritaire sur les fonds intégrés et sur l'ancienne vidéo personnelle.",
    legacyNote: "Ancienne vidéo personnelle (antérieure à la bibliothèque).",
    deleteErr: "Suppression impossible.",
    saveErr: "Impossible d'enregistrer ce réglage.",
    changeErr: "Changement impossible.",
    libTitle: "Bibliothèque personnelle",
    libDesc:
      "Ajoutez vos propres vidéos de fond : survolez une vignette pour l'animer, cliquez pour l'activer — elle devient prioritaire sur les fonds intégrés.",
    libFilterName: "Vidéo",
    libAddBtn: "Ajouter des vidéos…",
    libResetBtn: "Revenir aux fonds par défaut",
    libEmpty: "Aucune vidéo personnelle pour l'instant.",
    libActive: "Fond actif",
  },
  skip: {
    title: "Lecture — génériques",
    label: "Passer automatiquement les intros et génériques de fin",
    description:
      "Quand cette option est activée, les segments « intro » et « outro » détectés ou marqués manuellement sont automatiquement sautés pendant la lecture.",
  },
  autoScan: {
    title: "Bibliothèques — scan automatique",
    label: "Analyser automatiquement les nouveaux fichiers (Films, Séries, Anime, Documentaires)",
    description:
      "Quand un fichier vidéo apparaît dans le dossier d'une bibliothèque, le logiciel attend que sa copie soit terminée, puis lance l'analyse complète : reconnaissance du titre, affiche et informations, vignettes d'épisodes. Au démarrage, une analyse de rattrapage couvre les fichiers ajoutés pendant que le logiciel était fermé. Sur un disque réseau, les nouveaux fichiers ne sont pas toujours signalés : le bouton « Scanner » reste disponible.",
  },
  prefetch: {
    title: "Lecture — préchargement",
    videoLabel: "Précharger la vidéo suivante (films, séries, AetherFy Vidéo)",
    musicLabel: "Précharger la piste suivante (AetherFy Musique)",
    description:
      "Pendant la lecture, le média suivant de la file est préparé en arrière-plan pour démarrer sans attente quand le courant se termine. Pour les flux en ligne, l'adresse de lecture est résolue à l'avance ; pour un fichier local, son début est lu pour le cache du système. Sans effet en lecture aléatoire.",
  },
  security: {
    title: "Sécurité",
    vaultTitle: "Sécurité — Coffre privé",
    permissionNotice:
      "Réservé à un profil disposant de la permission de gestion des paramètres globaux.",
    loadErr: "Chargement impossible.",
    loading: "Chargement…",
    notInitialized: "Le coffre privé n'est pas encore configuré.",
    configureVault: "Configurer le coffre",
    minLengthErr: "Le secret doit contenir au moins 4 caractères.",
    mismatchErr: "Les deux champs ne correspondent pas.",
    changeErr: "Erreur lors du changement.",
    description:
      "Changer le secret (PIN ou mot de passe) du coffre privé. Le coffre doit être déverrouillé.",
    lockedNotice:
      "Le coffre est verrouillé. Déverrouillez-le d'abord pour changer le secret.",
    pin: "PIN",
    password: "Mot de passe",
    newPin: "Nouveau PIN",
    newPassword: "Nouveau mot de passe",
    confirm: "Confirmer",
    confirmPlaceholder: "Retapez le même",
    updated: "Secret du coffre mis à jour.",
    saving: "Enregistrement…",
    submit: "Changer le secret",
  },
  audio: {
    title: "Audio",
    off: "Désactivée",
    light: "Légère",
    medium: "Moyenne",
    strong: "Forte",
    spatialOffHint: "Stéréo d'origine.",
    spatialLightHint:
      "Adoucit la séparation gauche/droite (crossfeed) : très naturel, sans coloration.",
    spatialMediumHint: "Élargit un peu la scène, puis mélange naturellement les canaux.",
    spatialStrongHint: "Scène large, effet le plus marqué — à essayer sur vos morceaux.",
    cinemaOffHint: "Son d'origine.",
    cinemaLightHint: "Graves un peu plus profonds et discrète réverbération de salle.",
    cinemaMediumHint: "Graves marqués, clarté des voix et réverbération de salle perceptible.",
    cinemaStrongHint: "Grande salle : graves puissants et réverbération prononcée.",
    spatialLegend: "Spatialisation audio (virtualisation casque)",
    cinemaLegend: "Ambiance cinéma (son de salle)",
    spatialDescPart: "spatialisation {level}",
    cinemaDescPart: "ambiance cinéma {level}",
    compareBtn: "Comparer (A/B)",
    stopCompareBtn: "Arrêter la comparaison",
    phaseA: "A — sans effet",
    phaseB: "B — {desc}",
    playToCompare: "Lancez une lecture pour comparer.",
    description:
      "S'applique à toute lecture (fichiers, AetherFy, TV) ; effet immédiat sur le média en cours. La comparaison alterne toutes les {secs} s entre « sans effet » et vos réglages ; un léger saut sonore au changement est normal. L'ambiance cinéma simule une salle (graves, voix, réverbération) : elle se règle à l'oreille, et le niveau « Légère » est le plus prudent.",
    saveErr: "Impossible d'enregistrer ce réglage.",
  },
  experimental: {
    title: "Lecteur expérimental",
    description:
      "Ouvre une seconde fenêtre de lecture (moteur mpv natif) pour les tests internes.",
    button: "Ouvrir le lecteur expérimental",
  },
  tmdb: {
    title: "Métadonnées en ligne (TMDB)",
    description:
      "Enrichit automatiquement les fiches (synopsis, genres, casting, affiches) via TMDB, comme Jellyfin. La clé reste sur cette machine.",
    apiKeyLabel: "Clé API TMDB (v3)",
    apiKeyPlaceholder: "Collez votre clé API",
    languageLabel: "Langue des fiches",
    autoEnrichLabel: "Enrichir automatiquement après chaque scan",
    saved: "Paramètres TMDB enregistrés.",
    saveErr: "Enregistrement impossible.",
    saving: "Enregistrement…",
    save: "Enregistrer",
  },
  theme: {
    title: "Couleurs du thème",
    description:
      "Personnalise chaque couleur du thème actif, puis enregistre le résultat comme thème personnalisé « Mon thème personnalisé ».",
    defaultLabel: "Par défaut",
    exportBtn: "Exporter",
    importBtn: "Importer",
    applyErr: "Application impossible.",
    importedPreset: "importé",
  },
  typography: {
    title: "Typographie",
    description:
      "Personnalise les polices utilisées dans l'application. Les changements s'appliquent immédiatement et sont mémorisés.",
    displayLabel: "Titres & hero",
    displayHint: "Grands titres de pages, fiches, hero",
    uiLabel: "Interface",
    uiHint: "Boutons, badges, onglets, navigation",
    bodyLabel: "Corps de texte",
    bodyHint: "Descriptions, synopsis, listes",
    monoLabel: "Technique",
    monoHint: "Timecodes, durées, résolutions",
    systemDefault: "Système (défaut)",
  },
  hidePrivate: {
    title: "Visibilité — Catégorie Privé",
    label: "Masquer la catégorie Privé de la page d'accueil",
    description:
      "La catégorie Privé reste accessible depuis la barre latérale ; cette option retire seulement sa tuile de l'accueil.",
  },
  categoryBackdrop: {
    title: "Fonds des pages Catégorie",
    label: "Masquer le fond issu des bannières de catégorie",
    description:
      "Quand cette option est active, les pages Films, Séries, Animés et Documentaires n'affichent plus le fond généré depuis leur bannière ou leur première vignette : seul le fond global du logiciel reste visible.",
  },
  uiSounds: {
    title: "Sons de l'interface",
    description:
      "De petits sons discrets et doux accompagnent vos actions : clics, interrupteurs, navigation, ouverture de fenêtres, confirmations. Ils sont automatiquement atténués pendant une lecture.",
    enableLabel: "Activer les sons de l'interface",
    volume: "Volume",
    volumeAria: "Volume des sons de l'interface",
    welcomeLabel: "Signature sonore à la connexion",
    hoverLabel: "Tic très discret au survol des boutons et des affiches",
    testGroupAria: "Écouter les sons",
    sounds: {
      tapPrimary: "Clic",
      toggleOn: "Interrupteur",
      nav: "Navigation",
      open: "Ouverture",
      success: "Succès",
      error: "Erreur",
      notify: "Notification",
      favorite: "Favori",
      unlock: "Déverrouillage",
      welcome: "Accueil",
    },
  },
  heroTrailer: {
    title: "Bandes annonces à l'accueil",
    description:
      "Remplace l'image de bannière du titre à la une (le « Héro » de l'accueil) par sa bande-annonce, lue en boucle et sans le son — un bouton permet de l'activer. Si aucune bande-annonce n'est trouvée, la bannière habituelle reste affichée. Nécessite une connexion Internet : la vidéo est lue via YouTube, qui est alors contacté.",
    enableLabel: "Afficher la bande-annonce à la place de la bannière",
  },
  transparentTheme: {
    title: "Thème transparent — couleurs de l'interface",
    inactiveNote: "Ces réglages s'appliquent au thème Transparent. Le thème actuel est « {preset} ».",
    useBtn: "Utiliser le thème Transparent",
    description:
      "Choisissez une ambiance ou réglez chaque couleur : l'interface se met à jour en direct. L'opacité détermine ce que l'on voit du fond d'écran à travers les panneaux.",
    palettesAria: "Ambiances",
    accentLabel: "Accentuation",
    accentAria: "Couleur d'accentuation",
    swatchesAria: "Accents proposés",
    accentSwatchAria: "Accentuation {hex}",
    backgroundLabel: "Fond de l'application",
    panelsLabel: "Panneaux et cartes",
    sidebarLabel: "Barre latérale",
    textLabel: "Texte",
    colorAria: "Couleur : {label}",
    opacityAria: "Opacité : {label}",
    lowContrastWarn:
      "Le texte et les panneaux sont très proches : la lecture risque d'être difficile. Éclaircissez le texte ou assombrissez les panneaux.",
    resetBtn: "Rétablir les couleurs d'origine",
  },
  renderQuality: {
    title: "Qualité de rendu (lecture locale)",
    description:
      "Le rendu vidéo est logiciel (libmpv → canvas). Choisissez le compromis qualité / fluidité appliqué au lecteur.",
    fluidTitle: "720p upscalé — économe",
    fluidDesc:
      "Rendu interne ≈720p puis upscale GPU vers l'écran : charge processeur réduite, utile sur une machine modeste ou pour de la 4K.",
    nativeTitle: "1080p natif — qualité maximale",
    nativeDesc:
      "Rendu interne 1080p : image la plus nette, lecture stable. Si la machine ne suit pas, l'application baisse automatiquement la résolution de rendu.",
  },
  accountSecurity: {
    title: "Mon compte — protection",
    description:
      "Protégez l'accès à votre compte par un mot de passe ou un code PIN (4 à 8 chiffres). Un code de récupération vous est remis pour retrouver l'accès en cas d'oubli. Le Coffre privé a son propre secret, distinct de celui-ci.",
  },
  nav: {
    searchPlaceholder: "Filtrer un paramètre…",
    clearSearch: "Effacer le filtre",
    noSearchMatch: "Aucun paramètre ne correspond à cette recherche.",
    categories: {
      general: {
        title: "Général & Profil",
        desc: "Langue, avatar, accès rapide et visibilité de l'accueil.",
      },
      appearance: {
        title: "Apparence & Thèmes",
        desc: "Couleurs, transparence, typographie, fonds animés et bandes-annonces.",
      },
      playback: {
        title: "Lecture & Audio",
        desc: "Qualité de rendu, préchargement, spatialisation et sons d'interface.",
      },
      libraries: {
        title: "Bibliothèques & Métadonnées",
        desc: "Scan automatique des dossiers et enrichissement TMDB.",
      },
      network: {
        title: "Diffusion & Télécommande",
        desc: "Diffuser sur TV, télécommande mobile, ffmpeg et protection d'adresse IP.",
      },
      security: {
        title: "Sécurité & Système",
        desc: "Protection du compte, coffre privé, mises à jour et diagnostics.",
      },
    },
  },
} as const;
