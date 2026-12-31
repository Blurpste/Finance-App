# Adding a Bank Email Parser

`fin-app` uses a fixture-driven parser architecture so bank email regexes are backed by real, anonymized test cases instead of guesses.

Never commit raw `.eml` files, unredacted alert text, account numbers, or personal email addresses.

---

## 1. Capture an Anonymized Fixture

1. Run a sync (or paste a sample into `raw_emails`) and open `http://127.0.0.1:3000/import`.
2. In **Unparsed Bank Emails**, click **Copy Anonymized Fixture**.
3. Review the copied JSON carefully to confirm all names, emails, masked/full account numbers, and trace IDs are replaced with synthetic placeholders (e.g., `XXXX0000`, `0000123456`, `alerts@example.com`).
4. Save it under `tests/fixtures/<bank>-<alert-type>.json` matching the existing schema:

```json
{
  "description": "Anonymized <Bank> <alert type> fixture",
  "email": {
    "id": "<<bank>-<type>-001@example.com>",
    "imapUid": 100,
    "fromAddress": "Example Bank <alerts@examplebank.com>",
    "subject": "Purchase Alert",
    "receivedAt": "2026-12-15T18:42:10Z",
    "bodyText": "Account: CHECKING (XXXX0000)\nAmount: $24.50\nMerchant: EXAMPLE STORE"
  },
  "expected": [
    {
      "accountId": "afcu_classic_checking",
      "institution": "afcu",
      "amountCents": -2450,
      "status": "pending",
      "alertType": "pos",
      "isTransfer": false,
      "rawDescription": "EXAMPLE STORE"
    }
  ]
}
```

---

## 2. Implement the Parser

Create `src/ingest/parsers/<bank>.ts` implementing `InstitutionParser` from `src/ingest/types.ts`:

- **Sender matching (`canHandle`):** Reuse `extractSenderDomain()` and `matchesDomain()` from `src/ingest/parsers/utils.ts`.
- **Integer-cent money parsing:** Reuse `extractLabeledAmountCents()` and `parseMoneyToCents()` (never use `parseFloat()` or `* 100`).
- **Standardized sign convention:**
  - Money entering an account (deposits, refunds, card payments): `+amountCents`
  - Money leaving an account (POS, ACH debit, ATM, card purchases): `-amountCents`
- **Deterministic idempotency key:** Always generate `rawFingerprint` using `createEmailFingerprint()` from `src/ledger/fingerprint.ts`.
- **Fail loudly to review:** If an alert from your bank's domain does not match a known template, return `{ status: "needs_parser", reason: "..." }` so it stays visible in `/import` instead of silently dropping data.

If you are adding a brand-new institution slug (beyond `"afcu"` and `"capital_one"`), also update `INSTITUTIONS` / `RAW_EMAIL_INSTITUTIONS` in `src/db/schema.ts` and seed the corresponding account(s) in `src/db/seed.ts`.

---

## 3. Register the Parser

Import your parser and add it to the `PARSERS` array in `src/ingest/router.ts`:

```ts
import { exampleBankParser } from "./parsers/example-bank";

const PARSERS: readonly InstitutionParser[] = [
  afcuParser,
  capitalOneParser,
  exampleBankParser,
];
```

Non-transaction noise (balance summaries, statement notices, payment reminders, OTP/PIN notices, promos) is automatically filtered out by `IGNORED_SUBJECT_OR_BODY_PATTERNS` in `src/ingest/router.ts` before `parse()` runs.

---

## 4. Test & Verify

1. Add your new fixture filename to `ALL_FIXTURE_FILES` in `tests/parsers.test.ts` (or create `tests/<bank>-parser.test.ts`).
2. Verify idempotency (running `ingestRawEmails` twice and with `replay: true` produces zero duplicates).
3. Run the full verification suite:

```bash
npm run typecheck
npm test
npm run build
```
