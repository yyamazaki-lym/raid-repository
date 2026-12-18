<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/brand/logo-wordmark-dark.svg">
    <img src="public/brand/logo-wordmark-light.svg" alt="Raid Repository" width="480">
  </picture>
</p>

# Raid Repository

Lire en : [日本語](README.md) | [English](README.en.md) | [Deutsch](README.de.md) | **Français** | [简体中文](README.zh-CN.md) | [한국어](README.ko.md)

> Cette page est la version courte. Le guide d'installation détaillé et le dépannage sont maintenus en [anglais](docs/setup.en.md) et en [japonais](docs/setup.md).

Un portail pour les statiques de FINAL FANTASY XIV : **planning, tableau de mitigation, butin, guides, vidéos et journaux d'entraînement** au même endroit.

Une application mono-locataire pensée pour « une équipe = un déploiement » — **vous la forkez pour votre propre statique**. La porte d'entrée est votre serveur Discord : seuls ses membres peuvent se connecter.

🔗 **Démo (lecture seule) : https://demo-raid-repository.vercel.app**
À parcourir librement. **Vous n'avez pas besoin de créer votre propre démo.**

---

## Fonctionnalités

### Planning

- **Trois modes** : **natif** (dates candidates, présences ○ × △ et confirmation entièrement dans le portail) / **synchronisé** (import depuis character-sheets) / **désactivé**
- La séance confirmée est mise en avant comme **prochaine session** (le jour même avec un compte à rebours « début dans N h M min »)
- En fixant des **jours réguliers**, les dates candidates ne sont créées que ces jours-là ; la boîte de dialogue permet aussi une **génération en lot par période × jours**. Les dates hors cadre reçoivent la mention « exceptionnel » / « juste cette fois »
- En plus de ○ × △, chacun peut indiquer **une heure d'arrivée en cas de retard ou de départ anticipé** (affichée `21:30〜` à côté du symbole)
- **Relance automatique** des personnes sans réponse, et **confirmation automatique** une fois tout le monde inscrit (optionnel). Avec des boutons de réponse sur la relance, chacun peut **répondre directement depuis Discord** (mode natif, optionnel)
- Les modèles de notification Discord acceptent `{discord_relative}` / `{discord_time}`, rendus dans le fuseau horaire de chaque lecteur
- **Notes par date** avec niveau d'importance. Seuls l'auteur et les administrateurs peuvent les modifier ou les supprimer ; les anciennes notes sans auteur enregistré sont nettoyées par les administrateurs
- **Récapitulatif de présence** — confronte les réponses (○ × △) aux journaux d'entraînement réels sur 90 jours et liste les écarts. Fonctionne dans les deux modes

### Contenus (catégories)

- Un **statut** par contenu (pas commencé / en cours / réussi / en pause), tri par glisser-déposer, synchronisation instantanée via Realtime
- Chaque carte affiche une **sparkline de progression sur 8 semaines**
- **Libellé de difficulté** et **modèle de progression** (étages / phases) réglables par contenu — utilisable avant même l'annonce des noms d'un nouveau palier
- Image de fond possible, avec le choix de **la zone affichée**

### Onglets par contenu

