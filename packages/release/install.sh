#!/bin/sh
# Installs Kefir (https://github.com/dsancalm/kefir) for this user, with nothing else needed:
#   curl -fsSL https://github.com/dsancalm/kefir/releases/latest/download/install.sh | sh
# macOS 14.4 or later on Apple silicon, or Linux x86_64. Puts the release's package for this computer, checked against
# the release's SHA256SUMS, in ~/.kefir/versions/<version>, points ~/.kefir/current at it and links ~/.local/bin/kefir
# to its command. Later versions come with `kefir update`. Nothing is installed system-wide and no sudo is asked for.
# Settings, by environment variable:
#   KEFIR_VERSION         a version to install (0.1.0) instead of the newest, when Kefir is not installed yet
#   KEFIR_HOME            where Kefir goes (~/.kefir)
#   KEFIR_BIN_DIR         where the kefir command is linked (~/.local/bin)
#   KEFIR_DOWNLOAD_BASE   where the release's files are (tests; GitHub's release by default)
set -eu

case "${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}" in es*) es=1 ;; *) es= ;; esac
# say "English" "Español"
say() { if [ -n "$es" ]; then printf '%s\n' "$2"; else printf '%s\n' "$1"; fi; }
fail() { if [ -n "$es" ]; then printf 'kefir: %s\n' "$2" >&2; else printf 'kefir: %s\n' "$1" >&2; fi; exit 1; }

home=${KEFIR_HOME:-$HOME/.kefir}
bindir=${KEFIR_BIN_DIR:-$HOME/.local/bin}
repo=https://github.com/dsancalm/kefir/releases
if [ -n "${KEFIR_DOWNLOAD_BASE:-}" ]; then base=$KEFIR_DOWNLOAD_BASE
elif [ -n "${KEFIR_VERSION:-}" ]; then base=$repo/download/v${KEFIR_VERSION#v}
else base=$repo/latest/download; fi

arch=$(uname -m)
# a shell under Rosetta says x86_64 on an Apple silicon Mac
if [ "$(uname -s)" = Darwin ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = 1 ]; then arch=arm64; fi
case "$(uname -s)-$arch" in
  Darwin-arm64)
    target=darwin-arm64
    # Core Audio process taps (the call's sound) and their permission arrived in macOS 14.4
    v=$(sw_vers -productVersion)
    major=${v%%.*}; rest=${v#*.}; minor=${rest%%.*}
    [ "$v" = "$major" ] && minor=0
    if [ "$major" -lt 14 ] || { [ "$major" -eq 14 ] && [ "$minor" -lt 4 ]; }; then
      fail "Kefir needs macOS 14.4 or later (this Mac has $v)" "Kefir necesita macOS 14.4 o posterior (este Mac tiene $v)"
    fi ;;
  Darwin-x86_64) fail "Kefir runs on Macs with Apple silicon only" "Kefir solo funciona en Macs con Apple silicon" ;;
  Linux-x86_64)
    target=linux-x64
    # its helpers are built on Ubuntu 24.04
    glibc=$(getconf GNU_LIBC_VERSION 2>/dev/null | cut -d' ' -f2) || glibc=
    gmajor=${glibc%%.*}; gminor=${glibc#*.}; gminor=${gminor%%.*}
    if [ -z "$glibc" ] || [ "$gmajor" -lt 2 ] || { [ "$gmajor" -eq 2 ] && [ "$gminor" -lt 39 ]; }; then
      fail "Kefir needs glibc 2.39 or later (Ubuntu 24.04, Fedora 40 or newer); this system has ${glibc:-none}" \
        "Kefir necesita glibc 2.39 o posterior (Ubuntu 24.04, Fedora 40 o más recientes); este sistema tiene ${glibc:-ninguna}"
    fi ;;
  *) fail "Kefir runs on macOS (Apple silicon) and Linux x86_64, not on $(uname -s) $(uname -m)" "Kefir funciona en macOS (Apple silicon) y Linux x86_64, no en $(uname -s) $(uname -m)" ;;
esac
command -v curl >/dev/null || fail "curl is needed" "Hace falta curl"
command -v tar >/dev/null || fail "tar is needed" "Hace falta tar"

if [ -L "$home/current" ] && [ -x "$home/current/bin/kefir" ]; then
  now=$("$home/current/bin/kefir" --version | head -n 1) || now=
  # the command's link, in case it went
  mkdir -p "$bindir" && ln -sf "$home/current/bin/kefir" "$bindir/kefir"
  say "Kefir is installed already ($now). Update it with: kefir update" "Kefir ya está instalado ($now). Actualízalo con: kefir update"
  exit 0
