#!/usr/bin/env bash
# Open the deployed app to everyone, and send Paddle's payment notices to it.
#   CONFIRM=yes bash scripts/go-public.sh
# Anyone can then reach the site. The spend limit still applies: at the limit the site stops.
set -euo pipefail

[ "${CONFIRM:-}" = "yes" ] || { echo "This makes the app public. To go ahead: CONFIRM=yes bash scripts/go-public.sh" >&2; exit 1; }

SPRITE="${SPRITE:-dev-launch-kit}"
ORG="${ORG:-personal}"
FLY="$(command -v fly || echo "$HOME/.fly/bin/fly")"
APP=/home/sprite/launch-agent
cd "$(dirname "$0")/.."

URL="$("$FLY" sprites info -o "$ORG" -s "$SPRITE" | grep -oE 'https://[A-Za-z0-9.-]+\.sprites\.app' | head -1)"
[ -n "$URL" ] || { echo "Could not read the Sprite's address." >&2; exit 1; }

if grep -q '^PADDLE_API_KEY=.' .env 2>/dev/null; then
  SECRET="$(node --env-file=.env scripts/paddle-webhook.mjs "$URL/webhooks/paddle")"
  # On stdin, so the secret never appears in a command line or on screen.
  printf 'PADDLE_WEBHOOK_SECRET=%s\n' "$SECRET" |
    "$FLY" sprites exec -o "$ORG" -s "$SPRITE" --stdin -- bash -c "cd $APP && umask 077 && sed -i '/^PADDLE_WEBHOOK_SECRET=/d' .env && cat >> .env"
  "$FLY" sprites exec -o "$ORG" -s "$SPRITE" -- bash -lc "sprite-env services restart web"
fi

"$FLY" sprites config update -o "$ORG" -s "$SPRITE" --url-auth public

echo "Public at $URL"
echo "In your Composio project, set the verifier URL to $URL/connect/composio/verify"
grep -q 'class="draft"' public/privacy.html && echo "Reminder: the privacy and terms pages still say Draft. Add your name and contact before taking payments." || true
