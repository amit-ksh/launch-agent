#!/usr/bin/env bash
# Deploy to a Fly Sprite from Git Bash, macOS or Linux. Sprites bill by use: see SPEND_LIMIT below.
#   bash scripts/deploy-sprite.sh
#   ANTHROPIC_GATEWAY_URL=http://sprite.internal/v1/gateway/anthropic/<id> bash scripts/deploy-sprite.sh
# The Sprite's address stays private. Make it public yourself when ready (printed at the end).
set -euo pipefail

SPRITE="${SPRITE:-dev-launch-kit}"
ORG="${ORG:-personal}"
FLY="$(command -v fly || echo "$HOME/.fly/bin/fly")"
APP=/home/sprite/launch-agent
on_sprite() { "$FLY" sprites exec -o "$ORG" -s "$SPRITE" -- bash -lc "$1"; }

cd "$(dirname "$0")/.."

# Meant to stay inside Fly's free monthly usage ($5, and going over bills the whole month):
# a small Sprite that sleeps when idle and STOPS when its monthly usage reaches the limit.
SPEND_LIMIT="${SPEND_LIMIT:-3}"
if ! "$FLY" sprites list -o "$ORG" | grep -qw "$SPRITE"; then
  "$FLY" sprites create -o "$ORG" --skip-console --max-cpus 2 --max-ram-gb 4 --idle-timeout 2m "$SPRITE"
fi
"$FLY" sprites spend-limit set -o "$ORG" "$SPRITE" "$SPEND_LIMIT" ||
  { echo "Could not set the spend limit, so nothing was deployed." >&2; exit 1; }
URL="$("$FLY" sprites info -o "$ORG" -s "$SPRITE" | grep -oE 'https://[A-Za-z0-9.-]+\.sprites\.app' | head -1)"
[ -n "$URL" ] || { echo "Could not read the Sprite's URL from 'fly sprites info'." >&2; exit 1; }

echo "Copying the app..."
tar czf - package.json pnpm-lock.yaml tsconfig.json src public |
  "$FLY" sprites exec -o "$ORG" -s "$SPRITE" --stdin -- bash -c "mkdir -p $APP && tar xzf - -C $APP"

echo "Installing..."
on_sprite "node -e 'const [a,b]=process.versions.node.split(\".\").map(Number); if (a<22||(a===22&&b<16)) { console.error(\"Node \"+process.version+\" is too old; need 22.16+\"); process.exit(1) }'"
on_sprite "cd $APP && (command -v pnpm >/dev/null || npm install -g pnpm) && pnpm install --prod --frozen-lockfile"
on_sprite "cd $APP && pnpm exec playwright-core install --with-deps chromium"
on_sprite "command -v ffmpeg >/dev/null || (sudo apt-get update && sudo apt-get install -y ffmpeg)"

# Settings are created once on the Sprite and kept across deploys. Secrets are generated there.
on_sprite "cd $APP && [ -f .env ] || (umask 077 && printf 'HOST=0.0.0.0\nPORT=8080\nPUBLIC_URL=%s\nAPP_SECRET=%s\nINVITE_CODE=%s\nDAILY_RUN_CAP=10\n' '$URL' \$(openssl rand -hex 32) \$(openssl rand -hex 6) > .env)"
# The service starts in the home directory, so the data folder is given in full.
on_sprite "cd $APP && (grep -q '^DATA_DIR=' .env || echo 'DATA_DIR=$APP/data' >> .env)"
# GitHub through a Sprites connector: pass the gateway URL when deploying.
if [ -n "${GITHUB_API_BASE:-}" ]; then
  on_sprite "cd $APP && sed -i '/^GITHUB_API_BASE=/d' .env && echo 'GITHUB_API_BASE=$GITHUB_API_BASE' >> .env"
fi
if [ -n "${ANTHROPIC_GATEWAY_URL:-}" ]; then
  on_sprite "cd $APP && sed -i '/^ANTHROPIC_GATEWAY_URL=/d' .env && echo 'ANTHROPIC_GATEWAY_URL=$ANTHROPIC_GATEWAY_URL' >> .env"
fi

# Service keys from your local .env replace the same names on the Sprite. Only these names are
# copied (never HOST, PORT, PUBLIC_URL, APP_SECRET or INVITE_CODE, which belong to the Sprite),
# and they travel on stdin so no value appears in a command line.
KEYS='FIREWORKS_API_KEY|FIREWORKS_BASE_URL|NEBIUS_API_KEY|NEBIUS_BASE_URL|COMPOSIO_API_KEY|COMPOSIO_BASE_URL|ANTHROPIC_API_KEY|ANTHROPIC_GATEWAY_URL|MODEL|MODEL_FAST|GITHUB_API_BASE|GITHUB_TOKEN|WORKOS_API_KEY|WORKOS_CLIENT_ID|PADDLE_ENV|PADDLE_API_KEY|PADDLE_CLIENT_TOKEN|PADDLE_WEBHOOK_SECRET|PADDLE_PRICE_KIT|PADDLE_PRICE_PRO|PADDLE_PRICE_STUDIO|X_ENABLED|X_CLIENT_ID|X_CLIENT_SECRET|LINKEDIN_CLIENT_ID|LINKEDIN_CLIENT_SECRET|YOUTUBE_API_KEY|DEEPGRAM_API_KEY|DEEPGRAM_GATEWAY_URL|DAILY_RUN_CAP'
if [ -f .env ]; then
  # Lines with a value: empty settings and comment-only ones are left alone.
  # "local-only" marks stand-ins that must never reach the Sprite.
  FILLED="$(tr -d '\r' < .env | grep -E "^($KEYS)=[[:space:]]*[^[:space:]#]" | grep -v '=local-only' || true)"
  if [ -n "$FILLED" ]; then
    echo "Copying settings: $(cut -d= -f1 <<<"$FILLED" | paste -sd' ' -)"
    printf '%s\n' "$FILLED" | "$FLY" sprites exec -o "$ORG" -s "$SPRITE" --stdin -- bash -c \
      "cd $APP && umask 077 && cat > .env.in && { grep -vE \"^(\$(cut -d= -f1 .env.in | paste -sd'|' -))=\" .env > .env.new || true; } && cat .env.in >> .env.new && mv .env.new .env && rm .env.in"
  fi
fi

# Optional: wake the Sprite on a schedule so posts due then go out, e.g. WAKE_CRON='0 9 * * *' WAKE_TZ=Asia/Kolkata.
# Each wake-up uses a little of the monthly allowance, so it is off unless you ask.
if [ -n "${WAKE_CRON:-}" ]; then
  "$FLY" sprites automations create -o "$ORG" "$SPRITE" send-posts --cron "$WAKE_CRON" --timezone "${WAKE_TZ:-UTC}" --wake --timeout 2m
fi

echo "Starting..."
on_sprite "cd $APP && (sprite-env services list | grep -qw web && sprite-env services restart web) || sprite-env services create web --cmd node --args --env-file=$APP/.env,--experimental-strip-types,$APP/src/server.ts --http-port 8080"

echo
echo "Running at $URL (private)."
on_sprite "grep '^INVITE_CODE=' $APP/.env"
[ -n "${ANTHROPIC_GATEWAY_URL:-}" ] || grep -qE "^(FIREWORKS|NEBIUS)_API_KEY=." .env 2>/dev/null || echo "Next: add the Anthropic connector in the Fly dashboard, then rerun with ANTHROPIC_GATEWAY_URL set."
echo "To publish it: $FLY sprites config update -o $ORG -s $SPRITE --url-auth public"
