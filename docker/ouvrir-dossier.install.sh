#!/bin/bash
# Installe l'application qui répond au bouton « Open folder » de Dispatcharr.
set -e
here="$(cd "$(dirname "$0")" && pwd)"
support="$HOME/Library/Application Support/Dispatcharr-Koofr"
app="$HOME/Applications/Dispatcharr Dossier.app"
mkdir -p "$support" "$HOME/Applications"
cp "$here/ouvrir-dossier.sh" "$support/ouvrir-dossier.sh"
osacompile -o "$app" \
    -e 'on open location theURL' \
    -e '    set helper to (POSIX path of (path to home folder)) & "Library/Application Support/Dispatcharr-Koofr/ouvrir-dossier.sh"' \
    -e '    do shell script "LANG=en_US.UTF-8 /bin/bash " & quoted form of helper & " " & quoted form of theURL' \
    -e 'end open location'
plist="$app/Contents/Info.plist"
plutil -replace CFBundleIdentifier -string local.dispatcharr.dossier "$plist"
plutil -replace LSUIElement -bool true "$plist"
plutil -replace CFBundleURLTypes -json \
    '[{"CFBundleURLName":"Dispatcharr","CFBundleURLSchemes":["dispatcharr-dossier"]}]' "$plist"
codesign --force --sign - "$app"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$app"
