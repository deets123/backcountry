// A trip's chat: bubbles, a few suggested questions, one message bar. A suggested change is looked for here, and the trip
// it finds comes back as a card. The page is updated in place, so an answer never takes the box being typed in.
import { forTrip, suggestions } from "../chatlog";
import { currentCandidate, openTripId } from "../selectors";
import type { State } from "../store";
import { tripName } from "../tripname";
import type { ChatMessage } from "../types";
import { esc } from "./common";
import { cardFacts, tripCard } from "./tripcard";

function changeHtml(m: ChatMessage, i: number): string {
  const list = `<ul>${m.proposal!.changes.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>`;
  const keep = `<button type="button" class="primary quiet" data-keep="${i}">Keep mine</button>`;
  const foot = m.status === "open" ? `<div class="row"><button type="button" class="primary" data-find="${i}">Find this trip</button>${keep}</div>`
    : m.status === "searching" ? `<p>Looking for it…</p>`
    : m.status === "failed" ? `<p>${esc(m.problem ?? "That search didn't work.")}</p><div class="row"><button type="button" class="primary" data-find="${i}">Try again</button>${keep}</div>`
    : m.status === "dismissed" ? `<p class="note">Kept your trip.</p>` : "";
  return `<div class="change"><b>What would change</b>${list}${foot}</div>`;
}

function foundHtml(m: ChatMessage, i: number, s: State): string {
  const run = m.found!, c = run.candidates[0]!, more = run.candidates.length;
  const buttons = m.status === "dismissed" ? `<p class="note">Kept your trip.</p>`
    : `<div class="row"><button type="button" class="primary" data-use="${i}">Use this trip</button><button type="button" class="primary quiet" data-keep="${i}">Keep mine</button></div>${
      more > 1 ? `<button type="button" class="link" data-all="${i}">See all ${more}</button>` : ""}`;
  const misses = c.plan?.violations ?? [], n = misses.length;
  const fit = !n ? "" : `<details class="misses" data-key="misses-${i}"><summary>${n === 1 ? "One setting isn't met" : `${n} settings aren't met`}</summary><ul>${misses.map((v) => `<li>${esc(v)}</li>`).join("")}</ul></details>`;
  return tripCard({ name: tripName(run, c), facts: cardFacts(c), c, basemap: s.basemap, under: `<div>${fit}${buttons}</div>` });
}

function messageHtml(m: ChatMessage, i: number, s: State): string {
  if (m.role === "user") return `<div class="chat-msg chat-user">${esc(m.text)}</div>`;
  const parts = [m.text ? `<div>${esc(m.text)}</div>` : ""];
  if (m.withheld) parts.push(`<div class="note">Part of this answer was left out because it didn't match this trip's data (${esc(m.withheld)}).</div>`);
  if (m.note) parts.push(`<div class="note error">${esc(m.note)}</div>`);
  if (m.proposal) parts.push(changeHtml(m, i));
  if (m.found) parts.push(foundHtml(m, i, s));
  return `<div class="chat-msg chat-assistant${m.found ? " wide" : ""}">${parts.join("")}</div>`;
}

const thinking = (s: State) => s.chatBusy !== null && s.chatBusy === openTripId(s);
const canSend = (s: State) => !s.offline && s.chatBusy === null;

/** One element for each message, so only what changed is drawn again (and read out again). */
function logParts(s: State): string[] {
  const parts = [`<div class="chat-msg chat-assistant">Want to change anything about this trip, or ask about it?</div>`,
    ...forTrip(s.chat, openTripId(s)!).map(({ m, i }) => messageHtml(m, i, s))];
  if (thinking(s)) parts.push(`<div class="chat-msg chat-assistant thinking"><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>Thinking, about 20 seconds</div>`);
  return parts;
}

function belowHtml(s: State): string {
  const c = currentCandidate(s), key = openTripId(s);
  const problem = s.offline ? "Chat needs a connection." : s.chatBusy !== null && !thinking(s) ? "The chat is still answering about another trip."
    : s.chatError?.tripKey === key ? s.chatError?.text : s.error;
  const ask = c && canSend(s) ? `<div class="ask">${suggestions(c).map((q) => `<button type="button" class="chip-button" data-ask="${esc(q)}">${esc(q)}</button>`).join("")}</div>` : "";
  return `${problem ? `<p class="status${s.offline || s.chatBusy !== null ? "" : " error"}" id="chat-status">${esc(problem)}</p>` : ""}${ask}`;
}

