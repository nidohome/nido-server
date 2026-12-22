#!/bin/sh
# Nido installieren oder aktualisieren.
#   curl -fsSL https://nidohome.org/install.sh | sh
#   … | sh -s -- --port=8090 --storage=/mnt/platte
# Linux und NAS: mit Docker. Mac: direkt, ohne Docker, startet nach der Anmeldung von selbst.
# Alles steht in Funktionen und startet erst in der letzten Zeile. Bricht der Download ab, passiert nichts.
set -eu

REGISTRY="${NIDO_REGISTRY:-https://ghcr.io}"
LABEL="${NIDO_LABEL:-org.nidohome.server}"
PORT=""; STORAGE=""; DIR="${NIDO_DIR:-}"; VERSION=latest; YES=0; UPDATE=0; REMOVE=0; SUDO=""

case "${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}" in de*) DE=1 ;; *) DE=0 ;; esac
if [ "$(uname -s)" = Darwin ] && defaults read -g AppleLanguages 2>/dev/null | sed -n 2p | grep -q '"*de'; then DE=1; fi
# say "deutsch" "english"
say() { if [ "$DE" = 1 ]; then printf '%s\n' "$1"; else printf '%s\n' "$2"; fi; }
die() { say "Fehler: $1" "Error: $2" >&2; exit 1; }
ask() { # Ja/Nein. Die Eingabe kommt vom Terminal, weil das Skript selbst über die Pipe kommt.
  [ "$YES" = 1 ] && return 0
  (: </dev/tty) 2>/dev/null || return 1
  if [ "$DE" = 1 ]; then printf '%s [j/N] ' "$1" >/dev/tty; else printf '%s [y/N] ' "$2" >/dev/tty; fi
  read -r answer </dev/tty || return 1
  case "$answer" in j*|J*|y*|Y*) return 0 ;; *) return 1 ;; esac
}
usage() {
  say "Optionen:
  --port=8080        Port im Browser
  --storage=/pfad    Ordner für Fotos, Dateien und Filme (nur mit Docker)
  --dir=/pfad        Wohin Nido installiert wird
  --version=v0.1.0   Eine bestimmte Version
  --yes              Nicht nachfragen
  --remove           Nido entfernen, deine Daten bleiben" "Options:
  --port=8080        Port in the browser
  --storage=/path    Folder for photos, files and movies (Docker only)
  --dir=/path        Where to install Nido
  --version=v0.1.0   A specific version
  --yes              Do not ask
  --remove           Remove Nido, your data stays"
}
reachable() { curl -s -o /dev/null -m 2 "http://127.0.0.1:$1/"; }
is_nido() { curl -fs -m 2 "http://127.0.0.1:$1/api/info" 2>/dev/null | grep -q '"protocol"'; }
free_port() {
  if reachable "$1"; then die "Port $1 ist schon belegt. Nimm einen anderen, zum Beispiel --port=8090" "Port $1 is already in use. Pick another one, for example --port=8090"; fi
}
wait_ready() {
  say "Nido startet …" "Nido is starting …"
  i=0
  while ! is_nido "$1"; do i=$((i + 1)); [ "$i" -lt 60 ] || return 1; sleep 1; done
}
finished() { # Port, Adresse im Heimnetz
  say "
Nido läuft. Weiter geht es im Browser:

  http://localhost:$1/admin/      an diesem Gerät" "
Nido is running. Continue in your browser:

  http://localhost:$1/admin/      on this device"
  [ -z "$2" ] || say "  http://$2:$1/admin/   im Heimnetz" "  http://$2:$1/admin/   in your home network"
  printf '\n'
}

