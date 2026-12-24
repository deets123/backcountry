import { describe, expect, it, vi } from "vitest";
import { createWakeLock } from "./wakelock";

function setup(request?: () => Promise<unknown>) {
  const doc = new EventTarget() as unknown as Document & { visibilityState: string };
  (doc as { visibilityState: string }).visibilityState = "visible";
  const made: { release: ReturnType<typeof vi.fn> }[] = [];
  const ask = vi.fn(request ?? (async () => { const l = Object.assign(new EventTarget(), { release: vi.fn(async () => {}) }); made.push(l); return l; }));
  const states: string[] = [];
  const lock = createWakeLock({ wakeLock: { request: ask } } as unknown as Navigator, doc, (s) => states.push(s));
  const show = async (v: string) => { (doc as { visibilityState: string }).visibilityState = v; doc.dispatchEvent(new Event("visibilitychange")); await Promise.resolve(); await Promise.resolve(); };
  return { lock, ask, made, states, show };
}

describe("keeping the screen on", () => {
  it("asks again when the page comes back, because the browser drops it", async () => {
    const { lock, ask, states, show } = setup();
    await lock.on(); expect(ask).toHaveBeenCalledTimes(1); expect(states.at(-1)).toBe("on");
    await show("hidden"); expect(ask).toHaveBeenCalledTimes(1);
    await show("visible"); expect(ask).toHaveBeenCalledTimes(2);
  });
  it("lets go and stays off", async () => {
    const { lock, ask, made, states, show } = setup();
    await lock.on(); await lock.off(); expect(made[0]!.release).toHaveBeenCalled(); expect(states.at(-1)).toBe("off");
    await show("visible"); expect(ask).toHaveBeenCalledTimes(1);
  });
  it("lets go of one that arrives after it was turned off", async () => {
    let give = (_: unknown) => {}; const late = { release: vi.fn(async () => {}), addEventListener: () => {} };
    const { lock } = setup(() => new Promise((r) => { give = r; }));
    const asking = lock.on(); await lock.off(); give(late); await asking;
    expect(late.release).toHaveBeenCalled();
  });
  it("says when it's refused or can't be done", async () => {
    const no = setup(async () => { throw new Error("low battery"); }); await no.lock.on(); expect(no.states.at(-1)).toBe("refused");
    const states: string[] = []; await createWakeLock({} as Navigator, document, (s) => states.push(s)).on(); expect(states).toEqual(["unsupported"]);
  });
  it("says when the phone takes it away while the page is in front", async () => {
    const { lock, made, states, show } = setup();
    await lock.on(); (made[0] as unknown as EventTarget).dispatchEvent(new Event("release")); expect(states.at(-1)).toBe("refused");
    await show("hidden"); await show("visible"); expect(states.at(-1)).toBe("on");
    await lock.off(); (made[1] as unknown as EventTarget).dispatchEvent(new Event("release")); expect(states.at(-1)).toBe("off");
  });
  it("holds one lock at most when it's switched off and on before the phone answers", async () => {
    const gives: ((l: unknown) => void)[] = [], locks = [0, 1].map(() => Object.assign(new EventTarget(), { release: vi.fn(async () => {}) }));
    const { lock, states } = setup(() => new Promise((r) => { gives.push(r); }));
    const a = lock.on(); await lock.off(); const b = lock.on();
    gives[0]!(locks[0]); gives[1]!(locks[1]); await a; await b; expect(states.at(-1)).toBe("on");
    await lock.off(); for (const l of locks) expect(l.release).toHaveBeenCalled();
  });
});
