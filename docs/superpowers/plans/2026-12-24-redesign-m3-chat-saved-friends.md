# Redesign Milestone 3: Chat, Saved and Friends

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Chat becomes its own friendly page where a suggested change comes back as a trip card, and Saved and Friends become lists of trip cards with small maps, "I hiked this", and hikes that reach the server.

**Architecture:**
- One card, `panels/tripcard.ts`, is used by Saved, friends' trips and the chat. Its map is plain tile images with the route
  drawn over them as SVG; no card ever makes a live map.
- A new `chat` view at `#/trip/<id>/<n>/chat`. The chat endpoint, its checks and the plan job stay; what changes is that a search
  started from chat answers in the conversation instead of taking the page over.
- `hikesync.ts` sends finished hikes to the hike log the backend agent built, and retries when there was no signal.

**Tech Stack:** TypeScript, Vite, MapLibre, vitest (jsdom), Playwright. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-23-redesign-design.md` ("Chat", "Saved", "Friends", "Where today's features go"); the hike log in `2026-12-23-redesign-backend-contract.md`, section 2.

## What the owner will see

```
 Chat                              Saved
+-----------------------------+   +-----------------------------+
| ‹  Trip chat                |   | Saved trips                 |
|    Big Stonecoal loop       |   | (All)(To hike)(Hiked)(Friends)
|                             |   | +-----+ Big Stonecoal loop  |
| ( Want to change anything? )|   | | map | 19.0 mi, 2 nights   |
|        ( make day 2 easier )|   | |     | Moderate            |
| ( Day 2 would end sooner:   |   | +-----+ [ I hiked this ] ···|
|   Camp 2 at mile 11         |   | +-----+ Rocky Ridge loop    |
|   [Find this trip][Keep mine])  | | map | Hiked Oct 9 to 11   |
| +-------------------------+ |   +-----------------------------+
| | map  Red Creek loop     | |
| | 17.8 mi, 2 nights       | |
| | [Use this trip][Keep mine]|
| +-------------------------+ |
| (Which day is hardest?)(...)|
| [ Message              (^) ]|
+-----------------------------+
```

## One thing pulled forward

The design connects the server pieces in milestone 6. The hike log is already in `main`, and until a hike is sent, clearing the
browser's data loses it. So this milestone sends finished hikes (Task 5). Stats still waits for milestone 5.

## What milestone 3 leaves for later

- The Stats tab and any list of hikes made on another phone (milestone 5).
- Save on Explore cards (milestone 4). The results page keeps its look; only its chat box goes, since chat belongs to a trip.
- Friends' cards fetch each trip to draw its map, because the server's list has no route line. That is about 150 KB each, so only
  cards scrolled into view are fetched, two at a time. A `line` in the list would replace it.

## Global Constraints

- Work in `.worktrees/chat-saved-friends`, branch `chat-saved-friends`, from `main`. Change only `web/`, `PROGRESS.md` and this plan.
- Card maps use zoom 12 tiles, the lowest zoom saved with a trip: 1 to 6 tiles on every real trip. Never more than 12; past that, the
  line alone. A saved trip without aerial (saved before the redesign) uses its Topo tiles. Credit: "Maps: USGS The National Map" once per page.
- A card says miles, nights and difficulty in words. No nights reads "day hike" only when the trip was planned as one; a trip whose
  days weren't planned says "days not planned". Unknown difficulty is left out of a card, never guessed.
- Chat replies keep today's checks: "answer withheld" and notes are always shown. Nothing runs until the user taps.
- Everything a friend or a model wrote goes through `esc()`.
- The app never says "safe", and never that water is there.
- Text at least 16 px in the message bar (iOS zooms into smaller), touch targets at least 44 px, works at 320 px wide.
- After each task: `cd web && npx tsc --noEmit && npm test`. Commits start with `web:` and end with the attribution line in use.

## Review Focus

1. **The keyboard opens over the message bar.** Expected: the bar and the newest message stay visible. (Task 3)
2. **They leave the chat, or start a hike, while it's thinking or searching.** Expected: nothing takes the page over; the answer is
   there when they come back. (Task 2)
3. **"Find this trip" finds nothing, or a trip that still misses a setting.** Expected: it says so in the conversation, in plain
   words, and the open trip is untouched. (Task 2)
4. **"I hiked this" with no signal, or for a trip the server no longer has.** Expected: kept on the phone and sent later; refused for
   good, it stays on the phone and says it couldn't be added to the server. (Task 5)
5. **Opening Saved with no signal.** Expected: every card draws its map from the saved tiles, and nothing is fetched. (Tasks 1 and 4)

## Files

| File | Responsibility |
|---|---|
| `web/src/panels/tripcard.ts` (new) | the card and its small map |
| `web/src/panels/chat.ts` | the chat page: bubbles, suggestions, message bar, trip cards |
| `web/src/panels/saved.ts` | filters, cards, "I hiked this", each trip's options |
| `web/src/panels/friends.ts` | requests, friends, their trips as cards; a friend's trip in the trip page's look |
| `web/src/hikesync.ts` (new), `web/src/hike.ts`, `web/src/api.ts` | sending, retrying and removing hikes |
| `web/src/{store,nav,selectors,app}.ts`, `panels/{trip,compare,tabs}.ts`, `styles.css`, `index.html` | the view, its address, wiring |
| `web/e2e/chat.spec.ts`, `web/e2e/saved.spec.ts` (new) | in a browser |

---

### Task 1: The trip card

**Files:** create `web/src/panels/tripcard.ts`, `web/src/panels/tripcard.test.ts`; modify `web/src/styles.css`.

**Interfaces:**
- `cardMap(c: Candidate, basemap: Basemap): string`: an SVG with `<image>` tiles and one path per day in `dayColor`, dark casing under it, cropped to the route with a tenth of a mile around it.
- `cardFacts(c: Candidate, run?: Run): string`: "19.0 mi, 2 nights, moderate"
- `interface CardParts { name: string; facts: string; c: Candidate | null; basemap?: Basemap; body?: string; attrs?: string }`
- `tripCard(p: CardParts): string`: map on the left (96 px), text on the right, `body` for buttons. `c: null` gives a card without a map.

- [ ] **Step 1: Failing tests:** tiles are the zoom 12 URLs that `tileList(box, [12], [basemap])` gives; a box over 12 tiles draws no `<image>` but still the line; each day's path has its color; the path's ends land inside the viewBox; facts for 2 nights, 1 night, a planned day hike, an unplanned trip and an unknown level; a name holding `<img` is escaped.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement, using `pieces` for the days (a trip without days is one piece). **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `web: a trip card with a small map`.

### Task 2: Chat that answers in the conversation

**Files:** modify `web/src/{types,store,app}.ts`; create `web/src/chatlog.ts`, `web/src/chatlog.test.ts`.

**Interfaces:**
- `ChatMessage` gains `tripKey: string` (`<run_id>-<n>`, replacing `runId`), and `status` gains `"searching" | "found" | "failed"`; `found?: { run: Run }`.
- `chatlog.ts`: `forTrip(chat, key): ChatMessage[]`; `historyFor(chat, key): { role; text }[]` (the last 6 with text); `foundText(run: Run): string`.
- `actions.findProposal(i)`, `actions.useFound(i)`, `actions.keepMine(i)`, `actions.seeAllFound(i)`.

**Behavior (decided):**
- "Find this trip" runs the plan job without touching `run` or `view`. The message shows `Looking for it…`, then the best trip as a card.
- `foundText`: `Here's one: 17.8 miles, 1.2 shorter than yours.` The difference is worked out by code, never by the model. If the plan has violations they follow in its own words, after `It doesn't fit everything:`.
- Nothing found or an error: that message, plain, with `Try again`. The two-minute limit stays.
- `Use this trip` opens it like any result, and `results` becomes that search. `See all 3` opens the results. `Keep mine` closes the card.
- One search at a time: starting another here or in Explore stops the first, whose message then says `Stopped.`
- Offline: `Chat needs a connection.` The message bar is disabled and what was typed is kept.

- [ ] **Step 1: Failing tests:** history holds only this trip's messages, two options of one run don't share a conversation; `foundText` for shorter, longer, the same length, and with violations; a found message survives leaving and coming back.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `web: a change suggested in chat comes back as a trip`.

### Task 3: The chat page

**Files:** modify `web/src/panels/{chat,trip,compare,tabs}.ts` and tests, `web/src/{nav,selectors,app,store}.ts`, `web/src/styles.css`, `web/index.html`, `web/e2e/chat.spec.ts`.

**Interfaces:** `View` gains `"chat"`, which `onTrip` includes; `Route` gains `{ page: "chat" } & TripRef`.

**Behavior (decided):**
- The trip page's Chat button opens the page; the chat box leaves the trip and results pages. Back returns to the trip.
- First message, always: `Want to change anything about this trip, or ask about it?`
- Up to three suggestions above the bar, tapping one sends it. With days: `Which day is hardest?`, `Make day N shorter` (N is the longest day), `Avoid roads` only when the trip has road miles. Without days: `Make it shorter`, `Is a permit needed?`. They hide while it's thinking.
- Thinking is three quiet dots with the words `Thinking, about 20 seconds`. Reduced motion shows only the words.
- The newest message scrolls into view when it arrives, unless the user has scrolled up. The log is `role="log"`.
- The keyboard: `interactive-widget=resizes-content` in the viewport tag, and `visualViewport` lifts the bar where that isn't supported.
- Enter sends. The bar grows to four lines, then scrolls. Kept drafts work as today.
- Always at the end of the log: `Answers come only from this trip's data.`

