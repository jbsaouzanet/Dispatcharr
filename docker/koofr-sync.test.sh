#!/bin/bash
# Test de koofr-sync.sh sur des dossiers temporaires, avec un faux Dispatcharr.
here="$(cd "$(dirname "$0")" && pwd)"
t="$(mktemp -d)"
trap 'rm -rf "$t"' EXIT
export KOOFR_ROOT="$t/koofr" DOWNLOADS_DIR="$t/dl" RECORDINGS_DIR="$t/rec"
export DISPATCHARR_CMD="$t/dispatcharr" FAKE="$t/fake"
mkdir -p "$FAKE"
cat > "$DISPATCHARR_CMD" <<'FAKE_CMD'
#!/bin/bash
if [ "$1" = list ]; then
    [ -e "$FAKE/down" ] && exit 1
    echo "bruit de démarrage"
    cat "$FAKE/list"
    exit 0
fi
[ -e "$FAKE/refuse" ] && exit 1
echo "$*" >> "$FAKE/moved"
FAKE_CMD
chmod +x "$DISPATCHARR_CMD"
out="$KOOFR_ROOT/Dispatcharr"
film="Films/Film (2024).mp4"
match="TV/Match été/match.mkv"
fail=0
check() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fail=1; fi; }
run() { /bin/bash "$here/koofr-sync.sh" >"$t/journal" 2>&1; }
put() { mkdir -p "$(dirname "$1")"; printf '%s' "$2" > "$1"; }
reset() {
    rm -rf "$KOOFR_ROOT" "$DOWNLOADS_DIR" "$RECORDINGS_DIR" "$FAKE"/*
    mkdir -p "$KOOFR_ROOT" "$DOWNLOADS_DIR" "$RECORDINGS_DIR"
    printf 'OFFLOAD\tdownload\t7\t%s\nOFFLOAD\trecording\t3\t%s\n' "$film" "$match" > "$FAKE/list"
}

reset; put "$DOWNLOADS_DIR/$film" film; put "$RECORDINGS_DIR/$match" match
put "$DOWNLOADS_DIR/Films/Autre.mp4.part" half
run
check "film déplacé" '[ "$(cat "$out/Téléchargements/$film" 2>/dev/null)" = film ] && [ ! -e "$DOWNLOADS_DIR/$film" ]'
check "enregistrement déplacé" '[ "$(cat "$out/Enregistrements/$match" 2>/dev/null)" = match ] && [ ! -e "$RECORDINGS_DIR/$match" ]'
check "Dispatcharr prévenu" '[ "$(cat "$FAKE/moved")" = "moved download 7
moved recording 3" ]'
check "fichier non listé laissé" '[ -f "$DOWNLOADS_DIR/Films/Autre.mp4.part" ]'
check "dossier vidé retiré" '[ ! -e "$RECORDINGS_DIR/TV" ]'
check "repères posés" '[ -f "$out/Téléchargements/.dispatcharr" ] && [ -f "$out/Enregistrements/.dispatcharr" ]'

reset; put "$DOWNLOADS_DIR/$film" film; put "$out/Téléchargements/$film" film
run
check "copie identique : original retiré" '[ ! -e "$DOWNLOADS_DIR/$film" ] && [ -f "$out/Téléchargements/$film" ]'

reset; put "$DOWNLOADS_DIR/$film" film; put "$out/Téléchargements/$film" autre
run
check "copie différente : rien touché" '[ "$(cat "$DOWNLOADS_DIR/$film")" = film ] && [ "$(cat "$out/Téléchargements/$film")" = autre ] && ! grep -q "download 7" "$FAKE/moved" 2>/dev/null'

reset; put "$DOWNLOADS_DIR/$film" film; touch "$FAKE/refuse"
run
check "refus de Dispatcharr : fichier remis" '[ -f "$DOWNLOADS_DIR/$film" ] && [ ! -e "$out/Téléchargements/$film" ]'

reset; put "$DOWNLOADS_DIR/$film" film; put "$out/Téléchargements/$film" film; touch "$FAKE/refuse"
run
check "refus avec copie : les deux gardés" '[ -f "$DOWNLOADS_DIR/$film" ] && [ -f "$out/Téléchargements/$film" ]'

reset; put "$out/Téléchargements/$film" film
run
check "déjà déplacé : Dispatcharr rattrapé" 'grep -q "moved download 7" "$FAKE/moved"'

reset; put "$DOWNLOADS_DIR/$film" film; touch "$FAKE/down"
run
check "Dispatcharr arrêté : rien déplacé" '[ -f "$DOWNLOADS_DIR/$film" ] && [ ! -e "$out/Téléchargements/$film" ]'
check "Dispatcharr muet : noté au journal" 'grep -q "ne répond pas" "$t/journal"'

# La vraie commande, avec un faux docker : la clé secrète de Dispatcharr n'est
# chargée que par un shell de connexion.
reset; put "$DOWNLOADS_DIR/$film" film
mkdir -p "$t/bin"
cat > "$t/bin/docker" <<'FAKE_DOCKER'
#!/bin/bash
[ "$1 $2 $3 $4" = "exec dispatcharr bash -lc" ] || exit 1
shift 6
exec "$FAKE_APP" "$@"
FAKE_DOCKER
chmod +x "$t/bin/docker"
FAKE_APP="$DISPATCHARR_CMD" DISPATCHARR_CMD= DOCKER_BIN="$t/bin/docker" run
check "commande réelle : shell de connexion" '[ -f "$out/Téléchargements/$film" ] && grep -q "moved download 7" "$FAKE/moved"'

reset; put "$DOWNLOADS_DIR/$film" film; rm -rf "$KOOFR_ROOT"
run
check "sans dossier Koofr, rien n'est créé" '[ ! -e "$KOOFR_ROOT" ] && [ -f "$DOWNLOADS_DIR/$film" ]'

reset
clip="TV/Match été/match (Q1).mkv"
printf 'OFFLOAD\tclip\t3:q1\t%s\n' "$clip" > "$FAKE/list"
put "$RECORDINGS_DIR/$clip" q1bytes
run
check "clip déplacé" '[ "$(cat "$out/Enregistrements/$clip" 2>/dev/null)" = q1bytes ] && [ ! -e "$RECORDINGS_DIR/$clip" ]'
check "Dispatcharr prévenu pour le clip" 'grep -q "^moved clip 3:q1$" "$FAKE/moved"'
exit $fail
