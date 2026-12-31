# fin-app — Local-First Personal Finance Aggregator & Ledger

A single-user, local-first personal finance dashboard and transaction ledger that unifies checking, savings, and credit card activity (modeled for **America First Credit Union** and **Capital One**) into real-time net-liquid balances without third-party aggregators or cloud databases.

Built with **Next.js 16 (App Router, Turbopack)**, **React 19**, **TypeScript**, **SQLite (`better-sqlite3`)**, **Drizzle ORM**, **Zod**, **Recharts**, and **Vitest**.

---

## Privacy & Integrity Guarantees

- **Loopback-only by default:** Both `npm run dev` and `npm run start` bind exclusively to `127.0.0.1`.
- **Zero floating-point balance math:** All monetary values are stored, aggregated, parsed, and formatted strictly as safe integer cents—on both the server and the UI (`src/ledger/balances.ts`, `src/lib/money.ts`).
- **PII scrubbing before AI calls:** `scrubPII()` redacts email addresses, phone numbers, URL query tokens, SSN-like strings, masked/grouped card and account numbers, remaining `>= 4`-digit runs, and configured user names (`PII_REDACT_NAMES`) before any description or alert body reaches an external LLM.
- **Local-only data:** `.env*` (except `.env.example`), `data/`, `*.db*`, raw `.eml` files, and statement exports (`.csv`/`.qfx`/`.ofx`) are gitignored.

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
          • Pending → posted exact match (±5 days)
          • Restaurant tip settlement (100%–135%, ±4 days)
          • Cross-account transfer & autopay pairing (≤4 biz days)
                                  │
                                  ▼
        Two-tier categorization (src/ledger/categorize.ts)
          • Tier 1: merchant_rules (priority ASC; bypasses LLM)
          • Tier 2: Batched Gemini (@google/genai enum schema)
            or local Ollama + Zod validation (≥0.85 auto-approve)
                                  │
                                  ▼
     Next.js 16 App Router API & UI (http://127.0.0.1:3000)
       /  Dashboard · /accounts · /rules · /import
```

---

## Key Engineering Details

- **Anchor-and-delta real-time balances (`src/ledger/balances.ts`):** Because alert emails report transaction deltas rather than running balances, each account stores a verified `balance_anchors` record and computes live totals strictly using UTC epoch comparisons (`occurred_at > anchored_at`):
  - Assets (`checking`, `savings`): `anchor + Σ(deltas)`
  - Liabilities (`credit_card`, positive = owed): `anchor - Σ(deltas)`
  - `Net Liquid = Σ(active assets) - Σ(active liabilities)`
- **Merge-safe idempotency (`reconciled_fingerprints`):** When a posted CSV or clearing row settles into an existing pending row during reconciliation, the absorbed `raw_fingerprint` is recorded in `reconciled_fingerprints` inside the same SQLite transaction so re-importing the same file never recreates the absorbed row and never causes false positives on identical same-day purchases.
- **Single-flight sync lock (`src/lib/sync-service.ts`, `src/lib/poller.ts`):** A global in-process mutex prevents overlapping `sync_runs` across manual **Sync Now** requests (`409 Conflict`) and the optional background poller (`ENABLE_AUTO_SYNC=true`, `SYNC_INTERVAL_SEC=60`, started via `src/instrumentation.ts`).
- **Two-tier categorization with strict validation:** Tier 1 supports scoped `contains`, `exact`, and safe `regex` rules with automatic backfill on approval. Tier 2 batches up to 20 scrubbed transactions per request using Gemini's `responseSchema` enum (or local Ollama), enforces Zod validation, and routes items below `0.85` confidence to the **Needs Review** triage queue.
- **SQLite schema (8 tables):** `accounts`, `balance_anchors`, `categories`, `raw_emails`, `transactions`, `merchant_rules`, `sync_runs`, and `reconciled_fingerprints`, managed via versioned Drizzle migrations under `drizzle/`.
- **Test suite:** Vitest covers balance math & timezone boundaries, fixture parsers & MIME/HTML extraction, SHA-256 fingerprinting, pending-to-posted tip settlement & weekend autopay pairing, PII redaction & mocked Gemini/Ollama categorization, end-to-end API routes & single-flight locking, multipart CSV/QFX reconciliation, and UI money formatting.

---

## Local Setup

### Prerequisites
- **Node.js `>= 22`** (verified on `v26.15.1` / `npm 11.21.3`)

### 1. Install, configure, and seed

```bash
npm ci
cp .env.example .env.local
npm run db:seed
```

- `npm run db:seed` applies Drizzle migrations under `drizzle/` to `data/finance.db` and idempotently seeds 4 default accounts and 15 categories without overwriting user edits.
- All environment variables in `.env.example` are optional for offline/demo use (leave `IMAP_*` and `GEMINI_API_KEY` blank to run purely with manual transactions, CSV/QFX imports, and deterministic rules).

### 2. Run locally

```bash
npm run dev
```

Open `http://127.0.0.1:3000`:
- **`/accounts`** — Set starting verified balance anchors for each account.
- **`/import`** — Drag and drop a CSV, QFX, or OFX statement (optionally with an ending balance anchor) or inspect `needs_parser` raw emails and copy anonymized fixture JSON.
- **`/rules`** — Create/delete Tier 1 merchant rules and re-run rules across unreviewed transactions.
- **`/`** — View Net Liquid, expandable cash breakdown, pending card charges, monthly cashflow (excluding transfers), Recharts visualizations, the **Needs Review** triage queue (with `Enter` to approve and auto-rule backfill), and the searchable/filterable ledger.

### 3. Fixture demo (no bank credentials required)

To exercise ingestion, reconciliation, and rule backfill without connecting Gmail, run the Vitest suite—it executes against anonymized JSON fixtures in `tests/fixtures/` and isolated temporary/in-memory SQLite databases:

```bash
npm test
```

### 4. Verification commands

```bash
npm run typecheck
npm test
npm run build
```

---

## Live IMAP & Parser Calibration Status

- The initial regexes in `src/ingest/parsers/afcu.ts` and `src/ingest/parsers/capital-one.ts` are calibrated against the **anonymized sample fixtures** in `tests/fixtures/`.
- **Live Gmail IMAP calibration has not yet been run against real institution emails.** To calibrate locally:
  1. Enable 2-Step Verification on a dedicated finance Gmail inbox, generate a 16-character App Password, and set `IMAP_USER` / `IMAP_APP_PASSWORD` in `.env.local`.
  2. Run a sync from the dashboard and open `/import` to inspect any emails flagged `needs_parser`.
  3. Use **Copy Anonymized Fixture**, save sanitized samples under `tests/fixtures/` (never commit real `.eml` files or unredacted emails), and adjust the parser patterns until standard alerts report `parse_status = 'parsed'`.

---

## Project Structure

```text
drizzle/               SQL migrations & snapshots
src/
  ai/                  pii-scrubber, LLMProvider interface, Gemini & Ollama adapters
  app/                 App Router pages (/, /accounts, /rules, /import) & /api/** routes
  components/          Dashboard, triage queue, ledger table, charts, modals
  db/                  SQLite client, Drizzle schema, idempotent seed
  ingest/              Gmail IMAP connector, router, CSV/QFX importer, parsers
  ledger/              Integer-cent balances, fingerprinting, reconciliation, categorizer
  lib/                 Sync single-flight lock, auto-sync poller, UI money utils, DTO types
  instrumentation.ts   Optional server-startup background poller hook
tests/                 Vitest unit/integration tests & anonymized JSON fixtures
```

---

## License

[MIT](LICENSE)
#   F i n a n c e - A p p  
 