| Onglet | Contenu |
|---|---|
| **Mitigation** | Votre feuille Google existante, intégrée. **Sur mobile, une vue en cartes en lecture seule**, filtrable sur « mon rôle » / « mes assignations ». Le **mode préparation** met en évidence les mitigations du moment pendant la lecture d'une vidéo de guide de l'onglet Vidéos |
| **Butin** | La même intégration, plus la **checklist hebdomadaire** (réinitialisation mardi 17:00 JST) et le **BiS** (intégration XivGear). La matrice « qui veut quoi » se replie |
| **Guides** | Liste de liens (titre récupéré automatiquement, tags, lu/non lu). Les Google Docs/Sheets s'affichent en carte typée |
| **Vidéos** | Miniatures YouTube avec lecture au clic, liens vers FFLogs / XIVAnalysis |
| **Macros** | Copie en un clic des macros du jeu ; le même onglet héberge les **repères (waymarks)** et les **codes de partage de plans** (les plans s'ouvrent dans XIVPlan) |
| **Journaux** | voir ci-dessous |

### Journaux d'entraînement

Données FFLogs importées pull par pull.

- Total de pulls / jours d'entraînement / meilleure phase atteinte / clears, avec une barre de progression par jour
- Depuis n'importe quel pull, un clic mène **au moment correspondant** dans FFLogs, XIVAnalysis ou la vidéo
- **Causes de wipe** (le premier job tombé ← la capacité fatale) et sur quelle mécanique ça casse ; on voit aussi **l'instant avant chaque mort** — PV, bouclier, et les mitigations et affaiblissements actifs (les buffs offensifs et autres sont repliés en un simple nombre)
- Les ultimes affichent le **temps passé par phase**, la première arrivée et **les percées des deux dernières semaines** (atteinte / wipe ici / taux de passage par phase), les savages la **première clear par étage**
- Une journée est dessinée comme une **rangée de cases** (une case = un pull, `✓` pour une clear)
- Des **notes d'erreur** par pull peuvent être ajoutées après coup. Un test d'ouverture ou un reset volontaire marqué « ne pas compter » sort des causes de wipe
- **Combler les trous** — les jours de séance sans aucun journal sont listés ; pour un jour où ACT n'a pas fonctionné, on peut **saisir à la main** les pulls et la progression pour qu'ils comptent dans les totaux, et marquer comme annulé un jour sans entraînement
- ⚠ **Le DPS individuel n'est ni stocké ni affiché.** Les morts s'arrêtent à « job + capacité », sans nom de joueur

### Votre page (`/me`)

Accessible par l'icône de personne dans l'en-tête. Elle n'affiche **que vos propres données** (même les administrateurs n'y voient pas les lignes des autres).

- Vos jobs (valeur par défaut plus surcharge par contenu) — c'est ce qui alimente les filtres du tableau de mitigation
- **BiS restant** et **parcours d'apprentissage** sous forme de barres
- Un accès au récapitulatif de présence

### Et aussi

- **Palette de commandes** (Ctrl+K) — recherche transversale des contenus, onglets et actions
- **Import Discord automatique** — avec les identifiants de salon enregistrés, une tâche quotidienne à 01:00 JST extrait les URL des 500 derniers messages au plus vers le bon onglet (également déclenchable par un bouton)
- **Import de playlists YouTube** — les vidéos non répertoriées n'apparaissent pas dans la liste des vidéos d'une chaîne ; mettez-les dans une playlist et enregistrez-la, la même tâche quotidienne les ajoute à l'onglet Vidéos (nécessite une clé d'API YouTube)
- **Notifications des journaux** — nouveaux rapports, nouveau record de progression, premier clear, et un **bilan hebdomadaire** le mardi matin (pulls, meilleure progression, premières percées et clears de la semaine précédente) publiés sur Discord. Chaque type s'active séparément ; tous sont désactivés par défaut
- **Parcours d'apprentissage** — checklist ordonnée pour les nouveaux : vidéo → placements → macro → mitigation
- **Thèmes** — sept thèmes d'extension, chacun avec son fond
- **Une seule échelle de cinq couleurs partout** (`src/lib/perf-tone.ts`) — bon = emerald → lime → amber → orange → rose = mauvais. La même échelle sert aux PV restants, aux morts, aux barres de progression, aux symboles de présence et aux verrous hebdomadaires. ⚠ **La couleur ne porte jamais le sens à elle seule** (un chiffre ou un symbole l'accompagne toujours)

### Pour les administrateurs

Dans les paramètres (⚙️) et dans le menu de maintenance de la liste des contenus. Seuls les administrateurs les voient.

- **État des tâches automatiques** — dernière exécution et résultat des tâches quotidiennes et horaires (import Discord, synchro FFLogs, instantané du planning, rappels de présence, avis de séance confirmée). La première exécution qui passe en échec peut être signalée sur Discord
- **Journal des écrans d'erreur** — quand l'écran d'erreur s'affiche, la page, l'erreur et les pages ouvertes juste avant sont conservées, des plus récentes aux plus anciennes, 30 entrées au plus pendant 30 jours (on ne garde pas de qui venait l'écran)
- **Textes des notifications** — écrivez vos propres textes pour les rappels et les avis de séance (avec la liste des variables ; vider le champ rétablit le texte par défaut)
- **Export et import** — exportez chaque type de données en JSON. Avant l'import, voyez combien de lignes seraient ajoutées / modifiées / déjà identiques ; les lignes identiques ne sont pas réécrites
- **Réinitialiser toutes les données** — choisissez d'abord s'il faut aussi effacer les paramètres ainsi que les rapports exclus et les rapprochements de présence (il faut taper `INITIALIZE`)
- **Menu de maintenance** — lancez sur-le-champ l'import Discord, la récupération des infos vidéo, le recalcul des dates de clear, la récupération des miniatures et l'import de playlists YouTube
- **Import manuel de rapports FFLogs** — collez une URL et attribuez-la à un contenu. Les rapports indésirables peuvent être exclus, et l'exclusion peut être levée plus tard

