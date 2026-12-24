import { describe, expect, it, vi } from "vitest";
import { MI, runOf, trip } from "../fixtures/trip";
import { startHike } from "../hike";
import { INITIAL, type State } from "../store";
import type { Track } from "../track";
import { bindHike, patchHike, renderHike } from "./hike";

const NOW = new Date(2026, 9, 9, 15).getTime();
const track = (over: Partial<Extract<Track, { on: true }>> = {}): Track => ({ on: true, alongM: 2 * MI, day: 1, days: 3, atCamp: null, toEndM: 4.2 * MI, endLabel: "Camp 1", climbFt: 1130.4,
  next: null, otherM: null, rough: false, reverse: false, ...over });
const state = (t: Track | null = track(), over: Partial<State> = {}, ago = 0, accuracyM = 5): State => ({ ...INITIAL, view: "hike", run: runOf(trip(18, [6, 12])), selected: 1, savedId: "r1-1",
  hike: startHike("r1-1", new Date(2026, 9, 9, 8), "u"), gps: t ? { mode: "on", fix: { lon: 0, lat: 0, accuracyM }, track: t, at: NOW - ago } : { mode: "waiting" }, ...over });
const dom = (s: State) => { const el = document.createElement("div"); el.innerHTML = renderHike(s, NOW); return el; };
const text = (s: State) => dom(s).textContent!.replace(/\s+/g, " ").trim();

