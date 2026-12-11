#!/bin/bash
# Déplace les vidéos terminées de Dispatcharr dans le dossier synchronisé par
# Koofr, pour qu'il n'en reste qu'un exemplaire sur le Mac, puis indique à
# Dispatcharr où les lire. Dispatcharr décide ce qui est terminé.
PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
koofr="${KOOFR_ROOT:-$HOME/Koofr}"
downloads="${DOWNLOADS_DIR:-$HOME/Movies/Dispatcharr}"
recordings="${RECORDINGS_DIR:-$HOME/Movies/Dispatcharr-enregistrements}"

dispatcharr() {
    if [ -n "$DISPATCHARR_CMD" ]; then
        "$DISPATCHARR_CMD" "$@" </dev/null
    else
        docker exec -w /app dispatcharr python manage.py koofr_offload "$@" </dev/null
    fi
}

say() { echo "$(date '+%F %T') $*"; }

[ -d "$koofr" ] || exit 0
for area in Téléchargements Enregistrements; do
    mkdir -p "$koofr/Dispatcharr/$area" || exit 1
    [ -e "$koofr/Dispatcharr/$area/.dispatcharr" ] || touch "$koofr/Dispatcharr/$area/.dispatcharr"
done

# Dispatcharr arrêté : ne rien déplacer.
list="$(dispatcharr list 2>/dev/null)" || exit 0

tidy() { # retire les dossiers vides entre un fichier parti et sa racine
    local dir
    dir="$(dirname "$1")"
    while [ "$dir" != "$2" ] && rmdir "$dir" 2>/dev/null; do
        dir="$(dirname "$dir")"
    done
}

printf '%s\n' "$list" | while IFS=$'\t' read -r tag kind id relative; do
    [ "$tag" = OFFLOAD ] || continue
    case "/$relative/" in */../*) continue ;; esac
    case "$kind" in
        download) base="$downloads" area="Téléchargements" ;;
        recording) base="$recordings" area="Enregistrements" ;;
        *) continue ;;
    esac
    source="$base/$relative"
    target="$koofr/Dispatcharr/$area/$relative"

    if [ -f "$source" ] && [ -f "$target" ]; then
        # Déjà présent dans Koofr : l'original n'est retiré que s'il est identique.
        if ! cmp -s "$source" "$target"; then
            say "différent dans Koofr, laissé en place : $area/$relative"
        elif dispatcharr moved "$kind" "$id"; then
            rm -f "$source" && tidy "$source" "$base"
            say "doublon retiré : $area/$relative"
        fi
    elif [ -f "$source" ]; then
        mkdir -p "$(dirname "$target")" && mv -n "$source" "$target" || continue
        if dispatcharr moved "$kind" "$id"; then
            tidy "$source" "$base"
            say "déplacé : $area/$relative"
        else
            mv -n "$target" "$source"
            say "échec, remis en place : $area/$relative"
        fi
    elif [ -f "$target" ]; then
        dispatcharr moved "$kind" "$id" && say "emplacement noté : $area/$relative"
    fi
done
