// The chat box: messages, proposals the user can run or dismiss, and honest states (thinking, offline, errors).
import type { State } from "../store";
import type { ChatMessage } from "../types";
import { esc } from "./common";

function messageHtml(m: ChatMessage, i: number, runId: string): string {
  if (m.role === "user") return `<div class="chat-msg chat-user">${esc(m.text)}</div>`;
  const parts = [m.text ? `<div>${esc(m.text)}</div>` : ""];
  if (m.withheld) parts.push(`<div class="note">(answer withheld: ${esc(m.withheld)})</div>`);
  if (m.note) parts.push(`<div class="note error">${esc(m.note)}</div>`);
  if (m.proposal) {
    const list = `<ul>${m.proposal.changes.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>`;
    const stale = m.runId !== undefined && m.runId !== runId; // built from another result's settings
    const foot = m.status === "ran" ? `<div class="note">Ran these settings.</div>`
      : stale ? `<div class="note">From an earlier result; not runnable here.</div>`
      : m.status === "dismissed" ? `<div class="note">Dismissed.</div>`
      : `<div class="row"><button class="primary" data-run="${i}">Run</button><button class="link" data-dismiss="${i}">Dismiss</button></div>`;
    parts.push(`<div class="card proposal"><b>Proposed changes</b>${list}${foot}</div>`);
  }
  return `<div class="chat-msg chat-assistant">${parts.join("")}</div>`;
}

/** The message being typed and the result it's about: the panel is redrawn around it (a day picked, notices arriving). */
let draft = { runId: "", text: "" };

export function renderChat(s: State): string {
  if (!s.run || s.run.partial) return "";  // a partial run is not saved, so there is nothing to chat about yet
  const run = s.run;
  const status = s.offline ? `<p class="note">Chat needs the server.</p>`
    : s.chatBusy ? `<p class="status">Thinking… (local model, can take ~20 s)</p>`
    : s.chatError ? `<p class="status error">${esc(s.chatError)}</p>` : "";
  const off = s.offline || s.chatBusy ? " disabled" : "";
  return `<section id="chat"><h2>Ask or change</h2>
<div id="chat-log">${s.chat.map((m, i) => messageHtml(m, i, run.run_id)).join("")}</div>
${s.view === "trip" && s.campsM ? `<p class="note">Chat uses the planned camps, not the ones you moved.</p>` : ""}
${status}
<div class="row"><input id="chat-input" name="chat" data-run-id="${esc(run.run_id)}" value="${esc(draft.runId === run.run_id ? draft.text : "")}" placeholder="e.g. make day 2 shorter, or: which day is hardest?" maxlength="1000"${off}><button class="primary" id="chat-send"${off}>Send</button></div>
<p class="note">Answers come only from this trip's data. Changes run only when you tap Run.</p></section>`;
}

export interface ChatActions { sendChat(text: string): void; runProposal(i: number): void; dismissProposal(i: number): void }

export function bindChat(root: HTMLElement, actions: ChatActions): void {
  const input = root.querySelector<HTMLInputElement>("#chat-input");
  const send = () => {
    const text = input?.value ?? "";
    if (!text.trim()) return;
    draft = { runId: "", text: "" };  // first: sending redraws the panel
    actions.sendChat(text);
  };
  input?.addEventListener("input", () => { draft = { runId: input.dataset.runId ?? "", text: input.value }; });
  root.querySelector("#chat-send")?.addEventListener("click", send);
  input?.addEventListener("keydown", (e) => { if (e.key === "Enter") send(); });
  root.querySelectorAll<HTMLElement>("[data-run]").forEach((b) => b.addEventListener("click", () => actions.runProposal(Number(b.dataset.run))));
  root.querySelectorAll<HTMLElement>("[data-dismiss]").forEach((b) => b.addEventListener("click", () => actions.dismissProposal(Number(b.dataset.dismiss))));
}
