#!/bin/sh
# kefir: Kefir's command line, run with the Node.js that comes in the package (packages/release/package.mjs puts this
# file in bin/). Follows the links that point here (~/.local/bin/kefir -> ~/.kefir/current/bin/kefir).
self=$0
while [ -L "$self" ]; do
  link=$(readlink "$self")
  case $link in
    /*) self=$link ;;
    *) self=$(dirname "$self")/$link ;;
  esac
done
root=$(cd "$(dirname "$self")/.." && pwd -P) || exit 1
exec "$root/node/bin/node" "$root/app/out/kefir/kefir.js" "$@"
