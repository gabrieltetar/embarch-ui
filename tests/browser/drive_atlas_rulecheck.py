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

        rq("POST", b + "/url", {"url": UI + "/#atlas?view=map"})
        wait("return window.__atlas && window.__atlas.map() ? window.__atlas.map() : null")
        time.sleep(0.75)
        js("window.__writes = []; var f = window.fetch; window.fetch = function (u, o) { if (o && o.method && o.method !== 'GET') window.__writes.push(o.method + ' ' + u); return f.apply(window, arguments); };"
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
        js("document.querySelector('#atlas-inspector [data-vclose]').click()")
        hwg = g["hardware"]
        hw = js("return window.__atlas.hardware()")
        chips = js("return [...document.querySelectorAll('#atlas-config .at-cfg-rw')].map(b => [b.getAttribute('data-rw'), b.getAttribute('aria-pressed'), b.classList.contains('draft')])")
        check("the bar names the primary and shows each rework of the revision as a switch, a draft tagged",
              hw and hw["primary"] and hw["expr"] == hwg["current"]["expr"] and
              sorted(chips) == sorted([[r["id"], "true" if r["on"] else "false", r["status"] == "proposed"] for r in hwg["reworks"]]), chips)

        def boxes():
            return js("var o = {}; document.querySelectorAll('#atlas-map .mp-f[data-id] > rect.mp-f-rect, #atlas-map .mp-g[data-id] > rect').forEach(function (r) {"
                      " o[r.parentNode.getAttribute('data-id')] = [r.getAttribute('x'), r.getAttribute('y'), r.getAttribute('width'), r.getAttribute('height')]; }); return o;")
        before, view = boxes(), state()["view"]
        js("document.querySelector('#atlas-config .at-cfg-rw[data-slug=\"pads\"]').click()")
        wait("var h = window.__atlas.hardware(); return h && h.expr === 'main@A+chg-100ma+led-dim'")
        time.sleep(0.6)
        after = boxes()
        same = all(after.get(k) == v for k, v in before.items() if k in after)
        check("switching a rework off loads its configuration and nothing moves",
              js("return window.__atlas.hardware().expr") == "main@A+chg-100ma+led-dim" and same and len(set(before) & set(after)) > 10
              and state()["view"] == view, (len(before), len(after)))
        js("document.getElementById('atlas-viol').click()")
        time.sleep(0.3)
        txt = js("return document.getElementById('atlas-inspector').textContent")
        check("the finding it fixed is open again, and says the rework fixes it", "rework rw:main:pads fixes this" in txt and
              js("return document.getElementById('atlas-viol').textContent").find("fixed") < 0, txt[:120])
        js("document.querySelector('#atlas-inspector [data-vclose]').click()")
        js("document.querySelector('#atlas-config .at-cfg-rw[data-slug=\"temp-adc\"]').click()")
        time.sleep(0.4)
        note = js("return window.__atlas.hardware().note")
        check("a combination nobody computed prints the command, and the map stays", "embarch-atlas config build" in note and
              js("return window.__atlas.hardware().expr") == "main@A+chg-100ma+led-dim", note)
        js("var s = document.querySelector('#atlas-config .at-cfg-rev'); s.value = 'B'; s.dispatchEvent(new Event('change', {bubbles: true}))")
        wait("var h = window.__atlas.hardware(); return h && h.expr === 'main@B'")
        time.sleep(0.5)
        struck = js("return [...document.querySelectorAll('#atlas-config .at-cfg-rw.absorbed')].map(b => b.getAttribute('data-slug'))")
        check("revision B shows the reworks it absorbed struck, and is not the firmware's configuration",
              js("return window.__atlas.hardware().expr") == "main@B" and "chg-100ma" in struck and "built for" in js("return document.querySelector('#atlas-config .at-cfg-state').textContent"), struck)
        js("var s = document.querySelector('#atlas-config .at-cfg-rev'); s.value = 'A'; s.dispatchEvent(new Event('change', {bubbles: true}))")
        wait("var h = window.__atlas.hardware(); return h && h.expr === 'main@A'")
        js("window.__atlas.go('hw:main:R8')")
        time.sleep(0.4)
        r8_bare = js("return document.getElementById('atlas-inspector').textContent")
        js("document.querySelector('#atlas-config .at-cfg-rw[data-slug=\"chg-100ma\"]').click()")
        wait("var h = window.__atlas.hardware(); return h && h.expr === 'main@A+chg-100ma'")
        js("window.__atlas.go('hw:main:R8')")
        time.sleep(0.4)
        r8_on = js("return document.getElementById('atlas-inspector').textContent")
        check("switching the rework on changes R8's value in the panel", "2k" in r8_bare and "10k" not in r8_bare and "10k" in r8_on,
              (r8_bare[:80], r8_on[:80]))
        link = js("return document.querySelector('#atlas-config .at-cfg-link').getAttribute('data-copy')")
        writes = js("return window.__writes")
        check("the network log holds only reads", writes == [], writes)
        target = next(c for c in hwg["configs"] if c["expr"] == "main@A+chg-100ma")
        check("a link carries the configuration's key, never the expression", link.endswith("cfg=" + target["key12"]) and "+" not in link.split("#", 1)[1], link)
        rq("POST", b + "/url", {"url": UI + "/#atlas?view=map"})
        wait("var h = window.__atlas && window.__atlas.hardware(); return h && h.primary")
        rq("POST", b + "/url", {"url": link})
        got = wait("var h = window.__atlas && window.__atlas.hardware(); return h && h.expr === 'main@A+chg-100ma' ? h.expr : null")
        check("the link opens the tab on that configuration", got == "main@A+chg-100ma", got)
        plus = next(c for c in hwg["configs"] if c["expr"] == "main@A+chg-100ma+led-dim")
        rq("POST", b + "/url", {"url": UI + "/#atlas?cfg=" + "main@A%2Bchg-100ma%2Bled-dim"})
        got = wait("var h = window.__atlas && window.__atlas.hardware(); return h && h.expr === 'main@A+chg-100ma+led-dim' ? h.expr : null")
        check("an expression holding + round-trips when the link encodes it", got == plus["expr"], got)

        rq("POST", b + "/url", {"url": UI + "/#atlas?view=map"})
        rq("POST", b + "/refresh", {})
        wait("var h = window.__atlas && window.__atlas.hardware(); return h && h.primary")
        time.sleep(0.6)
        marks = g["map"]["marks"]
        on = [m for m in marks if m["state"] == "on" and m["pts"]]
        vis = lambda sel: js("return [...document.querySelectorAll(arguments[0])].filter(e => getComputedStyle(e).display !== 'none').length", [sel])
        check("every operation of a rework that is on is drawn where it acts", vis("#atlas-map .mp-rw.st-on") == len(on), (vis("#atlas-map .mp-rw.st-on"), len(on)))
        draft = js("var e = document.querySelector('#atlas-map .mp-rw[data-rw=\"rw:main:temp-adc\"]'); return e ? [e.classList.contains('unc'), getComputedStyle(e).display, +getComputedStyle(e).opacity] : null")
        check("a proposed rework that is off is drawn dashed and ghosted under the reworks lens", draft and draft[0] and draft[1] != "none" and draft[2] < 1, draft)
        js("document.querySelector('#atlas-lens-chips [data-lens=\"reworks\"]').click()")
        time.sleep(0.2)
        check("turning the reworks lens off hides what is off and keeps what is on",
              vis("#atlas-map .mp-rw.st-off") == 0 and vis("#atlas-map .mp-rw.st-on") == len(on))
        js("document.querySelector('#atlas-map .mp-rw[data-rw=\"rw:main:chg-100ma\"] *').dispatchEvent(new MouseEvent('click', {bubbles: true}))")
        time.sleep(0.5)
        st = state()
        txt = js("return document.getElementById('atlas-inspector').textContent")
        check("a click on a rework's mark opens the rework: its operations, what it fixes", st["rework"] == "rw:main:chg-100ma" and
              "value R8 2k -> 10k" in txt and "Fixes" in txt, (st["rework"], txt[:120]))
        rq("POST", b + "/url", {"url": UI + "/#atlas?focus=rw:main:pads"})
        got = wait("var s = window.__atlas && window.__atlas.map(); return s && s.rework === 'rw:main:pads' ? s.rework : null")
        txt = js("return document.getElementById('atlas-inspector').textContent")
        check("a rework is an address a link can focus", got == "rw:main:pads" and "do not fit J9" in txt and "Fixes · 1" in txt, txt[:160])
        rq("POST", b + "/url", {"url": UI + "/#atlas?focus=hw:main:J9&panel=violations"})
        got = wait("var s = window.__atlas && window.__atlas.map(); return s && s.violations && s.sel === 'hw:main:J9' ? s.sel : null")
        check("a link opens the violations panel with its focus", got == "hw:main:J9", got)
        shot = os.environ.get("EMBARCH_SHOT_DIR")
        if shot:
            import base64
            Path(shot, "rulecheck-rework.png").write_bytes(base64.b64decode(rq("GET", b + "/screenshot")))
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
