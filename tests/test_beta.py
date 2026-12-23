"""Private beta: logins, the allowlist, and the edge (identity, host and origin checks, headers)."""

import json
import os
import subprocess
import sys
import time

from backcountry.api import beta
from backcountry.api.store import Settings


# --- Task 1: settings, BACKCOUNTRY_HOME, logins and the allowlist ------------------------------------------------


def test_normalize_login_decodes_trims_and_lowercases():
    assert beta.normalize_login(" Alice@Example.com ") == "alice@example.com"
    assert beta.normalize_login("=?utf-8?q?J=C3=BCrgen@example.com?=") == "jürgen@example.com"
    assert beta.normalize_login("") is None and beta.normalize_login(None) is None and beta.normalize_login("   ") is None


def test_allowlist_rereads_the_env_file(tmp_path):
    env = tmp_path / ".env"
    env.write_text("BACKCOUNTRY_OWNER=me@x.com\nBACKCOUNTRY_USERS=a@x.com, B@x.com\n")
    t = [0.0]
    al = beta.Allowlist(Settings(beta=True, users_file=env), clock=lambda: t[0])
    assert al.members() == {"me@x.com", "a@x.com", "b@x.com"}
    env.write_text("BACKCOUNTRY_OWNER=me@x.com\nBACKCOUNTRY_USERS=b@x.com\n")
    later = time.time() + 5
    os.utime(env, (later, later))
    t[0] = 0.5
    assert al.allowed("a@x.com")  # checked at most once a second
    t[0] = 1.6
    assert not al.allowed("a@x.com") and al.allowed("B@X.com") and al.allowed("me@x.com")


def test_allowlist_ignores_the_environment_so_edits_take_effect(tmp_path, monkeypatch):
    env = tmp_path / ".env"
    env.write_text("BACKCOUNTRY_USERS=b@x.com\n")
    monkeypatch.setenv("BACKCOUNTRY_USERS", "a@x.com")
    assert beta.Allowlist(Settings(beta=True, users_file=env)).members() == {"b@x.com"}


def test_allowlist_without_a_file_uses_settings():
    al = beta.Allowlist(Settings(beta=True, owner="me@x.com", users=frozenset({"a@x.com"})))
    assert al.members() == {"me@x.com", "a@x.com"} and not al.allowed(None) and not al.allowed("z@x.com")


def test_is_owner_normalises():
    s = Settings(beta=True, owner="me@x.com")
    assert beta.is_owner(s, "ME@x.com ") and not beta.is_owner(s, "a@x.com") and not beta.is_owner(s, None)


def _paths_with_home(home, **extra):
    code = ("import json; from backcountry.api import store; s = store.Settings.default(); "
            "print(json.dumps({'runs': str(s.runs_dir), 'raw': str(s.raw_dir), 'areas': str(s.areas_dir), "
            "'osm': str(s.osm_dir), 'nps': str(s.nps_dir), 'env': str(store.ENV_FILE), 'beta_dir': str(s.beta_dir), "
            "'logs': str(s.logs_dir), 'beta': s.beta, 'owner': s.owner, 'host': s.host, 'users_file': str(s.users_file)}))")
    environ = {k: v for k, v in os.environ.items() if not k.startswith("BACKCOUNTRY_")}
    environ |= {"BACKCOUNTRY_HOME": str(home), **extra}
    out = subprocess.run([sys.executable, "-c", code], env=environ, capture_output=True, text=True, check=True)
    return json.loads(out.stdout)


def test_home_root_moves_data_and_env(tmp_path):
    p = _paths_with_home(tmp_path)
    for key, rel in (("runs", "data/runs"), ("raw", "data/raw"), ("areas", "data/areas"), ("osm", "data/osm"),
                     ("nps", "data/nps"), ("env", ".env"), ("beta_dir", "data/beta"), ("logs", "data/logs"),
                     ("users_file", ".env")):
        assert p[key] == str(tmp_path / rel), key
    assert p["beta"] is False


def test_default_settings_read_beta_values(tmp_path):
    (tmp_path / ".env").write_text("BACKCOUNTRY_OWNER=Me@x.com\nBACKCOUNTRY_HOST=box.tail1234.ts.net\n")
    p = _paths_with_home(tmp_path, BACKCOUNTRY_BETA="1")
    assert p["beta"] is True and p["owner"] == "me@x.com" and p["host"] == "box.tail1234.ts.net"


# --- Task 2: the edge -----------------------------------------------------------------------------------------


