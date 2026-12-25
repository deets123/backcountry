// Picks trails by name from the ones this area has, as removable tags. Used on Search and in the planner.
import { esc } from "./common";
import { setPart } from "./parts";

const MAX_OFFERS = 8;
type Id = "mustVisit" | "avoid";
/** What's picked is sent as `value`; people see `label`. A trail's are the same. */
export interface Choice { value: string; label: string }
export const trailChoices = (names: string[]): Choice[] => names.map((n) => ({ value: n, label: n }));
type Show = (value: string) => string;
const same: Show = (v) => v;

function tags(chosen: string[], show: Show): string {
  return chosen.map((v) => `<button type="button" class="tag" data-unpick="${esc(v)}" aria-label="Remove ${esc(show(v))}">${esc(show(v))}<span aria-hidden="true">×</span></button>`).join("");
}

// No `name` on the box: the planner binds every [name] as a form field.
export function trailPicker(o: { id: Id; label: string; chosen: string[]; show?: Show }): string {
  return `<div class="picker" data-picker="${o.id}" data-chosen="${esc(JSON.stringify(o.chosen))}"><label for="pick-${o.id}">${esc(o.label)}</label><div class="tags">${tags(o.chosen, o.show ?? same)}</div>
<input type="search" id="pick-${o.id}" autocomplete="off" placeholder="Start typing a name"><div class="offers" role="status"></div></div>`;
}

const boxOf = (root: ParentNode, id: Id) => root.querySelector<HTMLElement>(`[data-picker="${id}"]`);
const chosenIn = (box: HTMLElement) => JSON.parse(box.dataset.chosen!) as string[];

/** Shows these as picked, by the names known now, leaving what's being typed alone. */
export function setPicked(root: ParentNode, id: Id, chosen: string[], show: Show = same): void {
  const box = boxOf(root, id);
  if (!box) return;
  box.dataset.chosen = JSON.stringify(chosen);
  setPart(box.querySelector(".tags")!, tags(chosen, show));
}

/** `choices` is asked each time: an area's trails can still be on their way when the page is drawn. */
export function bindTrailPicker(root: ParentNode, id: Id, choices: () => Choice[], onChange: (chosen: string[]) => void, show: Show = same): void {
  const box = boxOf(root, id);
  if (!box) return;
  const input = box.querySelector("input")!, offers = box.querySelector(".offers")!;
  const found = (): Choice[] => {
    const q = input.value.trim().toLowerCase(), had = new Set(chosenIn(box));
    if (!q) return [];
    const hits = choices().filter((c) => !had.has(c.value) && c.label.toLowerCase().includes(q)), starts = (c: Choice) => c.label.toLowerCase().startsWith(q);
    return [...hits.filter(starts), ...hits.filter((c) => !starts(c))];
  };
  const draw = () => {
    const q = input.value.trim(), hits = found();
    offers.innerHTML = !q ? "" : hits.length ? hits.slice(0, MAX_OFFERS).map((c) => `<button type="button" class="offer" data-pick="${esc(c.value)}">${esc(c.label)}</button>`).join("")
      : `<p class="note">${!choices().length ? "This area's trails are still loading." : chosenIn(box).some((v) => show(v).toLowerCase() === q.toLowerCase()) ? "Already picked." : `No trail here is called “${esc(q)}”.`}</p>`;
  };
  const change = (chosen: string[]) => { setPicked(root, id, chosen, show); onChange(chosen); };
  const add = (name: string) => { input.value = ""; change([...chosenIn(box), name]); draw(); input.focus({ preventScroll: true }); };
  input.addEventListener("input", draw);
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const hits = found(), exact = hits.find((c) => c.label.toLowerCase() === input.value.trim().toLowerCase()), one = exact ?? (hits.length === 1 ? hits[0] : undefined);
    if (one) add(one.value);
  });
  // Leaving the box with a whole name in it picks it: nobody should have to know that a typed name doesn't count.
  input.addEventListener("change", () => {
    const q = input.value.trim().toLowerCase(), one = found().find((c) => c.label.toLowerCase() === q);
    if (one) { input.value = ""; change([...chosenIn(box), one.value]); draw(); }
  });
  offers.addEventListener("mousedown", (e) => e.preventDefault());  // the box keeps the focus, so a tap on a name decides, not leaving the box
  box.addEventListener("click", (e) => {
    const at = (q: string) => (e.target as Element).closest<HTMLElement>(q), pick = at("[data-pick]"), drop = at("[data-unpick]");
    if (pick) add(pick.dataset.pick!);
    else if (drop) { change(chosenIn(box).filter((n) => n !== drop.dataset.unpick)); draw(); input.focus({ preventScroll: true }); }
  });
}
