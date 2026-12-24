// A page made of parts, each redrawn only when its own words change, so an answer arriving never replaces a button under
// someone's finger. When the redrawn part held the focus, the same control has it again.
import type { State } from "../store";

export type Part = [cls: string, html: (s: State) => string];
const drawn = new WeakMap<Element, string>();  // browsers write HTML back differently, so what was drawn is remembered

/** Finds the control that had the focus in what replaces it: by its id, else its name and data attributes. */
export function sameControl(el: Element): string {
  if (el.id) return `#${el.id}`;
  return [...el.attributes].filter((a) => a.name === "name" || a.name.startsWith("data-")).map((a) => `[${a.name}=${JSON.stringify(a.value)}]`).join("") || "none";
}

export function setPart(part: Element, html: string): void {
  if (drawn.get(part) === html) return;
  if (!drawn.has(part)) {  // the first time, compare with what the whole page was drawn as
    const probe = part.cloneNode(false) as Element;
    probe.innerHTML = html;
    if (probe.innerHTML === part.innerHTML) { drawn.set(part, html); return; }
  }
  const had = part.ownerDocument.activeElement, again = had && part.contains(had) ? sameControl(had) : null;
  part.innerHTML = html;
  drawn.set(part, html);
  if (again) part.querySelector<HTMLElement>(again)?.focus({ preventScroll: true });
}

export function patchParts(box: Element, parts: Part[], s: State): void {
  for (const [cls, html] of parts) { const part = box.querySelector(`.${cls}`); if (part) setPart(part, html(s)); }
}
