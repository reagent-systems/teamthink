#!/bin/sh
# Builds Team Think V2 into dist/<os>-<arch>/. Needs Go 1.27 or later.
#   ./build.sh                     this computer
#   ./build.sh windows/amd64 ...   the platforms named
#   ./build.sh all                 Windows, Mac and Linux
set -e
cd "$(dirname "$0")"
root=$PWD
[ $# -gt 0 ] || set -- "$(go env GOOS)/$(go env GOARCH)"
[ "$1" != all ] || set -- windows/amd64 windows/arm64 darwin/arm64 darwin/amd64 linux/amd64 linux/arm64
export CGO_ENABLED=0
for t in "$@"; do
  export GOOS="${t%/*}" GOARCH="${t#*/}"
  out="$root/dist/$GOOS-$GOARCH"
  ext=; [ "$GOOS" != windows ] || ext=.exe
  mkdir -p "$out/router-app/flutter_app/build" "$out/licenses"
  go build -trimpath -ldflags "-s -w" -o "$out/teamthink$ext" ./cmd/teamthink
  (cd engine && go build -trimpath -ldflags "-s -w -X main.version=1.16.0" -o "$out/teamthink-engine$ext" .)
  (cd router && go build -trimpath -ldflags "-s -w" -o "$out/teamthink-router$ext" ./cmd/neorouter)
  rm -rf "$out/router-app/flutter_app/build/web" "$out/router-app/landing"
  cp -R router/flutter_app/build/web "$out/router-app/flutter_app/build/web"
  cp -R router/landing "$out/router-app/landing"
  cp engine/LICENSE "$out/licenses/potluck-MIT.txt"
  cp router/LICENSE "$out/licenses/neorouter-AGPL-3.0.txt"
  cp LICENSE CREDITS.md "$out/"
  echo "built dist/$GOOS-$GOARCH"
done
