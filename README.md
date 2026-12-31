# fin-app — Local-First Personal Finance Aggregator & Ledger

[![CI](https://github.com/Blurpste/Finance-App/actions/workflows/ci.yml/badge.svg)](https://github.com/Blurpste/Finance-App/actions/workflows/ci.yml)

A single-user, local-first personal finance dashboard and transaction ledger that unifies checking, savings, and credit card activity (modeled for **America First Credit Union** and **Capital One**) into real-time net-liquid balances without third-party aggregators or cloud databases.

Built with **Next.js 16 (App Router, Turbopack)**, **React 19**, **TypeScript**, **SQLite (`better-sqlite3`)**, **Drizzle ORM**, **Zod**, **Recharts**, and **Vitest**.

---

## Try the Demo in 2 Minutes

No bank credentials, API keys, or `.env.local` file required.

> **Before you start (especially on Windows):**
> - Clone and run commands in a normal user directory (e.g., `~/projects` or `C:\Users\<you>\projects`), **not** `C:\Windows\System32`.
> - `better-sqlite3` is a native SQLite addon. If `npm ci` cannot use a prebuilt binary for your Node/OS combination, it falls back to `node-gyp rebuild` and requires Python 3 plus a C++ toolchain (**Visual Studio Build Tools** with the **Desktop development with C++** workload on Windows).

### macOS / Linux (Bash / Zsh)

```bash
git clone [https://github.com/Blurpste/Finance-App.git](https://github.com/Blurpste/Finance-App.git)
cd Finance-App
npm ci
DATABASE_PATH=./data/demo.db npm run db:seed:demo
DATABASE_PATH=./data/demo.db npm run dev
```

### Windows (PowerShell)

```powershell
git clone [https://github.com/Blurpste/Finance-App.git](https://github.com/Blurpste/Finance-App.git)
cd Finance-App
npm ci
$env:DATABASE_PATH = ".\data\demo.db"
npm run db:seed:demo
npm run dev
```

> **Re-running in an existing clone:** Skip `git clone`, `cd` into your existing `Finance-App` directory, set `DATABASE_PATH` for your shell, and run `npm run db:seed:demo` and `npm run dev`.

Open `http://127.0.0.1:3000` and try:
1. **Dashboard (`/`):** Inspect Net Liquid, expandable AFCU cash breakdown, Capital One pending badge, monthly cashflow (excluding transfers), and Recharts graphs across 3 months of fictional data.
2. **Needs Review Triage Queue:** Approve **`BLUEBIRD CAFE #102`** with **Always apply rule to similar** checked (press `Enter`)—watch **`BLUEBIRD CAFE #218`** automatically backfill in the ledger.
3. **CSV Reconciliation (`/import`):** Select **Classic Checking**, drag and drop [`examples/sample-statement.csv`](examples/sample-statement.csv), and verify it reports **14 parsed, 12 inserted, 2 duplicates skipped, 1 rule applied**. Drop it a second time to confirm **0 inserted, 14 duplicates skipped**.
4. **Parser Diagnostics (`/import`):** Inspect the sample `needs_parser` alert and click **Copy Anonymized Fixture**.

> **Safety guard:** `npm run db:seed:demo` refuses to run if the target database already contains transactions unless `-- --force` is explicitly passed.

---

## Use With Your Own Finances

1. **Initialize a clean database** (runs Drizzle migrations + idempotently seeds default accounts and categories):
   ```bash
   npm run db:setup
   ```
2. **Choose your ingestion mode:**
   - **CSV / QFX / OFX only (offline, zero config):** Start `npm run dev`, set starting balances under **`/accounts`**, and drag-and-drop statement exports into **`/import`**. Clicking **Sync Now** without IMAP credentials cleanly returns HTTP `400` with a setup message—no crash.
   - **Live Gmail IMAP + optional AI categorization:** Copy `.env.example` to `.env.local`, enable 2-Step Verification on a dedicated finance Gmail inbox, add a 16-character App Password (`IMAP_USER`, `IMAP_APP_PASSWORD`), and optionally set `GEMINI_API_KEY` (or `LLM_PROVIDER=ollama` for local-only Ollama) and `PII_REDACT_NAMES`.
   - **Optional background polling:** Set `ENABLE_AUTO_SYNC=true` and `SYNC_INTERVAL_SEC=60` in `.env.local`.
3. **Add or tune bank parsers:** See [`docs/ADDING_A_PARSER.md`](docs/ADDING_A_PARSER.md) for creating fixture-driven parsers under `src/ingest/parsers/` and registering them in `src/ingest/router.ts`.

---

## Privacy & Integrity Guarantees

- **Loopback-only by default:** Both `npm run dev` and `npm run start` bind exclusively to `127.0.0.1`.
- **Zero floating-point balance math:** All monetary values are stored, aggregated, parsed, and formatted strictly as safe integer cents—on both server and UI (`src/ledger/balances.ts`, `src/lib/money.ts`).
- **PII scrubbing before AI calls:** `scrubPII()` redacts email addresses, phone numbers, URL query tokens, SSN-like strings, masked/grouped card and account numbers, remaining `>= 4`-digit runs, and configured user names (`PII_REDACT_NAMES`) before any description or alert body reaches an external LLM.
- **Local-only data:** `.env*` (except `.env.example`), `data/`, `*.db*`, raw `.eml` files, and statement exports (except `examples/*.csv`) are gitignored.

---

## Architecture Flow

```text
  Gmail IMAP (imapflow + mailparser)        CSV / QFX / OFX Upload
                 │                                     │
                 ▼                                     ▼
   raw_emails persistence (replayable)     Deterministic CSV fingerprint
   + noise filter (ignored non-txns)        (same-day occurrence index)
                 │                                     │
                 ▼                                     │
   Fixture-driven institution parsers                  │
   (AFCU & Capital One; optional LLM                   │
    fallback keeps status=needs_parser)                │
                 │                                     │
                 └────────────────┬────────────────────┘
                                  ▼
        Idempotent insert (SHA-256 raw_fingerprint UNIQUE
          + reconciled_fingerprints merge ledger)
                                  │
                                  ▼
        Reconciliation & pairing (src/ledger/reconcile.ts)
- Pending → posted exact match (±5 days)
- Restaurant tip settlement (100%–135%, ±4 days)
- Cross-account transfer & autopay pairing (≤4 biz days)
                                  │
                                  ▼
        Two-tier categorization (src/ledger/categorize.ts)
- Tier 1: merchant_rules (priority ASC; bypasses LLM)
- Tier 2: Batched Gemini (@google/genai enum schema)
            or local Ollama + Zod validation (≥0.85 auto-approve)
                                  │
                                  ▼
     Next.js 16 App Router API & UI ([http://127.0.0.1:3000](http://127.0.0.1:3000))
       /  Dashboard · /accounts · /rules · /import
```

---

## Key Engineering Details

- **Anchor-and-delta real-time balances (`src/ledger/balances.ts`):** Because alert emails report transaction deltas rather than running balances, each account stores a verified `balance_anchors` record and computes live totals strictly using UTC epoch comparisons (`occurred_at > anchored_at`):
  - Assets (`checking`, `savings`): `anchor + Σ(deltas)`
  - Liabilities (`credit_card`, positive = owed): `anchor - Σ(deltas)`
  - `Net Liquid = Σ(active assets) - Σ(active liabilities)`
- **Merge-safe idempotency (`reconciled_fingerprints`):** When a posted CSV or clearing row settles into an existing pending row during reconciliation, the absorbed `raw_fingerprint` is recorded in `reconciled_fingerprints` inside the same SQLite transaction so re-importing the same file never recreates the absorbed row and never causes false positives on identical same-day purchases.
- **Single-flight sync lock (`src/lib/sync-service.ts`, `src/lib/poller.ts`):** A global in-process mutex prevents overlapping `sync_runs` across manual **Sync Now** requests (`409 Conflict`) and the optional background poller (`src/instrumentation.ts`).
- **Two-tier categorization with strict validation:** Tier 1 supports scoped `contains`, `exact`, and safe `regex` rules with automatic backfill on approval. Tier 2 batches up to 20 scrubbed transactions per request using Gemini's `responseSchema` enum (or local Ollama), enforces Zod validation, and routes items below `0.85` confidence to the **Needs Review** triage queue.
- **SQLite schema (8 tables):** `accounts`, `balance_anchors`, `categories`, `raw_emails`, `transactions`, `merchant_rules`, `sync_runs`, and `reconciled_fingerprints`, managed via Drizzle migrations under `drizzle/`.

---

## Requirements & Troubleshooting

- **Node.js `>= 22`** (CI runs Node `22` on `ubuntu-latest`; also verified with `better-sqlite3` `13.2.0` on Node `v26.15.1` on Windows).
- **`better-sqlite3` native module:** Prebuilt binaries are downloaded automatically on common platforms. If `npm ci` falls back to compiling from source (`node-gyp rebuild`), install Python 3 and a C++ toolchain (`build-essential` on Linux, Xcode Command Line Tools on macOS, or **Visual Studio Build Tools** with **Desktop development with C++** on Windows).
- **Loopback binding (`127.0.0.1`):** The dev and production servers intentionally bind to `127.0.0.1:3000` so your local ledger is not exposed on your LAN. Open `http://127.0.0.1:3000` (not `0.0.0.0`).
- **Windows PowerShell env vars:** PowerShell does not support `KEY=VAL cmd` inline syntax; set `$env:DATABASE_PATH = ".\data\demo.db"` before running `npm run db:seed:demo` or `npm run dev`.
- **Clean reinstall / `EPERM` locks on Windows:** If deleting `node_modules` fails with `EPERM`, close editors, watchers, and File Explorer windows pointing at the repo before retrying `npm ci`.
- **Verification commands:**
  ```bash
  npm run typecheck
  npm test
  npm run build
  ```

---

## Live IMAP & Parser Calibration Status

- The initial regexes in `src/ingest/parsers/afcu.ts` and `src/ingest/parsers/capital-one.ts` are calibrated against the **anonymized sample fixtures** in `tests/fixtures/`.
- Live Gmail IMAP calibration against real institution emails has not yet been committed—use `/import` → **Copy Anonymized Fixture** and [`docs/ADDING_A_PARSER.md`](docs/ADDING_A_PARSER.md) to tune patterns against your own sanitized alerts locally.

---

## Project Structure

```text
.github/workflows/     GitHub Actions CI (typecheck, test, build)
docs/                  Contributor guides (ADDING_A_PARSER.md)
drizzle/               SQL migrations & snapshots
examples/              Synthetic sample-statement.csv for /import testing
src/
  ai/                  pii-scrubber, LLMProvider interface, Gemini & Ollama adapters
  app/                 App Router pages (/, /accounts, /rules, /import) & /api/** routes
  components/          Dashboard, triage queue, ledger table, charts, modals
  db/                  SQLite client, Drizzle schema, idempotent seed & opt-in demo seed
  ingest/              Gmail IMAP connector, router, CSV/QFX importer, parsers
  ledger/              Integer-cent balances, fingerprinting, reconciliation, categorizer
  lib/                 Sync single-flight lock, auto-sync poller, UI money utils, DTO types
  instrumentation.ts   Optional server-startup background poller hook
tests/                 Vitest unit/integration tests & anonymized JSON fixtures
```

---

## License

[MIT](LICENSE)

---

## Unverified Notes (Not Included in README Above)

- Exact `package.json` `engines.node` range and full script list were not directly verified in this session.
- Exact `.env.example` variable names and defaults were preserved as provided rather than independently audited.
- Cross-command `DATABASE_PATH` handling across all scripts (such as `npm run start`) was not independently verified.
