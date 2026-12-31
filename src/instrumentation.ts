export async function register() {
  if (
    process.env.NEXT_RUNTIME === "nodejs" &&
    process.env.ENABLE_AUTO_SYNC === "true"
  ) {
    const { startAutoSyncPoller } = await import("./lib/poller");
    startAutoSyncPoller();
  }
}
