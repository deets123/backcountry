// Picks trails by name from the ones this area has, as removable tags. Used on Search and in the planner.
import { esc } from "./common";

const MAX_OFFERS = 8;
type Id = "mustVisit" | "avoid";

function tags(chosen: string[]): string {
  return chosen.map((n) => `<button type="button" class="tag" data-unpick="${esc(n)}" aria-label="Remove ${esc(n)}">${esc(n)}<span aria-hidden="true">×</span></button>`).join("");
}

// No `name` on the box: the planner binds every [name] as a form field.
export function trailPicker(o: { id: Id; label: string; chosen: string[] }): string {
  return `<div class="picker" data-picker="${o.id}" data-chosen="${esc(JSON.stringify(o.chosen))}"><label for="pick-${o.id}">${esc(o.label)}</label><div class="tags">${tags(o.chosen)}</div>
<input type="search" id="pick-${o.id}" autocomplete="off" placeholder="Start typing a name"><div class="offers" role="status"></div></div>`;
}

const boxOf = (root: ParentNode, id: Id) => root.querySelector<HTMLElement>(`[data-picker="${id}"]`);
const chosenIn = (box: HTMLElement) => JSON.parse(box.dataset.chosen!) as string[];

/** Shows these as picked, leaving what's being typed alone. */
export function setPicked(root: ParentNode, id: Id, chosen: string[]): void {
  const box = boxOf(root, id), now = JSON.stringify(chosen);
  if (!box || box.dataset.chosen === now) return;
  box.dataset.chosen = now;
  box.querySelector(".tags")!.innerHTML = tags(chosen);
}

/** `names` is asked each time: an area's trails can still be on their way when the page is drawn. */
export function bindTrailPicker(root: ParentNode, id: Id, names: () => string[], onChange: (chosen: string[]) => void): void {
  const box = boxOf(root, id);
  if (!box) return;
  const input = box.querySelector("input")!, offers = box.querySelector(".offers")!;
  const found = (): string[] => {
    const q = input.value.trim().toLowerCase(), had = new Set(chosenIn(box));
    if (!q) return [];
    const hits = [...new Set(names())].filter((n) => !had.has(n) && n.toLowerCase().includes(q)), starts = (n: string) => n.toLowerCase().startsWith(q);
    return [...hits.filter(starts), ...hits.filter((n) => !starts(n))];
  };
  const draw = () => {
    const q = input.value.trim(), hits = found();
    offers.innerHTML = !q ? "" : hits.length ? hits.slice(0, MAX_OFFERS).map((n) => `<button type="button" class="offer" data-pick="${esc(n)}">${esc(n)}</button>`).join("")
      : `<p class="note">${!names().length ? "This area's trails are still loading." : chosenIn(box).some((n) => n.toLowerCase() === q.toLowerCase()) ? "Already picked." : `No trail here is called “${esc(q)}”.`}</p>`;
  };
  const change = (chosen: string[]) => { setPicked(root, id, chosen); onChange(chosen); };
  const add = (name: string) => { input.value = ""; change([...chosenIn(box), name]); draw(); input.focus({ preventScroll: true }); };
  input.addEventListener("input", draw);
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const hits = found(), exact = hits.find((n) => n.toLowerCase() === input.value.trim().toLowerCase()), one = exact ?? (hits.length === 1 ? hits[0] : undefined);
    if (one) add(one);
  });
  box.addEventListener("click", (e) => {
    const at = (q: string) => (e.target as Element).closest<HTMLElement>(q), pick = at("[data-pick]"), drop = at("[data-unpick]");
    if (pick) add(pick.dataset.pick!);
    else if (drop) { change(chosenIn(box).filter((n) => n !== drop.dataset.unpick)); draw(); input.focus({ preventScroll: true }); }
  });
}
