#!/usr/bin/env bash
# Fails if the app would open to an error because web interface files are missing.
#   check-assets.sh source          checks android/app/src/main/assets (run after copying ../static into it)
#   check-assets.sh apk FILE.apk    checks the built APK itself
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
mode="${1:-}"
case "$mode" in
  source) prefix=""; list="$(cd "$here/app/src/main/assets" && find . -type f | sed 's#^\./##')" ;;
  apk) prefix="assets/"; list="$(unzip -Z1 "${2:?usage: check-assets.sh apk FILE.apk}")" ;;
  *) echo "usage: check-assets.sh source | apk FILE.apk"; exit 2 ;;
esac
fail=0
need() { if ! grep -qxF "$prefix$1" <<<"$list"; then echo "MISSING from the app: $prefix$1"; fail=1; fi; }

for f in app.html app.js chat.js ui.js brand.js vault.js vaultui.js push.js native.js perms.js ux.js app-ui.js splash.js offline.js style.css ui.css app.css vault.css perms.css app-ui.css app-rich.css chat-rich.js qr.js logo-mark.svg fonts/anton-latin-400-normal.woff2 fonts/inter-latin-400-normal.woff2 fonts/inter-latin-500-normal.woff2 fonts/inter-latin-600-normal.woff2 fonts/inter-latin-700-normal.woff2; do need "static/$f"; done
need "setup.html"
if [ "$mode" = apk ]; then
  for f in classes.dex AndroidManifest.xml; do grep -qxF "$f" <<<"$list" || { echo "MISSING from the APK: $f"; fail=1; }; done
fi
# Every file the two pages load must be there too.
# The page the app opens is the one inside the bundle (the app's own app.html replaces the website's). Read that copy.
appfile="$(mktemp)"
if [ "$mode" = apk ]; then unzip -p "$2" assets/static/app.html > "$appfile" 2>/dev/null || true
elif [ -f "$here/app/src/main/assets/static/app.html" ]; then cp "$here/app/src/main/assets/static/app.html" "$appfile"
else cp "$here/../static/app.html" "$appfile"; fi
refs="$(grep -ohE '(src|href)="/static/[^"?#]+' "$appfile" "$here/app/src/main/assets/setup.html" | sed -E 's#^(src|href)="/static/##' | sort -u)"
for r in $refs; do need "static/$r"; done
# The browser asks for the page icon on its own. If app.html points it at a server route
# (for example /favicon.svg) instead of a bundled /static/ file, the app tries the network.
icons="$(grep -oE '<link[^>]*rel="(shortcut )?icon"[^>]*' "$appfile" | grep -oE 'href="[^"]+' | sed 's#^href="##' || true)"
for i in $icons; do
  case "$i" in
    /static/*) ;;
    *) echo "app.html icon points outside the bundle: $i (use a /static/ file)"; fail=1 ;;
  esac
done
if [ "$fail" -ne 0 ]; then echo "The web interface is not fully bundled. Copy ../static/. into android/app/src/main/assets/static/ before building."; exit 1; fi
echo "OK: the app contains its interface ($(wc -w <<<"$refs") referenced files checked)"
