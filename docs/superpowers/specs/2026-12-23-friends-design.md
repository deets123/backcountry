# Friends: see each other's saved trips

Date: 2026-12-23. Status: approved by the owner in conversation ("sounds good"; "if reviewer approves go ahead and do it dont ask me
anything"). Builder check done; its questions are settled below as my calls.

## Intent

The beta (spec `2026-12-22-private-beta-design.md`) gives each friend a private corner: nobody sees anyone else's
runs. The owner wants the app to feel more like AllTrails, where you can see what your friends are doing. People who
are friends see each other's saved trips. The owner still "doesn't fully trust anyone", so sharing is opt-in on both
sides (a friend request has to be accepted), and anything not shared stays exactly as private as today.

Success: two beta users who have accepted each other each see the other's saved trips. They can view one, download
its GPX and save a copy, and nobody else learns anything.

## Goals

- **Friend requests by Tailscale email.** One person sends, the other accepts or declines. Either can unfriend.
  There's no directory and no "people you may know".
- **Saving a trip shares it (option 1, chosen by the owner).** Saving a trip on the phone ("Save for offline")
  also records it on the server in that person's "My trips". It's visible to friends by default, with a toggle to
  make it private. Deleting it on the phone removes it from the server's list too.
- **"My trips" on the server** shows the person's saved trips on any device. The offline copy (tiles, GPX) stays on
  the phone that saved it.
- **"Friends' trips"** lists each friend's visible trips, with the friend's name.
- **Opening a friend's trip** shows only that one route option: the map line, mileage, climbing, day split,
  waypoints, data sources and known gaps, plus a GPX download (whole trip and per day). It doesn't show their other
  options, their search settings, the run's request or the start time.
- **"Save a copy"** makes the route the viewer's own: a new run owned by them, holding that one option. From then on
  it's an ordinary run of theirs (open, save offline, update, chat).
- **Losing access hides everything at once.** After an unfriend, a removal from the beta, or a trip being made
  private or deleted, the other person gets "not found", exactly as for a trip that never existed.

## Non-goals

- Editing someone else's trip, comments, likes or a feed.
- Sharing with people who aren't friends, or public links.
- Seeing a friend's unsaved runs, recent areas, plan jobs or chat.
- Friends features with beta mode off (local development has one person and no logins). The endpoints answer 404
  and the web app hides the panels when `/api/me` says `beta: false`.
- Syncing offline copies between devices.

## Anti-goals (a failure even if it works)

- Telling anyone whether an email is on the beta. Sending a request to an email that isn't allowlisted, or is
  allowlisted but unknown to the app, gives the same response as a real one ("Request sent").
- A friend reaching the full run of a shared trip (other candidates, request, search) through any endpoint. Every
  `/api/runs/...` route keeps today's rule: owner only.
- Anyone learning that a private or deleted trip, or a former friend's trip, exists.
- A removed person (dropped from `BACKCOUNTRY_USERS`) still appearing in anyone's friends list or friends' trips.
- Any user text reaching a file path, shell or unparameterised SQL. Emails and trip names are stored as JSON values
  only and escaped when shown.

## Approaches

1. **Two JSON files in `data/beta/` (chosen, my call).** `friends.json` holds requests and friendships, and
   `trips.json` holds each person's saved-trip entries. They're written atomically under a lock, like `recent.json`
   and the runs index. With at most six people that's plenty, and the owner can read them by hand (CLAUDE.md:
   "simple, inspectable").
2. **SQLite.** Real transactions, but it brings a schema, migrations and a second storage style, for six people.
   Not worth it.
3. **Loosen `can_see` so friends can open each other's runs.** That's what the beta spec first sketched. It's
   rejected because it exposes every candidate and the search settings, not just the trip that was shared.

## Design

### Data (my calls)

- `data/beta/friends.json`: `{"friends": [[a, b], ...], "requests": [{"from": a, "to": b, "at": iso}, ...]}`. Logins
  are normalised (`beta.normalize_login`) and each pair is stored sorted.
- `data/beta/trips.json`: `{login: {trip_id: {"run_id", "n", "name", "visible", "saved_at"}}}`.
- `trip_id` is the phone's id, `"{run_id}-{n}"`. Run ids are random and owned by one person, so it's unique. Its
  format is checked against a strict pattern (run id pattern + `-` + 1–2 digits) before use.
