#!/bin/bash
# Montre dans le Finder un fichier de Dispatcharr, à partir d'un lien
# dispatcharr-dossier://ouvrir/<zone>/<chemin>. N'importe quelle page web peut
# fabriquer ce lien : rien n'est jamais ouvert ni exécuté (« open -R » montre
# seulement), et rien hors des dossiers de Dispatcharr.
request="${1#dispatcharr-dossier://ouvrir/}"
[ "$request" != "$1" ] || exit 1
case "$request" in *\\*) exit 1 ;; esac
decoded="$(printf '%b' "${request//%/\\x}")"
zone="${decoded%%/*}"
relative="${decoded#*/}"
case "/$relative/" in */../*) exit 1 ;; esac

case "$zone" in
    telechargements) name="Téléchargements" local_root="$HOME/Movies/Dispatcharr" ;;
    enregistrements) name="Enregistrements" local_root="$HOME/Movies/Dispatcharr-enregistrements" ;;
    *) exit 1 ;;
esac
case "$relative" in
    koofr | koofr/*)
        root="$HOME/Koofr/Dispatcharr/$name"
        relative="${relative#koofr}"
        relative="${relative#/}"
        ;;
    *) root="$local_root" ;;
esac

target="$root${relative:+/$relative}"
target="${target%/}"
[ -e "$target" ] || target="$(dirname "$target")"
[ -e "$target" ] || exit 1
# Résout les liens symboliques avant de vérifier qu'on reste dans la racine.
real_root="$(cd -P "$root" 2>/dev/null && pwd)" || exit 1
real_parent="$(cd -P "$(dirname "$target")" 2>/dev/null && pwd)" || exit 1
real="$real_parent/$(basename "$target")"
[ -L "$real" ] && exit 1
if [ "$target" != "$root" ]; then
    case "$real" in "$real_root"/*) ;; *) exit 1 ;; esac
fi
"${OPEN_CMD:-/usr/bin/open}" -R "$real"
