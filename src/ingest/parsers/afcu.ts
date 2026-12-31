import { createEmailFingerprint } from "@/ledger/fingerprint";
import type {
  InstitutionParser,
  NormalizedTransaction,
  ParserOutput,
  RawEmailInput,
} from "../types";
import {
  extractLabeledAmountCents,
  extractLabeledLine,
  extractSenderDomain,
  matchesDomain,
} from "./utils";

/**
 * Fixture-driven parser for America First Credit Union (americafirst.com) alerts.
 *
 * NOTE: Initial patterns match the anonymized fixtures in tests/fixtures/afcu-*.json.
 * Real alert wording should be captured into fixtures and calibrated during Phase 6.
 */

const AFCU_ACCOUNT_MAP: readonly { keyword: string; accountId: string; label: string }[] = [
  {
    keyword: "CLASSIC CHECKING",
    accountId: "afcu_classic_checking",
    label: "CLASSIC CHECKING",
  },
  {
    keyword: "SHARE SAVINGS",
    accountId: "afcu_share_savings",
    label: "SHARE SAVINGS",
  },
  {
    keyword: "STUDENT SAVINGS",
    accountId: "afcu_student_savings",
    label: "STUDENT SAVINGS",
  },
];

function resolveAfcuAccount(text: string): { accountId: string; label: string } | null {
  const upper = text.toUpperCase();
  for (const entry of AFCU_ACCOUNT_MAP) {
    if (upper.includes(entry.keyword)) {
      return { accountId: entry.accountId, label: entry.label };
    }
  }
  return null;
}

function buildTxn(
  email: RawEmailInput,
  params: {
    accountId: string;
    amountCents: number;
    status: "pending" | "posted";
    alertType:
      | "pos"
      | "ach"
      | "atm"
      | "direct_deposit"
      | "cross_transfer";
    isTransfer: boolean;
    rawDescription: string;
  }
): NormalizedTransaction {
  return {
    accountId: params.accountId,
    institution: "afcu",
    occurredAt: email.receivedAt,
    postedAt: params.status === "posted" ? email.receivedAt : null,
    amountCents: params.amountCents,
    status: params.status,
    alertType: params.alertType,
    isTransfer: params.isTransfer,
    rawSource: "email_alert",
    rawDescription: params.rawDescription,
    rawEmailId: email.id,
    rawFingerprint: createEmailFingerprint({
      institution: "afcu",
      accountId: params.accountId,
      rawEmailId: email.id,
      amountCents: params.amountCents,
    }),
  };
}

function parseCrossAccountTransfer(
  email: RawEmailInput,
  combined: string
): ParserOutput | null {
  if (!/\btransfer\b/i.test(combined)) {
    return null;
  }

  const fromLine = extractLabeledLine(email.bodyText, ["From Account", "From"]);
  const toLine = extractLabeledLine(email.bodyText, ["To Account", "To"]);
  const amountCents = extractLabeledAmountCents(email.bodyText, [
    "Amount",
    "Transfer Amount",
  ]);

  if (!amountCents || (!fromLine && !toLine)) {
    return {
      status: "needs_parser",
      reason: "AFCU transfer alert did not contain expected account/amount fields",
    };
  }

  const fromAccount = fromLine ? resolveAfcuAccount(fromLine) : null;
  const toAccount = toLine ? resolveAfcuAccount(toLine) : null;

  if (!fromAccount && !toAccount) {
    return {
      status: "needs_parser",
      reason: "AFCU transfer alert referenced unrecognized account names",
    };
  }

  const description =
    fromAccount && toAccount
      ? `Transfer ${fromAccount.label} to ${toAccount.label}`
      : fromAccount
        ? `Transfer from ${fromAccount.label}`
        : `Transfer to ${toAccount!.label}`;

  const txns: NormalizedTransaction[] = [];
  if (fromAccount) {
    txns.push(
      buildTxn(email, {
        accountId: fromAccount.accountId,
        amountCents: -amountCents,
        status: "posted",
        alertType: "cross_transfer",
        isTransfer: true,
        rawDescription: description,
      })
    );
  }
  if (toAccount) {
    txns.push(
      buildTxn(email, {
        accountId: toAccount.accountId,
        amountCents: amountCents,
        status: "posted",
        alertType: "cross_transfer",
        isTransfer: true,
        rawDescription: description,
      })
    );
  }

  return { status: "parsed", transactions: txns };
}

