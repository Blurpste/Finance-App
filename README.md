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
