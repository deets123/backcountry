"""The owner's commands for the private beta (`backcountry beta ...`; see docs/beta.md).

The server runs from its own checkout of main (.worktrees/server), never from the folder being developed in, so a
crash restart can't start a half-built branch. That copy reads .env and data/ from the main checkout through
BACKCOUNTRY_HOME. A LaunchAgent (com.backcountry.server, and only that one) starts it at login and restarts it if it
stops. Every outside command goes through `run`, so tests replace it and nothing real is touched.
"""

import os
import plistlib
import shutil
import subprocess
import urllib.error
import urllib.request
from pathlib import Path

LABEL = "com.backcountry.server"
PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
PORT = 8000


def _run(cmd, cwd=None, check=True):
    return subprocess.run(cmd, cwd=cwd, capture_output=True, text=True)


def server_dir(home: Path) -> Path:
    return Path(home) / ".worktrees" / "server"


def launch_agents() -> Path:
    return Path.home() / "Library" / "LaunchAgents"


def find_uv() -> Path:
    found = shutil.which("uv") or str(Path.home() / ".local" / "bin" / "uv")
    return Path(found)


def find_tailscale() -> str:
    """The Tailscale CLI: on PATH (Homebrew), or inside the Mac app."""
    app = "/Applications/Tailscale.app/Contents/MacOS/Tailscale"
    return shutil.which("tailscale") or (app if Path(app).exists() else "tailscale")


def plist_text(server: Path, home: Path, uv: Path) -> str:
    logs = Path(home) / "data" / "logs"
    return plistlib.dumps({
        "Label": LABEL,
        "ProgramArguments": [str(uv), "run", "backcountry", "serve", "--beta"],
        "WorkingDirectory": str(server),
        "EnvironmentVariables": {"BACKCOUNTRY_HOME": str(home), "BACKCOUNTRY_BETA": "1", "PATH": PATH},
        "RunAtLoad": True,
        "KeepAlive": True,
        "ThrottleInterval": 10,
        "StandardOutPath": str(logs / "server.out.log"),
        "StandardErrorPath": str(logs / "server.err.log"),
    }).decode()


def _steps(run, steps, lines) -> bool:
    """Run (description, cmd, cwd) steps in order; stop at the first failure. True when all worked."""
    for what, cmd, cwd in steps:
        r = run(cmd, cwd=cwd)
        if r.returncode != 0:
            detail = (r.stderr or r.stdout or "").strip().splitlines()[-1:] or [""]
            lines.append(f"{what} failed ({' '.join(cmd)}): {detail[0]}")
            return False
        lines.append(f"{what}: done")
    return True


def _checkout_steps(home: Path) -> list:
    srv = server_dir(home)
    steps = [("Fetch main", ["git", "-C", str(home), "fetch", "origin"], None)]
    if srv.exists():
        steps.append(("Move the server copy to main", ["git", "-C", str(srv), "checkout", "--detach", "origin/main"], None))
    else:
        steps.append(("Make the server copy", ["git", "-C", str(home), "worktree", "add", "--detach", str(srv), "origin/main"], None))
    return steps + [("Install the web app's packages", ["npm", "ci"], srv / "web"),
                    ("Build the web app", ["npm", "run", "build"], srv / "web"),
                    ("Install Python packages", ["uv", "sync"], srv)]


