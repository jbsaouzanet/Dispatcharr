#!/bin/bash
# Copie les vidéos terminées de Dispatcharr dans le dossier synchronisé par Koofr.
# Ne supprime jamais rien. Un fichier retiré de Koofr n'est pas renvoyé.
koofr="${KOOFR_ROOT:-$HOME/Koofr}"
state="${KOOFR_STATE:-$HOME/Library/Application Support/Dispatcharr-Koofr}"
downloads="${DOWNLOADS_DIR:-$HOME/Movies/Dispatcharr}"
recordings="${RECORDINGS_DIR:-$HOME/Movies/Dispatcharr-enregistrements}"

[ -d "$koofr" ] || exit 0
mkdir -p "$state" || exit 1
sent="$state/envoyes.txt"
touch "$sent"

send() { # dossier source, nom du dossier dans Koofr
    [ -d "$1" ] || return 0
    # Fichiers cachés et dossiers .dvr_* exclus ; un fichier modifié depuis
    # moins de 5 minutes est peut-être encore en cours d'écriture.
    find "$1" -name '.*' -prune -o -type f ! -name '*.part' -mmin +5 -print0 |
        while IFS= read -r -d '' source; do
            relative="${source#"$1"/}"
            key="$2/$relative|$(stat -f '%z|%m' "$source")"
            grep -qxF -- "$key" "$sent" && continue
            target="$koofr/Dispatcharr/$2/$relative"
            temp="$(dirname "$target")/.envoi-en-cours"
            mkdir -p "$(dirname "$target")" || continue
            # -c : clone APFS, sans occuper la place une seconde fois.
            if cp -c "$source" "$temp" && mv -f "$temp" "$target"; then
                printf '%s\n' "$key" >> "$sent"
                echo "$(date '+%F %T') envoyé : $2/$relative"
            else
                rm -f "$temp"
                echo "$(date '+%F %T') échec : $2/$relative" >&2
            fi
        done
}

send "$downloads" "Téléchargements"
send "$recordings" "Enregistrements"