export const afcuParser: InstitutionParser = {
  institution: "afcu",

  canHandle(email: RawEmailInput): boolean {
    const domain = extractSenderDomain(email.fromAddress);
    return matchesDomain(domain, "americafirst.com");
  },

  parse(email: RawEmailInput): ParserOutput {
    const combined = `${email.subject}\n${email.bodyText}`;

    // 1. Cross-account transfers (Classic Checking, Share Savings, Student Savings)
    const transferResult = parseCrossAccountTransfer(email, combined);
    if (transferResult !== null) {
      return transferResult;
    }

    const accountLine = extractLabeledLine(email.bodyText, ["Account"]);
    const account = accountLine ? resolveAfcuAccount(accountLine) : resolveAfcuAccount(combined);
    const amountCents = extractLabeledAmountCents(email.bodyText, [
      "Amount",
      "Transaction Amount",
      "Withdrawal Amount",
      "Deposit Amount",
    ]);

    if (!account || !amountCents) {
      return {
        status: "needs_parser",
        reason: "AFCU alert missing recognizable account or labeled amount",
      };
    }

    // 2. Direct Deposit (inflow, posted)
    if (/\bdirect\s+deposit\b/i.test(combined)) {
      const description =
        extractLabeledLine(email.bodyText, ["Description", "Merchant", "From", "Source"]) ??
        "DIRECT DEPOSIT";
      return {
        status: "parsed",
        transactions: [
          buildTxn(email, {
            accountId: account.accountId,
            amountCents: amountCents,
            status: "posted",
            alertType: "direct_deposit",
            isTransfer: false,
            rawDescription: description,
          }),
        ],
      };
    }

    // 3. ATM Withdrawal (outflow, posted)
    if (/\batm\b/i.test(combined) && /\bwithdrawal|debit|transaction\b/i.test(combined)) {
      const description =
        extractLabeledLine(email.bodyText, ["Location", "Description", "Merchant"]) ??
        "ATM WITHDRAWAL";
      return {
        status: "parsed",
        transactions: [
          buildTxn(email, {
            accountId: account.accountId,
            amountCents: -amountCents,
            status: "posted",
            alertType: "atm",
            isTransfer: false,
            rawDescription: description,
          }),
        ],
      };
    }

    // 4. ACH Transaction (default outflow unless credit/deposit wording, posted)
    if (/\bach\b/i.test(combined)) {
      const description =
        extractLabeledLine(email.bodyText, ["Description", "Merchant", "Originator"]) ??
        "ACH TRANSACTION";
      const isCredit = /\bach\s+(credit|deposit)\b/i.test(combined);
      return {
        status: "parsed",
        transactions: [
          buildTxn(email, {
            accountId: account.accountId,
            amountCents: isCredit ? amountCents : -amountCents,
            status: "posted",
            alertType: "ach",
            isTransfer: false,
            rawDescription: description,
          }),
        ],
      };
    }

    // 5. POS Transaction (outflow, pending)
    if (/\bpos\b/i.test(combined)) {
      const description =
        extractLabeledLine(email.bodyText, ["Merchant", "Description", "Location"]) ??
        "POS PURCHASE";
      return {
        status: "parsed",
        transactions: [
          buildTxn(email, {
            accountId: account.accountId,
            amountCents: -amountCents,
            status: "pending",
            alertType: "pos",
            isTransfer: false,
            rawDescription: description,
          }),
        ],
      };
    }

    return {
      status: "needs_parser",
      reason: "Unrecognized AFCU transaction alert format",
    };
  },
};
