"""Exercise the installed native backend through the real OpenCode 2.6.0 API.

Run after npm run build: python tests/live-rune-host.py /path/to/opencode
All config, authentication, temporary files and test data are isolated.
"""
import base64
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

binary = Path(sys.argv[1]).resolve()
repo = Path(__file__).resolve().parent.parent
version = json.loads((repo / "package.json").read_text(encoding="utf-8"))["version"]
assert "2.6.0" in subprocess.check_output([str(binary), "--version"], text=True)
with tempfile.TemporaryDirectory(prefix="sanitize-live-host-") as scratch:
    base = Path(scratch)
    config = base / "config" / "opencode"
    backend = config / "plugins" / "opencode-temp-sanitize"
    (backend / "dist").mkdir(parents=True)
    shutil.copyfile(repo / "dist/native-server.mjs", backend / "dist/native-server.mjs")
    token, password = secrets.token_hex(32), secrets.token_hex(32)
    (backend / "package.json").write_text(json.dumps({
        "name": "@gfn-cis/opencode-temp-sanitize", "version": version,
        "private": True, "type": "module", "tempSanitizeInterface": "Rune",
        "main": "./dist/native-server.mjs",
        "exports": {".": "./dist/native-server.mjs", "./server": "./dist/native-server.mjs"},
    }), encoding="utf-8")
    (backend / "bridge-token.json").write_text(json.dumps({"token": token}), encoding="utf-8")
    for folder in ["home", "tmp", "data", "state", "cache", "project", "appdata", "localappdata"]:
        (base / folder).mkdir()
    env = {k: v for k, v in os.environ.items() if not k.startswith(("OPENCODE_", "OPENAI_", "ANTHROPIC_"))}
    env.update({
        "HOME": str(base / "home"), "USERPROFILE": str(base / "home"),
        "TMPDIR": str(base / "tmp"), "TMP": str(base / "tmp"), "TEMP": str(base / "tmp"),
        "XDG_CONFIG_HOME": str(base / "config"), "XDG_DATA_HOME": str(base / "data"),
        "XDG_STATE_HOME": str(base / "state"), "XDG_CACHE_HOME": str(base / "cache"),
        "APPDATA": str(base / "appdata"), "LOCALAPPDATA": str(base / "localappdata"),
        "OPENCODE_CONFIG_DIR": str(config), "OPENCODE_DISABLE_AUTOUPDATE": "1",
        "OPENCODE_PASSWORD": password, "OPENCODE_SERVER_PASSWORD": password,
    })
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    auth = "Basic " + base64.b64encode(("opencode:" + password).encode()).decode()
    log = base / "host.log"

    def request(route, data=None, located=True):
        if located:
            route += "?" + urllib.parse.urlencode({"location[directory]": str(config)})
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}{route}",
            data=None if data is None else json.dumps(data).encode(),
            headers={"Content-Type": "application/json", "Authorization": auth},
        )
        try:
            with urllib.request.urlopen(req, timeout=30) as res:
                return res.status, json.load(res)
        except urllib.error.HTTPError as err:
            return err.code, json.load(err)

    def raw(method, data=None, key=token):
        return request("/api/rpc/temp-sanitize-native/" + method, {"input": {"token": key, **(data or {})}})

    def rpc(method, data=None):
        status, body = raw(method, data)
        assert status == 200, (method, status, body.get("type"))
        return body["output"]

    with log.open("wb") as output:
        proc = subprocess.Popen(
            [str(binary), "serve", "--hostname", "127.0.0.1", "--port", str(port), "--print-logs"],
            env=env, cwd=base / "project", stdout=output, stderr=output,
        )
    try:
        # On 2.6.0, HTTP can be ready before the location-specific plugin is activated.
        deadline = time.monotonic() + 90
        observed = []
        while time.monotonic() < deadline:
            assert proc.poll() is None, "Host exited before bootstrap"
            try:
                status, body = raw("bootstrap")
            except (OSError, urllib.error.URLError):
                time.sleep(.25)
                continue
            if status == 200:
                break
            code = body.get("type") or body.get("code")
            assert code in ("rpc.unavailable", "service_starting"), (status, code)
            if code not in observed:
                observed.append(code)
            time.sleep(.25)
        else:
            raise AssertionError("Native RPC did not become ready")
        initial = json.loads(body["output"]["details"])
        assert body["output"]["status"] == "ok"
        assert initial["revision"] == 2
        assert initial["protocol"]["version"] == version
        tmp = Path(initial["protocol"]["root"]).resolve()
        assert tmp == (base / "tmp" / "opencode").resolve(), "Unexpected temp directory"
        policy = initial["settings"]
        assert not policy["enabled"]
        assert rpc("settings") == policy
        assert isinstance(rpc("history"), list)
        assert rpc("storageSummary")["id"] == ""
        assert isinstance(rpc("indicator")["visible"], bool)
        status, denied = raw("bootstrap", key="0" * 64)
        assert status != 200 and denied["type"] == "bridge_unauthorized"

        # Wait for the initial scan to finish; all fixture data stays below
        # the isolated temp root, never the user's real OpenCode data.
        deadline = time.monotonic() + 30
        while not rpc("candidates")["id"]:
            assert time.monotonic() < deadline, "Initial scan did not complete"
            time.sleep(.1)
        policy = {**policy, "retentionDays": 1}
        assert rpc("save", policy) == policy
        target = tmp / "inactive-1234abcd" / "candidate.bin"
        target.parent.mkdir()
        target.write_bytes(b"fixture")
        old = time.time() - 3 * 86400
        os.utime(target, (old, old))
        assert rpc("preview", policy)["candidates"] == 1
        candidates = rpc("candidates")
        row = rpc("candidatePage", {"snapshotId": candidates["id"], "offset": 0})["items"][0]
        assert row["canExtend"]
        assert rpc("extendSelected", {"snapshotId": candidates["id"], "ids": [row["id"]]}) == {"extended": 1, "errors": 0}
        assert target.read_bytes() == b"fixture"
        assert rpc("candidates")["count"] == 0
        assert rpc("analyze")["files"] == 1
        print("OpenCode 2.6.0 native HTTP smoke passed; startup states:", observed)
    except BaseException:
        print(log.read_text(encoding="utf-8", errors="replace")[-6000:].replace(token, "[redacted]").replace(password, "[redacted]"))
        raise
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
