# Project Specification: Personal Real-Time Finance Aggregator & Ledger

## 1. Agent Operating Instructions & Constraints

* **Role:** You are building a local-first, single-user personal finance web application that unifies **America First Credit Union (AFCU)** and **Capital One** accounts into a real-time net-finance dashboard and transaction ledger.
* **No Guessing Bank Formats:** Do not hardcode fragile regexes from assumptions about AFCU or Capital One email wording. Build a fixture-driven parser architecture (`tests/fixtures/*.eml` / `*.json`) with a fallback LLM extractor for unknown templates, and log any unparsed bank email to `raw_emails` with `parse_status = 'needs_parser'` so the user can inspect and refine it.
* **Financial Integrity Rules:**
  * Store **all monetary values as integer cents** (`amount_cents: number`). Never use floating-point math for balances or totals.
  * Standardize signs immediately at ingestion: **money entering an account = positive (`+`)**, **money leaving an account = negative (`-`)** (for credit cards, purchases are `-` or liabilities tracked consistently—see Section 2.2).
  * Every ingestion run must be **100% idempotent**. Re-running sync on the same inbox or CSV must never create duplicate transactions.
* **Privacy & Security:**
  * Bind the local server to `127.0.0.1` by default.
  * Never commit `.env.local`, SQLite database files (`*.db`), or real bank emails to git.
  * Always pass raw bank descriptions through `scrubPII()` before sending them to any external LLM API.

---

## 2. Architecture Overview & Financial Model

### 2.1 Tracked Accounts

Seed the database with the user's initial account structure (editable in the UI):

* **America First Credit Union (`afcu`)**
  * `afcu_classic_checking` — Type: `checking` (Asset)
  * `afcu_share_savings` — Type: `savings` (Asset)
  * `afcu_student_savings` — Type: `savings` (Asset)
* **Capital One (`capital_one`)**
  * `capone_credit_card` — Type: `credit_card` (Liability)

### 2.2 Sign Convention & Net Finances Math

* **Asset Accounts (`checking`, `savings`):**
  * Deposits / Direct Deposits / Transfers In: `+amount_cents`
  * Purchases (POS) / ATM / ACH Debits / Transfers Out: `-amount_cents`
* **Liability Accounts (`credit_card`):**
  * Represent `balance_cents` as **amount owed** (a positive integer when you owe money, e.g., `$420.50` owed = `42050`).
  * Purchases / Charges: increase liability (`direction = 'outflow'`, stored as `-amount_cents` in `transactions.amount_cents`, and subtracts from net worth).
  * Refunds / Card Payments: decrease liability (`direction = 'inflow'`, stored as `+amount_cents` in `transactions.amount_cents`).
* **Balance Anchor Model (Critical for Email-Driven Real-Time Totals):**
  * Because bank alert emails report transaction deltas rather than full account balances on every swipe, each account maintains a `balance_anchors` record (`anchor_balance_cents`, `anchored_at`).
  * Live computed balance for an **Asset** account:

$$\text{Live Balance} = \text{anchor\_balance\_cents} + \sum(\text{transactions.amount\_cents where occurred\_at} > \text{anchored\_at})$$

  * Live computed balance owed for a **Credit Card** account:

$$\text{Live Owed} = \text{anchor\_balance\_cents} - \sum(\text{transactions.amount\_cents where occurred\_at} > \text{anchored\_at})$$

  * **Real-Time Net Liquid Finances:**

$$\text{Net Liquid} = (\text{Classic Checking} + \text{Share Savings} + \text{Student Savings}) - \text{Capital One Live Owed}$$

### 2.3 Modular "Mini-Plaid" Connector Architecture

Abstract all data ingestion behind a common `BankConnector` interface so the app supports real-time email alerts in V1 and upgrades cleanly to automated balance reconciliation later:

1. **Connector A (V1 Primary — Real-Time): Dedicated Gmail Poller**
   * Connects via IMAP (`imapflow` + Gmail App Password) to a dedicated finance-only Gmail inbox. *(IMAP with an App Password is the default because unverified Google Cloud OAuth apps expire refresh tokens every 7 days; support `googleapis` OAuth2 as an optional swap-in adapter).*
   * Polls on a configurable interval (default: every 60 seconds when running) plus a manual **"Sync Now"** button in the UI.
