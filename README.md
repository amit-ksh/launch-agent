# Launch agent

For indie developers: paste a public GitHub repo and a live app link, get a page review, launch drafts where each claim points to your own code, a demo video, swipeable slides for TikTok and Instagram, a week of drafts you approve one by one, a posting queue, post results, a reply inbox, an ideas board and a weekly plan.

Built for Fly.io Hack-mas 2026. "Launch agent" is a working name.

## Run it on your machine

```sh
pnpm install
pnpm start                      # http://127.0.0.1:8080
```

Needs Node 22.16+, ffmpeg (for videos) and Chrome, Edge or Playwright's Chromium (for screenshots and videos).

AI access, pick one:

- `FIREWORKS_API_KEY` for Fireworks AI (used whenever it is set)
- `NEBIUS_API_KEY` for Nebius Token Factory (used when there is no Fireworks key)
- `ant auth login` or set `ANTHROPIC_API_KEY` (ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart)
- `MODEL_PROVIDER=claude-cli pnpm start` uses your signed-in Claude Code with its tools off. Local testing only.

Everything else is optional and listed in `.env.example`. A feature without its keys says so in the app.

| Without keys | With keys |
| --- | --- |
| Email and password sign-in | WorkOS sign-in |
| Everything free, capped per day | Paddle plans and one-time kit |
| "Open" fills the site's compose box | Publish to LinkedIn and Reddit. X is coming soon (`X_ENABLED=yes` switches it on; X charges per use) |
| Paste comments | Fetch X, Reddit, YouTube and Instagram comments (LinkedIn offers no way to read them) |
| Download the video | Publish it to YouTube or Instagram, or send it to TikTok |
| Download slides with their caption | Publish them to Instagram as a carousel, or send them to TikTok as a video |
| Type a post's numbers in | Read them from Instagram, YouTube, Reddit and TikTok |
| Copy a reply | Send it on X, Reddit, YouTube or Instagram |
| Silent video with captions | Voiceover |

## Slides

"Get ideas" writes five posts in formats people already swipe through (POV, put a finger down, question, hot take, relatable, step by step). You edit the words and pick the pictures, then it draws the slides at 1080 by 1920 for TikTok and 1080 by 1350 for Instagram.

- Slides use your screenshots, pictures you add, and only the claims you left ticked. There are no AI-made people or photos.
- A slide about the product without a source is flagged, and so is any figure the sources do not show.
- To TikTok they go as a short video, because TikTok takes photo posts only from a web domain it has verified. By default it lands in your TikTok drafts; posting directly is visible only to you, which is TikTok's rule for apps it has not audited.
- "Remake" takes a post you paste and writes the same shape with your claims. Sentences copied from it are dropped.

## Your week, results and recordings

- **Week**: one click drafts five slideshows and two text posts. Approve, edit or skip each. Approved slides can post to Instagram or TikTok drafts on their day, once, and never more than an hour late.
- **Results**: views, likes and comments per post, read where a connected account can say and typed where it cannot. New ideas and the weekly plan lean on what was seen most.
- **Screen recordings**: upload an MP4, MOV or WebM and get a vertical demo with a hook and captions. The upload is deleted after use.

## On a Sprite

The quick way is `bash scripts/deploy-sprite.sh` (see the top of the script). It makes a small Sprite named `dev-launch-kit` that sleeps when idle, and caps its spending at $3 a month (`SPEND_LIMIT`), because going past Fly's free $5 bills the whole month. Service keys you fill in a local `.env` are copied to the Sprite on each deploy; the Sprite keeps its own address, secret and invite code. Removing a key locally does not remove it from the Sprite. To read GitHub through a Sprites connector, deploy with `GITHUB_API_BASE` set to its gateway URL (`fly sprites connectors list`). By hand:

1. Add the GitHub connector in the Fly dashboard and allow the Sprite (and the Anthropic one if you use Claude).
2. Copy the project, then `pnpm install`, `pnpm exec playwright-core install --with-deps chromium`, and install ffmpeg.
3. Set `HOST=0.0.0.0`, `PUBLIC_URL`, `APP_SECRET`, `INVITE_CODE` and the gateway URLs, such as `http://sprite.internal/v1/gateway/anthropic/<id>`.
   For Composio, also set the project's verifier URL to `PUBLIC_URL/connect/composio/verify`. It covers the whole Composio project, so use a project of its own.
4. Run it as a service: `sprite-env services create web --cmd node --args --env-file=.env,--experimental-strip-types,src/server.ts --http-port 8080`
5. Go public when ready: `CONFIRM=yes bash scripts/go-public.sh` (opens the address and points Paddle's payment notices at it).
6. A sleeping Sprite sends nothing. A post over an hour late is held for its author, not sent. To send on time, deploy with `WAKE_CRON='0 9 * * *' WAKE_TZ=<your zone>`; posts due in the hour before each wake-up are sent, and each wake-up uses a little of your allowance.

## What has and has not been tested

Tested: the automated tests; a real analysis, kit, comment sorting, ideas and weekly plan against a public repo on Nebius (GLM-5.4 and gpt-oss-120b); the same plus a video through the Claude Code provider; the screens in a browser at desktop and phone sizes.

Also tested: publishing a video to YouTube and a text post to Reddit through Composio, Reddit comment reading, a Paddle sandbox checkout with its real events replayed into the app (upgrade, portal link, cancel), Deepgram voiceover, and on a Sprite the pages, screenshots, a voiced video, and a full analysis and launch kit with GitHub read through the connector.

The app now uses GLM-5.4 (writing) and GLM-5.3 Flash (sorting) on Fireworks. On Fireworks only comment sorting and a weekly plan have been run so far.

Post ideas were written by GLM-5.4 on Nebius from a saved analysis, and the slides drawn, downloaded and unzipped on Windows. Neither has been run on a Sprite yet.

The week, TikTok, results, remake and recording demos pass tests with stand-ins; recording demos and the new screens were also checked locally in a browser with a generated clip.

Not tested against the real service: the Claude API and connector route, WorkOS, publishing to X, LinkedIn, Instagram or TikTok (slides included), reading YouTube or Instagram comments, and reading post results through Composio. Each follows the provider's documentation and is covered, where possible, by stand-ins.

## Safety

- Pasted links cannot reach private addresses, including the connector gateway. The screenshot browser gets every page through that guard, sends only GET and submits no forms.
- Private repos are refused, even when a connector account can see them. Repo code is never run.
- Repo, page and comment text is treated as material, never as instructions.
- A claim is kept only if its quote exists in the named source. That does not prove the quote supports it.
- Each user sees only their own data. Passwords use scrypt; account tokens are encrypted; webhooks are checked by signature.
- Only approved posts are sent.
- Known limits: email addresses are not verified in password mode; signup counts from the tracking pixel can be inflated; limits are kept in one server's memory.

## Numbers

`pnpm stats` shows accounts, who ran an analysis, who pays and who came back. On the Sprite: `fly sprites exec -o personal -s dev-launch-kit -- bash -lc "cd /home/sprite/launch-agent && node --env-file=.env --experimental-strip-types src/stats.ts"`

## Develop

```sh
pnpm test
pnpm typecheck
```
