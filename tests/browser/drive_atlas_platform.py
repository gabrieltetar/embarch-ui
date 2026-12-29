import base64, json, os, shutil, subprocess, sys, tempfile, time, urllib.request
import addr
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import drive_atlas

REPO = Path(__file__).resolve().parents[2]
BIN = os.environ.get("EMBARCH_UI_BIN", str(REPO / "target" / "release" / "embarch-ui"))
PORT = addr.ui_port(4896)
UI = "http://127.0.0.1:" + PORT
BASE = addr.gecko_url()
FIXTURE = REPO / "tests" / "fixtures" / "atlas" / "pl1-v4"
STATES = json.loads((REPO / "tests" / "fixtures" / "atlas" / "platform-states.json").read_text())
BASE_ATLAS = "pl1@000000000000"

rq = drive_atlas.rq
fails = []


def check(name, cond, extra=""):
    print(("PASS  " if cond else "FAIL  ") + name + (("  — " + str(extra)) if extra else ""))
    if not cond:
        fails.append(name)


def project(tmp: Path, state: str) -> tuple[Path, str, dict]:
    fw = tmp / "pl1-fw"
    fw.mkdir(parents=True)
    (fw / "README").write_text("pl1\n")
    git = lambda *a: subprocess.run(["git", "-C", str(fw), *a], check=True, capture_output=True, text=True).stdout.strip()
    git("init", "-q")
    git("add", "-A")
    git("-c", "user.name=t", "-c", "user.email=tetar.gabriel@gmail.com", "commit", "-q", "-m", "pl1")
    head = git("rev-parse", "HEAD")
    aid = "pl1@" + head[:12]
    atl = fw / "embarch" / "atlas" / "atlases" / aid
    shutil.copytree(FIXTURE, atl)
    g = json.loads((atl / "graph.json").read_text())
    st = STATES[state]
    g["platform"], g["sw"] = st["platform"], st["sw"]
    if st.get("changes"):
        g["changes"] = {"schema": 1, "atlas": aid, "base": BASE_ATLAS, "tools": {"atlas": None, "base": None}, "warnings": [],
                        "entities": {}, "platform": st["changes"]}
    (atl / "graph.json").write_text(json.dumps(g))
    (atl / "atlas.json").write_text(json.dumps({"id": aid, "target": "pl1", "board": "pl1", "commit": head,
                                                "created": "2026-01-01T00:00:00Z", "build": {}}))
    return fw, aid, g