2. **Connector B (V1.5 — Reconciliation): CSV / QFX Statement Importer**
   * Drag-and-drop upload for AFCU and Capital One exported CSV/QFX files to backfill history, reconcile tip adjustments, and auto-update `balance_anchors`.
3. **Connector C (V2 Optional — Automated Pull): Local Playwright XHR Interceptor or SimpleFIN Bridge**
   * Stub a `connectors/playwright/` module (persistent Chromium profile + `page.on('response')` JSON interception + interactive MFA webhook pause/resume) and a `connectors/simplefin/` adapter (`GET /accounts`) conforming to the same `NormalizedTransaction[]` contract.

---

## 3. Tech Stack & Dependencies

| Layer | Technology | Rationale |
| --- | --- | --- |
| **Framework** | **Next.js 16** (App Router, TypeScript, Turbopack) + React 19 | Full-stack UI + API routes in one local project; current LTS line |
| **Styling & UI** | **Tailwind CSS** + `lucide-react` + **Recharts** | Clean table-first financial UI with fast inline editing |
| **Database & ORM** | **SQLite** (`better-sqlite3`) + **Drizzle ORM** (`drizzle-kit`) | Zero-infrastructure local file DB, strict TypeScript types, trivial backups |
| **Email Ingestion** | **`imapflow`** + **`mailparser`** (optional: `googleapis`) | Reliable real-time inbox polling and MIME/HTML-to-text parsing |
| **AI Categorizer** | **`@google/genai`** (Gemini structured JSON output) behind an `LLMProvider` interface | Enforces strict JSON Schema output; easily swappable for local Ollama |
| **Validation & Tests** | **Zod** + **Vitest** | Strict runtime schema validation and fixture-based parser unit tests |

---

## 4. Project Directory Structure

```text
fin-app/
├── .env.local                     # Gitignored secrets (IMAP creds, LLM key)
├── .env.example                   # Documented template
├── data/
│   └── finance.db                 # SQLite database (gitignored)
├── drizzle.config.ts
├── src/
│   ├── app/
│   │   ├── layout.tsx
│   │   ├── page.tsx               # Main Dashboard (Net Finances + Triage Queue + Ledger)
│   │   ├── accounts/page.tsx      # Account cards + Balance Anchor / Reconcile modal
│   │   ├── rules/page.tsx         # Merchant Naming & Categorization Rules manager
│   │   ├── import/page.tsx        # CSV/QFX Upload + Raw Unparsed Emails inspector
│   │   └── api/
│   │       ├── sync/route.ts      # POST trigger inbox sync; GET sync status
│   │       ├── summary/route.ts   # GET real-time net finances & account balances
│   │       ├── transactions/
│   │       │   ├── route.ts       # GET filtered ledger; POST manual transaction
│   │       │   └── [id]/route.ts  # PATCH rename/categorize/mark transfer + optional rule creation
│   │       ├── accounts/[id]/anchor/route.ts  # POST set verified balance anchor
│   │       ├── rules/route.ts     # GET/POST/DELETE merchant rules + backfill trigger
│   │       └── import/route.ts    # POST CSV/QFX reconciliation upload
│   ├── db/
│   │   ├── index.ts               # better-sqlite3 + Drizzle client
│   │   ├── schema.ts              # All SQLite table definitions
│   │   └── seed.ts                # Default accounts + default category taxonomy
│   ├── ingest/
│   │   ├── types.ts               # BankConnector, RawEmailInput, NormalizedTransaction
│   │   ├── gmail-imap.ts          # imapflow poller + UID checkpointing
│   │   ├── router.ts              # Routes raw emails by sender/subject to institution parser
│   │   ├── parsers/
│   │   │   ├── afcu.ts            # ACH, POS, ATM, Direct Deposit, Cross-account Transfer
│   │   │   ├── capital-one.ts     # Instant Purchase, Payment Posted, Credit/Refund
│   │   │   └── llm-fallback.ts    # Structured extraction fallback for unseen email formats
│   │   └── csv-importer.ts        # AFCU & Capital One CSV/QFX parser
│   ├── ledger/
│   │   ├── fingerprint.ts         # Deterministic idempotency hashing
│   │   ├── reconcile.ts           # Pending->Posted matcher + Transfer/Autopay pairer
│   │   ├── balances.ts            # Anchor + delta real-time balance & net worth calculator
│   │   └── categorize.ts          # Tier 1 merchant_rules -> Tier 2 LLM pipeline
│   ├── ai/
│   │   ├── pii-scrubber.ts        # Strips account #, card digits, names, emails before LLM calls
│   │   ├── provider.ts            # Pluggable LLMProvider interface
│   │   ├── gemini.ts              # @google/genai structured JSON implementation
│   │   └── ollama.ts              # Optional local-only fallback implementation
│   └── components/
│       ├── NetWorthHeader.tsx     # Net Liquid, AFCU Cash, CapOne Owed, Sync Now button
│       ├── NeedsReviewQueue.tsx   # Fast inline rename + category + "Always apply" rule checkbox
│       ├── TransactionTable.tsx   # Unified searchable/filterable inflow & outflow ledger
│       ├── AccountBalanceModal.tsx# Re-anchor account balance against live bank view
│       └── CashflowCharts.tsx     # Monthly spending by category & net worth trend
└── tests/
    ├── fixtures/
    │   ├── afcu-pos.json
    │   ├── afcu-ach.json
    │   ├── afcu-atm.json
    │   ├── afcu-direct-deposit.json
    │   ├── afcu-cross-transfer.json
    │   └── capone-purchase.json
    ├── parsers.test.ts
    ├── reconcile.test.ts
    └── categorize.test.ts
```

