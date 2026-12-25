import { finishOn } from "../hike";
import type { Level } from "../types";

export function levelName(level: Level): string {
  return level[0]!.toUpperCase() + level.slice(1);
}

/** A level label: <span class="lvl lvl-hard">Hard</span>, or "Level unknown" when the data can't say. */
export function levelChip(level: Level | null): string {
  return level ? `<span class="lvl lvl-${level}">${levelName(level)}</span>` : `<span class="lvl">Level unknown</span>`;
}

export function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** A planner search that ended while they were elsewhere: a row that leads to its trips, or to what went wrong. */
export function planNoteRow(note: { text: string } | null): string {
  return note ? `<button type="button" class="nav-row" id="plan-note"><span>${esc(note.text)}</span><span aria-hidden="true">›</span></button>` : "";
}

export function notesHtml(lines: string[], cls = "note"): string {
  return lines.length ? `<ul class="${cls}">${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>` : "";
}

export function knownGapsHtml(gaps: string[]): string {
  return `<div class="warn" id="known-gaps"><b>Not checked by this tool:</b> ${gaps.map(esc).join("; ")}.</div>`;
}

const KIND_NAMES: Record<string, string> = { loop: "loop", lollipop: "lollipop", out_and_back: "out and back", one_way: "one way" };

/** A trip's shape in words ("out and back", not "out_and_back"). */
export function kindName(kind: string): string {
  return KIND_NAMES[kind] ?? kind;
}

/** A hike's two dates in a form with its nights in `data-nights`: the finish moves with the start until it's set by hand. */
export function followStart(form: HTMLElement, changed: EventTarget | null): void {
  const box = (name: string) => form.querySelector<HTMLInputElement>(`[name="${name}"]`)!, finish = box("finished");
  if (changed === finish) finish.dataset.byHand = "1";  // on the box, so it's kept when the page is drawn again
  else if (changed === box("started") && !finish.dataset.byHand) finish.value = finishOn(box("started").value, Number(form.dataset.nights));
}