fi

tmp=$(mktemp -d "${TMPDIR:-/tmp}/kefir-install.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
trap 'exit 130' INT TERM
file=kefir-$target.tar.gz
say "Downloading Kefir for $target..." "Descargando Kefir para $target..."
curl -fsSL --retry 3 -o "$tmp/$file" "$base/$file" || fail "could not download $base/$file" "no se ha podido descargar $base/$file"
curl -fsSL --retry 3 -o "$tmp/SHA256SUMS" "$base/SHA256SUMS" || fail "could not download $base/SHA256SUMS" "no se ha podido descargar $base/SHA256SUMS"

want=$(awk -v f="$file" '$2 == f || $2 == "*" f { print $1 }' "$tmp/SHA256SUMS")
if command -v sha256sum >/dev/null; then got=$(sha256sum "$tmp/$file" | cut -d' ' -f1); else got=$(shasum -a 256 "$tmp/$file" | cut -d' ' -f1); fi
[ -n "$want" ] && [ "$got" = "$want" ] || fail "the download is damaged (its checksum is wrong); nothing was installed" "la descarga está dañada (su suma de comprobación no coincide); no se ha instalado nada"

mkdir -p "$tmp/x"
tar -xzf "$tmp/$file" -C "$tmp/x"
set -- "$tmp/x"/*
[ $# -eq 1 ] && [ -x "$1/bin/kefir" ] || fail "the package is not as expected; nothing was installed" "el paquete no es el esperado; no se ha instalado nada"
pkg=$1
# the version, from the package itself (and with that, its Node runs here)
version=$("$pkg/node/bin/node" -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).version' "$pkg/kefir-release.json") \
  || fail "Kefir's Node.js does not run on this computer" "el Node.js de Kefir no funciona en este ordenador"
case $version in
  [0-9]*.[0-9]*.[0-9]*) ;;
  *) fail "the package has no version; nothing was installed" "el paquete no tiene versión; no se ha instalado nada" ;;
esac
case $version in */*|*..*) fail "the package has no version; nothing was installed" "el paquete no tiene versión; no se ha instalado nada" ;; esac
"$pkg/bin/kefir" --version >/dev/null || fail "Kefir does not run on this computer" "Kefir no funciona en este ordenador"

mkdir -p "$home/versions"
# ~/.kefir is also kefird's profile (meetings, models, logs), so it is yours alone, as kefird leaves it
chmod 700 "$home"
rm -rf "$home/versions/$version"
mv "$pkg" "$home/versions/$version"
ln -sfn "versions/$version" "$home/current"
mkdir -p "$bindir"
ln -sf "$home/current/bin/kefir" "$bindir/kefir"

say "Kefir $version is installed: $bindir/kefir" "Kefir $version está instalado: $bindir/kefir"
case ":$PATH:" in
  *":$bindir:"*) ;;
  *)
    shell_rc="~/.profile"
    case "${SHELL:-}" in */zsh) shell_rc="~/.zshrc" ;; */bash) shell_rc="~/.bashrc" ;; esac
    say "$bindir is not in your PATH. Add it with:" "$bindir no está en tu PATH. Añádelo con:"
    printf "  echo 'export PATH=\"%s:\$PATH\"' >> %s && . %s\n" "$bindir" "$shell_rc" "$shell_rc" ;;
esac
# Linux: the recorders use the system's PulseAudio libraries (a PipeWire desktop has them); say which ones are missing
if [ "$target" = linux-x64 ] && command -v ldd >/dev/null; then
  missing=$(for h in kefir-audio kefir-system; do ldd "$home/current/app/resources/bin/$h" 2>/dev/null; done | awk '/not found/ { print $1 }' | sort -u | tr '\n' ' ')
  [ -z "$missing" ] || say "Kefir can't record yet: this system lacks ${missing}(Debian/Ubuntu: sudo apt install libpulse0; Fedora: sudo dnf install pulseaudio-libs)" \
    "Kefir aún no puede grabar: a este sistema le falta ${missing}(Debian/Ubuntu: sudo apt install libpulse0; Fedora: sudo dnf install pulseaudio-libs)"
fi
say "Next: kefir daemon start (or kefir daemon install to start it at login), then kefir doctor" \
  "Ahora: kefir daemon start (o kefir daemon install para que arranque al iniciar sesión) y después kefir doctor"