---

## 5. Database Schema (`src/db/schema.ts`)

Implement the following SQLite tables in Drizzle ORM:

```sql
CREATE TABLE accounts (
  id TEXT PRIMARY KEY,                    -- 'afcu_classic_checking', 'capone_credit_card', etc.
  institution TEXT NOT NULL,              -- 'afcu' | 'capital_one'
  name TEXT NOT NULL,                     -- 'Classic Checking', 'Share Savings', etc.
  type TEXT NOT NULL,                     -- 'checking' | 'savings' | 'credit_card'
  mask TEXT,                              -- optional last 4 digits for parser matching
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE balance_anchors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  balance_cents INTEGER NOT NULL,         -- assets: positive cash; credit_card: positive owed
  anchored_at TEXT NOT NULL,              -- ISO-8601 timestamp
  source TEXT NOT NULL,                   -- 'manual' | 'csv_import' | 'connector'
  note TEXT
);

CREATE TABLE categories (
  id TEXT PRIMARY KEY,                    -- slug e.g. 'groceries', 'dining', 'income_salary'
  name TEXT NOT NULL,                     -- Display name
  kind TEXT NOT NULL,                     -- 'income' | 'expense' | 'transfer'
  color TEXT NOT NULL,                    -- Hex badge color
  icon TEXT
);

CREATE TABLE raw_emails (
  id TEXT PRIMARY KEY,                    -- Gmail Message-ID or IMAP UID composite
  imap_uid INTEGER,
  from_address TEXT NOT NULL,
  subject TEXT NOT NULL,
  received_at TEXT NOT NULL,
  body_text TEXT NOT NULL,                -- Plain text stripped from HTML
  institution TEXT,                       -- 'afcu' | 'capital_one' | 'unknown'
  parse_status TEXT NOT NULL,             -- 'parsed' | 'ignored' | 'needs_parser' | 'error'
  parse_error TEXT,
  processed_at TEXT NOT NULL
);

CREATE TABLE transactions (
  id TEXT PRIMARY KEY,                    -- UUIDv4
  account_id TEXT NOT NULL REFERENCES accounts(id),
  occurred_at TEXT NOT NULL,              -- ISO-8601 timestamp
  posted_at TEXT,                         -- Set when reconciled/posted
  amount_cents INTEGER NOT NULL,          -- Standardized: + inflow, - outflow
  status TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'posted'
  alert_type TEXT,                        -- 'pos' | 'ach' | 'atm' | 'direct_deposit' | 'cross_transfer' | 'card_purchase' | 'card_payment'
  is_transfer INTEGER NOT NULL DEFAULT 0,
  transfer_pair_id TEXT,                  -- Links both halves of an internal transfer or CC autopay
  raw_source TEXT NOT NULL,               -- 'email_alert' | 'csv_import' | 'manual'
  raw_fingerprint TEXT NOT NULL UNIQUE,   -- Idempotency key
  raw_description TEXT NOT NULL,          -- Original bank string
  clean_name TEXT,                        -- User or AI friendly merchant name
  category_id TEXT REFERENCES categories(id),
  notes TEXT,
  ai_confidence REAL,                     -- 0.0 to 1.0 (1.0 for manual or rule match)
  categorized_by TEXT NOT NULL DEFAULT 'unassigned', -- 'rule' | 'ai' | 'manual' | 'unassigned'
  needs_review INTEGER NOT NULL DEFAULT 1,
  raw_email_id TEXT REFERENCES raw_emails(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE merchant_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  institution TEXT,                       -- Optional scope ('afcu' | 'capital_one' | NULL for all)
  match_type TEXT NOT NULL DEFAULT 'contains', -- 'contains' | 'exact' | 'regex'
  pattern TEXT NOT NULL,                  -- Case-insensitive match against raw_description
  clean_name TEXT NOT NULL,
  category_id TEXT NOT NULL REFERENCES categories(id),
  is_transfer INTEGER NOT NULL DEFAULT 0,
  priority INTEGER NOT NULL DEFAULT 100,
  created_at TEXT NOT NULL
);

CREATE TABLE sync_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,                   -- 'gmail_imap' | 'csv_import'
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL,                   -- 'running' | 'success' | 'error'
  emails_scanned INTEGER NOT NULL DEFAULT 0,
  txns_inserted INTEGER NOT NULL DEFAULT 0,
  txns_reconciled INTEGER NOT NULL DEFAULT 0,
  last_imap_uid INTEGER,
  error_message TEXT
);
```