- [ ] **Step 1: Failing tests:** `#/trip/x/1/chat` round-trips; suggestions for a three-day trip with roads, one without, and a day hike; `withheld` and notes render; a model reply holding HTML is escaped; the trip and results pages have no `#chat-input`; the Chat button is there.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Browser tests: ask, Find this trip, the card appears in the conversation, Use this trip opens it, Back returns to the chat; leaving mid-search and coming back shows the card; at 320 px nothing scrolls sideways.
- [ ] **Step 6:** Commit `web: chat is a page of its own`.

### Task 4: Saved

**Files:** modify `web/src/panels/saved.ts`, `web/src/panels/saved.test.ts`, `web/src/{store,app}.ts`, `web/src/styles.css`; create `web/e2e/saved.spec.ts`.

**Interfaces:** `State` gains `savedFilter: "all" | "to-hike" | "hiked" | "friends"` and `hikedForm: string | null` (the trip whose form is open).
- `hike.ts`: `pastHike(rec: SavedTrip, startedOn: string, uuid: string): HikeRecord | { error: string }`, finishing `plan.nights` days later, camps as moved.

**Behavior (decided):**
- Chips: All, To hike, Hiked, and Friends in the beta. An empty filter says how to fill it.
- Tapping a card opens the trip. `I hiked this` opens a small form in the card: start date (today), the finish worked out and editable. Afterwards the card says `Hiked Oct 9 to Oct 11, 2026`, and the button reads `Hiked it again`.
- `···` opens the trip's options in the card: visible to friends, size and when it was saved, incomplete or missing map with `Save again`, delete. Everything today's card shows is there, and an incomplete save also shows on the card itself.
- The trip being hiked says `Hiking now` and offers neither delete nor "I hiked this".
- Trips from other devices are cards without a map.