describe("the hike page", () => {
  it("says the day, what's left to camp, and the mile", () => {
    const t = text(state());
    for (const words of ["Day 1 of 3", "4.2 mi to Camp 1", "1,130 ft of climbing left today. Mile 2.0 of 18.0.", "Location stops when the phone locks."]) expect(t).toContain(words);
  });
  it("on the last day heads back to the start, or to the finish one way", () => {
    expect(text(state(track({ day: 3, toEndM: 3.1 * MI, endLabel: "Back at Bear Rocks Trailhead" })))).toContain("3.1 mi back to the start");
    const s = state(track({ day: 3, toEndM: 3.1 * MI })); s.run!.candidates[0]!.kind = "one_way"; expect(text(s)).toContain("3.1 mi to the finish");
  });
  it("in the morning at camp says so, with the new day", () => { expect(text(state(track({ atCamp: 1, day: 2, endLabel: "Camp 2" })))).toMatch(/Day 2 of 3.*At Camp 1.*4\.2 mi to Camp 2/); });
  it("says unknown climbing is unknown", () => { expect(text(state(track({ climbFt: null })))).toContain("Climbing left today unknown. Mile 2.0"); });
  it("off the route gives the distance to it, and no day, mile or camp button", () => {
    const s = state({ on: false, offM: 0.4 * MI, rough: false }), t = text(s);
    expect(t).toContain("Off the route: the nearest point on it is 0.4 mi away."); expect(t).not.toMatch(/Day \d|Mile \d|mi to/);
    expect(dom(s).querySelector<HTMLButtonElement>("#camp-tonight")!.disabled).toBe(true);
  });
  it("gives the next stop, and never says water is there", () => {
    expect(text(state(track({ next: { text: "Red Creek crossing", inM: 0.8 * MI, water: true } })))).toContain("Next, in 0.8 mi: Red Creek crossing. Whether water is there is unknown.");
    expect(text(state(track({ next: { text: "1 mapped campsite", inM: 0.8 * MI, water: false } })))).not.toContain("water");
    const el = dom(state(track({ next: { text: "<img src=x>", inM: 1, water: false } }))); expect(el.querySelector("img")).toBeNull();
  });
  it("says when the position is rough or old", () => {
    expect(text(state(track({ rough: true }), {}, 0, 137.16))).toContain("Your position is rough: within 450 ft.");
    expect(text(state(track(), {}, 12 * 60_000))).toContain("Last position 12 minutes ago."); expect(text(state(track(), {}, 90_000))).not.toContain("Last position");
  });
  it("sets no camp from an old or rough position", () => {
    const off = (s: State) => dom(s).querySelector<HTMLButtonElement>("#camp-tonight")!.disabled;
    expect(off(state())).toBe(false); expect(off(state(track(), {}, 3 * 60_000))).toBe(true); expect(off(state(track({ rough: true })))).toBe(true);
  });
  it("leaves the miles to the user when it can't be sure how far they got", () => {
    const h = state().hike!;
    for (const progress of [{ anchorM: 0, furthestM: 0 }, { anchorM: 0, furthestM: 0, jumpM: 5 * MI }, { anchorM: 9 * MI, furthestM: 17 * MI, guess: true as const }])
      expect(dom(state(track(), { ending: true, hike: { ...h, progress } })).querySelector<HTMLInputElement>("[name=walked]")!.value).toBe("");
    const el = dom(state(track(), { ending: true, hike: { ...h, progress: { anchorM: 11 * MI, furthestM: 5 * MI, sure: false } } }));
    expect(el.querySelector<HTMLInputElement>("[name=walked]")!.value).toBe(""); expect(el.textContent).toContain("The app isn't sure how far you got");
  });
  it("walking it the other way says so, and gives no day, miles left or next stop", () => {
    const s = state(track({ reverse: true, next: { text: "Spring", inM: MI, water: true } })), t = text(s);
    expect(t).toContain("You're walking this route the other way, so its days and miles left don't apply."); expect(t).toContain("Mile 2.0 of 18.0.");
    expect(t).not.toMatch(/Day \d|mi to|climbing left|Spring/); expect(dom(s).querySelector<HTMLButtonElement>("#camp-tonight")!.disabled).toBe(true);
  });
  it("offers the other camp when the date and the day walked disagree", () => {
    const el = dom(state(track({ day: 2, alongM: 7 * MI }))), pick = vi.fn(); bindHike(el, { campTonight: pick } as never);
    const other = el.querySelector<HTMLButtonElement>("#camp-other")!; expect(other.hidden).toBe(false); expect(other.textContent).toBe("Make it Camp 2 instead");
    other.click(); expect(pick).toHaveBeenLastCalledWith(2); el.querySelector<HTMLElement>("#camp-tonight")!.click(); expect(pick).toHaveBeenLastCalledWith(1);
    expect(dom(state()).querySelector<HTMLButtonElement>("#camp-other")!.hidden).toBe(true);
  });
  it("asks which way on trail walked twice", () => {
    const s = state(track({ otherM: 14 * MI })), el = dom(s), pass = vi.fn();
    expect(text(s)).toContain("The route comes through here twice."); expect(el.querySelector("[data-pass]")!.textContent).toBe("I'm at mile 14.0 (Day 3)");
    bindHike(el, { thisPass: pass } as never); el.querySelector<HTMLElement>("[data-pass]")!.click(); expect(pass.mock.lastCall![0]).toBeCloseTo(14 * MI, 0);
  });
  it("says what's wrong with the location", () => {
    expect(text(state(null))).toContain("Finding your location…");
    expect(text(state(null, { gps: { mode: "error", message: "Location is off for this app." } }))).toContain("Location is off for this app.");
  });
  it("names tonight's camp, and offers none on a day hike", () => {
    expect(dom(state(track({ day: 2 }))).querySelector("#camp-tonight")!.textContent).toBe("Camp here tonight (Camp 1)");
    expect(dom(state(track({ atCamp: 1, day: 2 }))).querySelector<HTMLButtonElement>("#camp-tonight")!.disabled).toBe(true);
    const s = state(track({ day: 1, days: 1 }), { run: runOf(trip(6, null)) }); expect(dom(s).querySelector<HTMLElement>("#camp-tonight")!.hidden).toBe(true); expect(text(s)).toContain("Whole trip"); expect(text(s)).toContain("ft of climbing left. Mile"); expect(text(s)).not.toMatch(/Day hike|today/);
  });
  it("keeps the screen on only when asked, and says when it can't", () => {
    expect(dom(state()).querySelector<HTMLInputElement>("#keep-awake")!.checked).toBe(false);
    expect(text(state(track(), { awake: "unsupported" }))).toContain("This browser can't keep the screen on.");
    expect(text(state(track(), { awake: "refused" }))).toContain("Your phone didn't allow keeping the screen on.");
  });
  it("ending asks how it went, with the dates filled in", () => {
    const s = state(track(), { ending: true, hike: { ...state().hike!, startedOn: "2026-10-07", progress: { anchorM: 0, furthestM: 9.04 * MI } } }), el = dom(s), end = vi.fn();
    expect(text(s)).toContain("Did you finish the trip?");
    const val = (n: string) => el.querySelector<HTMLInputElement>(`[name="${n}"]`)!;
    expect(val("started").value).toBe("2026-10-07"); expect(val("finished").value).toBe("2026-10-09"); expect(val("walked").value).toBe("9.0");
    bindHike(el, { end } as never);
    el.querySelector<HTMLElement>("#end-finished")!.click(); expect(end).toHaveBeenLastCalledWith({ startedOn: "2026-10-07", finishedOn: "2026-10-09", walkedM: null });
    val("walked").value = "8.5"; el.querySelector<HTMLElement>("#end-early")!.click(); expect(end.mock.lastCall![0].walkedM).toBeCloseTo(8.5 * MI, 3);
  });
  it("a new fix changes the words but no button being tapped, nor a half-filled form", () => {
    const el = dom(state(track(), { ending: true })), keep = ["#camp-tonight", "#end-hike", "#keep-awake", "[name=walked]"].map((q) => el.querySelector<HTMLInputElement>(q)!);
    keep[3]!.value = "3.3";
    expect(patchHike(el, state(track({ day: 2, toEndM: 1.5 * MI, endLabel: "Camp 2" }), { ending: true }), NOW)).toBe(true);
    expect(el.textContent).toContain("1.5 mi to Camp 2"); expect(el.textContent).toContain("Day 2 of 3");
    ["#camp-tonight", "#end-hike", "#keep-awake", "[name=walked]"].forEach((q, i) => expect(el.querySelector(q)).toBe(keep[i]));
    expect(keep[3]!.value).toBe("3.3");
  });
  it("never says safe", () => { expect(text(state(track({ rough: true, otherM: 9 * MI }), { ending: true }))).not.toMatch(/\bsafe\b/i); });
});
