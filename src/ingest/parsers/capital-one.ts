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
 * Fixture-driven parser for Capital One credit card alerts (direct or forwarded).
 *
 * NOTE: Initial patterns match the anonymized fixtures in tests/fixtures/capone-*.json.
 * Real alert wording should be captured into fixtures and calibrated during Phase 6.
 */

const CAPONE_ACCOUNT_ID = "capone_credit_card";

function isForwardedCapitalOne(email: RawEmailInput): boolean {
  const isForwarded = /^(?:fwd|fw)\s*:/i.test(email.subject.trim());
  if (!isForwarded) return false;
  const combined = `${email.subject}\n${email.bodyText}`;
  return /\bcapital\s+one\b/i.test(combined) || /@(?:\w+\.)*capitalone\.com/i.test(combined);
}

function buildTxn(
  email: RawEmailInput,
  params: {
    amountCents: number;
    status: "pending" | "posted";
    alertType: "card_purchase" | "card_payment";
    rawDescription: string;
  }
): NormalizedTransaction {
  return {
    accountId: CAPONE_ACCOUNT_ID,
    institution: "capital_one",
    occurredAt: email.receivedAt,
    postedAt: params.status === "posted" ? email.receivedAt : null,
    amountCents: params.amountCents,
    status: params.status,
    alertType: params.alertType,
    isTransfer: false,
    rawSource: "email_alert",
    rawDescription: params.rawDescription,
    rawEmailId: email.id,
    rawFingerprint: createEmailFingerprint({
      institution: "capital_one",
      accountId: CAPONE_ACCOUNT_ID,
      rawEmailId: email.id,
      amountCents: params.amountCents,
    }),
  };
}

export const capitalOneParser: InstitutionParser = {
  institution: "capital_one",

  canHandle(email: RawEmailInput): boolean {
    const domain = extractSenderDomain(email.fromAddress);
    if (matchesDomain(domain, "capitalone.com")) {
      return true;
    }
    return isForwardedCapitalOne(email);
  },

  parse(email: RawEmailInput): ParserOutput {
    const combined = `${email.subject}\n${email.bodyText}`;

    // 1. Payment received / credit posted / refund (inflow -> reduces liability)
    if (
      /\bpayment\s+(?:has\s+)?(?:been\s+)?(?:received|posted)\b/i.test(combined) ||
      /\bcredit\s+(?:has\s+)?posted\b/i.test(combined) ||
      /\brefund\s+(?:has\s+)?(?:been\s+)?(?:issued|posted)\b/i.test(combined)
    ) {
      const amountCents = extractLabeledAmountCents(email.bodyText, [
        "Payment Amount",
        "Credit Amount",
        "Refund Amount",
        "Amount",
      ]);

      if (!amountCents) {
        return {
          status: "needs_parser",
          reason: "Capital One payment/credit alert missing recognizable amount",
        };
      }

      const description =
        extractLabeledLine(email.bodyText, ["Merchant", "Description"]) ??
        (/\brefund\b/i.test(combined)
          ? "CAPITAL ONE REFUND"
          : "CAPITAL ONE PAYMENT RECEIVED");

      return {
        status: "parsed",
        transactions: [
          buildTxn(email, {
            amountCents: amountCents,
            status: "posted",
            alertType: "card_payment",
            rawDescription: description,
          }),
        ],
      };
    }

    // 2. Instant purchase notification (outflow -> increases liability)
    if (
      /\b(?:new\s+transaction|purchase\s+was\s+authorized|purchase\s+alert|charged\s+to\s+your\s+account)\b/i.test(
        combined
      )
    ) {
      const amountCents = extractLabeledAmountCents(email.bodyText, [
        "Amount",
        "Purchase Amount",
        "Transaction Amount",
      ]);
      const merchant = extractLabeledLine(email.bodyText, [
        "Merchant",
        "Description",
        "Where",
      ]);

      if (!amountCents || !merchant) {
        return {
          status: "needs_parser",
          reason: "Capital One purchase alert missing merchant or amount",
        };
      }

      return {
        status: "parsed",
        transactions: [
          buildTxn(email, {
            amountCents: -amountCents,
            status: "pending",
            alertType: "card_purchase",
            rawDescription: merchant,
          }),
        ],
      };
    }

    return {
      status: "needs_parser",
      reason: "Unrecognized Capital One alert format",
    };
  },
};
