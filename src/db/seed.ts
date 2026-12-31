import path from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { createDatabase, type FinanceDb } from "./index";
import { accounts, categories, type NewAccount, type NewCategory } from "./schema";

export const DEFAULT_ACCOUNTS: readonly Omit<NewAccount, "createdAt">[] = [
  {
    id: "afcu_classic_checking",
    institution: "afcu",
    name: "Classic Checking",
    type: "checking",
    mask: null,
    isActive: 1,
  },
  {
    id: "afcu_share_savings",
    institution: "afcu",
    name: "Share Savings",
    type: "savings",
    mask: null,
    isActive: 1,
  },
  {
    id: "afcu_student_savings",
    institution: "afcu",
    name: "Student Savings",
    type: "savings",
    mask: null,
    isActive: 1,
  },
  {
    id: "capone_credit_card",
    institution: "capital_one",
    name: "Capital One Credit Card",
    type: "credit_card",
    mask: null,
    isActive: 1,
  },
];

export const DEFAULT_CATEGORIES: readonly NewCategory[] = [
  {
    id: "income_paycheck",
    name: "Income / Paycheck",
    kind: "income",
    color: "#16a34a",
    icon: "banknote",
  },
  {
    id: "income_other",
    name: "Other Income",
    kind: "income",
    color: "#22c55e",
    icon: "circle-dollar-sign",
  },
  {
    id: "housing",
    name: "Housing",
    kind: "expense",
    color: "#2563eb",
    icon: "home",
  },
  {
    id: "groceries",
    name: "Groceries",
    kind: "expense",
    color: "#65a30d",
    icon: "shopping-cart",
  },
  {
    id: "dining",
    name: "Dining & Coffee",
    kind: "expense",
    color: "#ea580c",
    icon: "utensils",
  },
  {
    id: "gas_transit",
    name: "Gas & Transit",
    kind: "expense",
    color: "#0891b2",
    icon: "car",
  },
  {
    id: "utilities",
    name: "Utilities & Bills",
    kind: "expense",
    color: "#4f46e5",
    icon: "zap",
  },
  {
    id: "subscriptions",
    name: "Subscriptions",
    kind: "expense",
    color: "#9333ea",
    icon: "repeat",
  },
  {
    id: "shopping",
    name: "Shopping",
    kind: "expense",
    color: "#db2777",
    icon: "shopping-bag",
  },
  {
    id: "health",
    name: "Health",
    kind: "expense",
    color: "#dc2626",
    icon: "heart-pulse",
  },
  {
    id: "entertainment",
    name: "Entertainment",
    kind: "expense",
    color: "#d97706",
    icon: "film",
  },
  {
    id: "savings_investments",
    name: "Savings / Investments",
    kind: "transfer",
    color: "#0d9488",
    icon: "piggy-bank",
  },
  {
    id: "fees_interest",
    name: "Fees / Interest",
    kind: "expense",
    color: "#64748b",
    icon: "percent",
  },
  {
    id: "transfer",
    name: "Transfer",
    kind: "transfer",
    color: "#475569",
    icon: "arrow-left-right",
  },
  {
    id: "uncategorized",
    name: "Uncategorized",
    kind: "expense",
    color: "#94a3b8",
    icon: "circle-help",
  },
];

export interface SeedResult {
  accountsInserted: number;
  categoriesInserted: number;
}

export function seedDatabase(
  db: FinanceDb,
  nowIso: string = new Date().toISOString()
): SeedResult {
  const accountRows: NewAccount[] = DEFAULT_ACCOUNTS.map((account) => ({
    ...account,
    createdAt: nowIso,
  }));

  const accountsInserted = db
    .insert(accounts)
    .values(accountRows)
    .onConflictDoNothing({ target: accounts.id })
    .returning({ id: accounts.id })
    .all().length;

  const categoriesInserted = db
    .insert(categories)
    .values([...DEFAULT_CATEGORIES])
    .onConflictDoNothing({ target: categories.id })
    .returning({ id: categories.id })
    .all().length;

  return { accountsInserted, categoriesInserted };
}

export function runSeedCli(): void {
  const migrationsFolder = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../drizzle"
  );
  const { db, sqlite } = createDatabase();

  try {
    migrate(db, { migrationsFolder });
    const result = seedDatabase(db);
    console.log(
      `Seed complete: inserted ${result.accountsInserted} account(s) and ${result.categoriesInserted} category(ies).`
    );
  } finally {
    sqlite.close();
  }
}

const isDirectExecution =
  typeof process.argv[1] === "string" &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  runSeedCli();
}
