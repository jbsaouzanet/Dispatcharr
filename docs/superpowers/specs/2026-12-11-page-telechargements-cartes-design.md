# Page Téléchargements en cartes

**Pourquoi :** le tableau d'un épisode par ligne ne se parcourt pas ; on veut
retrouver une série ou un film comme sur la page VOD et ouvrir son dossier.

## Approuvé
- Une carte par série et une par film, sur le modèle des cartes VOD.
- Fenêtre d'une série : affiche, titre, genre, description, puis les saisons
  téléchargées l'une sous l'autre, chacune avec « Ouvrir le dossier ».
- Une saison se déplie : épisodes avec état, annuler, réessayer, supprimer.
- Carte d'un film : progression, mêmes actions, « Ouvrir le dossier ».
- La carte d'une série signale les téléchargements en cours ou en échec.

## Approches
1. L'API des téléchargements joint à chaque ligne les informations du
   catalogue (retenue : une seule requête, rien à synchroniser).
2. La page interroge l'API VOD pour chaque contenu (trop d'appels).
3. Recopier ces informations dans la table des téléchargements (migration, et
   données qui vieillissent).

## Au choix du développeur
Si le contenu a disparu du catalogue, la carte est construite avec le titre et
le dossier du fichier, sans affiche.