- Limits: 20 friends, 20 pending outgoing requests, 200 trips per person. Going over gives a plain 400 message.
- A corrupt or unreadable file is treated as empty (with a log warning), as `recent.json` is. The first write after
  that replaces it.

### Who counts (one rule)

- `friends_of(user)` returns the accepted friends who are **currently allowed** (in `BACKCOUNTRY_USERS`, or the
  owner), excluding `user`. Everything that shows a friend or their trips goes through it, so a removal takes effect
  on the next request with no clean-up needed.
- `can_view_trip(viewer, owner_login, entry)`: the viewer is the owner, or (the entry is `visible` and the owner is
  in `friends_of(viewer)`). Run access (`beta.can_see`) is unchanged.

### API (beta mode only; otherwise 404)

All routes go through the existing middleware: identity, the allowlist, Sec-Fetch-Site, Origin, JSON content type
and the rate limit.

- `GET /api/friends` → `{"friends": [{login, name?}], "incoming": [{login}], "outgoing": [{login}]}`. Names are the
  Tailscale display names last seen for that login (recorded by the middleware on each request, in
  `data/beta/names.json`). Login is the fallback.
- `POST /api/friends/requests {"login"}` → always `{"ok": true}` for a well-formed email that isn't the sender.
  - If the other person already requested the sender, they become friends.
  - If they're already friends, nothing changes.
  - A request to someone not allowlisted is stored like any other (it never matters, since they can't sign in) and
    still counts toward the 20 outgoing.
  - A malformed email or the sender's own email gives 400.
- `POST /api/friends/requests/{login}/accept` and `/decline` → act on an incoming request, or 404.
- `DELETE /api/friends/requests/{login}` cancels an outgoing request. `DELETE /api/friends/{login}` unfriends.
  Unknown → 404.
- `GET /api/trips` → the caller's own trips: `[{trip_id, run_id, n, name, visible, saved_at, summary}]`.
- `PUT /api/trips/{trip_id} {"name", "visible"?}` → record a trip.
  - The caller must be able to see the run (`can_see`), and candidate `n` must exist. Otherwise 404.
  - `visible` defaults to true on create. A re-save keeps the existing `visible`.
  - The name is trimmed and capped at 120 characters.
- `PATCH /api/trips/{trip_id} {"visible"}` → change visibility. `DELETE /api/trips/{trip_id}` → remove the entry
  (the run itself stays).
- `GET /api/friends/trips` → `[{trip_id, owner: {login, name?}, name, saved_at, summary}]` for every visible trip
  of every current friend.
- `GET /api/friends/trips/{owner}/{trip_id}` → the trimmed trip view, or 404 when `can_view_trip` fails.
- `GET /api/friends/trips/{owner}/{trip_id}.gpx[?day=N]` → GPX built from the shared candidate with the same
  functions the run export uses. The filename uses the trip name, sanitised, not the run id.
- `POST /api/friends/trips/{owner}/{trip_id}/copy` → a new run for the caller with `candidates: [that candidate]`
  (reindexed to 1), the original's `region`, `data_cut`, `data_sources` and `known_gaps`, and
  `copied_from: {"name": owner's display name or login}`. Returns `{"run_id"}`. It is never "pending".
- `summary` is `{region, kind, length_m, gain_ft, days}`, read from the run on disk. A missing run file makes the
  entry show as "trip data no longer on the server" for its owner and hides it from friends.

**Trimmed view:** `{trip_id, owner, name, region, data_cut, data_sources, known_gaps, candidate}`, where `candidate`
is `shareable_candidate(...)` (see Settled 2).

### Web app

- A **Friends** view joins `View` ("plan" | "compare" | "trip" | "saved" | "friends"). It's reachable from the
  saved-trips screen and the menu, and only when `state.me.beta`. It holds:
  - an "Add a friend" email field, with a note: "They'll see your saved trips unless you mark them private.";
  - incoming requests with Accept and Decline, and outgoing requests with Cancel;
  - the friends list with Unfriend (which asks to confirm);
  - "Friends' trips".
- **Saved trips** gains a "Visible to friends" toggle per trip in beta mode, showing the server's `visible` value.
- **Save for offline:** after the phone save succeeds, the app PUTs the trip.
  - The record's `server` field becomes `"done"`, or `"pending"` if the PUT failed, and then the trip card says
    "Not in My trips yet".
  - The PUT is retried when the app next starts online, only for `"pending"` records, plus the one private
    upload of records with no `server` field (see Settled 4). So a trip deleted on another device isn't brought
    back.
  - Deleting on the phone also DELETEs on the server. If that fails, the phone deletes anyway and shows "Couldn't
    remove it from My trips; try again from Friends".
  - After a reviewed update replaces a saved trip with a new run, the app PUTs the new trip and DELETEs the old
    one, carrying `visible` over.
- **My trips** (server list) shows trips saved from other devices that aren't on this phone, each with Open: it
  opens the run online, as an ordinary run of yours.
- **A friend's trip** opens in the trip view, read-only: no camp moving, chat, update offers or Save for offline.
  - Its header reads "{name}'s trip".
  - It has "Download GPX" and "Save a copy". "Save a copy" POSTs copy and then opens the new run as the viewer's
    own, where Save for offline works as usual.
- All text from other people (names, trip names, logins) goes through `esc`.

### Copy text (exact)

- "Request sent." (always, for a well-formed email)
- "They'll see your saved trips unless you mark them private."
- "Visible to friends"
- "{name}'s trip"
- "Copied from {name}" (on a copied run's trip header)
- 404 for anything not visible: "No trip …", in the same form as the existing "No run …".

## Constraints carried from the beta spec and CLAUDE.md

- No secrets in code, fixtures, logs or URLs. Never call a route "safe". Miles and feet. No raw OSM ids in user
  text. Provenance (`data_sources`, `known_gaps`) travels with a shared or copied trip.
- Beta off: the app behaves exactly as today. The existing tests stay unchanged and green.
- The access log logs the friends routes by template, never with emails in the path. The path template
  `/api/friends/trips/{owner}/{trip_id}` is logged as a template.

## Settled after the builder check (my calls; the owner asked not to be asked)

1. **What a copy carries instead of the friend's request.** The copy gets a request built only from the shared
   candidate and things visible on its map:
   - `trailhead`: the original's, since the route visibly starts there;
   - `total`: the candidate's own length in miles, as both ends of the range;
   - `nights`: the plan's night count;
   - `daily`: the shortest and longest actual day, in miles;
   - `max_gain_day`: the largest actual day's gain;
   - `type`: the candidate's kind;
   - `finish` and `destination`: copied only when the candidate has a `finish` or `turnaround`, because they're on
     its map.

   Every other field takes its default. `start` is copied, since it's named on the map. `search` keeps only the keys
   that update reads (`finish` and `destination` descriptions, under the same rule). The friend's ranges, limits,
   camps, must-visit, avoid list, level filter and search statistics never travel. So the copy is an ordinary run:
   the index, update and chat all work.
2. **Whole candidate or trimmed.** There is one function, `shareable_candidate(c)`, used for the friend's view, its
   GPX and the copy, so a copier can never read more than a viewer. It keeps the whole candidate, because update
   and notices need `route` and the stems, except for:
   - `suggestion`, which is advice phrased against the friend's request;
   - the request-derived limits in `plan` (`daily_min_m`, `daily_max_m`, `max_gain_ft`), which are replaced by the
     trip's actual shortest and longest day and its largest gain.
3. **Declines are invisible to the sender.** A declined request disappears for the person who declined it. The
   sender keeps seeing it as pending until they cancel it, exactly like a request to someone not on the beta.
   Stored as `"declined": true` on the request. While it stands, the sender can't send another request to the
   same person (it's already pending), and the decliner can still send their own request, which makes them
   friends.
4. **Trips saved on phones before this ships** are uploaded once, the first time the app starts online in beta
   mode, as **private**. Nothing old is shared without the owner choosing it. Records with no `server` field get
   that one PUT with `visible: false`, and new saves PUT with the default (visible).
5. **Moved camps.** A shared trip shows and exports the planned day split. Camps moved on the owner's phone stay
   on that phone. The friend's view says "Day split as planned."

## Left to the builder

- Exact module layout. Suggested: `api/friends.py` for the two stores and their rules, with routes in
  `endpoints.py` or a small router of their own.
- Wording of empty states and minor UI layout, within the copy above.
- How names get recorded (the middleware vs. `/api/me`), as long as no name is shown that the person didn't send
  through Tailscale.
