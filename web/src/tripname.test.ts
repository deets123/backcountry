import { describe, expect, it } from "vitest";
import { MI, runOf, trip } from "./fixtures/trip";
import { startName, tripName } from "./tripname";
import type { Candidate, Segment } from "./types";

const seg = (label: string, miles: number, is_road = false): Segment => ({ label, highway: "path", is_road, last_resort: false, length_m: miles * MI, sources: [] });
const start = (desc: string): Pick<Candidate, "waypoints"> => ({ waypoints: [{ name: "Start", desc, lat: 39, lon: -79, dist_m: 0, ele: null, kind: "start" }] });

describe("tripName", () => {
  it("uses the two longest trails, adding up repeats and leaving out roads and unnamed paths", () => {
    const c = trip(22, null, { segments: [seg("Dolly Sods Road", 9, true), seg("Red Creek Trail", 1.2), seg("unnamed path", 6), seg("Big Stonecoal Trail", 2.4), seg("Red Creek Trail", 1.4)] });
    expect(tripName(runOf(c), c)).toBe("Red Creek and Big Stonecoal loop");
  });
  it("names the place it goes to when there is one", () => {
    const c = trip(5, null, { kind: "out_and_back" });
    const run = runOf(c);
    run.search.destination = { name: "Angels Landing", kind: "peak", center: [-113, 37], note: null };
    expect(tripName(run, c)).toBe("Angels Landing out and back");
  });
  it.each<[string, Partial<Candidate>, string]>([
    ["one trail", { kind: "out_and_back", segments: [seg("Bear Rocks Trail", 5)] }, "Bear Rocks out and back"],
    ["no trail names", { segments: [seg("unnamed path", 5)] }, "Loop from Bear Rocks Trailhead"],
    ["no names at all", { segments: [seg("unnamed path", 5)], ...start("osm:node/953217587") }, "Unnamed loop"],
    ["a name from the server", { name: "From the server" }, "From the server"],
  ])("falls back in order: %s", (_, over, expected) => {
    const c = trip(5, null, over);
    expect(tripName(runOf(c), c)).toBe(expected);
  });
});

describe("startName", () => {
  it.each([
    ["Start: West Rim Trailhead North | West Rim Trail @ Lava Point Road", "West Rim Trailhead North"],
    ["trailhead bear_rocks (Bear Rocks Trailhead)", "Bear Rocks Trailhead"],
    ["trailhead bear_rocks (Bear Rocks Trailhead), 39.06,-79.30 snapped to osm:node/12", "Bear Rocks Trailhead"],
    ["Saddle Trail @ Old Rag Fire Road", "Saddle Trail at Old Rag Fire Road"],
    ["map point 39.0600, -79.3000", "map point 39.0600, -79.3000"],
    ["an unnamed start point", null],
    ["osm:node/953217587", null],
    ["39.06,-79.30 snapped to osm:node/12", null],
  ])("%s", (desc, expected) => { expect(startName(trip(5, null, start(desc)))).toBe(expected); });
});

describe("names made from a start's description", () => {
  it("lose the road crossing, and keep the added miles", async () => {
    const { tidyName } = await import("./tripname");
    expect(tidyName("Lollipop from Barney's Trailhead | Barney's Trail @ Lava Point Road, 7.4 mi")).toBe("Lollipop from Barney's Trailhead, 7.4 mi");
    expect(tidyName("Out and back from Barney's Trailhead | Barney's Trail @ Lava Point Road")).toBe("Out and back from Barney's Trailhead"); expect(tidyName("Loop from Red Creek @ Forest Road 19")).toBe("Loop from Red Creek at Forest Road 19");
    expect(tidyName("Falls | Parking and Red Creek loop")).toBe("Falls | Parking and Red Creek loop");  // a trail's own name isn't cut
    const c = trip(5, null, { name: "Loop from A | B @ C" }); expect(tripName(runOf(c), c)).toBe("Loop from A");
  });
});

describe("names from before trips had names", () => {
  it.each([
    ["trailhead bear_rocks (Bear Rocks Trailhead) to trailhead bear_rocks (Bear Rocks Trailhead) (loop)", "Loop from Bear Rocks Trailhead"],
    ["Bear Rocks Trailhead to Bear Rocks Trailhead (loop)", "Loop from Bear Rocks Trailhead"],
    ["West Rim Trailhead North | West Rim Trail @ Lava Point Road to Grotto Trailhead (one way)", "One way from West Rim Trailhead North to Grotto Trailhead"],
    ["Saddle Trail @ Old Rag Fire Road to Saddle Trail @ Old Rag Fire Road (lollipop)", "Lollipop from Saddle Trail at Old Rag Fire Road"],
    ["Artist In-Residence Parking | Grotto Trail @ unnamed track out and back", "Out and back from Artist In-Residence Parking"],
    ["osm:node/12 to osm:node/12 (loop)", "Unnamed loop"], ["osm:node/12 to Grotto Trailhead (one way)", "One way to Grotto Trailhead"],
    ["Bear Rocks out and back", "Bear Rocks out and back"], ["Road to Nowhere and Red Creek loop", "Road to Nowhere and Red Creek loop"],
  ])("%s", async (name, expected) => { const { tidyName } = await import("./tripname"); expect(tidyName(name)).toBe(expected); });
});
