# Backlog — Nouvelles idées

> Idées enregistrées pour implémentation ultérieure (aucune modification de code appliquée pour l'instant).

---

## 1. TV Guide : sauvegarde et resélection rapide des filtres

### Contexte actuel
Dans `frontend/src/pages/Guide.jsx`, le TV Guide gère trois filtres en état local :
- Recherche par nom de chaîne (`searchQuery`)
- Filtre par groupe (`selectedGroupId`)
- Filtre par profil (`selectedProfileId`)

Ces filtres sont perdus lors de la navigation ou du rechargement et doivent être resélectionnés manuellement à chaque visite.

### Comportement souhaité
- **Contenu d'un preset** : mémoriser les 3 champs ensemble (`searchQuery`, `selectedGroupId`, `selectedProfileId`) sous un nom choisi par l'utilisateur.
- **Accès rapide** : afficher les presets sous forme de boutons / puces (chips) 1-clic dans la barre d'outils du TV Guide (`Filter controls`) pour basculer instantanément d'un ensemble de filtres à un autre.
- **Gestion simple** : bouton pour sauvegarder les filtres actifs en preset, possibilité de supprimer (et éventuellement renommer) un preset, mise en évidence du preset actif.
- **Stockage** : persistance côté navigateur dans `localStorage`.

### Pistes techniques
- Extraire un petit helper/hook dédié pour la lecture/écriture des presets dans `localStorage` (avec validation des `groupId` / `profileId` si un groupe ou profil n'existe plus).
- Ajouter la rangée de puces dans `frontend/src/pages/Guide.jsx` sans casser le comportement de `Clear Filters` ni la restauration du scroll.

---

## 2. Gestion de session unique (`max_streams = 1`) avec enregistrement en cours ou programmé (VOD & Live)

### Contexte actuel
Les comptes/profils M3U disposent d'une limite `max_streams` gérée via le pool de connexions Redis (`apps/m3u/connection_pool.py`, `reserve_profile_slot` / `release_profile_slot`), partagée entre :
- Les enregistrements TV programmés / en cours (`Recording` dans `apps/channels/tasks.py`)
- La lecture Live stream (`apps/proxy/live_proxy/` et `apps/channels/models.py`)
- La lecture VOD (`apps/proxy/vod_proxy/`)
- Les téléchargements VOD hors ligne (`VodDownload` dans `apps/downloads/tasks.py`)

Actuellement, un téléchargement VOD ou une lecture peut occuper l'unique session (`max_streams = 1`) au moment où un enregistrement DVR doit démarrer, ou bloquer sans visibilité claire côté utilisateur.

### Comportement souhaité

#### A. Priorité DVR vs téléchargements et lectures (VOD & Live)
- **Priorité à l'enregistrement TV (DVR)** :
  - Si un enregistrement DVR est **en cours** ou **programmé prochainement** (dans une fenêtre tampon avant `start_time`), ne pas laisser un téléchargement VOD lui prendre la connexion.
  - Si un téléchargement VOD est **en cours** à l'approche d'un enregistrement programmé : le **mettre en pause** proprement (en conservant le fichier `.part`), libérer le slot fournisseur (`release_profile_slot`), puis **reprendre automatiquement** le téléchargement une fois l'enregistrement terminé.
- **Flux concernés (Live + VOD lecture + VOD téléchargement)** :
  - Prendre en compte la contention sur la session unique pour l'ensemble des usages : lecture Live, lecture VOD et téléchargement hors-ligne VOD.
  - Côté interface, informer clairement l'utilisateur lorsqu'un enregistrement est en cours ou imminent sur un profil à `max_streams = 1` (et éviter les échecs silencieux ou conflits non expliqués).

#### B. Gestion des chevauchements entre enregistrements Live (`max_streams = 1`)
- **Enregistrement déjà prévu avant (chevauchement au début)** :
  - Lorsqu'on sélectionne un live `B` à enregistrer alors qu'un enregistrement `A` déjà programmé (ou en cours) empiète sur son début, **avertir l'utilisateur** du conflit (programme `A`, heure de fin).
  - Options proposées :
    - Toujours : **démarrer `B` après la fin de `A`** (`[end_A + marge, end_B]`).
    - Uniquement si `A` **n'a pas encore commencé** : proposer aussi de **garder `B` en entier et couper la fin de `A`** (`[start_A, start_B - marge]`). Si `A` est déjà en cours, ne pas proposer de le couper.
- **Enregistrement déjà prévu après (chevauchement à la fin)** :
  - Lorsqu'on sélectionne un live `B` à enregistrer qui déborde sur un enregistrement `C` déjà programmé plus tard, **avertir l'utilisateur** du conflit (programme `C`, heure de début).
  - Options proposées :
    - **Terminer `B` avant le début de `C`** (`[start_B, start_C - marge]`), ou
    - **Garder `B` en entier et couper le début de `C`** (`[end_B + marge, end_C]`).
- **Double chevauchement (`A` avant et `C` après)** :
  - Si `A` **n'a pas encore commencé** : proposer d'enregistrer le nouveau stream `B` avec ses **horaires complets** (`[start_B, end_B]`) en **coupant la fin de `A` et le début de `C`** (`end_A = start_B - marge` et `start_C = end_B + marge`) — tout en gardant l'option alternative de n'enregistrer que la fenêtre libre `[end_A + marge, start_C - marge]` si elle est non vide.
  - Si `A` **a déjà commencé** : ne pas proposer de couper `A` ; proposer de démarrer `B` après `A`, puis pour la fin soit d'arrêter `B` avant `C`, soit de couper le début de `C`.
- **Points d'entrée concernés** : programmation depuis le TV Guide ([Guide.jsx](file:///Users/jb/Documents/GitHub/Dispatcharr/frontend/src/pages/Guide.jsx), [ProgramRecordingModal.jsx](file:///Users/jb/Documents/GitHub/Dispatcharr/frontend/src/components/forms/ProgramRecordingModal.jsx)), formulaire manuel ([Recording.jsx](file:///Users/jb/Documents/GitHub/Dispatcharr/frontend/src/components/forms/Recording.jsx)), action rapide ([ChannelsTable.jsx](file:///Users/jb/Documents/GitHub/Dispatcharr/frontend/src/components/tables/ChannelsTable.jsx)) et validation/ajustement côté API ([api_views.py](file:///Users/jb/Documents/GitHub/Dispatcharr/apps/channels/api_views.py)).

### Propositions UX pour les conflits d'enregistrement
1. **Mini-timeline visuelle dans la modale de conflit** :
   - Afficher une petite frise horizontale comparant le programme sélectionné `B`, les enregistrements existants qui chevauchent (`A` / `C`, en orange/rouge) et l'aperçu du résultat selon l'option choisie (ex. `B` entier avec les coupes sur `A`/`C`, ou `B` rogné avec `A`/`C` intacts), avec les durées conservées (ex. `75 min sur 90 min`).
2. **Boutons d'action directe en 1 clic** (sans obliger à saisir des heures à la main) :
   - En double chevauchement (quand `A` n'a pas démarré) : bouton *« Enregistrer [B] en entier (couper fin de [A] et début de [C]) »* et option *« Garder [A] et [C] intacts (fenêtre libre) »*.
   - En chevauchement simple : *« Commencer après [A] »* / *« Garder [B] et couper fin de [A] »* (seulement si `A` non démarré), et *« Terminer avant [C] »* / *« Garder [B] et couper début de [C] »*.
   - Actions secondaires dans la même modale : *« Ajuster manuellement les heures »* (champs début/fin pré-remplis) et *« Remplacer l'enregistrement existant »* (annule le conflit pour garder le nouveau programme entier).
3. **Indicateur préventif directement dans le TV Guide** :
   - Lorsque `max_streams = 1`, signaler sur la grille (bandeau discret / hachurage / icône conflit + infobulle) les plages horaires déjà réservées par un enregistrement sur **toutes** les chaînes, afin de voir les créneaux disponibles avant même d'ouvrir la modale.
4. **Marge technique & multi-profils** :
   - Intégrer les marges DVR (pré/post-enregistrement) et un léger délai de bascule (quelques secondes entre la libération du slot Redis du premier enregistrement et le démarrage du second) pour éviter qu'un recouvrement d'1 seconde ne fasse échouer le suivant.
   - Ne déclencher ces alertes que si les profils éligibles pour la chaîne n'ont plus de session libre sur la plage (si un autre compte/profil libre couvre la chaîne, aucune restriction inutile).

### Décisions validées (exemples / valeurs retenues)
1. **Fenêtre d'anticipation (VOD)** : `5 min` avant un enregistrement DVR programmé, mettre en pause le téléchargement VOD en cours et empêcher le démarrage d'un nouveau jusqu'à la fin du DVR.
2. **Lecture Live / VOD active au moment d'un enregistrement programmé** : avertir et demander confirmation avant de lancer une lecture si un DVR est en cours ou imminent, et couper le stream de lecture si nécessaire au démarrage du DVR pour préserver l'enregistrement.
3. **Cas d'un téléchargement VOD en cours face à une lecture Live/VOD** : le téléchargement VOD cède sa place à la lecture, puis reprend automatiquement dès que la session se libère.
4. **Marge de bascule entre deux enregistrements consécutifs** : tampon de `10 s` (en tenant compte des marges DVR pré/post-enregistrement) entre la fin du premier enregistrement et le début du suivant.