---

## Installation (résumé, 20–40 minutes)

**Vous ne collectez que six valeurs à la main** (cinq obligatoires + l'ID du rôle admin). Le détail écran par écran est dans le [guide anglais](docs/setup.en.md).

> ⚠ Au moment du fork, **changez le nom par défaut du dépôt, `raid-repository`** (par ex. `pandora-raid` ou `tuesday-night-raid`). Avec le nom par défaut, votre fork est impossible à distinguer des autres. Ce nom devient aussi le nom par défaut du projet Vercel.

### 1. Collecter six valeurs (dans le navigateur)

| # | Valeur | Où |
|---|---|---|
| 1–3 | **Project URL** / **anon** / **service_role** Supabase | Créer un projet sur [Supabase](https://supabase.com) → Settings → API |
| 4 | **Jeton du bot** Discord | [Developer Portal](https://discord.com/developers/applications) → Bot → Reset Token (**activer SERVER MEMBERS INTENT**) |
| 5 | **ID du serveur** Discord | Discord (mode développeur) → clic droit sur le serveur |
| 6 | **ID du rôle admin** (`DISCORD_ADMIN_ROLE_IDS`) | Discord → Paramètres du serveur → Rôles → clic droit → Copier l'identifiant du rôle. **Sans cette valeur, personne ne peut modifier le contenu ni les paramètres** |

Trois choses de plus dans le navigateur :

- Inviter le bot sur votre serveur (Developer Portal → **OAuth2 → URL Generator** → Scopes `bot`). **Si le bot n'est pas sur le serveur, personne ne peut se connecter**
- Ajouter `https://<project ref>.supabase.co/auth/v1/callback` dans Discord **OAuth2 → Redirects**
- Activer **Authentication → Providers → Discord** dans Supabase et y coller le Client ID / Secret

### 2. Configuration et base de données (commandes)

**Forkez** ce dépôt, puis clonez votre fork :

```bash
git clone https://github.com/<vous>/<votre-fork>.git
cd <votre-fork>
npm install
npm run setup
```

Le script valide chaque valeur à la saisie, écrit `.env.local`, **génère** les valeurs qui n'ont besoin que d'être aléatoires, guide la **création des tables**, puis lance le diagnostic.

### 3. Déployer, puis enregistrer l'URL de retour

Dans [Vercel](https://vercel.com/new), **Add New → Project**, importez **votre propre fork**, collez tout le contenu de `.env.local` dans **Environment Variables**, puis déployez (y compris `CRON_SECRET`, `SECRET_ENCRYPTION_KEY` et `DISCORD_ADMIN_ROLE_IDS` ; détails à l'étape 6 du [guide](docs/setup.en.md#6-deploy-to-vercel-5-min)). ⚠ Ne collez pas les lignes `DEV_AUTH_BYPASS` / `PUBLIC_DEMO_MODE`.

Une fois le domaine attribué, renseignez dans **Supabase → Authentication → URL Configuration** la Site URL et les Redirect URLs (`https://<votre domaine>/auth/callback` et `http://localhost:3000/auth/callback`). **Sans cette étape, la connexion ne revient pas sur le site.**

```bash
npm run doctor -- --url https://<votre domaine>
```

### En cas de problème

```bash
npm run doctor
```

Il appelle réellement les API pour vérifier : variables d'environnement, accès à Supabase, application du schéma, activation de la connexion Discord, validité du jeton et présence du bot sur le serveur, et si **SERVER MEMBERS INTENT** est bien actif — avec la correction à faire pour chaque `❌`.

---

## Technique

Next.js 16 + React 19 + Tailwind CSS v4 · Supabase (Postgres + Realtime + RLS) · shadcn/ui + Base UI · Vercel (déploiement auto depuis `main`, Cron Jobs).

### Quatre couches de défense

1. **Proxy** — la porte OAuth Discord ; les non-membres du serveur ne passent pas
2. **Page** — visibilité selon le rôle
3. **Server Action** — chaque écriture revérifie le statut admin
4. **RLS** — la base applique la même règle (contourner l'application n'y change rien)

Les jetons FFLogs sont chiffrés en AES-256-GCM.

---

## Développement local

```bash
npm install
npm run setup   # la première fois (crée .env.local)
npm run dev
```

Ouvrez http://localhost:3000 (le terminal affiche `127.0.0.1`, mais l'URL de retour de la connexion est enregistrée pour `localhost` : ouvrez donc `localhost`).

| Commande | Rôle |
|---|---|
| `npm run setup` | Installation interactive (`.env.local` → schéma → diagnostic) |
| `npm run doctor` | Diagnostic de la configuration ; avec `-- --url https://…`, vérifie aussi un déploiement |
| `npm run dev` | Serveur de développement (lié à `127.0.0.1`, donc accessible depuis cet ordinateur seulement : `DEV_AUTH_BYPASS` vous rend admin, les autres appareils du même Wi-Fi restent donc à l'écart) |
| `npm run build` | Build de production |
| `npm run lint` | ESLint |

`scripts/check-*.mjs` sont des vérifications de fonctions pures et de contrats ; la CI les exécute toutes.

---

## Documentation

| Fichier | Contenu |
|---|---|
| [`docs/setup.en.md`](docs/setup.en.md) | **Guide d'installation complet** et dépannage (anglais) |
| [`docs/backlog.md`](docs/backlog.md) | Travail restant (japonais) |
| [`docs/guides/discord-setup.md`](docs/guides/discord-setup.md) | Organisation des salons Discord recommandée (japonais) |
| [`docs/guides/log-runner.md`](docs/guides/log-runner.md) | Notes pour la personne qui enregistre les journaux (japonais) |
| [`docs/demo-site.md`](docs/demo-site.md) | Construction du site de démo (**inutile pour vous**) |
| [`docs/release-notes/`](docs/release-notes/) | Détail de chaque version (les résumés d'une ligne affichés dans l'app sont dans `src/lib/changelog.ts`) |
| [`.env.local.example`](.env.local.example) | Toutes les variables d'environnement, commentées |

---

## Identité visuelle

Les logos sont dans `public/brand/`. Dans `logo-mark.svg`, le cristal est le réceptacle de ce que le groupe a appris, et les huit points qui l'entourent sont l'équipe de huit : deux tanks en haut (bleu), deux soigneurs en bas (vert), quatre DPS sur les côtés (rouge). `logo-wordmark-dark.svg` / `logo-wordmark-light.svg` sont les versions avec le nom pour fonds sombres et clairs ; l'en-tête de ce README bascule automatiquement. La même marque sert de favicon, d'icône d'écran d'accueil iOS, d'écran de connexion et d'écran de démarrage à froid.

`social-preview.png` (1280×640) est l'image que GitHub affiche sur la carte du dépôt. **Téléversez-la à la main depuis Settings → Social preview** — l'API GitHub ne permet pas de la définir.

---

## Licence

MIT

Les polices de `src/app/fonts/` (Geist, JetBrains Mono, Orbitron) sont sous SIL Open Font License 1.1 (voir le `OFL-*.txt` de chaque police).
