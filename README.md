# TaskFlow Web UI + API Hybrid Sandbox

Purpose-built Playwright E2E training sandbox running on **Cloudflare Workers Static Assets + Hono + D1**, paired with the **Playwright UI & Flake-Free E2E Testing** course.

**One sandbox runs everything:** booting this repository starts **both** the TaskFlow Web UI SPA and its `/api/*` backend together on port `8789` — you do not need to run `taskflow-api-sandbox` separately.

- **Hosted exploration target:** [https://ui-sandbox.jonsalud.net](https://ui-sandbox.jonsalud.net) (great for quick browser inspection; subject to shared daily usage limits).
- **Local Twin / GitHub Codespaces:** Identical Web UI + `/api/*` + D1 SQLite running on `http://127.0.0.1:8789` for unlimited automated suites (`--workers=4`), `--repeat-each=10` race reproduction, visual baselines, and CI runs.

---

## Training Setup

### Option A — GitHub Codespaces (Zero Local Install, Recommended)

1. Click **Use this template** (or open [jon-salud/taskflow-ui-sandbox](https://github.com/jon-salud/taskflow-ui-sandbox)) → **Code → Codespaces → Create codespace on main**.
2. Wait ~1 minute while `.devcontainer/devcontainer.json` installs Node `24` LTS + Python `3.12`, creates `.dev.vars`, runs `npm ci`, generates Wrangler types, and applies the local D1 migration automatically.
3. In Terminal 1, start both the Web UI and `/api/*` backend:
   ```bash
   npm run dev
   ```
4. In Terminal 2, verify the sandbox is healthy:
   ```bash
   npm run verify
   ```
5. Install Playwright Chromium inside the Codespace (for TypeScript `@playwright/test` or Python `pytest-playwright`):
   ```bash
   # TypeScript
   npx playwright install --with-deps chromium
   # Or Python
   playwright install --with-deps chromium
   ```
6. **URLs in Codespaces:**
   - Inside the Codespace terminal, point all Playwright `baseURL` settings at `http://127.0.0.1:8789`.
   - To view the TaskFlow Web UI in your desktop browser, open port `8789` from the **Ports** tab (`https://<codespace>-8789.app.github.dev`). If external desktop tools need access, set port `8789` visibility to **Public**.

### Option B — Local Machine

Requires **Node.js `>= 22.19.0`** (Node `24` LTS recommended).

```bash
git clone https://github.com/jon-salud/taskflow-ui-sandbox.git
cd taskflow-ui-sandbox
cp .dev.vars.example .dev.vars
npm ci
npm run types
npx wrangler d1 migrations apply DB --local -y
npm run dev
```

Open `http://127.0.0.1:8789` in your browser, and run `npm run verify` in a second terminal.

---

## Synthetic Demo Accounts (Zero PII)

| Role | Tenant | Email | Password | Permissions |
|---|---|---|---|---|
| **Admin** | `acme` | `admin@acme.test` | `demo-admin-pass` | Full CRUD + `/admin` workspace audit |
| **Member** | `acme` | `alice@acme.test` | `demo-alice-pass` | Full task CRUD (`403` on `/admin`) |
| **Viewer** | `acme` | `viewer@acme.test` | `demo-viewer-pass` | Read-only (`403` on mutations & `/admin`) |
| **Member** | `globex` | `bob@globex.test` | `demo-bob-pass` | Isolated `globex` tenant tasks |

---

## Opt-In Bug Modes

Activate via the **Sandbox Controls** drawer, URL query (`?bug=slow-hydration,visual-shift`), or `X-Bug-Mode` header:

| Bug Mode | Behavior | Course Module |
|---|---|---|
| `slow-hydration` | 900ms loading skeleton before Board hydration | Module A2 |
| `dom-reorder` | Inserts announcement banner + shifts column order after 350ms | Module A2 |
| `stale-dom` | Re-mounts Board container mid-filter | Module A3 |
| `flaky-toast` | Dismisses toast notifications in 450ms | Module A3 |
| `network-500` | Task mutations return HTTP `500` + Board optimistic rollback | Module A4 |
| `auth-expiry` | Returns `401 SESSION_EXPIRED` mid-session | Module B1 |
| `cross-tenant-ui` | Leaks `globex` tasks into `acme` workspace views | Module B1 |
| `visual-shift` | Shifts Release CTA `12px` and clips badge text on `/visual` | Module B3 |
| `race-condition` | Out-of-order search latency overwrites newer results | Module B4 |

---

## API + UI Hybrid Seeding Pattern (Module A4)

Use `APIRequestContext` to reset and seed per-worker `X-Session-Id` state before `page.goto()`:

```bash
# 1. Authenticate and capture token/cookie
curl -s -X POST http://127.0.0.1:8789/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"alice@acme.test","password":"demo-alice-pass"}'

# 2. Reset a worker's isolated partition
curl -s -X POST http://127.0.0.1:8789/api/session/reset \
  -H "Authorization: Bearer <TOKEN>" \
  -H "X-Session-Id: worker-1-spec"
```

---

## Linux Docker Visual Baseline Parity (Module B3)

Run snapshot comparisons inside Microsoft's pinned Playwright Linux container so local macOS/Windows font hinting matches GitHub Actions Ubuntu runners:

```bash
docker run --rm --network host -v "$PWD:/work" -w /work \
  mcr.microsoft.com/playwright:v1.52.0-noble \
  npx playwright test tests/visual.spec.ts
```

---

## Self-Hosting on Cloudflare Workers (Optional)

Run local checks first (`npm run typecheck && npm run verify`), or deploy your own copy:

```bash
npx wrangler login
npx wrangler d1 create playwright-ui-sandbox-db
# Copy the returned database_id into wrangler.jsonc
npx wrangler d1 migrations apply DB --remote
npm run deploy
npx wrangler secret put SANDBOX_SIGNING_SECRET
```
