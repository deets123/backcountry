# Private beta: friends over Tailscale, one identity per person

Date: 2026-12-22. Status: draft for approval.

## Intent

The owner wants to hand the app to a few friends while still treating each of them as untrusted ("I don't fully
trust anyone"). The server stays on the owner's laptop, which is left on, and friends open the app whenever they
like from their phones. Success means:
- only people the owner named can reach the app;
- no friend can see, change or exhaust what another friend has;
- no friend can get anything onto or out of the laptop beyond what the app is for;
- removing someone takes effect at once.

## Goals

- Reachable only through Tailscale, over HTTPS, at the laptop's `*.ts.net` name. Nothing on the home Wi-Fi or the
  internet can reach the server.
- Each request is tied to a person: their Tailscale login. The app keeps no accounts or passwords of its own.
- An allowlist in the app as a second gate, on top of Tailscale's share.
- Each person's runs, plan jobs and chat are theirs alone.
- Limits per person as well as overall, so one friend can't starve the others.
- The server stays up: it starts on login, restarts after a crash, the laptop doesn't sleep on power, and Ollama
  runs.
- A short runbook for the owner: add a friend, remove a friend, read the log, check the server.

## Non-goals

- Public internet access (Tailscale Funnel, Cloudflare Tunnel, a cloud host).
- App accounts, passkeys or invite codes. Option 2 below is the fallback if Tailscale identity stops working; it
  isn't built now.
- **Friends who see each other's trips.** This is the next piece, designed separately. The owner agreed the
  outline: mutual request and accept by Tailscale email, with no directory. Friends see only saved trips, which are
  visible to friends by default with a private option. They can view, download GPX and save a copy, but never edit.
  Unfriending or removal hides everything at once. This piece puts every run-access decision in one function,
  `can_see(user, run)` (today: owner only), so friends changes that one rule and adds a server-side "My trips" list.
- A second machine, failover or a job queue. That is a possible later "distributed" project.
- An admin web page. The owner edits a file and reads a log.

## Anti-goals (a failure even if it works)

- Any secret (NPS or Recreation.gov key, `.env`) reaching a phone, a log line, an error, a URL or the repo.
- A request with no Tailscale identity treated as the owner, or as anyone, while beta mode is on.
- Telling one friend that another friend's run exists. A run that isn't yours is "not found", the same as a run that
  doesn't exist.
- A friend's text reaching a shell, a file path or unparameterised SQL.
- Breaking local development and tests. With beta mode off, the app behaves exactly as today.

## What Tailscale gives us (checked in Tailscale's docs on 2026-12-22)

Source: tailscale.com/kb/1312/serve, kb/1084/sharing, kb/1091, kb/1153, and the pricing page.

- With `tailscale serve`, every request from the tailnet carries `Tailscale-User-Login`, `Tailscale-User-Name` and,
  when available, `Tailscale-User-Profile-Pic`. This includes "external users who have accepted a share of your
  device". The values may be RFC 2047 "Q" encoded when they contain non-ASCII characters.
- Serve **removes these headers from incoming requests**, so a client can't forge them. The docs advise binding the
  backend to localhost so that only processes on the laptop could forge them. We bind to 127.0.0.1.
- The headers are absent for tagged devices and for Funnel. **The laptop must stay untagged**, because a tagged
  machine also can't be shared.
- Serve needs HTTPS turned on in the tailnet, and HTTPS needs MagicDNS. Turning on HTTPS publishes the machine name
  and tailnet name in public certificate logs, so the machine name must not identify the owner.
- A share gives the recipient this machine only. The machine can't start connections into the friend's tailnet.
  Tailscale's access rules can restrict `autogroup:shared` to port 443.
- Each friend needs their own free Tailscale account and the Tailscale app on their phone. They can accept the share
  from any account. Share invites can be single-use.
- Free Personal plan: up to 6 users. The docs don't say whether share recipients count, so this design assumes at
  most 5 friends.
- If Tailscale's coordination servers are down, existing connections keep working. New friends can't join and keys
  can't be refreshed until they're back.

## Approaches considered

1. **Tailscale identity (chosen).** `tailscale serve` passes the friend's login, and the app uses it as their
   identity plus an allowlist. There are no passwords to build or leak, removal works in two places, and there's
   little UI work. Its cost: it is tied to Tailscale, and friends must install Tailscale.
2. **App accounts with an invite code and a passkey.** This works on any network and carries over to a cloud host
   later. It is more to build and secure: sessions, cookies, CSRF, recovery and a sign-in screen. It stays the
   fallback.
3. **A private link per friend.** Links get forwarded and land in browser history. Ruled out.

The owner left the choice to me ("whatever you think works best"). I chose 1, with 2 as the fallback. The check it
depended on passed.

## Design

### 1. Beta mode and the network edge

- A new setting, `BACKCOUNTRY_BETA=1` in `.env` or the `backcountry serve --beta` flag, turns on everything in this
  doc. Off by default, so tests, the CLI and local development are unchanged.
- In beta mode, `serve` refuses any host other than `127.0.0.1`. It exits with a plain message rather than starting.
- The runbook has the owner run `tailscale serve --bg 8000`, which persists across restarts and proxies HTTPS on the
  ts.net name to `http://127.0.0.1:8000`.
- Tailscale access rule (in the runbook, set in the admin console):
  `{"src": ["autogroup:shared"], "dst": ["*"], "ip": ["443"]}`. Remove any rule whose `src` is `"*"`.

### 2. Identity

- Middleware runs on every request in beta mode. It reads `Tailscale-User-Login`, decodes RFC 2047 if needed,
  lowercases and trims it, and that becomes `request.state.user`.
- No header means 401, with the page "Open this app through Tailscale." No exceptions, including for the owner on
  the laptop itself: the owner uses the ts.net address too. This also stops websites the owner visits from reaching
  `127.0.0.1:8000`.
- A login not on the allowlist means 403, with the page "You're signed in to Tailscale as <login>, but this app
  hasn't been shared with that account. Ask the person who runs it to add you." It must not name the owner.
- **Allowlist:** `BACKCOUNTRY_USERS` (comma-separated logins) and `BACKCOUNTRY_OWNER` (one login, always allowed) in
  `.env`. The file is re-read when it changes, checked at most once a second, so removing someone takes effect
  without a restart.
- Requests from any process on the laptop could carry forged headers. Accepted: such a process can already read the
  data directly.

### 3. Ownership

- **Runs:** every saved run gets `owner` (the login). In beta mode, every route that takes a `run_id` loads the run
  and returns 404 "No run …" when the owner differs. That covers get, notices, update (GET and POST), the GPX and
  GeoJSON exports, keep, and chat. This check lives in one place, in `RunStore.load(run_id, user)` or a single
  helper every route uses, so no route can forget it.
- **Existing runs** with no `owner` belong to `BACKCOUNTRY_OWNER`.
- **Run ids** become unguessable: the timestamp plus `secrets.token_urlsafe(9)` instead of 4 hex characters. The
  ownership check is the real gate; this adds depth. The existing pattern `_RUN_ID` is widened to accept both forms,
  so old ids still load.
- `RunStore.latest(region, trailhead)` gains a user filter, so "your last run here" never returns someone else's.
- **Plan jobs** record their owner. `/generate` and `POST /runs/{id}/update` count against the same 1-at-a-time
  limit as a plan. When someone is removed from the allowlist, their running jobs are cancelled.
- **Plan jobs, fetch and cancel:** Fetching or cancelling someone else's job gives 404.
- **Areas** stay shared. They are public trail data, and a second person opening Acadia should get it instantly.
  The "recent areas" list shown to a person is only the areas they built or opened. It's kept in a small per-user
  record so friends can't see where each other are planning.
- **Saved trips** already live on each phone (IndexedDB). For friends this is unchanged. The owner's phone moves from
  the Wi-Fi address to the ts.net address, which is a different origin, so trips saved at the old address aren't
  visible there (see "Open question").
- **Areas: everything searchable, like AllTrails (owner's decision).** Search over the local index of the whole US
  (OpenStreetMap via Geofabrik, extract of 2026-10-26) stays unlimited. Popular areas are prepared ahead: 103 today,
  about 9 GB. Only building a never-opened area is limited, and only for fairness and to stay polite to USGS, not to
  ration friends. The owner asked for no per-person hourly or daily cap.
- **Areas and disk (my call, after the builder check).** Only the owner's runs pin an area against eviction. A friend's
  run never stops an area from being evicted. If a friend reopens a run whose area was evicted, the area is rebuilt,
  and it waits its turn in the queue like any build. As a result, a friend can't fill the disk budget and lock everyone out
  with 507. A friend's build also never evicts an area the owner opened in the last 7 days. The in-memory cache of
  loaded areas (`max_loaded`) stays shared; a friend pushing an area out of memory costs only a reload.
- **How private "where friends plan" is (my call).** The per-user recent list keeps each person's list tidy, and
  that is all it does. A determined friend can still tell that someone has opened an area: it opens instantly and
  shows as ready. They can't tell who. Hiding even that would rule out instant sharing, which matters more here.

### 4. Limits per person

These are in addition to today's global limits, which stay. The owner is limited only by the global ones.

| What | Per friend | Global (today) |
|---|---|---|
| New area builds | 1 building or queued at a time (people take turns) | 20 an hour (raised from 6), queue of 3 |
| Plan jobs running | 1 | 2 |
| Chat | 1 at a time, 150 messages a day | 2 at a time |
| Requests | 120 a minute | none |

- Each refusal says which limit and when it frees up, for example: "You've started 3 new areas this hour. Try again
  after 4:10 pm."
- Plan jobs and chat stay limited per person as in the table.
- The counters live in memory, so a restart resets them. Accepted.

### 5. Browser-side protections

- **Cross-site requests:** identity comes from the network, not a cookie, so a malicious website a friend visits
  could still make their browser send requests to the ts.net address with their identity attached. In beta mode,
  every non-GET request must carry `Content-Type: application/json`, and an `Origin` header, when present, must
  match the app's own ts.net origin. Otherwise the answer is 403. The web app already sends JSON on every POST.
  GETs must stay free of side effects (the reviewer should check this).
- **Host check:** in beta mode, requests whose `Host` isn't the configured ts.net name (`BACKCOUNTRY_HOST`) get 400.
  This guards against DNS-rebinding tricks.
- **Headers on every response:**
  - `Content-Security-Policy`, allowing only self plus the basemap tile hosts the app already uses;
  - `X-Content-Type-Options: nosniff`;
  - `Referrer-Policy: no-referrer`;
  - `frame-ancestors 'none'`.
- FastAPI's `/docs`, `/redoc` and `/openapi.json` are off in beta mode.

### 6. What a friend sees

- No sign-in screen. The app opens as today.
- A small line in the menu: "Signed in as <name> (Tailscale)".
- The 401 and 403 pages above, which are plain HTML and work without the app's JavaScript.
- Limit messages in the app's existing error style.

### 7. Logging

- One access-log line per request: time, login, method, route template (with `{run_id}`, not the id), status and
  duration.
- No bodies, no query strings, no headers other than the login, and never a key. Chat text is not logged.
- The log goes to `data/logs/access.log`, git-ignored, and is rotated at 5 MB with 5 kept.
- Refusals (401, 403, 429) are logged with the reason, so the owner can spot someone poking at it.

### 8. Staying up (the owner's laptop)

- **A separate server copy (my call, after the builder check).** The server runs from its own checkout of `main`,
  not from the folder where the owner develops. Otherwise a crash restart could start a half-built branch.
  `backcountry beta install` creates it as a git worktree at `.worktrees/server`, checked out detached at
  `origin/main`, and builds `web/dist` there.
  - The copy reads `.env` and `data/` from the main checkout. A new setting, `BACKCOUNTRY_HOME`, points every
    `REPO_ROOT`-relative data path and the `.env` lookup at the main checkout, so trips, areas and keys aren't
    duplicated.
  - `backcountry beta update` fast-forwards the copy to `origin/main`, rebuilds the web app and restarts the server.
- A LaunchAgent `com.backcountry.server` runs `uv run backcountry serve --beta` from that copy. It sets `RunAtLoad`
  and `KeepAlive` (crash restart, with a throttle), and sends stdout and stderr to `data/logs/`.
- `backcountry beta install` writes the plist and loads it. `backcountry beta uninstall` removes it. Both print
  what they did. **Neither touches `com.keel.caffeinate`** or any other agent.
- Ollama runs as its own service (`brew services start ollama` or the Ollama app at login). The runbook says which;
  the app doesn't manage it.
- No sleep on power: `sudo pmset -c sleep 0`. It needs the owner's password, so the runbook gives the command
  rather than the app running it.
- The Tailscale app is set to open at login. The `serve` config persists.
- `backcountry beta status` prints:
  - whether the agent is loaded;
  - whether the server answers on 127.0.0.1;
  - whether `tailscale serve status` shows the proxy;
  - whether Ollama answers;
  - the allowlist size;
  - the last 10 refusals.

### 9. Runbook (`docs/beta.md`)

- One-time setup: enable MagicDNS and HTTPS, pick a non-identifying machine name, set the access rule, keep the
  laptop untagged, run `tailscale serve --bg 8000`, set the `.env` values, install the LaunchAgent, and run the
  pmset command.
- Add a friend: send a single-use share invite from the admin console, and add their login to `BACKCOUNTRY_USERS`.
- Remove a friend: delete them from `BACKCOUNTRY_USERS` (immediate) and revoke the share in the admin console.
- Read the log, and check status.
- Refreshing the US map index every few months (`backcountry usdata download`, then `backcountry usdata build`).
- What happens when the laptop is off: friends' saved trips still open offline; everything else waits.

### 10. Already true, and kept true

- No file uploads exist. The server never executes anything it's sent. The 1 MB body limit stays.
- The server only contacts fixed hosts: Overpass, USGS, NPS, Recreation.gov and local Ollama.
- Keys stay in `.env` and are used only server-side.

## Constraints

- Python and FastAPI as today. No new dependencies: RFC 2047 decoding uses the standard library `email.header`, and
  rotation uses `logging.handlers`.
- Never commit `.env`, logs or user data. Add `data/logs/*` to `.gitignore` with a `.gitkeep`.
- Never put keys in URLs, logs, errors or fixtures.
- Tests build the app with beta settings and send the Tailscale headers directly. That stands in for `serve`, which
  is what strips forged headers in real use.

## Settled with the owner

- The owner has no saved trips on their phone worth keeping, so no migration is needed. The move to the ts.net
  address also makes offline saving work, because service workers need HTTPS.

## Left to the builder

- Module layout (for example a new `api/beta.py` holding the middleware, limits and allowlist).
- The exact CSP tile-host list, taken from `web/src/basemaps.ts`.
- How the per-user "recent areas" record is stored, within `data/`, git-ignored.
- How the web app learns the signed-in name. A small `GET /api/me` is the obvious way.
- The wording of limit messages, in the app's existing plain style.