- [ ] **Step 1: Failing tests:** each filter; the finish is start plus nights, and the start itself for a day hike; a start in the future is refused; a pre-redesign trip's card uses Topo tiles; every action today's page has is still reachable; an incomplete save shows without opening the options.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Browser tests: offline after a reload the card's images have loaded and no request left the phone; mark as hiked, filter by Hiked, open it, remove the hike; 320 px.
- [ ] **Step 6:** Commit `web: Saved as trip cards, with I hiked this`.

### Task 5: Hikes reach the server

**Files:** create `web/src/hikesync.ts`, `web/src/hikesync.test.ts`; modify `web/src/{hike,api,app}.ts`, `web/src/panels/{trip,saved}.ts`.

**Interfaces:**
- `HikeRecord.sent` becomes `false | true | "refused"`.
- `putHike(id, body)`, `deleteHike(id)` in `api.ts`.
- `syncHikes(deps): Promise<number>`: sends unsent records, oldest first, then missed deletes. `removeHikeEverywhere(id, deps): Promise<boolean>`: remembered and retried when the server didn't hear it, as `friends.ts` does for trips.

**Behavior (decided):** send right after recording, at start, and when the phone comes back online. A 400 or 404 marks it `"refused"`, kept, with `Kept on this phone only: the server no longer has this trip.` Anything else is tried again later, with `Not sent yet.` A sent hike shows nothing extra.

- [ ] **Step 1: Failing tests:** offline then online sends once; the same record twice is one PUT per try with the same id; 404 stops retrying; 500 and no network retry; removing an unsent hike sends nothing; removing a sent one offline sends the delete later.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Browser test against the real hike log: end a hike offline, go online, and `GET /api/hikes` lists it once.
- [ ] **Step 6:** Commit `web: finished hikes are sent to the hike log`.

### Task 6: Friends, and finish the milestone

**Files:** modify `web/src/panels/friends.ts` and tests, `web/src/app.ts`, `web/src/styles.css`, `PROGRESS.md`.

**Behavior (decided):**
- Order: requests waiting for you, friends' trips as cards ("Sam's Red Creek loop"), your friends, add a friend, requests you sent.
- The same cards fill Saved's Friends filter.
- A friend's trip gets the trip page's look: Back, name, facts, day buttons, Before you go, and a bottom bar with `Save a copy` and GPX. Still read-only, still nothing about the plan behind it.

- [ ] **Step 1: Failing tests:** a friend's name and trip name are escaped; a card without its line yet has no map; a failed fetch leaves the card usable; every action today's page has is still there; the friend's trip page has no Chat, Start hike or Save for offline.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** A two-person check on a throwaway beta server: request, accept, the card with its map, open, Save a copy; no security-policy errors.
- [ ] **Step 6:** All suites (`tsc`, `npm test`, `npm run test:e2e`, `uv run pytest -q`). Try the chat with the real local model on a real Dolly Sods trip: one question, one change taken through to `Use this trip`. Screenshots at 390 and 1280 px, looked at. Update `PROGRESS.md`.
- [ ] **Step 7:** Commit `Redesign milestone 3: Chat, Saved and Friends`, then one fresh review of the whole branch, fixes, and stop for the owner to check.
