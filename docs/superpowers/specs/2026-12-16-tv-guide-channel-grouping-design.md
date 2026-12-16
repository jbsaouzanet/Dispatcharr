# Regroupement des variantes de qualité dans le TV Guide

**Date :** 2026-12-16  
**Statut :** Prêt pour validation utilisateur

---

## 1. Intention et contexte

Dans le TV Guide (`/guide`), les playlists IPTV exposent souvent plusieurs chaînes distinctes pour une même chaîne réelle selon la qualité ou le codec : par exemple `beIN Sports 1 SD`, `beIN Sports 1 HD`, `beIN Sports 1 FHD`, `beIN Sports 1 H265`, `beIN Sports 1 UHD`.

Aujourd'hui ([Guide.jsx](file:///Users/jb/Documents/GitHub/Dispatcharr/frontend/src/pages/Guide.jsx), [GuideRow.jsx](file:///Users/jb/Documents/GitHub/Dispatcharr/frontend/src/components/GuideRow.jsx), [guideUtils.js](file:///Users/jb/Documents/GitHub/Dispatcharr/frontend/src/utils/guideUtils.js)) :
- `/api/channels/channels/summary/` renvoie chaque variante comme une chaîne indépendante (`id`, `uuid`, `name`, `logo_id`, `channel_number`, `epg_data_id`, `channel_group_id`).
- `buildChannelIdMap` et `mapProgramsByChannel` dupliquent exactement les mêmes programmes sur toutes les chaînes partageant le même `tvg_id`.
- Le guide affiche donc 5 lignes identiques pour *beIN Sports 1*, encombrant la navigation et diluant la lisibilité.

**Objectif :** n'afficher qu'**une seule ligne** par chaîne logique dans le TV Guide, tout en permettant à l'utilisateur de choisir facilement la variante de qualité souhaitée pour **Watch Live** et **Record**.

---

## 2. Objectifs, non-objectifs et anti-objectifs

### Objectifs
- Regrouper les variantes de qualité d'une même chaîne en une seule ligne dans le TV Guide.
- Offrir une UX fluide sans pop-up superflue :
  - **Clic sur un programme** → ouvre `ProgramDetailModal` avec un sélecteur de qualité intégré (pills `UHD`, `FHD`, `H265`, `HD`, `SD`, etc.) qui pilote **Watch Live** et **Record**.
  - **Clic sur le logo d'une chaîne regroupée** → ouvre un popover/menu compact listant les variantes pour lancer **Watch Live** sur la qualité voulue (les chaînes sans variante continuent de lancer le live directement au clic).
