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
PREVIEW = json.loads((REPO / "tests" / "fixtures" / "atlas" / "platform-preview.json").read_text())

rq = drive_atlas.rq
fails = []


def check(name, cond, extra=""):
    print(("PASS  " if cond else "FAIL  ") + name + (("  — " + str(extra)) if extra else ""))
    if not cond:
        fails.append(name)


def project(tmp: Path) -> tuple[Path, str, dict]:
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
    g["platform"], g["sw"] = PREVIEW["platform"], PREVIEW["sw"]
    (atl / "graph.json").write_text(json.dumps(g))
    ov = dict(PREVIEW["overlay"], atlas=aid)
    (atl / "platform" / PREVIEW["key12"]).mkdir(parents=True)
    (atl / "platform" / PREVIEW["key12"] / "overlay.json").write_text(json.dumps(ov))
    (atl / "atlas.json").write_text(json.dumps({"id": aid, "target": "pl1", "board": "pl1", "commit": head,
                                                "created": "2026-01-01T00:00:00Z", "build": {}}))
    return fw, aid, g


def main() -> int:
    tmp = Path(tempfile.mkdtemp(prefix="atlas-platform-preview-drive-"))
    fw, aid, g = project(tmp)
    cfg = tmp / "ui.toml"
    cfg.write_text('[core]\nbase_url = "http://127.0.0.1:1"\ntoken = "x"\n'
                   f'[study_designer]\nfirmware_repo_path = "{fw}"\n')
    ui = subprocess.Popen([BIN], env={**os.environ, "EMBARCH_UI_CONFIG": str(cfg), "EMBARCH_UI_PORT": PORT},
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    sid = None
    key, stale = PREVIEW["key12"], PREVIEW["stale"]
    P = g["platform"]
    built_head = P["headline"]
    cand_head = next(p for p in P["previews"] if p["key12"] == key)["headline"]
    try:
        for _ in range(40):
            try:
                urllib.request.urlopen(UI + "/api/atlas", timeout=2)
                break
            except OSError:
                time.sleep(0.25)
        r = urllib.request.urlopen(f"{UI}/api/atlas/{aid}/platform/{key}", timeout=5)
        check("the UI serves a preview's overlay.json", r.status == 200 and json.loads(r.read())["config"]["id"] == f"platform:{key}")
        for bad, code in ((f"/api/atlas/{aid}/platform/{stale}", 404), (f"/api/atlas/{aid}/platform/..%2F..%2Fx", 400)):
            try:
                urllib.request.urlopen(UI + bad, timeout=5)
                got = 200
            except urllib.error.HTTPError as e:
                got = e.code
            check(f"a preview with no overlay or a bad key is refused ({code})", got == code, got)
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

        def open_panel():
            js(f"window.__atlas.go('{g['map']['origin']['tile']}')")
            time.sleep(0.8)
            js("document.querySelector('#atlas-inspector .mp-platform-row').click()")
            time.sleep(0.6)

        rq("POST", b + "/url", {"url": UI + "/#atlas?view=map"})
        wait("return window.__atlas && window.__atlas.map() ? window.__atlas.map() : null")
        time.sleep(0.75)
        js("window.__writes = []; var f = window.fetch; window.fetch = function (u, o) { if (o && o.method && o.method !== 'GET') window.__writes.push(o.method + ' ' + u); return f.apply(window, arguments); };")
        open_panel()
        runs = js("return [...document.querySelectorAll('#atlas-inspector .mp-run')].map(e => [e.textContent, e.classList.contains('candidate'), getComputedStyle(e).borderTopStyle, e.getAttribute('data-preview')])")
        want = [[r["zephyr"], bool(r.get("candidate"))] for r in reversed(P["timeline"])]
        check("the timeline draws the runs oldest first and the candidate last", [x[:2] for x in runs or []] == want, runs)
        check("the candidate run is dashed and names its preview", runs and runs[-1][2] == "dashed" and runs[-1][3] == key
              and all(x[2] != "dashed" for x in runs[:-1]), runs)
        rows = js("return [...document.querySelectorAll('#atlas-inspector .mp-preview')].map(e => [e.getAttribute('data-key'), !!e.querySelector('.mp-preview-show'), !!e.querySelector('.mp-preview-stale')])")
        check("the previews list both, the stale cross build with no Show button", rows == [[key, True, False], [stale, False, True]], rows)
        opts = js("var s = document.querySelector('.at-cfg-platform'); return s ? [...s.options].map(o => o.value) : null")
        check("the configuration bar offers the atlas as built and the selectable preview only", opts == ["", key], opts)

        counter = lambda: js("return document.getElementById('atlas-viol').textContent")
        as_built = counter()
        js("document.querySelector('#atlas-inspector .mp-run.candidate').click()")
        wait(f"var p = window.__atlas.platform(); return p && p.preview && p.preview.key12 === '{key}'")
        p = js("return window.__atlas.platform()")
        check("clicking the dashed candidate shows the preview's graph", p and p["preview"] == {"key12": key, "label": "zephyr=v4.5.0"}
              and p["headline"] == cand_head, p)
        sel = js("var s = document.querySelector('.at-cfg-platform'); return s ? s.value : null")
        check("the configuration bar says which preview is shown", sel == key, sel)
        shown = counter()
        check("the violation counter shows the preview's findings", as_built.startswith("0 ▲") and shown.startswith("1 ▲"),
              (as_built, shown))
        open_panel()
        title = js("var t = document.querySelector('#atlas-inspector .at-title'); return t ? t.textContent : ''")
        on = js("var w = document.querySelector('#atlas-inspector .mp-preview-on'); return w ? w.textContent : null")
        check("the platform panel shows the candidate and says it is a preview", title == cand_head.replace("Platform: ", "")
              and on is not None and "zephyr=v4.5.0" in on, (title, on))
        snap = os.environ.get("EMBARCH_ATLAS_SNAPSHOTS")
        if snap:
            Path(snap).mkdir(parents=True, exist_ok=True)
            (Path(snap) / "platform-preview-shown.png").write_bytes(base64.b64decode(rq("GET", b + "/screenshot")))

        js("document.querySelector('#atlas-inspector .mp-preview-on [data-preview]').click()")
        wait("var p = window.__atlas.platform(); return p && !p.preview")
        p = js("return window.__atlas.platform()")
        check("As built goes back to the atlas as built", p and p["preview"] is None and p["headline"] == built_head, p)

        js(f"var s = document.querySelector('.at-cfg-platform'); s.value = '{key}'; s.dispatchEvent(new Event('change', {{bubbles: true}}))")
        wait(f"var p = window.__atlas.platform(); return p && p.preview && p.preview.key12 === '{key}'")
        p = js("return window.__atlas.platform()")
        check("the configuration bar selects the preview like a configuration", p and p["preview"] and p["preview"]["key12"] == key, p)
        js("var s = document.querySelector('.at-cfg-platform'); s.value = ''; s.dispatchEvent(new Event('change', {bubbles: true}))")
        wait("var p = window.__atlas.platform(); return p && !p.preview")
        check("and back", js("return window.__atlas.platform().preview") is None)
        check("the tab wrote nothing", js("return window.__writes") == [], js("return window.__writes"))
        check("the counter is the atlas's again", counter() == as_built, counter())
        if snap:
            open_panel()
            (Path(snap) / "platform-preview-panel.png").write_bytes(base64.b64decode(rq("GET", b + "/screenshot")))
    finally:
        if sid:
            try:
                rq("DELETE", BASE + "/session/" + sid)
            except Exception:
                pass
        ui.terminate()
        ui.wait(timeout=10)
        shutil.rmtree(tmp, ignore_errors=True)
    print(f"{len(fails)} failed" if fails else "all passed")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
