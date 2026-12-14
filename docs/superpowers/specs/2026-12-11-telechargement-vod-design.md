# Téléchargement des films et séries pour les regarder hors ligne

Date : 2026-12-11. Statut : à valider.

## Intention

Choisir des films ou des épisodes dans Dispatcharr quand internet est là, les
télécharger à l'avance, puis les regarder sans connexion sur le Mac qui héberge
le site.

## Objectifs

- Dans la liste des épisodes d'une série : cocher les épisodes voulus, ou toute
  la saison, ou toute la série, puis les télécharger.
- Sur la fiche d'un film : un bouton « Télécharger ».
- Une page « Téléchargements » qui montre l'avancement.
- Des fichiers lisibles hors ligne dans VLC, depuis le Finder.

## Hors périmètre

- La lecture des fichiers téléchargés dans le navigateur.
- Le téléchargement vers un autre appareil (téléphone, tablette).
- Le téléchargement automatique des nouveaux épisodes.
- Les sous-titres externes et les affiches : seul le fichier vidéo est pris.
- Les chaînes en direct (le DVR s'en charge).

## À éviter

- Dépasser le nombre de connexions autorisé par le fournisseur.
- Laisser un fichier incomplet passer pour un fichier terminé.
- Rendre les mises à jour de Dispatcharr difficiles à reprendre.

## Approches envisagées

| Approche | Avantage | Inconvénient | Décision |
|---|---|---|---|
| Outil en ligne de commande à part | Image officielle conservée | Pas de sélection dans le site | Écartée |
| Bouton et sélection dans le site | Sélection dans la liste des épisodes | Image maison à reconstruire à chaque mise à jour | **Retenue** |
| Plugin | Image officielle conservée | D'après `Plugins.md`, pas d'ajout dans les fiches VOD | Écartée |

## Ce que l'utilisateur voit

Fiche série :

```
[Tout sélectionner (série)]                  [⬇ Télécharger (3)]
Saison 1 | Saison 2
 [x] Ep  Titre            Durée   Date   Action
 [x] 1   ...                             ▶ ⧉ ⬇
 [x] 2   ...                             ▶ ⧉ ⬇
 [ ] 3   ...                             ▶ ⧉ ⬇
```

- La case de l'en-tête coche ou décoche toute la saison affichée.
- La sélection est conservée quand on change de saison.
- La version prise est celle choisie dans « Stream Selection ».
- Un épisode déjà téléchargé ou en file porte une marque et n'est pas
  téléchargé une deuxième fois.

Page « Téléchargements » (menu) : titre, état (en attente, en cours avec
pourcentage, terminé, échec avec raison), taille. Actions : annuler, réessayer,
supprimer le fichier.

## Fonctionnement

- Nouvelle application Django `apps/downloads` : un modèle `VodDownload`
  (film ou épisode, source choisie, état, octets reçus et attendus, chemin,
  erreur), son API et sa tâche de fond. Les modifications du code existant
  restent limitées à des points d'accroche.
- Un seul téléchargement à la fois, dans une file Celery `downloads` dédiée
  (une ligne ajoutée à `docker/uwsgi.ini`).
- La tâche réutilise la sélection de source et la réservation de connexion du
  proxy VOD. Sans connexion libre, elle attend et réessaie.
- Écriture dans un fichier `.part`, renommé seulement quand la taille reçue
  correspond à la taille attendue. Après une coupure, reprise là où elle s'est
  arrêtée si le fournisseur l'accepte, sinon depuis le début.
- Au redémarrage, les téléchargements non terminés sont remis en file.
- Avant de commencer, vérification de l'espace libre ; sinon échec explicite.
- Les identifiants du fournisseur ne sont jamais affichés ni journalisés.

## Fichiers

Le dossier `/data/downloads` du conteneur est relié à `~/Movies/Dispatcharr`.

```
~/Movies/Dispatcharr/Films/Titre (année).mkv
~/Movies/Dispatcharr/Séries/Titre/Saison 02/Titre - S02E01.mkv
```

Les noms sont nettoyés des caractères interdits, et un titre venu du
fournisseur ne peut pas faire écrire hors de ce dossier.

## Installation

- Image construite en local à partir de ce clone (branche dédiée, base
  `v0.34.1` plus trois commits de documentation et d'intégration continue).
- Un fichier `docker/docker-compose.local.yml` qui utilise cette image, garde
  le volume actuel `docker_dispatcharr_data` et ajoute le dossier des films.
- Mettre à jour = récupérer le code amont, rejouer la branche, reconstruire.

## Contraintes

- Seules les sources Xtream Codes proposent de la VOD dans Dispatcharr.
- Avec une seule connexion chez le fournisseur, un téléchargement en cours
  empêche de regarder autre chose en même temps. L'annuler libère la connexion.

## Vérification

- Tests : choix des noms de fichiers, états, reprise, taille incorrecte,
  absence de connexion libre, droits d'accès, sélection dans l'interface.
- Essai réel : télécharger deux épisodes, couper internet, les lire dans VLC.
  Cet essai demande qu'une source Xtream Codes soit configurée.

## Choix faits par Claude (à corriger au besoin)

- Lecture dans VLC plutôt que dans le site.
- Téléchargement réservé aux comptes administrateurs.
- Un téléchargement à la fois.
- Bouton de téléchargement sur chaque épisode, en plus de la sélection.

## Laissé au développeur

Noms des routes de l'API, fréquence de mise à jour de la progression, mise en
forme de la page, délai entre deux essais.