---

## 6. Ingestion Engine & Bank Parsers

### 6.1 Gmail IMAP Poller (`src/ingest/gmail-imap.ts`)

1. Connect to `imap.gmail.com:993` (TLS) using `IMAP_USER` and `IMAP_APP_PASSWORD` from `.env.local`.
2. Read the highest `last_imap_uid` from `sync_runs` (default `0` on first run) and fetch only messages with `UID > last_imap_uid`.
3. Parse each message with `mailparser` (`simpleParser`) to extract `messageId`, `from`, `subject`, `date`, and cleaned plain text (converting HTML emails to readable line-by-line text).
4. **Noise Filter:** Immediately mark non-transaction emails (Balance alerts, New Statement notices, Payment Reminders, Maintenance/PIN notices, Marketing promos) as `parse_status = 'ignored'` in `raw_emails` so they never touch `transactions`.
5. Persist every scanned bank email to `raw_emails` before running parsers so parsing can be replayed offline without hitting Gmail again.

### 6.2 Institution Parsers (`src/ingest/parsers/`)

* **AFCU Parser (`afcu.ts`)**: Match sender domain (`americafirst.com`) and route across the user's configured alert types:
  * **POS Transactions (`> $0.01`)** on Classic Checking → `amount_cents < 0`, `alert_type = 'pos'`, `status = 'pending'`
  * **ACH Transactions (`> $0.01`)** on Classic Checking → `amount_cents < 0`, `alert_type = 'ach'`, `status = 'posted'` (note: check description for Capital One payment keywords to feed into the transfer pairer)
  * **ATM Withdrawals** on Classic Checking → `amount_cents < 0`, `alert_type = 'atm'`, `status = 'posted'`
  * **Direct Deposit (`> $0.01`)** on Classic Checking → `amount_cents > 0`, `alert_type = 'direct_deposit'`, `status = 'posted'`
  * **Cross-account Transfers** (Classic Checking, Share Savings, Student Savings) → set `is_transfer = 1`, `alert_type = 'cross_transfer'`, map source/destination account by account name string (`CLASSIC CHECKING`, `SHARE SAVINGS`, `STUDENT SAVINGS`)
