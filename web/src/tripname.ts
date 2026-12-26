// What a trip is called. The server names new trips; older ones get the same name here, by the same rule
// (backcountry.feed.trip_name): the place it goes to, else its two longest trails, else where it starts.
import { kindName } from "./panels/common";
import type { Candidate, Run } from "./types";

const short = (trail: string) => trail.replace(/\s*\btrail\b\s*/gi, " ").replace(/\s+/g, " ").trim() || trail.trim();

/** A start or finish in plain words: its trailhead's name when there is one, never an OpenStreetMap id. */
export function placeName(desc: string | null | undefined): string | null {
  const text = (desc ?? "").replace(/^(Start|Finish):\s*/, "");
  const trailhead = /^trailhead \S+ \((.+?)\)/.exec(text);
  const first = (trailhead ? trailhead[1]! : text).split(" | ")[0]!.trim();
  if (!first || first.includes("osm:") || /^an unnamed/i.test(first)) return null;
  return first.replace(/ @ /g, " at ");
}

export function startName(c: Candidate): string | null {
  return placeName(c.waypoints.find((w) => w.kind === "start")?.desc);
}

export function finishName(c: Candidate): string | null {
  return placeName(c.waypoints.find((w) => w.kind === "end")?.desc);
}

/** Trips from before names had only a description, with ids in it: "trailhead x (Bear Rocks Trailhead) to … (loop)". */
function fromDescription(name: string): string | null {
  const round = /^(.+) to \1 \((loop|lollipop)\)$/.exec(name) ?? /^((?:trailhead \S+ \(|.* [@|] |\S*osm:).*)( )out and back$/.exec(name);
  if (round) {
    const shape = round[2] === " " ? "out and back" : round[2]!, start = placeName(round[1]);
    return start ? `${shape[0]!.toUpperCase()}${shape.slice(1)} from ${start}` : `Unnamed ${shape}`;
  }
  const oneWay = /^(trailhead \S+ \(.+?\)|.+?) to (.+) \(one way\)$/.exec(name);
  if (!oneWay) return null;
  const a = placeName(oneWay[1]), b = placeName(oneWay[2]);
  return a || b ? `One way${a ? ` from ${a}` : ""}${b ? ` to ${b}` : ""}` : "Unnamed one way";
}

/** The server names a trip without named trails by its start's whole description ("Loop from Lot | Trail @ Road"): only
 * the start's own name is kept, with the miles added when two trips share a name. */
export function tidyName(name: string): string {
  const old = fromDescription(name);
  if (old) return old;
  return /^(Loop|Lollipop|Out and back|One way) from /.test(name) ? name.replace(/ \| .*?(, \d+(?:\.\d+)? mi)?$/, "$1").replaceAll(" @ ", " at ") : name;
}

export function tripName(run: Run, c: Candidate): string {
  if (c.name) return tidyName(c.name);
  const shape = kindName(c.kind);
  const destination = run.search.destination?.name;
  if (destination) return `${destination} ${shape}`;
  const lengths = new Map<string, number>();
  for (const s of c.segments) {
    if (s.is_road || !s.label || /^unnamed\b/i.test(s.label)) continue;
    lengths.set(short(s.label), (lengths.get(short(s.label)) ?? 0) + s.length_m);
  }
  const longest = [...lengths].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 2).map(([name]) => name);
  if (longest.length) return `${longest.join(" and ")} ${shape}`;
  const start = startName(c);
  return start ? `${shape[0]!.toUpperCase()}${shape.slice(1)} from ${start}` : `Unnamed ${shape}`;
}