def test_no_identity_is_401_even_from_loopback(beta):
    r = beta.get("/api/regions")
    assert r.status_code == 401 and r.json()["error"] == "Open this app through Tailscale."
    local = beta.get("http://127.0.0.1:8000/api/regions")
    assert local.status_code == 401


def test_unknown_login_is_403_and_never_names_the_owner(beta):
    r = beta.get("/api/regions", as_="stranger@x.com")
    assert r.status_code == 403
    assert r.json()["error"] == ("You're signed in to Tailscale as stranger@x.com, but this app hasn't been shared with "
                                 "that account. Ask the person who runs it to add you.")
    assert "me@x.com" not in r.text


def test_html_pages_for_non_api_paths(beta):
    r = beta.get("/")
    assert r.status_code == 401 and r.headers["content-type"].startswith("text/html")
    assert "Open this app through Tailscale." in r.text
    r = beta.get("/", as_="<script>@x.com")
    assert r.status_code == 403 and "<script>" not in r.text and "&lt;script&gt;" in r.text


def test_allowed_login_case_insensitive_and_me(beta):
    r = beta.get("/api/me", as_=" A@X.com", headers={"Tailscale-User-Name": "=?utf-8?q?Ann_M=C3=BCller?="})
    assert r.status_code == 200 and r.json() == {"beta": True, "login": "a@x.com", "name": "Ann Müller"}


def test_wrong_host_is_400(beta):
    assert beta.get("/api/me", as_="a@x.com", headers={"host": "evil.example"}).status_code == 400
    assert beta.get("http://127.0.0.1:8000/api/me", as_="a@x.com").status_code == 200
    assert beta.get("http://localhost:8000/api/me", as_="a@x.com").status_code == 200


def test_cross_site_posts_refused_same_origin_allowed(beta):
    plain = beta.call("post", "/api/difficulty", "a@x.com", content="{}", headers={"content-type": "text/plain"})
    assert plain.status_code == 403 and plain.json()["error"] == "That request didn't come from this app."
    foreign = beta.post("/api/difficulty", {}, as_="a@x.com", headers={"origin": "https://evil.example"})
    assert foreign.status_code == 403
    same = beta.post("/api/difficulty", {}, as_="a@x.com", headers={"origin": "https://box.ts.net"})
    assert same.status_code not in (401, 403)  # reached the route (which then wants a real body)
    assert beta.post("/api/difficulty", {}, as_="a@x.com").status_code not in (401, 403)  # no Origin header
    assert beta.call("delete", "/api/plans/0123456789abcdef", "a@x.com",
                     headers={"origin": "https://evil.example"}).status_code == 403


def test_security_headers_and_no_docs(beta):
    r = beta.get("/api/me", as_="a@x.com")
    assert r.headers["content-security-policy"] == beta_mod().CSP
    assert r.headers["x-content-type-options"] == "nosniff" and r.headers["referrer-policy"] == "no-referrer"
    assert r.headers["x-frame-options"] == "DENY"
    assert beta.get("/docs", as_="a@x.com").status_code == 404
    assert beta.get("/openapi.json", as_="a@x.com").status_code == 404
    assert beta.get("/api/me").headers["x-content-type-options"] == "nosniff"  # refusals too


def beta_mod():
    return beta


def test_beta_off_unchanged(tmp_path):
    from fastapi.testclient import TestClient

    from backcountry.api.app import create_app

    c = TestClient(create_app(Settings(runs_dir=tmp_path / "runs"), web_dist=tmp_path / "no-web"))
    assert c.get("/api/me").json() == {"beta": False, "login": None, "name": None}
    assert c.get("/api/me", headers={"Tailscale-User-Login": "a@x.com"}).json()["login"] is None  # ignored when off
    assert c.get("/openapi.json").status_code == 200


def test_serve_beta_refuses_other_hosts():
    from typer.testing import CliRunner

    from backcountry import cli

    r = CliRunner().invoke(cli.app, ["serve", "--beta", "--host", "0.0.0.0"])
    assert r.exit_code != 0 and "127.0.0.1" in r.output


# --- Task 6: the access log ---------------------------------------------------------------------------------------


