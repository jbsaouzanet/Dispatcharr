#!/bin/bash
# Test de koofr-sync.sh sur des dossiers temporaires.
here="$(cd "$(dirname "$0")" && pwd)"
t="$(mktemp -d)"
trap 'rm -rf "$t"' EXIT
export KOOFR_ROOT="$t/koofr" KOOFR_STATE="$t/state" DOWNLOADS_DIR="$t/dl" RECORDINGS_DIR="$t/rec"
mkdir -p "$KOOFR_ROOT" "$DOWNLOADS_DIR/Films" "$RECORDINGS_DIR/TV/Match été/.dvr_1_hls"
old() { printf '%s' "$2" > "$1"; touch -t 202001010000 "$1"; }
old "$DOWNLOADS_DIR/Films/Film (2024).mp4" film
old "$DOWNLOADS_DIR/Films/En cours.mp4.part" half
old "$RECORDINGS_DIR/TV/Match été/match.mkv" match
old "$RECORDINGS_DIR/TV/Match été/.dvr_1_hls/seg_0.ts" seg
printf 'writing' > "$RECORDINGS_DIR/TV/Match été/assemblage.mkv"
out="$KOOFR_ROOT/Dispatcharr"
fail=0
check() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fail=1; fi; }
run() { /bin/bash "$here/koofr-sync.sh" >/dev/null; }

run
check "film envoyé" '[ "$(cat "$out/Téléchargements/Films/Film (2024).mp4" 2>/dev/null)" = film ]'
check "enregistrement envoyé" '[ "$(cat "$out/Enregistrements/TV/Match été/match.mkv" 2>/dev/null)" = match ]'
check "fichier partiel ignoré" '[ -z "$(find "$out" -name "*.part" 2>/dev/null)" ]'
check "morceaux temporaires ignorés" '[ -z "$(find "$out" -name "seg_0.ts" 2>/dev/null)" ]'
check "fichier en cours d'écriture ignoré" '[ ! -e "$out/Enregistrements/TV/Match été/assemblage.mkv" ]'
check "sources conservées" '[ -f "$DOWNLOADS_DIR/Films/Film (2024).mp4" ]'

rm "$out/Téléchargements/Films/Film (2024).mp4"
run
check "supprimé dans Koofr = pas renvoyé" '[ ! -e "$out/Téléchargements/Films/Film (2024).mp4" ]'

old "$RECORDINGS_DIR/TV/Match été/match.mkv" "match complet"
run
check "fichier modifié renvoyé" '[ "$(cat "$out/Enregistrements/TV/Match été/match.mkv")" = "match complet" ]'

rm -rf "$KOOFR_ROOT"
run
check "sans dossier Koofr, rien n'est créé" '[ ! -e "$KOOFR_ROOT" ]'
exit $fail
