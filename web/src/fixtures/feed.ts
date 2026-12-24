// A feed page in the contract's exact shape (docs/superpowers/specs/2026-12-23-redesign-backend-contract.md, section 1).
// Not real places: a renamed field must fail the type check or a test here.
import type { FeedPage, FeedTrip } from "../types";

export function feedTrip(id: string, over: Partial<FeedTrip> = {}): FeedTrip {
  return {
    trip_id: id, name: `Trail ${id} loop`, kind: "loop", length_m: 30577.5, gain_ft: 2023.3, loss_ft: 2023.3, nights: 2, level: "moderate",
    start: { name: "Bear Rocks Trailhead", lat: 39, lon: -79.4 },
    days: [
      { index: 1, length_m: 11885.7, gain_ft: 412.6, loss_ft: 1301, level: "moderate", line: [[-79.4, 39], [-79.42, 39.03], [-79.45, 39.05]], profile: [[0, 3950], [6000, 3800], [11886, 3500]] },
      { index: 2, length_m: 9691.8, gain_ft: 900, loss_ft: 500, level: "easy", line: [[-79.45, 39.05], [-79.47, 39.02]], profile: [[11886, 3500], [21578, 3900]] },
      { index: 3, length_m: 9000, gain_ft: 710.7, loss_ft: 222.3, level: null, line: [[-79.47, 39.02], [-79.4, 39]], profile: [[21578, 3900], [30578, 3950]] },
    ],
    misses: [], ...over,
  };
}

export function feedPage(over: Partial<FeedPage> = {}): FeedPage {
  return {
    feed_id: "0123456789abcdef0123456789abcdef", region: "dolly_sods", region_name: "Dolly Sods Wilderness, WV", status: "searching", page: 1, trips: [], pages_ready: 0,
    more: "maybe", starts: { searched: 3, total: 25 }, notes: [], message: null, ...over,
  };
}

export const trips = (n: number, from = 1): FeedTrip[] => Array.from({ length: n }, (_, i) => feedTrip(`t${from + i}`));
