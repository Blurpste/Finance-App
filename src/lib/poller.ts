import { getDb, type FinanceDb } from "@/db";
import { isSyncRunning, runSync, SyncAlreadyRunningError } from "./sync-service";

export interface PollerConfig {
  enabled: boolean;
  intervalSec: number;
}

interface PollerState {
  timer: ReturnType<typeof setInterval> | null;
  intervalSec: number | null;
  lastTickAt: string | null;
  lastError: string | null;
}

const GLOBAL_POLLER_KEY = "__finAppAutoSyncPoller";

function getPollerState(): PollerState {
  const g = globalThis as Record<string, unknown>;
  if (!g[GLOBAL_POLLER_KEY]) {
    g[GLOBAL_POLLER_KEY] = {
      timer: null,
      intervalSec: null,
      lastTickAt: null,
      lastError: null,
    } satisfies PollerState;
  }
  return g[GLOBAL_POLLER_KEY] as PollerState;
}

export function getPollerConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env
): PollerConfig {
  const enabled = env.ENABLE_AUTO_SYNC?.trim().toLowerCase() === "true";
  const parsed = Number.parseInt(env.SYNC_INTERVAL_SEC?.trim() ?? "60", 10);
  const intervalSec =
    Number.isFinite(parsed) && parsed >= 5 ? parsed : 60;
  return { enabled, intervalSec };
}

export interface StartPollerOptions {
  config?: PollerConfig;
  getDatabase?: () => FinanceDb;
  tickFn?: () => Promise<unknown>;
}

/**
 * Starts the optional local background sync poller. Idempotent across HMR
 * reloads and safe against overlapping concurrent sync runs.
 */
export function startAutoSyncPoller(options: StartPollerOptions = {}): boolean {
  const state = getPollerState();
  if (state.timer !== null) {
    return false;
  }

  const config = options.config ?? getPollerConfigFromEnv();
  if (!config.enabled) {
    return false;
  }

  const executeTick = async (): Promise<void> => {
    if (isSyncRunning()) {
      return;
    }
    state.lastTickAt = new Date().toISOString();
    try {
      if (options.tickFn) {
        await options.tickFn();
      } else {
        const db = (options.getDatabase ?? getDb)();
        await runSync(db);
      }
      state.lastError = null;
    } catch (err) {
      if (err instanceof SyncAlreadyRunningError) {
        return;
      }
      state.lastError = err instanceof Error ? err.message : String(err);
    }
  };

  state.intervalSec = config.intervalSec;
  state.timer = setInterval(() => {
    void executeTick();
  }, config.intervalSec * 1000);

  if (typeof state.timer.unref === "function") {
    state.timer.unref();
  }

  return true;
}

export function stopAutoSyncPoller(): void {
  const state = getPollerState();
  if (state.timer !== null) {
    clearInterval(state.timer);
    state.timer = null;
    state.intervalSec = null;
  }
}

export function getPollerStatus() {
  const state = getPollerState();
  return {
    active: state.timer !== null,
    intervalSec: state.intervalSec,
    lastTickAt: state.lastTickAt,
    lastError: state.lastError,
  };
}