/** The message being typed and the trip it's about: kept while they look at the trip, or the page is drawn again. */
let draft = { tripKey: "", text: "" };

export function renderChatPage(s: State): string {
  const run = s.run, c = currentCandidate(s), key = openTripId(s);
  if (!run || !c || !key) return `<button class="link" id="leave-chat">Back</button><h1>Trip chat</h1><p class="note">This trip isn't open any more. Go back and pick one.</p>`;
  return `<header class="chat-head"><button type="button" class="round" id="leave-chat" aria-label="Back to the trip">‹</button><div><h1>Trip chat</h1><p class="note">${esc(tripName(run, c))}</p></div></header>
<div id="chat-log" role="log" aria-live="polite">${logParts(s).join("")}</div>
<p class="note">Answers come only from this trip's data.${s.campsM ? " Chat uses the planned camps, not the ones you moved." : ""}</p>
<div class="chat-bar"><div id="chat-below">${belowHtml(s)}</div>
<div class="composer"><textarea id="chat-input" data-trip="${esc(key)}" rows="1" maxlength="1000" placeholder="Message" aria-label="Message" enterkeyhint="send">${esc(draft.tripKey === key ? draft.text : "")}</textarea>
<button type="button" id="chat-send" aria-label="Send"${canSend(s) ? "" : " disabled"}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg></button></div></div>`;
}

const drawn = new WeakMap<HTMLElement, string[]>();  // what each log shows

/** Puts new messages on the page and leaves the message box alone. */
export function patchChat(root: HTMLElement, s: State): boolean {
  const log = root.querySelector<HTMLElement>("#chat-log"), below = root.querySelector<HTMLElement>("#chat-below"), send = root.querySelector<HTMLButtonElement>("#chat-send");
  if (!log || !below || !send || !openTripId(s)) return false;
  const parts = logParts(s), shown = drawn.get(log) ?? [];
  parts.forEach((html, i) => {
    if (shown[i] === html) return;
    const box = document.createElement("div");
    box.innerHTML = html;
    if (log.children[i]) log.children[i]!.replaceWith(box.firstElementChild!); else log.append(box.firstElementChild!);
  });
  while (log.children.length > parts.length) log.lastElementChild!.remove();
  drawn.set(log, parts);
  const html = belowHtml(s);
  if (below.dataset.html !== html) { below.innerHTML = html; below.dataset.html = html; }
  send.disabled = !canSend(s);
  return true;
}

export interface ChatActions {
  sendChat(text: string): void; findProposal(i: number): void; keepMine(i: number): void; useFound(i: number): void; seeAllFound(i: number): void; leaveChat(): void;
}

export function bindChat(root: HTMLElement, get: () => State, actions: ChatActions): void {
  root.querySelector("#leave-chat")?.addEventListener("click", () => actions.leaveChat());
  const box = root.querySelector<HTMLTextAreaElement>("#chat-input");
  if (!box) return;
  drawn.set(root.querySelector<HTMLElement>("#chat-log")!, logParts(get()));  // what's there now: an update draws only what's new
  const grow = () => { box.style.height = "auto"; if (box.scrollHeight) box.style.height = `${box.scrollHeight + 3}px`; };  // up to the CSS limit, then it scrolls
  const send = (text: string) => { if (text.trim() && canSend(get())) { actions.sendChat(text); return true; } return false; };
  const sendBox = () => {
    const text = box.value;
    if (!text.trim() || !canSend(get())) return;
    draft = { tripKey: "", text: "" }; box.value = ""; grow();
    send(text);
  };
  root.querySelector("#chat-send")?.addEventListener("click", sendBox);
  box.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendBox(); } });
  box.addEventListener("input", () => { draft = { tripKey: box.dataset.trip ?? "", text: box.value }; grow(); });
  grow();
  // On the boxes around them: what's inside is drawn again as messages arrive.
  const on = (sel: string, fn: (d: DOMStringMap) => void) => root.querySelector(sel)?.addEventListener("click", (e) => { const b = (e.target as HTMLElement).closest<HTMLElement>("button"); if (b) fn(b.dataset); });
  on("#chat-below", (d) => { if (d.ask) send(d.ask); });
  on("#chat-log", (d) => {
    if (d.find) actions.findProposal(Number(d.find));
    else if (d.keep) actions.keepMine(Number(d.keep));
    else if (d.use) actions.useFound(Number(d.use));
    else if (d.all) actions.seeAllFound(Number(d.all));
  });
}
