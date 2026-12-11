# TaskFlow Web UI + API Hybrid Sandbox (`ui-sandbox.jonsalud.net`)

Purpose-built Playwright E2E training sandbox running on **Cloudflare Workers Static Assets + Hono + D1**. Designed to pair with Course 02 (**Playwright UI & Flake-Free E2E Testing**):

- **Hosted mode (`ui-sandbox.jonsalud.net`, `$0/month` Free tier):** Zero-install T1–T2 exploration and single-run smoke checks with `X-Session-Id` isolation and atomic D1 `ROW_COST` metering (`80,000` D1 rows written / `85,000` requests daily soft caps).
- **Local Twin / GitHub Codespaces:** Identical Worker + SPA + D1 SQLite running locally on `http://127.0.0.1:8789` so parallel Playwright suites (`--workers=4`), `--repeat-each=10` race reproduction, Linux Docker visual baselines, and CI runs consume **`0` hosted quota**.

---

## 1. Local Twin Quick Start

Requires Node `>= 22.19.0` (Wrangler 4 requirement).

```bash
git clone https://github.com/jon-salud/taskflow-ui-sandbox.git
cd taskflow-ui-sandbox
cp .dev.vars.example .dev.vars
npm ci
npm run types
npx wrangler d1 migrations apply DB --local -y
npm run dev
```

Open `http://127.0.0.1:8789` in your browser.

### GitHub Codespaces Notes
- Inside the Codespaces terminal, run tests against `http://127.0.0.1:8789`.
- To open the UI in your desktop browser, use the **Ports** tab forwarded URL for port `8789` (if external tools hit it, set port visibility to **Public**).

---

## 2. Synthetic Demo Accounts (Zero PII)

| Role | Tenant | Email | Password | Permissions |
|---|---|---|---|---|
| **Admin** | `acme` | `admin@acme.test` | `demo-admin-pass` | Full CRUD + `/admin` workspace audit |
| **Member** | `acme` | `alice@acme.test` | `demo-alice-pass` | Full task CRUD (`403` on `/admin`) |
| **Viewer** | `acme` | `viewer@acme.test` | `demo-viewer-pass` | Read-only (`403` on mutations & `/admin`) |
| **Member** | `globex` | `bob@globex.test` | `demo-bob-pass` | Isolated `globex` tenant tasks |

---

## 3. Opt-In Bug Modes

Activate via the **Sandbox Controls** drawer, URL query (`?bug=slow-hydration,visual-shift`), or `X-Bug-Mode` header:

| Bug Mode | Behavior | Primary Course Topic |
|---|---|---|
| `slow-hydration` | 900ms loading skeleton before Board hydration | T2 Auto-Waiting |
| `dom-reorder` | Inserts announcement banner + shifts column order after 350ms | T2 Resilient Locators |
| `stale-dom` | Re-mounts Board container mid-filter | T3 Dynamic UI |
| `flaky-toast` | Dismisses toast notifications in 450ms | T3 Dynamic UI |
| `network-500` | Task mutations return HTTP `500` + Board optimistic rollback | T4 Network Mocking |
| `auth-expiry` | Returns `401 SESSION_EXPIRED` mid-session | T5 Auth Hygiene |
| `cross-tenant-ui` | Leaks `globex` tasks into `acme` workspace views | T5 Role/Tenant Isolation |
| `visual-shift` | Shifts Release CTA `12px` and clips badge text on `/visual` | T7 Visual Regression |
| `race-condition` | Out-of-order search latency overwrites newer results | T8 Trace Viewer Forensics |

---

## 4. API + UI Hybrid Seeding Pattern (Topic 4)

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

## 5. Linux Docker Visual Baseline Parity (Topic 7)

Run snapshot comparisons inside Microsoft's pinned Playwright Linux container so local macOS/Windows font hinting matches GitHub Actions Ubuntu runners:

```bash
docker run --rm --network host -v "$PWD:/work" -w /work \
  mcr.microsoft.com/playwright:v1.52.0-noble \
  npx playwright test tests/visual.spec.ts
```

---

## 6. Verification & Production Deployment

Run the automated end-to-end verification suite:

```bash
npm run typecheck
npm run verify
```

To deploy to `ui-sandbox.jonsalud.net`:
1. Create the D1 database (`npx wrangler d1 create playwright-ui-sandbox-db`).
2. Copy `deploy/ui-sandbox.wrangler.example.jsonc` to `deploy/ui-sandbox.deploy.jsonc` (gitignored) and set `database_id`.
3. Apply remote migrations, set `SANDBOX_SIGNING_SECRET`, and deploy:
   ```bash
   npx wrangler d1 migrations apply DB --remote --config deploy/ui-sandbox.deploy.jsonc
   npx wrangler secret put SANDBOX_SIGNING_SECRET --config deploy/ui-sandbox.deploy.jsonc
   npx wrangler deploy --config deploy/ui-sandbox.deploy.jsonc
   ```
