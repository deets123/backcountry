import { describe, expect, it, vi } from "vitest";
import { runOf, trip } from "../fixtures/trip";
import { INITIAL, type State } from "../store";
import type { ChatMessage } from "../types";
import { bindChat, patchChat, renderChatPage } from "./chat";

const run = runOf(trip(19, [6, 13]));
const proposal = { request: { trailhead: "bear_rocks", total: [18, 26] as [number, number] }, changes: ["Miles per day: 6-11 mi → 6-9 mi"] };
const m = (over: Partial<ChatMessage>): ChatMessage => ({ role: "assistant", text: "", tripKey: "r1-1", ...over });
const state = (over: Partial<State> = {}): State => ({ ...INITIAL, run, selected: 1, view: "chat", ...over });
const dom = (s: State) => { const el = document.createElement("div"); el.innerHTML = renderChatPage(s); return el; };
const text = (s: State) => dom(s).textContent!.replace(/\s+/g, " ").trim();
const actions = () => ({ sendChat: vi.fn(), findProposal: vi.fn(), keepMine: vi.fn(), useFound: vi.fn(), seeAllFound: vi.fn(), leaveChat: vi.fn() });

describe("the chat page", () => {
  it("opens with the trip's name, a first message, suggestions, and where answers come from", () => {
    const t = text(state());
    for (const w of ["Trip chat", "Red Creek loop", "Want to change anything about this trip, or ask about it?", "Which day is hardest?", "Answers come only from this trip's data."]) expect(t).toContain(w);
  });
  it("shows only this trip's messages, with notes and withheld answers in sight", () => {
    const t = text(state({ chat: [m({ role: "user", text: "shorter days" }), m({ text: "I can't answer that.", withheld: "unsupported number '7.8'" }), m({ note: "There's no trail named 'X'." }), m({ text: "elsewhere", tripKey: "r1-2" })] }));
    expect(t).toContain("shorter days"); expect(t).toContain("left out because it didn't match this trip's data (unsupported number '7.8')"); expect(t).toContain("There's no trail named 'X'."); expect(t).not.toContain("elsewhere");
  });
  it("a change is offered, looked for, then shown as a trip", () => {
    const open = dom(state({ chat: [m({ text: "This lowers the daily maximum.", proposal, status: "open" })] }));
    expect(open.textContent).toContain("Miles per day: 6-11 mi → 6-9 mi"); expect(open.querySelector('[data-find="0"]')!.textContent).toBe("Find this trip"); expect(open.querySelector('[data-keep="0"]')).not.toBeNull();
    expect(text(state({ chat: [m({ proposal, status: "searching" })] }))).toContain("Looking for it…");
    const other = runOf(trip(17.8, [5, 11]), { run_id: "r2" });
    const found = dom(state({ chat: [m({ proposal, status: "ran" }), m({ text: "Here's one: 17.8 miles, 1.2 shorter than yours.", status: "found", found: { ...other, candidates: [other.candidates[0]!, other.candidates[0]!, other.candidates[0]!] } })] }));
    expect(found.querySelector(".trip-card svg")).not.toBeNull(); expect(found.textContent).toContain("17.8 mi, 2 nights, moderate");
    expect(found.querySelector('[data-use="1"]')!.textContent).toBe("Use this trip"); expect(found.querySelector('[data-all="1"]')!.textContent).toBe("See all 3");
  });
  it("says which settings a found trip misses, in the plan's own words", () => {
    const c = trip(17.8, [5, 11]); c.plan!.violations = ["Day 2: 12.4 mi is over the 11.00 mi daily max"];
    const el = dom(state({ chat: [m({ text: "Here's one.", status: "found", found: runOf(c, { run_id: "r2" }) })] })); expect(el.querySelector(".misses summary")!.textContent).toBe("One setting isn't met"); expect(el.querySelector(".misses")!.textContent).toContain("Day 2: 12.4 mi is over the 11.00 mi daily max");
  });
  it("a search that failed says why and can be tried again; a declined one has no buttons left", () => {
    const failed = dom(state({ chat: [m({ proposal, status: "failed", problem: "No loop fits." })] })); expect(failed.textContent).toContain("No loop fits."); expect(failed.querySelector("[data-find]")!.textContent).toBe("Try again");
    const no = dom(state({ chat: [m({ proposal, status: "dismissed" })] })); expect(no.querySelector("[data-find],[data-keep]")).toBeNull(); expect(no.textContent).toContain("Kept your trip.");
  });
  it("thinks only in the conversation that asked, and hides suggestions meanwhile", () => {
    const mine = dom(state({ chatBusy: "r1-1", chat: [m({ role: "user", text: "q" })] })); expect(mine.textContent).toContain("Thinking, about 20 seconds"); expect(mine.querySelector("[data-ask]")).toBeNull();
    const other = text(state({ chatBusy: "r9-1" })); expect(other).not.toContain("Thinking"); expect(other).toContain("still answering about another trip");
  });
  it("says when it's offline or failed, and keeps what was typed", () => {
    const off = dom(state({ offline: true })); expect(off.textContent).toContain("Chat needs a connection."); expect(off.querySelector<HTMLButtonElement>("#chat-send")!.disabled).toBe(true);
    expect(off.querySelector<HTMLTextAreaElement>("#chat-input")!.disabled).toBe(false);
    expect(text(state({ chatError: { tripKey: "r1-1", text: "Start Ollama" } }))).toContain("Start Ollama"); expect(text(state({ chatError: { tripKey: "r9-1", text: "Start Ollama" } }))).not.toContain("Start Ollama");
  });
  it("escapes everything the model or user wrote", () => {
    const el = dom(state({ chat: [m({ role: "user", text: "<img src=x>" }), m({ text: "<img src=y>", note: "<img src=z>", proposal: { ...proposal, changes: ["<img src=w>"] }, status: "open" })] })); expect(el.querySelector("img")).toBeNull();
  });
  it("says moved camps aren't what the chat sees", () => { expect(text(state({ campsM: [1000, 20000] }))).toContain("Chat uses the planned camps, not the ones you moved."); });
});

