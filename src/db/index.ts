import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import * as schema from "./schema";

export type FinanceDb = BetterSQLite3Database<typeof schema>;

export interface DatabaseHandle {
  sqlite: Database.Database;
  db: FinanceDb;
}

const DEFAULT_DB_PATH = "./data/finance.db";

export function resolveDatabasePath(dbPath?: string): string {
  const target = dbPath ?? process.env.DATABASE_PATH ?? DEFAULT_DB_PATH;
  if (target === ":memory:") {
    return target;
  }
  return path.isAbsolute(target) ? target : path.resolve(process.cwd(), target);
}

export function createDatabase(dbPath?: string): DatabaseHandle {
  const resolved = resolveDatabasePath(dbPath);
  if (resolved !== ":memory:") {
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
  }

  const sqlite = new Database(resolved);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");

  const db = drizzle(sqlite, { schema });
  return { sqlite, db };
}

let cachedHandle: DatabaseHandle | null = null;

export function getDatabaseHandle(): DatabaseHandle {
  if (!cachedHandle) {
    cachedHandle = createDatabase();
  }
  return cachedHandle;
}

export function getDb(): FinanceDb {
  return getDatabaseHandle().db;
}

export function getSqlite(): Database.Database {
  return getDatabaseHandle().sqlite;
}

export function closeDb(): void {
  if (cachedHandle) {
    cachedHandle.sqlite.close();
    cachedHandle = null;
  }
}