def test_access_log_has_who_what_status_and_nothing_else(beta, grid):
    rid = beta.plan("a@x.com", grid)["run_id"]
    beta.get(f"/api/runs/{rid}/candidates/1.gpx?day=1", as_="a@x.com")
    beta.post("/api/chat", {"run_id": rid, "candidate": 1, "message": "secret words"}, as_="a@x.com")
    beta.get("/api/regions", as_="stranger@x.com")
    beta.get("/api/regions")
    beta.get("/nope", as_="a@x.com")
    text = (beta.settings.logs_dir / "access.log").read_text()
    assert " a@x.com POST /api/regions/{region_id}/generate 200 " in text
    assert " a@x.com GET /api/runs/{run_id}/candidates/{n}.gpx " in text
    assert rid not in text and "day=1" not in text and "secret words" not in text
    assert " stranger@x.com GET /api/regions 403 " in text and "refused=not-allowed" in text
    assert " - GET /api/regions 401 " in text and "refused=no-identity" in text
    assert " a@x.com GET (none) 404 " in text
    assert all(len(line.split()) >= 6 for line in text.splitlines())


def test_no_access_log_when_beta_is_off(tmp_path):
    from fastapi.testclient import TestClient

    from backcountry.api.app import create_app

    c = TestClient(create_app(Settings(runs_dir=tmp_path / "runs", logs_dir=tmp_path / "logs"), web_dist=tmp_path / "no"))
    c.get("/api/me")
    assert not (tmp_path / "logs" / "access.log").exists()


def test_same_origin_post_on_loopback_is_allowed(beta):
    r = beta.call("post", "http://127.0.0.1:8765/api/difficulty", "a@x.com", json={},
                  headers={"origin": "http://127.0.0.1:8765"})
    assert r.status_code not in (401, 403)
    r = beta.call("post", "http://127.0.0.1:8765/api/difficulty", "a@x.com", json={},
                  headers={"origin": "http://127.0.0.1:9999"})
    assert r.status_code == 403


# --- final review fixes ---------------------------------------------------------------------------------------


def test_made_up_regions_are_not_recorded(beta):
    for path in ("/api/regions/" + "x" * 2000 + "/plans", "/api/regions/nope/generate", "/api/regions/nope/plans"):
        r = beta.post(path, {"trailhead": "1", "total": "2-3"}, as_="a@x.com")
        assert r.status_code == 404, (path, r.status_code)
    assert not (beta.settings.beta_dir / "recent.json").exists()


def test_cross_site_gets_are_refused_but_links_into_the_app_open(beta):
    r = beta.get("/api/regions/dolly_sods/trails", as_="a@x.com", headers={"sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors"})
    assert r.status_code == 403 and r.json()["error"] == "That request didn't come from this app."
    assert beta.get("/api/me", as_="a@x.com", headers={"sec-fetch-site": "same-site"}).status_code == 403
    assert beta.get("/api/me", as_="a@x.com", headers={"sec-fetch-site": "same-origin"}).status_code == 200
    assert beta.get("/api/me", as_="a@x.com", headers={"sec-fetch-site": "none"}).status_code == 200  # typed address
    nav = beta.get("/", as_="a@x.com", headers={"sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate"})
    assert nav.status_code != 403  # a link from a chat app opens the app
    api_nav = beta.get("/api/me", as_="a@x.com", headers={"sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate"})
    assert api_nav.status_code == 403


def test_removed_during_an_inline_plan_gets_nothing(beta_settings, grid, tmp_path, monkeypatch):
    import dataclasses

    from backcountry.api import endpoints
    from conftest import BetaClient

    env = tmp_path / ".env"
    env.write_text("BACKCOUNTRY_USERS=a@x.com\n")
    client = BetaClient(dataclasses.replace(beta_settings, users_file=env))
    real = endpoints.plan_trip

    def plan_then_remove(*a, **kw):
        out = real(*a, **kw)
        env.write_text("BACKCOUNTRY_USERS=\n")
        later = time.time() + 5
        os.utime(env, (later, later))
        client.app.state.allowlist._checked = None
        return out

    monkeypatch.setattr(endpoints, "plan_trip", plan_then_remove)
    r = client.post("/api/regions/dolly_sods/generate", {"trailhead": str(grid.ids["g00"]), "total": "2.4-5.1"}, as_="a@x.com")
    assert r.status_code == 403
    assert not list((beta_settings.runs_dir).glob("2*.json"))  # nothing saved for them


def test_beta_off_sends_no_csp_so_the_api_docs_work(tmp_path):
    from fastapi.testclient import TestClient

    from backcountry.api.app import create_app

    c = TestClient(create_app(Settings(runs_dir=tmp_path / "runs"), web_dist=tmp_path / "no-web"))
    r = c.get("/docs")
    assert r.status_code == 200 and "content-security-policy" not in r.headers