describe("using it", () => {
  it("sends on the button, on Enter and from a suggestion, but not on Shift+Enter or when empty", () => {
    const el = dom(state()), a = actions(); bindChat(el, () => state(), a);
    const box = el.querySelector<HTMLTextAreaElement>("#chat-input")!, send = el.querySelector<HTMLElement>("#chat-send")!;
    send.click(); expect(a.sendChat).not.toHaveBeenCalled();
    box.value = "3 nights"; send.click(); expect(box.value).toBe("");
    box.value = "avoid roads"; box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true })); box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    el.querySelector<HTMLElement>("[data-ask]")!.click();
    expect(a.sendChat.mock.calls.map((c) => c[0])).toEqual(["3 nights", "avoid roads", "Which day is hardest?"]);
  });
  it("doesn't send, and keeps the words, while it can't answer", () => {
    const s = state({ chatBusy: "r1-1" }), el = dom(s), a = actions(); bindChat(el, () => s, a);
    const box = el.querySelector<HTMLTextAreaElement>("#chat-input")!; box.value = "next question"; box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(a.sendChat).not.toHaveBeenCalled(); expect(box.value).toBe("next question");
  });
  it("an answer arriving doesn't touch the box being typed in, and new buttons work", () => {
    const el = dom(state({ chatBusy: "r1-1" })), a = actions(); let s = state({ chatBusy: "r1-1" }); bindChat(el, () => s, a);
    const box = el.querySelector<HTMLTextAreaElement>("#chat-input")!; box.value = "next";
    s = state({ chat: [m({ text: "Done", proposal, status: "open" })] }); patchChat(el, s);
    expect(el.querySelector("#chat-input")).toBe(box); expect(box.value).toBe("next"); expect(el.textContent).toContain("Done"); expect(el.textContent).not.toContain("Thinking");
    el.querySelector<HTMLElement>("[data-find]")!.click(); expect(a.findProposal).toHaveBeenCalledWith(0); el.querySelector<HTMLElement>("[data-keep]")!.click(); expect(a.keepMine).toHaveBeenCalledWith(0);
  });
  it("an update keeps the messages already there, and an opened list open", () => {
    const c = trip(17.8, [5, 11]); c.plan!.violations = ["Day 2 is long"]; const msg = m({ text: "Here", status: "found", found: runOf(c, { run_id: "r2" }) });
    const s = state({ chat: [msg] }), el = dom(s); bindChat(el, () => s, actions()); const node = el.querySelector("#chat-log")!.children[1], list = el.querySelector<HTMLDetailsElement>(".misses")!; list.open = true;
    patchChat(el, state({ chat: [msg, m({ role: "user", text: "ok" })] })); expect(el.querySelector("#chat-log")!.children[1]).toBe(node); expect(list.open).toBe(true); expect(el.querySelector("#chat-log")!.children).toHaveLength(3);
  });
  it("shows a problem from elsewhere in the app", () => { expect(text(state({ error: "This phone couldn't read your trip just now." }))).toContain("This phone couldn't read your trip just now."); });
  it("a half-typed message survives leaving, and stays with its own trip", () => {
    const one = state({ run: { ...run, run_id: "d1" } }), two = state({ run: { ...run, run_id: "d2" } }), box = (e: HTMLElement) => e.querySelector<HTMLTextAreaElement>("#chat-input")!;
    const el = dom(one); bindChat(el, () => one, actions()); box(el).value = 'make "day 2" shorter'; box(el).dispatchEvent(new Event("input"));
    expect(box(dom(two)).value).toBe(""); expect(box(dom(one)).value).toBe('make "day 2" shorter');
  });
});