- Mémoriser localement la dernière/meilleure qualité sélectionnée par groupe (et le toggle d'activation du regroupement).
- Préserver la compatibilité avec les filtres (recherche, groupe, profil, presets), la recherche de programmes (`ProgramSearchModal`), l'agenda 7 jours (`ChannelScheduleModal`), et les enregistrements/règles séries.

### Non-objectifs
- Fusionner les chaînes côté base de données ou modifier le modèle `Channel` / les streams backend.
- Modifier l'API `/api/channels/channels/summary/` ou `/api/epg/grid/`.
- Regrouper des chaînes réellement différentes (ex. `beIN Sports 1` et `beIN Sports 2`, ou `Canal+` et `Canal+ Sport`).

### Anti-objectifs
- Imposer une pop-up intermédiaire supplémentaire avant d'accéder aux détails d'un programme.
- Perdre la possibilité de voir les lignes séparées (un toggle dans la barre d'outils doit permettre de désactiver le regroupement à tout moment).
- Programmer un enregistrement sur une mauvaise variante (ex. `SD` au lieu de la qualité `H265` ou `UHD` choisie par l'utilisateur).

---

## 3. Contraintes techniques

- Les données disponibles dans le TV Guide proviennent de `/api/channels/channels/summary/` (`id`, `uuid`, `name`, `logo_id`, `channel_number`, `epg_data_id`, `channel_group_id`) et du store `useEPGsStore` (`tvgsById`, `epgs`).
- Le guide utilise `react-window` (`VariableSizeList`) avec hauteur fixe par ligne (`PROGRAM_HEIGHT = 90`).
- Le frontend utilise Mantine (`@mantine/core`), `lucide-react`, et `useBrowserStorage` (`readStoredJSON` / `writeStoredJSON`) pour les préférences locales.
- Les enregistrements créés via `recordOne` envoient `channel: String(channel.id)` à `/api/channels/recordings/` ; les règles séries (`saveSeriesRule`) utilisent `program.tvg_id` et `tvgsById[channel.epg_data_id]?.epg_source`.

---

## 4. Approches étudiées

1. **Approche A (Retenue) — Regroupement frontend par nom normalisé + EPG (`guideUtils.js` / `Guide.jsx`)**
   - Utilise les chaînes déjà chargées côté frontend sans changement API.
   - Normalise les noms en retirant les tags/tokens de qualité et codecs, regroupe les variantes compatibles, conserve un toggle réversible et mémorise les préférences en `localStorage`.
   - *Compromis* : rapide, zéro impact backend, mais repose sur des règles de normalisation côté frontend.
2. **Approche B — Regroupement frontend strict par `epg_data_id` / `tvg_id` uniquement**
   - *Écartée* : échoue dès qu'une variante n'a pas d'EPG ou utilise un autre flux EPG, et ne fournit pas de détection claire des labels de qualité.
3. **Approche C — Regroupement côté backend sur `/api/channels/channels/summary/`**
   - *Écartée* : modifie inutilement un contrat API critique alors que le frontend possède déjà toutes les informations nécessaires.

---

## 5. Architecture et design détaillé

### 5.1 Détection de qualité et normalisation (`frontend/src/utils/guideUtils.js`)

Créer des fonctions pures et testées unitairement :

1. **`extractChannelQuality(channelName)`** :
   - Détecte les marqueurs de qualité/codec courants (insensible à la casse, sur frontières de mots ou entre crochets/parenthèses) :
     - Tokens reconnus et ordre de priorité par défaut (du plus élevé au plus bas) :
       1. `4K` / `UHD` (rank 5)
       2. `FHD` / `1080P` (rank 4)
       3. `H265` / `H.265` / `HEVC` (rank 3 — ou combiné avec résolution si présent, ex. `FHD H265`, `4K HEVC`)
       4. `HD` / `720P` (rank 2)
       5. `SD` (rank 1)
       6. Standard / sans marqueur explicite (rank 0)
     - Tags complémentaires conservés en libellé secondaire si distinctifs (`VIP`, `BACKUP`, `RAW`, `50FPS`, `60FPS`, etc.).
   - Retourne `{ label, rank, baseName }` :
     - `baseName` (clé de regroupement normalisée) : supprime les crochets `[...]`, marqueurs de qualité/codec ci-dessus, ponctuation/séparateurs résiduels (`-`, `|`, `:`), normalise les espaces et la casse, **tout en conservant les préfixes pays** (`FR | `, `UK | `, etc. — *choix technique*) et **les numéros de chaîne** (`beIN Sports 1` ≠ `beIN Sports 2`, `1` ≠ `2`) pour éviter de fusionner des chaînes de pays différents quand le filtre groupe est sur `All`.
     - `label` : libellé lisible pour les pills/badges (ex. `UHD`, `FHD`, `H265`, `FHD H265`, `HD`, `SD`, ou `Std` / numéro de chaîne si aucune étiquette détectée mais plusieurs variantes).

2. **`groupGuideChannels(channels, tvgsById, epgs, { enabled = true, preferredVariants = {} })`** :
   - Si `!enabled`, retourne chaque chaîne telle quelle avec `variants: [channel]`, `isGroup: false`, `representative: channel`.
   - **Critère de regroupement** :
     - **Exclusion EPG dummy (*choix technique*) :** les chaînes utilisant une source EPG `dummy` (`epgSource?.source_type === 'dummy'`) génèrent un guide unique par `channel.uuid` et ne sont **jamais** regroupées avec d'autres chaînes.
     - Deux chaînes (non-dummy) appartiennent au même groupe si elles ont la **même clé `baseName` non vide** ET une **compatibilité EPG** :
       - Même `tvg_id` effectif, **OU**
       - L'une des variantes a un `epg_data_id` et l'autre n'en a pas (ex. `beIN Sports 1 H265` sans EPG regroupée avec `beIN Sports 1 HD` qui a l'EPG), **OU**
       - Aucune n'a d'EPG mais elles partagent le même `baseName` (y compris entre groupes distincts lorsque le filtre groupe est sur `All`).
     - Garde-fou anti-collision : si deux chaînes ont le même `baseName` mais deux `tvg_id` *réguliers* explicitement différents (et non vides), on **ne les fusionne pas** afin d'éviter toute fusion erronée.
     - Si deux variantes d'un même groupe ont des `channel_group_id` différents alors que l'utilisateur filtre déjà par groupe (`filterGuideChannels`), le filtrage s'applique **avant** le regroupement (donc seules les variantes présentes dans le groupe/profil filtré apparaissent).
   - **Choix de la chaîne représentative et stabilité de la ligne (*choix technique*)** :
     - Tri des `variants` par :
       1. `quality.rank` décroissant (`4K/UHD` > `FHD` > `H265` > `HD` > `SD` > `Std`)
       2. Présence d'un `epg_data_id`
       3. `channel_number` croissant
     - **Identité canonique stable :** la ligne dans la grille conserve toujours une identité canonique stable (`groupKey` utilisé comme `itemKey` de `VariableSizeList`, logo/numéro/ordre de tri basés sur la variante canonique avec EPG+logo, et `epgChannel` pointant vers la variante portant l'EPG).
     - `preferredVariantByGroup` n'altère donc ni le tri ni le `channel.id` utilisé pour `ChannelScheduleModal`, mais pré-sélectionne la qualité favorite dans `ProgramDetailModal`, la surligne dans le popover du logo, et s'affiche via un badge discret sur `GuideRow`.
     - Chaque entrée du groupe contient :
       - `groupKey` (`baseName` + éventuel discriminateur `tvg_id`).
       - `canonicalChannel` (variante canonique avec EPG et logo pour l'affichage stable et l'EPG 7 jours).
       - `preferredChannel` (variante mémorisée dans `preferredVariantByGroup`, ou `variants[0].channel` par défaut).
       - `variants`: liste ordonnée `{ channel, qualityLabel, qualityRank }`.
       - `variantChannelIds`: liste des IDs de chaînes du groupe.
   - **Héritage EPG sur la ligne regroupée** :
     - Dans `programsByChannelId`, les programmes affichés pour la ligne regroupée proviennent du premier variant du groupe qui possède des programmes (ou de `canonicalChannel`), afin qu'une variante sans EPG bénéficie automatiquement du guide du groupe.

### 5.2 Persistance locale (`frontend/src/utils/guideVariantPrefs.js`)

Utiliser `readStoredJSON` / `writeStoredJSON` (même pattern que [guideFilterPresets.js](file:///Users/jb/Documents/GitHub/Dispatcharr/frontend/src/utils/guideFilterPresets.js)) :
- `tvGuide.groupVariants` (boolean, défaut `true`) : état du toggle de regroupement.
- `tvGuide.preferredVariantByGroup` (`Record<groupKey, channelId>`) : dernière qualité choisie par l'utilisateur pour un groupe donné.

### 5.3 Barre d'outils du TV Guide (`frontend/src/pages/Guide.jsx`)

- Ajouter un `Switch` (ou bouton toggle compact) **"Group qualities"** (activé par défaut) dans la barre de filtres de `Guide.jsx`.
- Mettre à jour le compteur de chaînes à droite des filtres :
  - Ex. `42 channels` (ou `42 channels (118 streams/variants)` au survol/tooltip quand le regroupement masque des doublons).
- Mettre à jour `channelGroupByChannelId` (Map `channelId -> groupedChannelEntry`) pour que tout clic venant du guide, de `ProgramSearchModal` ou de `ChannelScheduleModal` connaisse le groupe de variantes associé.

### 5.4 Ligne chaîne dans le guide (`frontend/src/components/GuideRow.jsx`)

- **Apparence de la colonne gauche (logo + numéro)** :
  - Affiche le logo et le numéro de `canonicalChannel` (identité stable, sans saut ni re-tri lors d'un changement de qualité).
  - Si `variants.length > 1`, afficher un petit badge discret (ex. en haut à droite du bloc logo : la qualité favorite active `H265` ou `5x` avec un tooltip listant les qualités disponibles `UHD · FHD · H265 · HD · SD`).
- **Clic sur le logo (`handleLogoClick`)** :
  - Si `variants.length <= 1` : comportement actuel inchangé (lancement immédiat du lecteur live).
  - Si `variants.length > 1` : ouvre un `Menu` / `Popover` Mantine ancré sur la colonne logo listant chaque variante :
    - Badge qualité (`UHD`, `FHD`, `H265`, `HD`, `SD`…) + numéro de chaîne + nom complet de la variante.
    - Indicateur visuel sur la qualité mémorisée/active.
    - Clic sur une variante → mémorise cette qualité pour le groupe et lance `showVideo(getShowVideoUrl(variant.channel, env_mode), 'live', { name: variant.channel.name })`.
- **Indicateur d'enregistrement sur les blocs programme (`Guide.jsx`)** :
  - Aujourd'hui `recordingsByProgramId` indexe par `program.id` ; si un enregistrement existe pour ce programme sur une des variantes du groupe, la pastille rouge s'affiche sur la carte programme.

### 5.5 Sélecteur intégré dans `ProgramDetailModal` (`frontend/src/components/ProgramDetailModal.jsx`)

- Ajouter des props optionnelles rétrocompatibles :
  - `variants` (`Array<{ channel, qualityLabel, qualityRank }>`, défaut `[]` — si vide ou 1 seul élément, l'UI reste identique à aujourd'hui).
  - `selectedChannelId` / `onSelectChannel` (état initialisé sur la qualité préférée du groupe ou `channel.id`, avec callback pour mémoriser la préférence dans `Guide.jsx`).
  - `recording` (existant) : vérifier si `recording?.channel` correspond à la variante sélectionnée ou à une autre variante du groupe.
- **UI du sélecteur** (placé juste au-dessus des boutons **Watch Live** / **Record**) :
  - Si `variants.length > 1`, afficher une rangée compacte de boutons/pills (`SegmentedControl` ou `Group` de `Button` compacts) représentant chaque qualité disponible (`UHD`, `FHD`, `H265`, `HD`, `SD`…), avec tooltip du nom complet et numéro de la chaîne.
  - Le titre du modal affiche le numéro et le nom de la variante **actuellement sélectionnée** (ex. `104 - beIN Sports 1 FHD`).
  - Cliquer sur une pill :
    - Met à jour `activeChannel` (et mémorise cette qualité comme préférée pour ce groupe).
    - **Watch Live** lance `showVideo(...)` sur `activeChannel`.
    - **Record** appelle `onRecord(program, activeChannel)` afin que `openRecordChoice(program, activeChannel)` et `ProgramRecordingModal` ciblent exactement la qualité sélectionnée.
  - **Règles de série et enregistrements (`Guide.jsx` / `ProgramRecordingModal.jsx`)** :
    - `recordOne(program, recordChoiceChannel)` cible déjà `channel: String(recordChoiceChannel.id)`.
    - **Décision produit :** `saveSeriesRule` épingle également `channel_id: recordChoiceChannel.id` lors de la création/mise à jour d'une règle (*Every episode* / *New episodes only*), et pré-remplit `channel_id` dans `initialRule` pour *Customize rule...* (afin que l'enregistrement de série cible la qualité choisie plutôt que la chaîne au plus petit numéro).
    - Si la variante choisie n'a pas d'`epg_data_id` propre, `openRecordChoice`, `saveSeriesRule` et `<ProgramRecordingModal epgSourceId>` héritent de l'`epg_source` depuis la variante du groupe qui porte l'EPG (`canonicalChannel`).
  - Si un enregistrement actif existe déjà sur une autre variante du groupe, afficher une petite mention informative (ex. `Scheduled on beIN Sports 1 HD`).

### 5.6 Modales connexes (`ProgramSearchModal`, `ChannelScheduleModal`, `ProgramRecordingModal`)

- Dans `Guide.jsx` :
  - `ProgramDetailModal` reçoit `onRecord={(prog, targetChannel) => openRecordChoice(prog, targetChannel || selectedChannel)}` et `variants={activeVariants}`.
  - Quand `ProgramSearchModal` ou `ChannelScheduleModal` ouvre `ProgramDetailModal`, `Guide.jsx` résout automatiquement `variants` et `preferredChannel` depuis `channelGroupByChannelId`.
- **Adaptation de `ProgramSearchModal` et `ChannelScheduleModal` (*choix technique*)** :
  - Dans `ChannelScheduleModal`, `scheduleChannel` utilise la variante portant l'EPG (`canonicalChannel`) pour charger le planning 7 jours sans erreur.
  - Dans `ProgramSearchModal`, lorsque le regroupement est actif :
    - Le sélecteur de chaîne (`<Select>`) propose les chaînes regroupées (sans doublons SD/HD/FHD/UHD) en envoyant l'`id` de la variante portant l'EPG à `API.searchPrograms`.
    - Les boutons **Record** directs dans `ProgramSearchModal` et `ChannelScheduleModal` ciblent la variante favorite/représentative du groupe (`preferredChannel`) plutôt qu'une variante arbitraire (`channels[0]`).

---

## 6. Ce qui est laissé à l'implémentation

- Détails précis de style CSS/Mantine des pills de qualité (couleurs de badges par qualité, ex. violet/or pour `4K/UHD`, bleu pour `FHD`, cyan pour `H265`, vert/gris pour `HD/SD`) et comportement responsive dans la colonne `CHANNEL_WIDTH` (`120px`).
- Gestion des cas limites de libellés lorsque deux variantes ont la même étiquette qualité détectée (ex. `beIN Sports 1 HD` et `beIN Sports 1 HD Backup` → fallback différenciateur avec nom court ou numéro de chaîne).

---

## 7. Stratégie de test

- **Tests unitaires (`frontend/src/pages/__tests__/guideUtils.test.js`)** :
  - `extractChannelQuality` (SD, HD, FHD, H265/HEVC, UHD/4K, combinaisons comme `FHD H265`, conservation des numéros de chaîne `beIN 1` vs `beIN 2`, préfixes pays `FR |`, crochets `[HEVC]`).
  - `groupGuideChannels` : regroupement avec même `tvg_id`, regroupement quand une variante n'a pas d'EPG, non-regroupement quand deux `tvg_id` réguliers diffèrent, gestion des EPG `dummy`, ordre de tri des variantes, sélection de la variante préférée, mode désactivé (`enabled: false`).
- **Tests composants** :
  - `GuideRow.test.jsx` : affichage du badge de variantes, clic direct si 1 variante, ouverture du menu de sélection et lancement live sur la variante choisie si >1 variante.
  - `ProgramDetailModal.test.jsx` : affichage des pills uniquement si `variants.length > 1`, changement de titre/chaîne active au clic sur une pill, `Watch Live` et `Record` appelés avec la variante sélectionnée.
  - `Guide.test.jsx` : toggle "Group qualities", mise à jour du nombre de lignes affichées, persistance `localStorage`.
