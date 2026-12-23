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
