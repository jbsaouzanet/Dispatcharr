#!/bin/bash
# Test de ouvrir-dossier.sh avec une fausse commande « open ».
here="$(cd "$(dirname "$0")" && pwd)"
t="$(cd "$(mktemp -d)" && pwd -P)"
trap 'rm -rf "$t"' EXIT
export HOME="$t/home" OPEN_CMD="$t/open"
printf '#!/bin/bash\nprintf "%%s|" "$@" >> "%s/calls"\n' "$t" > "$OPEN_CMD"
chmod +x "$OPEN_CMD"
rec="$HOME/Koofr/Dispatcharr/Enregistrements"
mkdir -p "$rec/TV/Match été" "$HOME/Movies/Dispatcharr" "$HOME/Secret"
touch "$rec/TV/Match été/a b.mkv" "$HOME/Secret/x"
ln -s "$HOME/Secret" "$rec/lien"
fail=0
check() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fail=1; fi; }
ask() { rm -f "$t/calls"; /bin/bash "$here/ouvrir-dossier.sh" "dispatcharr-dossier://ouvrir/$1" 2>/dev/null; got="$(cat "$t/calls" 2>/dev/null)"; }

ask 'enregistrements/koofr/TV/Match%20%C3%A9t%C3%A9/a%20b.mkv'
check "fichier montré dans le Finder" '[ "$got" = "-R|$rec/TV/Match été/a b.mkv|" ]'
ask 'enregistrements/koofr/TV/Match%20%C3%A9t%C3%A9/parti.mkv'
check "fichier absent : son dossier" '[ "$got" = "-R|$rec/TV/Match été|" ]'
ask 'telechargements/'
check "dossier des téléchargements non déplacés" '[ "$got" = "-R|$HOME/Movies/Dispatcharr|" ]'
ask 'enregistrements/koofr/%2E%2E/%2E%2E/%2E%2E/Secret/x'
check "remontée refusée" '[ -z "$got" ]'
ask 'enregistrements/koofr/lien/x'
check "lien sortant refusé" '[ -z "$got" ]'
ask 'ailleurs/Secret/x'
check "zone inconnue refusée" '[ -z "$got" ]'
rm -f "$t/calls"; /bin/bash "$here/ouvrir-dossier.sh" "file:///etc" 2>/dev/null
check "autre adresse refusée" '[ ! -e "$t/calls" ]'
exit $fail