def drive(state: str) -> None:
    tmp = Path(tempfile.mkdtemp(prefix="atlas-platform-drive-"))
    fw, aid, g = project(tmp, state)
    cfg = tmp / "ui.toml"
    cfg.write_text('[core]\nbase_url = "http://127.0.0.1:1"\ntoken = "x"\n'
                   f'[study_designer]\nfirmware_repo_path = "{fw}"\n')
    ui = subprocess.Popen([BIN], env={**os.environ, "EMBARCH_UI_CONFIG": str(cfg), "EMBARCH_UI_PORT": PORT},
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    sid = None
    try:
        for _ in range(40):
            try:
                urllib.request.urlopen(UI + "/api/atlas", timeout=2)
                break
            except OSError:
                time.sleep(0.25)
        sid = rq("POST", BASE + "/session", {"capabilities": {"alwaysMatch": {
            "moz:firefoxOptions": {"args": ["-headless", "--width=1600", "--height=1000"]}}}})["sessionId"]
        b = BASE + "/session/" + sid
        rq("POST", b + "/window/rect", {"width": 1600, "height": 1000})

        def js(src, args=None):
            return rq("POST", b + "/execute/sync", {"script": src, "args": args or []})

        def wait(src, timeout=15):
            t0 = time.time()
            while time.time() - t0 < timeout:
                v = js(src)
                if v:
                    return v
                time.sleep(0.2)
            return None

        rq("POST", b + "/url", {"url": UI + "/#atlas?view=map"})
        wait("return window.__atlas && window.__atlas.map() ? window.__atlas.map() : null")
        time.sleep(0.75)
        js("window.__writes = []; var f = window.fetch; window.fetch = function (u, o) { if (o && o.method && o.method !== 'GET') window.__writes.push(o.method + ' ' + u); return f.apply(window, arguments); };")
        P = g["platform"]
        js(f"window.__atlas.go('{g['map']['origin']['tile']}')")
        time.sleep(0.8)
        row = js("var r = document.querySelector('#atlas-inspector .mp-platform-row'); return r ? [r.textContent, r.className, r.getAttribute('data-go')] : null")
        check(f"{state}: the MCU tile's panel has the platform row the backend wrote",
              row is not None and row[0] == P["row"]["tone"] + P["row"]["text"] and f"tone-{state}" in row[1]
              and row[2] == P["row"]["target"], row)
        js("document.querySelector('#atlas-inspector .mp-platform-row').click()")
        time.sleep(0.6)
        kicker = js("var k = document.querySelector('#atlas-inspector .at-kicker'); return k ? k.textContent : ''")
        title = js("var t = document.querySelector('#atlas-inspector .at-title'); return t ? t.textContent : ''")
        check(f"{state}: the row opens the platform panel on the backend's headline", kicker == "Platform"
              and title == P["headline"].replace("Platform: ", ""), (kicker, title))
        warn = js("var w = document.querySelector('#atlas-inspector .mp-platform-warn'); return w ? w.textContent : null")
        check(f"{state}: the warning line shows exactly when the build is not exact", (warn is None) == (P["warning"] is None), warn)
        rows = js("return [...document.querySelectorAll('#atlas-inspector .mp-sw-row')].map(e => e.getAttribute('data-sw'))")
        check(f"{state}: one row per west project", sorted(set(rows)) == sorted(s["id"] for s in g["sw"]), rows)
        runs = js("return [...document.querySelectorAll('#atlas-inspector .mp-run')].map(e => [e.textContent, e.classList.contains('current')])")
        want = [[r["zephyr"], r["current"]] for r in reversed(P.get("timeline") or [])]
        check(f"{state}: the timeline strip draws the runs oldest first, the atlas's own marked", runs == want, runs)
        patches = js("return [...document.querySelectorAll('#atlas-inspector .mp-patch .mono')].map(e => e.textContent)")
        check(f"{state}: the patch list is the backend's", patches == [p["path"] for s in g["sw"] for p in s["patches"]], patches)
        if g.get("changes"):
            js(f"var s = document.querySelector('.mp-changed-pick'); s.value = '{BASE_ATLAS}'; s.dispatchEvent(new Event('change', {{bubbles: true}}))")
            time.sleep(0.6)
            banner = js("var e = document.querySelector('.mp-platform-moved'); return e ? e.textContent : null")
            check(f"{state}: the Changed since view opens with the platform-moved banner",
                  banner is not None and banner.startswith("Platform moved since " + BASE_ATLAS) and "zephyr v4.3.0 → v4.4.2" in banner, banner)
        else:
            check(f"{state}: no platform-moved banner without a moved platform", not js("return !!document.querySelector('.mp-platform-moved')"))
        check(f"{state}: the tab wrote nothing", js("return window.__writes") == [], js("return window.__writes"))
        snap = os.environ.get("EMBARCH_ATLAS_SNAPSHOTS")
        if snap:
            png = rq("GET", b + "/screenshot")
            Path(snap).mkdir(parents=True, exist_ok=True)
            (Path(snap) / f"platform-{state}.png").write_bytes(base64.b64decode(png))
    finally:
        if sid:
            try:
                rq("DELETE", BASE + "/session/" + sid)
            except Exception:
                pass
        ui.terminate()
        ui.wait(timeout=10)
        shutil.rmtree(tmp, ignore_errors=True)


def main() -> int:
    for state in ("exact", "mixed", "unverified"):
        drive(state)
    print(f"{len(fails)} failed" if fails else "all passed")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