def install(home: Path, run=_run, la_dir: Path | None = None, uid: int | None = None, uv: Path | None = None) -> list[str]:
    """Make or refresh the server copy, write the LaunchAgent and (re)load it. Returns what it did."""
    home, la_dir, uid = Path(home), la_dir or launch_agents(), os.getuid() if uid is None else uid
    lines: list[str] = []
    if not _steps(run, _checkout_steps(home), lines):
        lines.append("Nothing was installed. Fix the step above and run `backcountry beta install` again.")
        return lines
    (home / "data" / "logs").mkdir(parents=True, exist_ok=True)
    la_dir.mkdir(parents=True, exist_ok=True)
    plist = la_dir / f"{LABEL}.plist"
    plist.write_text(plist_text(server_dir(home), home, uv or find_uv()))
    lines.append(f"Wrote {plist}")
    run(["launchctl", "bootout", f"gui/{uid}/{LABEL}"], check=False)  # not loaded yet is fine
    r = run(["launchctl", "bootstrap", f"gui/{uid}", str(plist)])
    lines.append(f"Loaded {LABEL}: the server starts now and at every login." if r.returncode == 0
                 else f"launchctl couldn't load {LABEL}: {(r.stderr or '').strip()}")
    return lines


def uninstall(home: Path, run=_run, la_dir: Path | None = None, uid: int | None = None) -> list[str]:
    la_dir, uid = la_dir or launch_agents(), os.getuid() if uid is None else uid
    run(["launchctl", "bootout", f"gui/{uid}/{LABEL}"], check=False)
    plist = la_dir / f"{LABEL}.plist"
    plist.unlink(missing_ok=True)
    return [f"Stopped and removed {LABEL}.",
            f"The server copy at {server_dir(Path(home))} is kept (remove it with `git worktree remove` if you like)."]


def update(home: Path, run=_run, uid: int | None = None) -> list[str]:
    """Move the server copy to the latest main, rebuild, and restart the server."""
    home, uid = Path(home), os.getuid() if uid is None else uid
    lines: list[str] = []
    if not server_dir(home).exists():
        return ["There's no server copy yet. Run `backcountry beta install` first."]
    if not _steps(run, _checkout_steps(home), lines):
        lines.append("The server wasn't restarted; it keeps running the version it had.")
        return lines
    r = run(["launchctl", "kickstart", "-k", f"gui/{uid}/{LABEL}"])
    lines.append("Restarted the server on the new version." if r.returncode == 0 else "launchctl couldn't restart it; "
                 "is it installed? (`backcountry beta install`)")
    return lines


def _probe(url: str) -> int | None:
    try:
        with urllib.request.urlopen(url, timeout=3) as r:  # noqa: S310 - a fixed local address
            return r.status
    except urllib.error.HTTPError as e:
        return e.code
    except (urllib.error.URLError, OSError):
        return None


def status(home: Path, settings, run=_run, uid: int | None = None, probe=_probe, tailscale: str = "tailscale") -> list[str]:
    from backcountry.api.beta import Allowlist
    from backcountry.chat.models import DEFAULT_OLLAMA_URL, read_env

    uid = os.getuid() if uid is None else uid
    loaded = run(["launchctl", "print", f"gui/{uid}/{LABEL}"], check=False).returncode == 0
    code = probe(f"http://127.0.0.1:{PORT}/api/me")
    ts = run([tailscale, "serve", "status"], check=False)
    ollama_url = read_env(Path(home) / ".env").get("OLLAMA_URL") or DEFAULT_OLLAMA_URL
    lines = [
        f"LaunchAgent {LABEL}: {'loaded' if loaded else 'not loaded'}",
        f"Server on 127.0.0.1:{PORT}: " + ("server answers" if code in (200, 401) else "not answering"),
        "Tailscale serve: " + ((ts.stdout or "").strip().splitlines()[0] if ts.returncode == 0 and (ts.stdout or "").strip()
                               else "not set up (run `tailscale serve --bg 8000`)"),
        "Ollama (chat): " + ("answers" if probe(ollama_url.rstrip("/") + "/api/tags") == 200 else "not answering"),
        f"Allowlist: {len(Allowlist(settings).members())} people allowed (you included)",
    ]
    log = Path(settings.logs_dir or Path(home) / "data" / "logs") / "access.log"
    refused = [x for x in (log.read_text().splitlines() if log.exists() else []) if " refused=" in x][-10:]
    lines.append("Last refusals:" if refused else "No refusals logged.")
    lines += [f"  {x}" for x in refused]
    return lines
