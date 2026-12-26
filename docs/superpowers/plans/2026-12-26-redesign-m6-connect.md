# Redesign milestone 6: connect the last server pieces

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans (the owner said "build": inline, one reviewer at the end).

**Goal:** "Found on the web" on Before you go, the known gaps that send people the wrong way fixed, and searching a place
that looks and behaves like searching that place.

**Architecture:** `web/src/webnotices.ts` asks the server and waits for its check; `panels/before.ts` becomes a page of
parts, updated in place; a saved trip keeps the last answer for offline. The server gains one field, `checking`.

**Tech stack:** as before; no new dependency.

**Spec:** `docs/superpowers/specs/2026-12-23-redesign-design.md` (Before you go; milestone 6), contract section 3.

## Global constraints

- A web line is that page's own words: in quotation marks, escaped, with its site, an https link, and the page's date or
  "page date unknown". The label is the subject ("Closure"), never a claim ("Closed").
- News is headed "Local news, not official", after official pages.
- Nothing found is never "none needed": `found.x: false` reads "Nothing found about x. There may still be some."
- The page still ends with what is unknown. Never "safe".
- A search uses the owner's monthly credits and the chat's model, so it's asked for only when Before you go opens or a
  trip is saved, never on Explore or a trip's page.
- The backend agent owns `feeds.py`, `feed.py`, `destination.py`, `osm_index.py`, `planning.py` (branch `place-trips`).
- Works at 320 px, with the keyboard, and offline.

## Review focus

1. The picker or a button replaced under a finger when an answer arrives.
2. An answer for another trip, area or month landing on this page.
3. A saved trip's camps or notices lost because two writes to the phone overlap.
4. A check that never ends: server restarted, model off, monthly limit reached, someone else checked within the hour.
5. A trip taken for a saved one when it only looks alike.

## Tasks

### 1. The server says when a check is running
`web_notices.py` `view()` adds `"checking": bool` (this area and month is queued or being checked). Without it the app
can't tell "still working" from "tried again and failed the same way". Contract updated.
- Test: true while queued and while running, false after success, after failure, and when off.

### 2. Asking and waiting: `web/src/webnotices.ts`
- `WebNotices`, `WebItem`, `WebKind` in `types.ts`, field for field; `getWebNotices(region, month)`,
  `refreshWebNotices(region, month)` in `api.ts`.
- `monthsAhead(now, n = 12): string[]`, `monthName("2026-12") -> "December 2026"`.
- `followCheck(ask, on, deps): Promise<"done" | "slow" | "left">`: calls `on` with each answer, asks every 5 s while
  `checking`, stops after 3 minutes ("slow") or when `on` returns false ("left").
- Tests: stops when done; keeps the old answer while a new check runs; slow after 3 min; left stops the asking.

### 3. The page: `panels/before.ts`, `panels/onweb.ts`
- `onWebHtml(view)`: quotes grouped by page, official then news; inside a page closures, permits, rules, fees.
- Before you go is made of parts (status, groups, month and Check again, web, unknown) with `patchBefore`.
- The month picker offers this month and the next 11. A saved trip opens on the month it was last checked for.
- States: looking, checking again, slow, failed with and without an earlier answer, off, offline with and without a copy.
- The trip page's row adds "On the web: 1 closure, 4 more" when an answer is already known.
- Tests for every state, escaping, a non-https link, news heading, nothing-found words, focus kept in the picker.

### 4. Kept with the trip
- `SavedTrip.web?: WebNotices`; `updateTrip(id, change)` in `offline/db.ts` reads and writes in one transaction.
  `refreshNotices` and camp moves use it too, so none of the three loses another's change.
- After a save or an update to newer trail data, the answer is fetched in the background and kept; a re-save keeps it.
- Tests: overlapping changes both stay; off, pending and empty failures are never kept over a real answer.

### 5. A reload keeps the results
- `#/results/<run id>`; `#/results` still works. Another run's address loads that run; if it can't, Explore says why.

### 6. A saved trip is recognized when another search finds it
- `sameTrip`: same area, kind and start, and the same length, climbing and days to the meter and foot. Used on Explore's
  and the planner's cards: shown as saved, opens the saved copy, and its Save button removes that copy after asking.

### 7. The tab bar keeps the keyboard focus
- Redrawn with `setPart`.

### 8. Searching a place looks like that place
- The place is the heading on Search and Explore, with its area under it, and the map goes to it, not the whole park.
- "Nearby trails" when the server marks them: waits for the backend agent's field. Without it, the rest ships alone.

### 9. Check and finish
- Real areas on a throwaway server with the real search and model: Dolly Sods, Great Smoky Mountains, one more (2 of the
  900 monthly searches each). Browser tests: online, offline, 320 px. `PROGRESS.md`. One independent review. Then stop.
