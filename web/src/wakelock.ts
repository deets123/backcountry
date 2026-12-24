// Keeps the screen on while asked to. Browsers drop the lock whenever the page is hidden, so it's asked for again when
// the page comes back.
export type Awake = "on" | "off" | "refused" | "unsupported";

export function createWakeLock(nav: Navigator, doc: Document, onState: (s: Awake) => void) {
  let wanted = false, held: WakeLockSentinel | null = null;
  async function ask() {
    try {
      const lock = await nav.wakeLock.request("screen");
      if (!wanted) { void lock.release().catch(() => {}); return; }
      if (held) void held.release().catch(() => {});  // an earlier request answered as well: one lock is enough
      held = lock;
      lock.addEventListener("release", () => {
        if (held !== lock) return;
        held = null;
        if (wanted && doc.visibilityState === "visible") onState("refused");  // not by hiding the page: the phone took it
      });
      onState("on");
    } catch { if (wanted) onState("refused"); }  // the phone said no: low battery, or the page isn't in front
  }
  doc.addEventListener("visibilitychange", () => { if (wanted && doc.visibilityState === "visible") void ask(); });
  return {
    async on(): Promise<void> {
      if (!("wakeLock" in nav)) return onState("unsupported");
      wanted = true;
      await ask();
    },
    async off(): Promise<void> {
      wanted = false;
      const lock = held; held = null;
      onState("off");
      await lock?.release().catch(() => {});
    },
  };
}
