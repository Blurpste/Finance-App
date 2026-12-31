import type {
  AlertType,
  Institution,
  ParseStatus,
  RawEmailInstitution,
  RawSource,
  TransactionStatus,
} from "@/db/schema";

export interface RawEmailInput {
  /** Unique email id (Gmail Message-ID or synthetic `imap-uid:<uid>`). */
  id: string;
  imapUid?: number | null;
  fromAddress: string;
  subject: string;
  /** ISO-8601 timestamp when the email was received. */
  receivedAt: string;
  /** Plain text body (HTML already stripped). */
  bodyText: string;
}

export interface NormalizedTransaction {
  accountId: string;
  institution: Institution;
  occurredAt: string;
  postedAt?: string | null;
  /** Standardized integer cents: + inflow, - outflow. */
  amountCents: number;
  status: TransactionStatus;
  alertType: AlertType;
  isTransfer: boolean;
  rawSource: RawSource;
  rawDescription: string;
  rawEmailId?: string | null;
  rawFingerprint: string;
}

export type ParserOutput =
  | {
      status: "parsed";
      transactions: NormalizedTransaction[];
    }
  | {
      status: "ignored";
      reason: string;
    }
  | {
      status: "needs_parser";
      reason: string;
    };

export interface InstitutionParser {
  readonly institution: Institution;
  canHandle(email: RawEmailInput): boolean;
  parse(email: RawEmailInput): ParserOutput;
}

export interface RouteEmailResult {
  institution: RawEmailInstitution;
  parseStatus: ParseStatus;
  parseError: string | null;
  transactions: NormalizedTransaction[];
}

export interface BankConnectorResult {
  source: "gmail_imap" | "csv_import";
  emails: RawEmailInput[];
  highestUid: number | null;
}

export interface BankConnector {
  readonly name: string;
  fetchNew(): Promise<BankConnectorResult>;
}

export interface IngestEmailsSummary {
  emailsScanned: number;
  emailsSkippedExisting: number;
  emailsParsed: number;
  emailsIgnored: number;
  emailsNeedsParser: number;
  emailsErrored: number;
  txnsInserted: number;
  txnsSkippedDuplicate: number;
  txnsReconciled: number;
  transfersPaired: number;
}