# ---------- Linux und NAS: Docker ----------
install_docker() {
  if [ -f /etc/synoinfo.conf ]; then die "Installiere zuerst „Container Manager“ im Paketzentrum und starte den Befehl dann noch einmal." "First install Container Manager from the Package Center, then run this command again."; fi
  say "Nido braucht Docker, und Docker fehlt hier noch." "Nido needs Docker, which is missing here."
  ask "Docker jetzt mit dem offiziellen Skript von get.docker.com installieren?" "Install Docker now using the official script from get.docker.com?" || die "Ohne Docker geht es hier nicht. Anleitung: https://docs.docker.com/engine/install/" "Docker is required here. Guide: https://docs.docker.com/engine/install/"
  tmp=$(mktemp); curl -fsSL https://get.docker.com -o "$tmp" || die "get.docker.com ist nicht erreichbar" "Cannot reach get.docker.com"
  if [ "$(id -u)" = 0 ]; then sh "$tmp"; else sudo sh "$tmp"; fi
  rm -f "$tmp"
}
compose() { (cd "$DIR" && $SUDO docker compose "$@"); }
linux() {
  case "$(uname -m)" in x86_64|amd64|aarch64|arm64) ;; *) die "Dieser Prozessor ($(uname -m)) wird nicht unterstützt. Nido braucht 64 Bit." "This processor ($(uname -m)) is not supported. Nido needs 64 bit." ;; esac
  if [ -z "$DIR" ]; then
    if [ -f /etc/synoinfo.conf ] && [ -d /volume1 ]; then DIR=/volume1/docker/nido; elif [ "$(id -u)" = 0 ]; then DIR=/opt/nido; else DIR="$HOME/nido"; fi
  fi
  if ! command -v docker >/dev/null 2>&1; then
    [ "$REMOVE" = 0 ] || die "Docker ist nicht installiert" "Docker is not installed"
    install_docker
  fi
  if ! docker info >/dev/null 2>&1; then
    [ "$(id -u)" != 0 ] || die "Docker läuft nicht" "Docker is not running"
    command -v sudo >/dev/null 2>&1 || die "Keine Rechte für Docker. Starte den Befehl als root." "No permission to use Docker. Run this command as root."
    SUDO=sudo
    sudo docker info >/dev/null || die "Docker läuft nicht oder die Rechte fehlen" "Docker is not running or permission is missing"
  fi
  $SUDO docker compose version >/dev/null 2>&1 || die "„docker compose“ fehlt. Bitte Docker aktualisieren." "'docker compose' is missing. Please update Docker."

  if [ "$REMOVE" = 1 ]; then
    [ -f "$DIR/docker-compose.yml" ] || die "In $DIR ist kein Nido" "No Nido in $DIR"
    ask "Nido in $DIR entfernen? Deine Daten bleiben." "Remove Nido from $DIR? Your data stays." || exit 1
    compose down
    say "Entfernt. Daten und Einstellungen liegen noch in $DIR." "Removed. Data and settings are still in $DIR."
    return
  fi

  fresh=1; [ ! -f "$DIR/docker-compose.yml" ] || fresh=0
  if [ "$fresh" = 1 ]; then
    [ -n "$PORT" ] || PORT=8080
    free_port "$PORT"
    [ -z "$STORAGE" ] || [ -d "$STORAGE" ] || die "Den Ordner $STORAGE gibt es nicht" "The folder $STORAGE does not exist"
  elif [ -n "$PORT$STORAGE" ]; then
    die "Nido ist in $DIR schon installiert. Port und Speicher änderst du dort in der Datei .env." "Nido is already installed in $DIR. Change port and storage in the .env file there."
  fi
  image="ghcr.io/nidohome/nido-server:$VERSION"
  say "Lade Nido …" "Downloading Nido …"
  $SUDO docker pull "$image" || die "Nido ließ sich nicht laden" "Could not download Nido"
  if [ "$fresh" = 1 ]; then
    mkdir -p "$DIR"
    tmp=$(mktemp)
    # Die Compose-Datei steckt im Image und passt so immer zur Version
    $SUDO docker run --rm --network none --entrypoint cat "$image" /nido/deploy/docker-compose.yml >"$tmp" || die "Das Image ist unvollständig" "The image is incomplete"
    token=$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')
    zone=$(cat /etc/timezone 2>/dev/null || readlink /etc/localtime 2>/dev/null | sed 's#.*zoneinfo/##')
    (umask 077; printf 'TZ=%s\nNIDO_VERSION=%s\nNIDO_PORT=%s\nNIDO_STORAGE=%s\nNIDO_UPDATE_TOKEN=%s\n' "${zone:-Europe/Berlin}" "$VERSION" "$PORT" "${STORAGE:-./storage}" "$token" >"$DIR/.env")
    cat "$tmp" >"$DIR/docker-compose.yml"; rm -f "$tmp"
  fi
  compose up -d || die "Der Start hat nicht geklappt" "Starting failed"
  PORT=$(sed -n 's/^NIDO_PORT=//p' "$DIR/.env" 2>/dev/null || true); PORT=${PORT:-8080}
  wait_ready "$PORT" || die "Nido antwortet nicht. Mehr dazu: cd $DIR && $SUDO docker compose logs server" "Nido does not respond. Details: cd $DIR && $SUDO docker compose logs server"
  finished "$PORT" "$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -n 1)"
  say "Installiert in $DIR" "Installed in $DIR"
}

