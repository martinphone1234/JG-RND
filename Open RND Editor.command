#!/bin/zsh
# Double-click to open the editor in Chrome. Keep this window open while using it; close it to stop.
# The port is fixed because the browser stores the patch library per address.
cd "$(dirname "$0")" || exit 1
URL=http://localhost:8714
if [ ! -f dist/index.html ]; then
  echo "The editor has not been built yet. Run: npm ci && npm run build"; exit 1
fi
show() { [ -n "$NO_OPEN" ] || open -a "Google Chrome" "$URL" || echo "Open $URL in Chrome, Edge or Opera."; }
if curl -s -m 2 "$URL" | grep -q "RND Editor"; then show; exit 0; fi
( sleep 1; show ) &
echo "RND Editor is running at $URL. Close this window to stop it."
exec /usr/bin/python3 -m http.server 8714 --bind 127.0.0.1 --directory dist