* **Capital One Parser (`capital-one.ts`)**: Match Capital One alert senders (direct or forwarded from user's primary inbox):
  * **Instant Purchase Notification** → `account_id = 'capone_credit_card'`, `amount_cents < 0`, `alert_type = 'card_purchase'`, `status = 'pending'`
  * **Payment Received / Credit Posted** → `account_id = 'capone_credit_card'`, `amount_cents > 0`, `alert_type = 'card_payment'`, `status = 'posted'`
* **LLM Fallback Extractor (`llm-fallback.ts`)**:
  * If a message is from a known bank sender (not in the ignore list) and deterministic regexes fail to extract `{ amount_cents, occurred_at, raw_description, account_id, direction }`, run the PII-scrubbed body through the LLM with a strict JSON schema to extract the transaction, tag `needs_review = 1`, and mark `raw_emails.parse_status = 'needs_parser'` so the user sees a banner prompting them to add a deterministic regex fixture.

---

## 7. Ledger Engine: Deduplication, Reconciliation & AI Categorization

### 7.1 Idempotency Fingerprint (`src/ledger/fingerprint.ts`)

Generate a SHA-256 `raw_fingerprint`:

* For email alerts: `sha256(institution + '|' + account_id + '|' + raw_email_id + '|' + amount_cents)`
* For CSV/QFX imports: `sha256(institution + '|' + account_id + '|' + yyyy_mm_dd + '|' + amount_cents + '|' + normalized_description + '|' + occurrence_index_same_day)`
* Insert with `ON CONFLICT(raw_fingerprint) DO NOTHING`.

### 7.2 Reconciliation & Transfer Pairing (`src/ledger/reconcile.ts`)

Run automatically after every sync or import:

1. **Pending-to-Posted Matching (Tip & Settlement Handler):**
   * When a `posted` transaction arrives (e.g., via CSV import or clearing alert), search for an open `pending` transaction on the same `account_id` within `±5 days`:
     * Exact amount match + similar merchant token (Jaccard/normalized substring ≥ 0.5) → update existing row to `status = 'posted'`, set `posted_at`, preserve user's `clean_name` and `category_id`.
     * Restaurant/tip variance rule: same merchant token within `±4 days` where `posted_amount` is between `100%` and `135%` of `pending_amount` → update existing row's `amount_cents` to the settled amount, mark `posted`, and append a note (`"Settled from pending $XX.XX"`).
2. **Internal Transfer & Credit Card Autopay Pairing:**
   * Search unlinked transactions across **different** accounts where:
     * `txnA.amount_cents === -txnB.amount_cents`
     * `abs(txnA.occurred_at - txnB.occurred_at) <= 4 business days`
   * Typical match: **AFCU Classic Checking ACH outflow (`-$850.00`, desc contains `CAPITAL ONE`)** paired with **Capital One payment credit (`+$850.00`)**, OR **AFCU Classic Checking ↔ Share/Student Savings** cross-account transfers.
   * Action: Generate a shared `transfer_pair_id`, set `is_transfer = 1`, set `category_id = 'transfer'`, and exclude from Income/Expense totals (while keeping both entries in their respective account balance calculations so Net Liquid stays exact).

### 7.3 Two-Tier AI Naming & Categorization (`src/ledger/categorize.ts`)

1. **Tier 1 — Deterministic `merchant_rules` (Zero Latency, Zero Cost):**
   * Query `merchant_rules` ordered by `priority ASC`.
   * Match `pattern` against normalized `raw_description`.
   * On match: set `clean_name`, `category_id`, `is_transfer`, `categorized_by = 'rule'`, `ai_confidence = 1.0`, `needs_review = 0`.
2. **Tier 2 — Structured LLM Enrichment (`src/ai/gemini.ts`):**
   * First run `scrubPII(raw_description)` to redact any digit sequences ≥ 4 digits (except dollar amounts/dates), email addresses, and user names.
   * Send batches of up to 20 uncategorized items `{ id, sanitized_description, amount_cents, account_type, alert_type }` plus the exact list of valid `category_id` slugs from the `categories` table.
   * Use `@google/genai` with `response_mime_type: "application/json"` and a strict `response_schema` returning:

```json
{
  "type": "array",
  "items": {
    "type": "object",
    "properties": {
      "id": { "type": "string" },
      "clean_name": { "type": "string" },
      "category_id": { "type": "string" },
      "is_transfer": { "type": "boolean" },
      "confidence": { "type": "number" }
    },
    "required": ["id", "clean_name", "category_id", "is_transfer", "confidence"]
  }
}
```

   * Validate response with Zod. If `confidence >= 0.85` and `category_id` exists in DB, set `needs_review = 0`; otherwise set `needs_review = 1` so it lands in the user's triage queue.

---

## 8. UI & User Experience Specification

Design a fast, crisp, keyboard-friendly personal finance dashboard (no marketing fluff, no multi-user auth screens):

1. **Top Real-Time Summary Bar (`NetWorthHeader.tsx`)**
   * **Net Liquid Finances** (large hero figure, color-coded)
   * **AFCU Total Cash** (hover/expandable breakdown: Classic Checking, Share Savings, Student Savings)
   * **Capital One Balance Owed** (including pending charges badge)
   * **This Month Cashflow:** Total Inflows (`+`), Total Outflows (`-`, excluding `is_transfer = 1`), Net Monthly Savings
   * **Sync Now button** + last synced timestamp + badge showing count of unparsed emails (if > 0)
2. **Needs Review Triage Inbox (`NeedsReviewQueue.tsx`)**
   * Displayed prominently whenever `needs_review = 1` rows exist.
   * Each row shows: Date, Account badge (AFCU vs. CapOne), Amount (`+$` green / `-$` red), Raw Description (muted subtitle), editable **Clean Name** input, **Category** dropdown, **Transfer** toggle, and a pre-checked **"Always apply rule to similar"** checkbox.
   * Clicking **Approve** (or pressing `Enter`):
     1. Updates the transaction (`needs_review = 0`, `categorized_by = 'manual'`).
     2. If the checkbox is checked, inserts a `merchant_rules` entry using a suggested normalized merchant substring and **automatically backfills** all other unreviewed transactions matching that pattern.
3. **Full Transaction Ledger (`TransactionTable.tsx`)**
   * Search by clean name or raw description; filter by Account, Institution, Category, Direction (`Inflow` / `Outflow` / `Transfer`), Status (`Pending` / `Posted`), and Date Range.
   * Click any row to inline-edit name, category, notes, or manually link/unlink a transfer pair.
   * Quick **"+ Add Manual Transaction"** button for cash purchases.
4. **Accounts & Balance Anchor View (`/accounts`)**
   * Shows each account's computed balance, last anchor date, and a **"Set Current Balance"** button (saves a new `balance_anchors` row with `anchored_at = now` so the user can align balances with their bank app in 5 seconds).
5. **Rules Manager (`/rules`) & Import/Diagnostics (`/import`)**
   * View/edit/delete `merchant_rules` with a **"Re-run Rules on Unreviewed"** button.
   * Drag-and-drop CSV/QFX upload for AFCU/Capital One reconciliation.
   * Raw Email Inspector showing any `needs_parser` emails with a button to copy an anonymized JSON fixture for adding new parser rules.

---

## 9. Phased Execution Plan (For the AI Coding Agent)

Execute these phases **in order**. After each phase, run `npm run typecheck` and `npm test`, report what was verified, and wait for confirmation before advancing.

### Phase 1: Project Scaffold, SQLite Schema & Real-Time Balance Math

* Initialize Next.js 16 (App Router, TypeScript, Tailwind CSS), Drizzle ORM, `better-sqlite3`, Zod, and Vitest.
* Create `src/db/schema.ts`, migrations, and `src/db/seed.ts` (seeding the 3 AFCU accounts, Capital One credit card, and ~15 clean default categories: *Income/Paycheck, Housing, Groceries, Dining & Coffee, Gas & Transit, Utilities & Bills, Subscriptions, Shopping, Health, Entertainment, Savings/Investments, Fees/Interest, Transfer, Uncategorized*).
* Implement `src/ledger/balances.ts` with unit tests verifying `Net Liquid`, Asset vs. Credit Card sign conventions, and `balance_anchors` math.
* **Acceptance Criteria:** `npm run db:seed` creates `data/finance.db`; balance calculation unit tests pass 100%.

### Phase 2: Ingestion Pipeline, Fixture Parsers & Reconciliation

* Implement `src/ingest/gmail-imap.ts`, `src/ingest/router.ts`, `src/ingest/parsers/afcu.ts`, `src/ingest/parsers/capital-one.ts`, and `src/ledger/fingerprint.ts`.
* Create realistic anonymized test fixtures in `tests/fixtures/` for AFCU (POS, ACH, ATM, Direct Deposit, Cross-account Transfer) and Capital One (Purchase, Payment).
* Implement `src/ledger/reconcile.ts` (pending-to-posted tip matching + AFCU-to-Capital-One autopay transfer pairing).
* **Acceptance Criteria:** Running ingestion twice on the same fixtures inserts zero duplicates; transfer pairing links an AFCU `-$500` ACH with a Capital One `+$500` payment; tip settlement updates pending `$40` to posted `$48` without duplicating.

### Phase 3: PII Scrubber & Two-Tier AI Categorizer

* Implement `src/ai/pii-scrubber.ts`, `src/ai/provider.ts`, `src/ai/gemini.ts` (`@google/genai` structured output), and `src/ai/ollama.ts`.
* Implement `src/ledger/categorize.ts` (Tier 1 `merchant_rules` check → Tier 2 batched LLM fallback with confidence threshold `0.85`).
* **Acceptance Criteria:** Unit tests prove PII redaction strips account numbers/emails, Tier 1 rules bypass LLM calls completely, and mocked LLM responses validate strictly against Zod.

### Phase 4: REST API Routes & Background Polling Loop

* Build all API routes under `src/app/api/**` (`/sync`, `/summary`, `/transactions`, `/transactions/[id]`, `/accounts/[id]/anchor`, `/rules`, `/import`).
* Wire an optional local background sync poller (toggleable via `ENABLE_AUTO_SYNC=true` and `SYNC_INTERVAL_SEC=60` in `.env.local`) that runs safely without overlapping concurrent `sync_runs`.
* **Acceptance Criteria:** End-to-end API tests cover syncing, approving a transaction with rule creation + backfill, and setting a balance anchor.

### Phase 5: Frontend Dashboard, Triage Queue & Ledger UI

* Build the main dashboard (`NetWorthHeader`, `NeedsReviewQueue`, `TransactionTable`, `CashflowCharts`), `/accounts`, `/rules`, and `/import` pages.
* Ensure optimistic UI updates when renaming/categorizing transactions in the Needs Review queue.
* **Acceptance Criteria:** Full manual walkthrough in `http://127.0.0.1:3000`: set starting balances, run a mock/live sync, triage an item with "Always apply rule," and confirm Net Liquid and category totals update immediately.

### Phase 6: Live Bank Email Calibration & CSV Reconciliation

* Connect `.env.local` to the user's dedicated Gmail inbox (via Gmail App Password).
* Capture the user's first real AFCU and Capital One emails from `raw_emails`, anonymize them into `tests/fixtures/`, and tune regexes in `afcu.ts` and `capital-one.ts` until `parse_status = 'parsed'` with zero LLM fallback needed for standard alerts.
* Enable `src/ingest/csv-importer.ts` for monthly reconciliation against AFCU/Capital One statement exports.