# ---------- Mac: direkt, ohne Docker ----------
json() { plutil -extract "$2" raw -o - "$1" 2>/dev/null; }
xml() { printf '%s' "$1" | sed 's/&/\&amp;/g; s/</\&lt;/g; s/>/\&gt;/g'; }
tidy() { # Löscht nur Ordner, die in unserem versions/ liegen
  case "$1" in */versions/?*) [ ! -d "$1" ] || rm -r -- "$1" ;; esac
}
mac_stop() {
  launchctl bootout "$1/$LABEL" 2>/dev/null || return 0
  i=0; while launchctl print "$1/$LABEL" >/dev/null 2>&1 && [ "$i" -lt 30 ]; do i=$((i + 1)); sleep 1; done
}
mac() {
  [ "$(id -u)" != 0 ] || die "Bitte ohne sudo starten" "Please run without sudo"
  [ -z "$STORAGE" ] || die "Auf dem Mac wählst du den Speicher später in der Verwaltung" "On a Mac you choose the storage later in the admin page"
  [ -n "$DIR" ] || DIR="$HOME/Library/Application Support/Nido"
  agents="${NIDO_AGENTS:-$HOME/Library/LaunchAgents}"; plist="$agents/$LABEL.plist"; log="$HOME/Library/Logs/$LABEL.log"
  domain="gui/$(id -u)"; launchctl print "$domain" >/dev/null 2>&1 || domain="user/$(id -u)"

  if [ "$REMOVE" = 1 ]; then
    [ -f "$plist" ] || die "Nido ist hier nicht installiert" "Nido is not installed here"
    ask "Nido entfernen? Deine Daten bleiben." "Remove Nido? Your data stays." || exit 1
    mac_stop "$domain"; rm -f "$plist" "$DIR/current"
    for v in "$DIR"/versions/*; do tidy "$v"; done
    say "Entfernt. Deine Daten liegen noch in $DIR/data." "Removed. Your data is still in $DIR/data."
    return
  fi

  arch=arm64; [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = 1 ] || arch=x64
  if [ "$UPDATE" = 0 ]; then
    old=$(json "$plist" EnvironmentVariables.NIDO_PORT || true)
    if [ -z "$old" ]; then PORT=${PORT:-8080}; free_port "$PORT"
    elif [ -n "$PORT" ] && [ "$PORT" != "$old" ]; then free_port "$PORT"
    else PORT=$old; fi
  fi
  mkdir -p "$DIR/versions" "$DIR/data"
  work=$(mktemp -d "$DIR/versions/.laden.XXXXXX"); trap 'tidy "$work"' EXIT

  say "Lade Nido …" "Downloading Nido …"
  repo=nidohome/nido-mac
  curl -fsSL "$REGISTRY/token?service=ghcr.io&scope=repository:$repo:pull" -o "$work/token.json" || die "Nido ist gerade nicht erreichbar" "Nido cannot be reached right now"
  auth="Authorization: Bearer $(json "$work/token.json" token)"
  curl -fsSL -H "$auth" -H 'Accept: application/vnd.oci.image.manifest.v1+json' "$REGISTRY/v2/$repo/manifests/$VERSION-$arch" -o "$work/manifest.json" || die "Diese Version gibt es (noch) nicht: $VERSION" "This version does not exist (yet): $VERSION"
  digest=$(json "$work/manifest.json" layers.0.digest) || die "Unerwartete Antwort beim Laden" "Unexpected answer while downloading"
  sum=${digest#sha256:}
  case "$sum" in *[!0-9a-f]*|"") die "Unerwartete Antwort beim Laden" "Unexpected answer while downloading" ;; esac
  target="$DIR/versions/$(printf '%.16s' "$sum")"
  if [ ! -d "$target" ]; then
    curl -fL --progress-bar -H "$auth" "$REGISTRY/v2/$repo/blobs/$digest" -o "$work/nido.tar.gz" || die "Der Download ist abgebrochen" "The download was interrupted"
    [ "$(shasum -a 256 "$work/nido.tar.gz" | cut -d ' ' -f 1)" = "$sum" ] || die "Die Prüfsumme stimmt nicht. Es wurde nichts geändert." "Checksum mismatch. Nothing was changed."
    mkdir "$work/neu"; tar -xzf "$work/nido.tar.gz" -C "$work/neu"
    "$work/neu/bin/node" -v >/dev/null || die "Nido läuft auf diesem Mac nicht. Nötig ist macOS 13.5 oder neuer." "Nido does not run on this Mac. It needs macOS 13.5 or newer."
    mv "$work/neu" "$target"
  fi
  before=$(readlink "$DIR/current" 2>/dev/null || true)
  ln -sfn "$target" "$DIR/current"
  for v in "$DIR"/versions/*; do [ "$v" = "$target" ] || [ "$v" = "$before" ] || tidy "$v"; done
  # Beim Update aus der Verwaltung beendet sich Nido danach selbst, macOS startet die neue Version
  [ "$UPDATE" = 0 ] || return 0

  mkdir -p "$agents" "$(dirname "$log")"
  extra=""
  for k in NIDO_HTTPS_PORT NIDO_CONNECT_PORT NIDO_WG_PORT NIDO_MDNS; do
    eval "v=\${$k:-}"; [ -n "$v" ] || v=$(json "$plist" "EnvironmentVariables.$k" || true)
    [ -z "$v" ] || extra="$extra<key>$k</key><string>$(xml "$v")</string>"
  done
  d=$(xml "$DIR")
  mac_stop "$domain"
  cat >"$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$d/current/bin/node</string><string>$d/current/server/src/main.ts</string></array>
  <key>EnvironmentVariables</key><dict>
    <key>NODE_ENV</key><string>production</string>
    <key>NIDO_DIR</key><string>$d</string>
    <key>NIDO_DATA</key><string>$d/data</string>
    <key>NIDO_PORT</key><string>$PORT</string>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    $extra
  </dict>
  <key>WorkingDirectory</key><string>$d</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$(xml "$log")</string>
  <key>StandardErrorPath</key><string>$(xml "$log")</string>
</dict></plist>
PLIST
  launchctl bootstrap "$domain" "$plist" || die "macOS hat den Start abgelehnt" "macOS refused to start Nido"
  wait_ready "$PORT" || die "Nido antwortet nicht. Mehr dazu steht in $log" "Nido does not respond. See $log"
  net=$(route -n get default 2>/dev/null | sed -n 's/.*interface: //p')
  finished "$PORT" "$([ -z "$net" ] || ipconfig getifaddr "$net" 2>/dev/null || true)"
  say "Nido startet von selbst, sobald du an diesem Mac angemeldet bist. Fragt macOS nach dem lokalen Netzwerk, bitte erlauben, sonst findet Nido keine Geräte." "Nido starts by itself once you are logged in on this Mac. If macOS asks about the local network, please allow it, otherwise Nido cannot find devices."
}

main() {
  for a in "$@"; do
    case "$a" in
      --port=*) PORT=${a#*=} ;;
      --storage=*) STORAGE=${a#*=} ;;
      --dir=*) DIR=${a#*=} ;;
      --version=*) VERSION=${a#*=} ;;
      --yes|-y) YES=1 ;;
      --update) UPDATE=1 ;;
      --remove) REMOVE=1 ;;
      --help|-h) usage; exit 0 ;;
      *) usage; die "Unbekannte Option $a" "Unknown option $a" ;;
    esac
  done
  case "$PORT" in *[!0-9]*) die "Der Port muss eine Zahl sein" "The port must be a number" ;; esac
  case "$DIR" in ""|/*) ;; *) DIR="$PWD/$DIR" ;; esac
  case "$VERSION" in latest|v[0-9]*) ;; *) die "Versionen heißen zum Beispiel v0.1.0" "Versions look like v0.1.0" ;; esac
  command -v curl >/dev/null 2>&1 || die "curl fehlt" "curl is missing"
  case "$(uname -s)" in
    Linux) linux ;;
    Darwin) mac ;;
    *) die "Dieses System wird noch nicht unterstützt. Nido läuft auf Linux, NAS und Mac." "This system is not supported yet. Nido runs on Linux, NAS and Mac." ;;
  esac
}
main "$@"
