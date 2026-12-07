"""The Atlas tab's rule check and hardware configurations on the invented PL-1 (schema 4): the violations panel, the
configuration bar and the rework marks. Read-only: the tab writes nothing."""
import json, os, shutil, subprocess, sys, tempfile, time, urllib.request
import addr
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import drive_atlas

REPO = Path(__file__).resolve().parents[2]
BIN = os.environ.get("EMBARCH_UI_BIN", str(REPO / "target" / "release" / "embarch-ui"))
PORT = addr.ui_port(4897)
UI = "http://127.0.0.1:" + PORT
BASE = addr.gecko_url()
FIXTURE = REPO / "tests" / "fixtures" / "atlas" / "pl1-v4"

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
    (atl / "atlas.json").write_text(json.dumps({"id": aid, "target": "pl1", "board": "pl1", "commit": head,
                                                "created": "2026-01-01T00:00:00Z", "build": {}}))
    return fw, aid, g


def main() -> int:
    tmp = Path(tempfile.mkdtemp(prefix="atlas-rulecheck-drive-"))
    fw, aid, g = project(tmp)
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

        def state():
            return js("return window.__atlas.map()")

        rq("POST", b + "/url", {"url": UI + "/#atlas"})
        wait("return window.__atlas && window.__atlas.map() ? window.__atlas.map() : null")
        time.sleep(0.75)
        js("window.__writes = []; var f = window.fetch; window.fetch = function (u, o) { if (o && o.method && o.method !== 'GET') window.__writes.push(o.method + ' ' + u); return f.apply(this, arguments); };"
           "var x = XMLHttpRequest.prototype.open; XMLHttpRequest.prototype.open = function (m, u) { if (m !== 'GET') window.__writes.push(m + ' ' + u); return x.apply(this, arguments); };")
        c = g["violations"]["counts"]
        chip = js("return document.getElementById('atlas-viol').textContent")
        check("schema 4 opens as the map and the counts chip equals the file", state() and state()["schema"] == 4 and
              chip.startswith(f"{c['error']} ▲ {c['warning']} ● {c['info']} ○") and f"{c['fixed']} fixed" in chip, chip)
        js("document.getElementById('atlas-viol').click()")
        time.sleep(0.4)
        text = js("return document.getElementById('atlas-inspector').textContent")
        check("the panel opens with the file's counts", state()["violations"] and
              f"{c['error']} errors · {c['warning']} warnings · {c['info']} info · {c['fixed']} fixed by rework" in text, text[:200])
        folds = g["violations"]["folds"]
        n_fixed = js("return document.querySelectorAll('#atlas-inspector .mp-vfold.fold-fixed .mp-vrow').length")
        check("the fixed fold lists every fixed finding, struck, with its rework", n_fixed == len(folds["fixed"]) and
              "fixed by rw:main:pads" in js("return document.querySelector('#atlas-inspector .mp-vfold.fold-fixed').textContent"), n_fixed)
        shown = [gr for gr in g["violations"]["groups"] if gr["cls"] != "map"]
        n_rows = js("return document.querySelectorAll('#atlas-inspector .mp-vsev .mp-vrow').length")
        n_coll = js("return document.querySelectorAll('#atlas-inspector .mp-vcollapsed').length")
        want_rows = sum(gr["n"] for gr in shown if not gr["collapsed"])
        check("the live rows are grouped by severity then rule, the map class off, past ten collapsed to one line",
              n_rows == want_rows and n_coll == sum(1 for gr in shown if gr["collapsed"]), (n_rows, want_rows, n_coll))
        unm = js("return document.querySelectorAll('#atlas-inspector .mp-vrule .vunm').length")
        check("an unmeasured rule says so", unm == sum(1 for gr in shown if gr["measured"] == "unmeasured"), unm)
        first = js("var b = document.querySelector('#atlas-inspector .mp-vsev [data-vgo]'); return b ? b.getAttribute('data-vgo') : null")
        js("document.querySelector('#atlas-inspector .mp-vsev [data-vgo]').click()")
        time.sleep(0.5)
        st = state()
        check("a click on a row focuses its entity on the map and the panel stays", first and st["sel"] == first and st["violations"], (first, st["sel"]))
        js("document.querySelector('#atlas-inspector [data-vcls=\"map\"]').click()")
        time.sleep(0.3)
        n_map = js("return document.querySelectorAll('#atlas-inspector .mp-vsev .mp-vrow').length")
        check("the map class can be turned on", n_map >= n_rows, (n_map, n_rows))
        badges = js("return document.querySelectorAll('.mp-fl .mp-chip.viol, .mp-fl .mp-chip.viol-fixed').length")
        check("a tile carries its violations and fixed findings as a badge",
              badges >= 1 and badges <= sum(1 for f in g["map"]["footprints"] if f.get("viol")), badges)
        check("the network log holds only reads", js("return window.__writes.length") == 0, js("return window.__writes"))
    finally:
        if sid:
            try:
                rq("DELETE", BASE + "/session/" + sid)
            except Exception:
                pass
        ui.terminate()
        ui.wait(timeout=10)
        shutil.rmtree(tmp, ignore_errors=True)
    print(("FAILED: " + ", ".join(fails)) if fails else "ALL PASS")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
