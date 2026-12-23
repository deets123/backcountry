"""`backcountry beta install/uninstall/update/status`: its own LaunchAgent only; nothing real is run in tests."""

import plistlib
from pathlib import Path
from types import SimpleNamespace

from backcountry import beta_ops
from backcountry.api.store import Settings


def fake(calls, fail=()):
    def run(cmd, cwd=None, check=True):
        calls.append(list(cmd))
        code = 1 if any(f in " ".join(cmd) for f in fail) else 0
        return SimpleNamespace(returncode=code, stdout="", stderr="")
    return run


def test_plist_runs_the_server_copy_with_home_and_beta(tmp_path):
    d = plistlib.loads(beta_ops.plist_text(tmp_path / "srv", tmp_path, Path("/opt/homebrew/bin/uv")).encode())
    assert d["Label"] == "com.backcountry.server"
    assert d["ProgramArguments"] == ["/opt/homebrew/bin/uv", "run", "backcountry", "serve", "--beta"]
    assert d["WorkingDirectory"] == str(tmp_path / "srv")
    assert d["EnvironmentVariables"]["BACKCOUNTRY_HOME"] == str(tmp_path) and d["EnvironmentVariables"]["BACKCOUNTRY_BETA"] == "1"
    assert d["KeepAlive"] is True and d["RunAtLoad"] is True and d["ThrottleInterval"] == 10
    assert d["StandardOutPath"] == str(tmp_path / "data" / "logs" / "server.out.log")
    assert d["StandardErrorPath"] == str(tmp_path / "data" / "logs" / "server.err.log")


def test_install_only_touches_its_own_agent(tmp_path):
    la = tmp_path / "LaunchAgents"
    la.mkdir()
    (la / "com.keel.caffeinate.plist").write_text("keel")
    calls = []
    lines = beta_ops.install(tmp_path, run=fake(calls), la_dir=la, uid=501, uv=Path("/x/uv"))
    assert (la / "com.keel.caffeinate.plist").read_text() == "keel"
    assert all("keel" not in " ".join(c) for c in calls)
    assert ["git", "-C", str(tmp_path), "worktree", "add", "--detach", str(tmp_path / ".worktrees" / "server"), "origin/main"] in calls
    assert ["launchctl", "bootstrap", "gui/501", str(la / "com.backcountry.server.plist")] in calls
    assert calls.index(["launchctl", "bootout", "gui/501/com.backcountry.server"]) < calls.index(
        ["launchctl", "bootstrap", "gui/501", str(la / "com.backcountry.server.plist")])
    assert (la / "com.backcountry.server.plist").exists() and any("com.backcountry.server" in x for x in lines)


def test_install_reuses_an_existing_server_copy(tmp_path):
    (tmp_path / ".worktrees" / "server").mkdir(parents=True)
    calls = []
    beta_ops.install(tmp_path, run=fake(calls), la_dir=tmp_path / "la", uid=501, uv=Path("/x/uv"))
    assert not any(c[3:5] == ["worktree", "add"] for c in calls if len(c) > 4)
    assert ["git", "-C", str(tmp_path / ".worktrees" / "server"), "checkout", "--detach", "origin/main"] in calls


def test_install_stops_when_a_step_fails(tmp_path):
    calls = []
    lines = beta_ops.install(tmp_path, run=fake(calls, fail=("npm ci",)), la_dir=tmp_path / "la", uid=501, uv=Path("/x/uv"))
    assert not any(c[:2] == ["launchctl", "bootstrap"] for c in calls)
    assert any("npm ci" in x and "failed" in x for x in lines)


def test_uninstall_removes_only_its_plist(tmp_path):
    la = tmp_path / "la"
    la.mkdir()
    (la / "com.keel.caffeinate.plist").write_text("keel")
    (la / "com.backcountry.server.plist").write_text("x")
    calls = []
    lines = beta_ops.uninstall(tmp_path, run=fake(calls), la_dir=la, uid=501)
    assert sorted(p.name for p in la.iterdir()) == ["com.keel.caffeinate.plist"]
    assert calls == [["launchctl", "bootout", "gui/501/com.backcountry.server"]]
    assert any("kept" in x for x in lines)


def test_update_moves_the_copy_and_restarts(tmp_path):
    (tmp_path / ".worktrees" / "server").mkdir(parents=True)
    calls = []
    beta_ops.update(tmp_path, run=fake(calls), uid=501)
    srv = str(tmp_path / ".worktrees" / "server")
    assert calls[0] == ["git", "-C", str(tmp_path), "fetch", "origin"]
    assert ["git", "-C", srv, "checkout", "--detach", "origin/main"] in calls
    assert calls[-1] == ["launchctl", "kickstart", "-k", "gui/501/com.backcountry.server"]


def test_status_reports_refusals_from_the_log(tmp_path):
    logs = tmp_path / "data" / "logs"
    logs.mkdir(parents=True)
    lines = [f"2026-12-22T00:00:{i:02d}Z x@x.com GET /api/regions 403 1ms refused=not-allowed" for i in range(12)]
    (logs / "access.log").write_text("\n".join(["2026-12-22T00:00:00Z a@x.com GET /api/me 200 1ms"] + lines) + "\n")
    s = Settings(beta=True, owner="me@x.com", users=frozenset({"a@x.com"}), logs_dir=logs)
    out = beta_ops.status(tmp_path, s, run=fake([], fail=("launchctl print",)), uid=501, probe=lambda url: 401)
    text = "\n".join(out)
    assert "not loaded" in text and "server answers" in text and "2 people allowed" in text
    assert text.count("refused=not-allowed") == 10 and "00:00:01Z" not in text and "00:00:11Z" in text


def test_cli_has_the_beta_commands():
    from typer.testing import CliRunner

    from backcountry import cli

    out = CliRunner().invoke(cli.app, ["beta", "--help"]).output
    assert all(c in out for c in ("install", "uninstall", "update", "status"))
