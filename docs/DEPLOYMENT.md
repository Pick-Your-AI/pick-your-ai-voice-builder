# Deploying `voicedemo.pickyour.ai`

Production deployment runbook for the Pick Your AI Voice Builder at **`https://voicedemo.pickyour.ai`**.

## Architecture

```
Browser (https://voicedemo.pickyour.ai)
  │
  ▼
Cloudflare Edge (zone: pickyour.ai · SSL: Full (strict))
  ├─ Cloudflare Access (Self-Hosted App · Email One-Time Pin reusable policy)
  │
  ├── /*  ──────────────────► GoDaddy cPanel Origin (107.180.118.46)
  │                           ~/public_html/voicedemo.pickyour.ai/
  │                           (bundled app.js/app.css + hashed chunks, .br/.gz copies,
  │                            JSON data, contracts/v1/baseline, .htaccess)
  │
  └── /api/*  ──────────────► Cloudflare Worker (pickyour-voicedemo-api)
                              worker/src/index.js + worker/src/access.js
                              ├─ Verifies Same-Origin + Cloudflare Access RS256 JWT
                              ├─ GET  /api/config, /api/dictionary, /api/health
                              ├─ POST /api/stt-token → ElevenLabs single-use realtime token
                              ├─ POST /api/decide    → TypeSafe Jev (/v1/systemone, gzip)
                              ├─ POST /api/tts       → ElevenLabs streamed audio/mpeg
                              └─ POST /api/trace, /api/dictionary → 405 (disabled publicly)
```

### Why this split?

- GoDaddy shared cPanel hosting (`ofufzq652wn5` @ `107.180.118.46`) has Apache + PHP + Python, **no Node.js**, so `app/server.mjs` stays local-only.
- Hosting static files on GoDaddy reuses the same hardened SSH/rsync release & rollback model as `pickyour.ai`, while mounting the Cloudflare Worker solely on `voicedemo.pickyour.ai/api/*` keeps `ELEVENLABS_API_KEY` and `TYPESAFE_API_KEY` in Cloudflare Worker secrets with streaming MP3 support and zero disk recording.
- `workersDev: false` and `previewUrls: false` in `worker/cloudflare.config.ts` ensure the API Worker cannot be reached around Cloudflare Access.

---

## One-time setup

### 1. GoDaddy cPanel (origin docroot + AutoSSL)

In GoDaddy cPanel (`ofufzq652wn5` @ `107.180.118.46`):

1. **Domains → Create A New Domain**: add `voicedemo.pickyour.ai` with document root `/home/ofufzq652wn5/public_html/voicedemo.pickyour.ai` (uncheck "Share document root").
2. Ensure permissions on `/home/ofufzq652wn5/public_html/voicedemo.pickyour.ai` are `755` (`drwxr-xr-x`).
3. Once DNS record step #2 below is live, run **SSL/TLS Status → Run AutoSSL** so Let's Encrypt issues a valid origin certificate for `voicedemo.pickyour.ai` (required because Cloudflare zone SSL mode is **Full (strict)**).
   - `deploy/.htaccess` preserves `/.well-known/` and `cgi-bin/`, and `scripts/deploy/remote-release.sh` never modifies or deletes them.

### 2. Cloudflare DNS (`pickyour.ai` zone)

Create a single proxied A record in Cloudflare (`Andrew@peltekci.com's Account`, account ID `a3abcd2451736f6a3867db58e7c8ec05`):

| Name        | Type | Content          | Proxy                  |
| ----------- | ---- | ---------------- | ---------------------- |
| `voicedemo` | `A`  | `107.180.118.46` | Proxied (orange cloud) |

With `cf` CLI (authenticated via `cf auth login` or `CLOUDFLARE_API_TOKEN`):

```sh
cf dns records create -z pickyour.ai \
  --body '{"type":"A","name":"voicedemo","content":"107.180.118.46","proxied":true}'
```

Cloudflare Universal SSL already covers `*.pickyour.ai` and `pickyour.ai`. Leave zone SSL mode on **Full (strict)**.

### 3. Cloudflare Access (Email One-Time Pin)

Protect `voicedemo.pickyour.ai` in Cloudflare Zero Trust (**Access → Applications**) so paid ElevenLabs & TypeSafe Jev APIs require team/invite email verification:

1. Ensure the **One-time PIN** login method is enabled under **Settings → Authentication**.
2. Create a **Reusable Policy** under **Access → Policies** (do not use legacy app-scoped inline policies):
   - Name: `Voice Demo — Email OTP`
   - Action: `Allow`
   - Include rule: approved email addresses or domain (e.g., `@pickyour.ai` and invited testers)
3. _(Recommended for automated CI verification)_ Create a **Service Token** under **Access → Service Auth → Service Tokens** and a second **Reusable Policy**:
   - Name: `Voice Demo — Deploy Verify Service Auth`
   - Action: `Service Auth`
   - Include rule: that Service Token
4. Create a **Self-hosted** Access Application:
   - Application domain: `voicedemo.pickyour.ai` (all paths)
   - Session duration: `24 hours`
   - Policies: attach both reusable policies above
5. Copy the Application Audience (**AUD**) tag and your Access Team Domain (`https://<team>.cloudflareaccess.com`) — set them as GitHub Actions `production` variables `ACCESS_AUD` and `ACCESS_TEAM_DOMAIN` so `worker/src/access.js` also verifies the `Cf-Access-Jwt-Assertion` RS256 signature cryptographically.

### 4. GitHub Actions `production` environment

In `Pick-Your-AI/pick-your-ai-voice-builder` → **Settings → Environments → `production`** (deployment branch policy: `main` only):

#### Secrets

| Name                      | Purpose                                                                                                     |
| ------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `GODADDY_SSH_PRIVATE_KEY` | Same GoDaddy deploy SSH key used by `pick-your-ai-website`                                                  |
| `GODADDY_SSH_KNOWN_HOSTS` | Same pinned `known_hosts` lines for `107.180.118.46`                                                        |
| `CLOUDFLARE_API_TOKEN`    | Scoped Cloudflare API token (`Account: Workers Scripts Edit`, `Zone: Workers Routes Edit` on `pickyour.ai`) |
| `ELEVENLABS_API_KEY`      | ElevenLabs API key uploaded to Worker secrets                                                               |
| `TYPESAFE_API_KEY`        | TypeSafe Jev API key uploaded to Worker secrets                                                             |
| `CF_ACCESS_CLIENT_ID`     | _(Optional)_ Access Service Token Client ID for `verify-live.sh`                                            |
| `CF_ACCESS_CLIENT_SECRET` | _(Optional)_ Access Service Token Client Secret for `verify-live.sh`                                        |

#### Variables

| Name                    | Value                                                                                         |
| ----------------------- | --------------------------------------------------------------------------------------------- |
| `PRODUCTION_URL`        | `https://voicedemo.pickyour.ai`                                                               |
| `GODADDY_HOST`          | `107.180.118.46`                                                                              |
| `GODADDY_PORT`          | `22`                                                                                          |
| `GODADDY_USERNAME`      | `ofufzq652wn5`                                                                                |
| `CLOUDFLARE_ACCOUNT_ID` | `a3abcd2451736f6a3867db58e7c8ec05`                                                            |
| `ACCESS_TEAM_DOMAIN`    | `https://<team>.cloudflareaccess.com`                                                         |
| `ACCESS_AUD`            | `<Access Application AUD tag>`                                                                |
| `DEPLOY_DISPATCHERS`    | _(Repository variable)_ Comma-separated GitHub logins allowed to run manual deploys/rollbacks |

---

## Deploying & Rolling Back

- **Automatic deploy:** Every merge to `main` runs `CI` (lint, format, contracts, 24 offline app checks, Worker unit tests, static `dist/` build, and Worker `cf deploy --dry-run`), then deploys GoDaddy static files and the Cloudflare Worker.
- **Manual static rollback:** Run **Actions → Deploy production → Run workflow** with `rollback_to=<full 40-char sha>` of a retained release on GoDaddy (the last 5 releases plus current/previous are retained in `~/voicedemo-releases/`).
- **Worker rollback:** Use `cf workers deployments list` / `cf workers versions` (or Cloudflare Dashboard → Workers → `pickyour-voicedemo-api` → Deployments → Rollback).

## Local Checks

```sh
npm run lint
npm run format:check
npm run contracts:verify
npm run check
npm run check:worker
npm run build:dist
cd worker && npm run deploy:dry-run
```
