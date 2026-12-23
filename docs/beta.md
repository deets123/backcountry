# Sharing the app with friends (private beta)

The app runs on your laptop and friends reach it only through Tailscale. Tailscale tells the app who each request is
from (their Tailscale login), so there are no accounts or passwords. The app also keeps its own list of who's allowed.
Each friend's trips, plans and chat are theirs alone, and each friend has their own limits. Design:
`docs/superpowers/specs/2026-12-22-private-beta-design.md`.

What each friend needs: a free Tailscale account (they can sign in with Google or Apple) and the Tailscale app on their
phone. Nothing else.

## One-time setup

1. **Tailscale on the laptop.** Install the Tailscale app, sign in, and set it to open at login (Tailscale menu →
   Settings → Launch at login). **Leave the laptop untagged.** A tagged machine can't be shared, and Tailscale doesn't
   tell the app who is asking for tagged traffic.
2. **Pick a machine name that doesn't identify you.** Turning on HTTPS publishes the machine name and your tailnet
   name in public certificate logs. In the admin console (login.tailscale.com → Machines → this laptop → Edit machine
   name), choose something like `trailbox`.
3. **Turn on MagicDNS and HTTPS.** Admin console → DNS: enable MagicDNS, then under HTTPS Certificates select Enable
   HTTPS. The app's address becomes `https://<machine-name>.<tailnet>.ts.net`.
4. **Limit what friends can reach.** Admin console → Access controls. Add this rule, and delete any rule whose `src`
   is `["*"]`, because that would also apply to friends:

   ```json
   {"action": "accept", "src": ["autogroup:shared"], "dst": ["*:443"]}
   ```

   A share only ever gives access to the one machine shared, and this rule narrows it to HTTPS.
5. **Settings.** In the main checkout's `.env` (git-ignored, never committed):

   ```
   BACKCOUNTRY_BETA=1
   BACKCOUNTRY_OWNER=<your Tailscale login, e.g. you@gmail.com>
   BACKCOUNTRY_HOST=<machine-name>.<tailnet>.ts.net
   BACKCOUNTRY_USERS=
   ```

6. **Serve it on the tailnet:** `tailscale serve --bg 8000`. This remembers itself across restarts. Check it with
   `tailscale serve status`. Never use `tailscale funnel`, which would put the app on the public internet without
   identities.
7. **Keep the server running:** `uv run backcountry beta install`, from the main checkout. It makes a separate copy of
   `main` at `.worktrees/server`, builds the web app there, and adds one LaunchAgent, `com.backcountry.server`. That
   agent starts the server at login and restarts it if it stops. The copy reads `.env` and `data/` from the main
   checkout. No other LaunchAgent is touched.
8. **Keep the laptop awake on power:** `sudo pmset -c sleep 0`. It asks for your password. To undo it, use
   `sudo pmset -c sleep 10`.
9. **Chat:** `brew services start ollama`, so the local model runs at login.
10. **Check:** `uv run backcountry beta status`, then open the ts.net address on your phone with Tailscale on. The
    menu should say "Signed in as … (Tailscale)".

## Adding a friend

1. Admin console → Machines → this laptop → Share… → send a **single-use** invite to their email. A reusable link
   could be forwarded.
2. Once they've accepted, add their Tailscale login (the email they signed in to Tailscale with) to
   `BACKCOUNTRY_USERS` in `.env`, comma-separated. It takes effect within a second, with no restart.
3. Send them the ts.net address. They open it with Tailscale on, then use Add to Home Screen.

The free Personal plan allows 6 users. Tailscale's documentation doesn't say whether people you share with count
toward that, so plan on at most 5 friends.

## Removing a friend

1. Delete their login from `BACKCOUNTRY_USERS`. Their next request is refused, and any plan they have running is
   cancelled.
2. Admin console → Machines → this laptop → Share… → revoke their share.

Trips they saved on their phone stay on their phone; that data is theirs.

## Day to day

- `uv run backcountry beta status` shows:
  - whether the server is up;
  - whether Tailscale is serving it;
  - whether the chat answers;
  - how many people are allowed;
  - the last 10 refused requests.
- `data/logs/access.log` has one line per request: the time, who, the method, which kind of page (never trip ids,
  messages or search text), the status and the duration. It's rotated at 5 MB, with 5 kept. Refusals end with
  `refused=<reason>`:
  - `no-identity`: the request didn't come through Tailscale;
  - `not-allowed`: the login isn't on the list;
  - `cross-site`: another website tried to act as a friend;
  - `wrong-host`: the request used the wrong address;
  - `rate`: more than 120 requests a minute.
- After merging changes to `main`: `uv run backcountry beta update` moves the server copy to the new `main`, rebuilds
  it and restarts the server.
- Every few months, refresh the US map: `uv run backcountry usdata download`, then `uv run backcountry usdata build`.
  The download is 12 GB. The old index stays in use until the new one is done.

## Limits

| What | Each friend | Everyone together |
|---|---|---|
| New areas being set up | 1 at a time (people take turns) | 20 an hour, 3 waiting |
| Trips being planned | 1 at a time | 2 at a time |
| Chat | 1 question at a time, 150 a day | 2 at a time |
| Requests | 120 a minute | |

You're held only by the "everyone" limits. Searching is never limited. Areas already set up, including about 100
popular parks and wildernesses prepared ahead, open for everyone without counting toward anything.

## When the laptop is off or asleep

Friends' saved trips still open offline on their phones. Everything else waits until the laptop is back. If
Tailscale's own servers have an outage, people already connected usually keep working, but new friends can't join
until it's over.
