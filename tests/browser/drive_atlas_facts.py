"""The Atlas tab's lookups, Findings and Waiting (embarch-atlas's UI_design.md §4 to §6), in a real browser.

Brings its own project (atlas_facts_project.py: invented facts and PDFs, a worktree at a commit no store is of, an open
draft, a disputed pad, a lapsed waiver) and its own embarch-ui, whose `embarch-atlas` is the checkout named below. Checks
that what the page shows is what the reply says, in its order; that a stale row, a stopped path, "in part", "not covered"
and a miss read as such; the source pane; links of the chat; the keyboard; that text stays text; that nothing is written.

    cargo build --release
    geckodriver --port 4444 &
    EMBARCH_ATLAS_REPO=<embarch-atlas 1.0> EMBARCH_ATLAS_PYTHON=<its .venv/bin/python> python3 tests/browser/drive_atlas_facts.py

SHOTS=<folder> keeps a screenshot of each view, dark and light.
"""
import base64
import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request
from pathlib import Path

import addr

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
BIN = os.environ.get("EMBARCH_UI_BIN", str(REPO / "target" / "release" / "embarch-ui"))
ATLAS = Path(os.environ.get("EMBARCH_ATLAS_REPO", REPO.parent / "embarch-atlas"))
PYTHON = os.environ.get("EMBARCH_ATLAS_PYTHON", str(ATLAS / ".venv" / "bin" / "python"))
SHOTS = os.environ.get("SHOTS")
PORT = addr.ui_port(4894)
UI = "http://127.0.0.1:" + PORT
BASE = addr.gecko_url()
KEYS = {"Enter": "\ue007", "Escape": "\ue00c", "Down": "\ue015", "Tab": "\ue004"}
fails = []


def rq(method, url, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=90) as r:
        return json.loads(r.read().decode())["value"]


def check(name, cond, extra=""):
    print(("PASS  " if cond else "FAIL  ") + name + ("" if cond or extra == "" else "  — " + str(extra)[:900]))
    if not cond:
        fails.append(name)


def snapshot(folder):
    """Every path with its size and time, but for git's index: the page's shell asks git for a status on every tab, which may refresh it."""
    index = (Path(folder, ".git"), Path(folder, ".git", "index"))
    return sorted((str(p), p.lstat().st_size, p.lstat().st_mtime_ns) for p in Path(folder).rglob("*") if p not in index)


def start(tmp):
    env = {**os.environ, "PYTHONPATH": f"{ATLAS}/src:{ATLAS}/tests", "PYTHONDONTWRITEBYTECODE": "1"}
    (tmp / "p").mkdir()
    made = subprocess.run([PYTHON, str(HERE / "atlas_facts_project.py"), str(tmp / "p")], env=env, capture_output=True, text=True)
    if made.returncode:
        raise SystemExit("the made-up project: " + made.stderr[-2000:])
    made = json.loads(made.stdout.splitlines()[-1])
    (tmp / "bin").mkdir()
    shim = tmp / "bin" / "embarch-atlas"
    shim.write_text(f'#!/bin/sh\nPYTHONDONTWRITEBYTECODE=1 PYTHONPATH="{ATLAS}/src" exec "{PYTHON}" -m embarch_atlas.cli "$@"\n')
    shim.chmod(0o755)
    (tmp / "ui.toml").write_text('[core]\nbase_url = "http://127.0.0.1:1"\ntoken = "x"\nperson_token = "x"\n'
                                 f'[study_designer]\nfirmware_repo_path = "{made["fw"]}"\n')
    home = tmp / "home"
    home.mkdir()
    env = {**os.environ, "PATH": f'{tmp / "bin"}:{os.environ["PATH"]}', "HOME": str(home), "XDG_CONFIG_HOME": str(home / "c"),
           "XDG_STATE_HOME": str(home / "s"), "XDG_DATA_HOME": str(home / "d"), "EMBARCH_UI_CONFIG": str(tmp / "ui.toml"),
           "EMBARCH_UI_HOST": "127.0.0.1", "EMBARCH_UI_PORT": PORT, "EMBARCH_UI_STATE": str(tmp / "recent.json"),
           "EMBARCH_DESK_PORT": str(int(PORT) + 3), "EMBARCH_DESK_CONFIG_DIR": str(home / "desk")}
    ui = subprocess.Popen([BIN], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(80):
        try:
            urllib.request.urlopen(UI + "/api/atlas/trees", timeout=2)
            return made, ui
        except OSError:
            if ui.poll() is not None:
                raise SystemExit("embarch-ui ended as it started")
            time.sleep(0.25)
    raise SystemExit("embarch-ui did not start")


class Page:
    def __init__(self):
        self.sid = rq("POST", BASE + "/session", {"capabilities": {"alwaysMatch": {
            "moz:firefoxOptions": {"args": ["-headless", "--width=1600", "--height=1000"]}}}})["sessionId"]
        self.b = BASE + "/session/" + self.sid
        self.size(1600, 1000)

    def size(self, w, h):
        rq("POST", self.b + "/window/rect", {"width": w, "height": h})

    def js(self, src, *args):
        return rq("POST", self.b + "/execute/sync", {"script": src, "args": list(args)})

    def wait(self, src, *args, timeout=20):
        until = time.time() + timeout
        while time.time() < until:
            v = self.js(src, *args)
            if v:
                return v
            time.sleep(0.1)
        return None

    def ready(self):
        time.sleep(0.05)
        ok = self.wait("return window.atlasFacts && atlasFacts.state().view && !atlasFacts.state().busy")
        time.sleep(0.05)
        return ok

    def load(self, hash_="#atlas"):
        rq("POST", self.b + "/url", {"url": f"{UI}/?n={time.time_ns()}{hash_}"})
        return self.ready()

    def link(self, **params):
        """A link followed in the page already open, as the chat opens one."""
        self.js("location.hash = arguments[0]", "#atlas?" + urllib.parse.urlencode(params, quote_via=urllib.parse.quote))
        return self.ready()

    def click(self, css):
        self.js("document.querySelector(arguments[0]).click()", css)
        return self.ready()

    def keys(self, *keys):
        acts = [{"type": t, "value": KEYS.get(k, k)} for k in keys for t in ("keyDown", "keyUp")]
        rq("POST", self.b + "/actions", {"actions": [{"type": "key", "id": "k", "actions": acts}]})

    def text(self, css="#af-page"):
        return self.js("var e=document.querySelector(arguments[0]); return e ? e.innerText : null", css)

    def rows(self, css="#af-page .af-row"):
        return self.js("""return [...document.querySelectorAll(arguments[0])].map(e => ({a: e.dataset.row, value: e.querySelector('.af-value').textContent,
            cites: [...e.querySelectorAll('.af-cite')].map(c => c.textContent), prov: e.querySelector('.af-prov').textContent,
            mark: e.querySelector('.af-mark').textContent}))""", css)

    def shot(self, name):
        if not SHOTS:
            return
        for theme in ("dark", "light"):
            self.js("document.documentElement.setAttribute('data-theme', arguments[0])", theme)
            time.sleep(0.25)
            Path(SHOTS, f"{name}-{theme}.png").write_bytes(base64.b64decode(rq("GET", self.b + "/screenshot")))
        self.js("document.documentElement.removeAttribute('data-theme')")


def ask(tool, args, tree):
    return rq_plain("/api/atlas/ask", {"tool": tool, "args": args, "tree": tree})


def rq_plain(path, body=None):
    req = urllib.request.Request(UI + path, data=json.dumps(body).encode() if body is not None else None, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read())


PROV = {"proposed": "draft"}


def expected(r):
    mark = lambda x: "stale: " + ", ".join(x["files"]) if x["mark"] == "stale" else "not compared" if x["mark"] == "unknown" else x["mark"]
    return [{"a": x["a"], "value": x["value"], "cites": [c["text"] for c in x["cites"]], "prov": PROV.get(x["prov"], x["prov"]) or x["status"] or "no provenance",
             "mark": mark(x)} for x in r["rows"] if "a" in x]


def lookups(p, fw):
    """The page against the reply, for a question of every lookup."""
    for tool, args in [("about", {"thing": "U4"}), ("about", {"thing": "U4", "via": "power"}), ("net", {"net": "LAMP_EN"}), ("net", {"net": "LAMP_EN", "offset": 12}),
                       ("net", {"net": "REED_LV"}), ("net", {"net": "RUNG_OE"}), ("fw", {"name": "/leds/lamp_en"}), ("code", {"symbol": "beacon_start", "image": "img:app"}),
                       ("code", {"symbol": "k_msleep"}), ("search", {"text": "lamp"}), ("about", {"thing": "QQ_NO_SUCH"})]:
        r, name = ask(tool, args, fw), f"{tool} {args}"
        p.link(ask=tool, **args, tree=fw, state=(r["foot"] or {"state": {"id": ""}})["state"]["id"])
        check(f"{name}: rows as the reply has them", p.rows() == expected(r), (p.rows()[:2], expected(r)[:2]))
        drawn = p.js("return [...document.querySelectorAll('#af-page .af-walk')].map(w => [w.dataset.walk, [...w.querySelectorAll('.af-claims li')].map(l => l.textContent)])")
        want = [[w["name"], [] if "groups" in w else [f"{s} {x} {o}" for s, x, o in w["edges"]]] for told in (False, True) for w in r["walks"]
                if ("groups" in w) == told and (w["edges"] or w["fail"] or "groups" in w)]
        check(f"{name}: walks as the reply has them", drawn == want, (drawn, want))
        paths = p.js("return [...document.querySelectorAll('#af-page .af-walk')].map(w => w.querySelectorAll('.af-edge').length)")
        check(f"{name}: one line drawn for each edge", paths == [len(x) for _, x in want], paths)
        end = p.js("var e=document.querySelector('#af-page [data-end]'); return e ? e.dataset.end : 'answered'")
        check(f"{name}: it ends '{r['end']['state']}'", end == r["end"]["state"] and (r["end"]["state"] == "answered" or r["end"]["why"] in p.text("#af-page [data-end]")), end)
        check(f"{name}: the total is the reply's", not r["rows"] or f"of {r['total']}" in p.text("#af-page .af-pager"))
        check(f"{name}: no notice, the link's state is this one", p.js("return document.getElementById('af-notice').hidden"))
        if r["foot"]:
            strip = p.text("#af-strip")
            check(f"{name}: the strip has commit, configuration, weakest", r["foot"]["state"]["commit"][:12] in strip and r["foot"]["config"] in strip
                  and (not r["foot"]["weakest"] or "weakest source " + PROV.get(r["foot"]["weakest"], r["foot"]["weakest"]) in strip), strip)


def main():
    tmp = Path(tempfile.mkdtemp(prefix="atlas-facts-drive-"))
    made, ui = start(tmp)
    fw, p = made["fw"], None
    try:
        before = snapshot(fw)
        p = Page()
        check("the tab opens on the overview", p.load() and "Hull board" in p.text() and "img:app, img:loader" in p.text() and "feat:beacon" in p.text(), p.text())
        p.shot("overview")
        lookups(p, fw)

        p.link(ask="net", net="REED_LV", tree=fw)
        check("a crossed part says from where to where, and when", "from pad 1 (A1) to pad 5 (B1), when OE = high" in p.text("[data-walk=signal]"), p.text("[data-walk=signal]"))
        p.shot("net-crossed")
        p.link(ask="net", net="RUNG_OE", tree=fw)
        stop = p.js("""var s=document.querySelector('.af-stop'), x=s.getBoundingClientRect().right;
            return {text: s.innerText, open: getComputedStyle(s).borderRightWidth, past: [...document.querySelectorAll('.af-node')].filter(n => n.getBoundingClientRect().left > x).length}""")
        check("a stopped path ends in an open box with part, pad and reason, nothing past it",
              all(x in stop["text"] for x in ("hull:U7", "pad 4 (OE)", "no pairing record")) and stop["open"] == "0px" and stop["past"] == 0, stop)
        p.shot("net-stopped")
        p.link(ask="about", thing="U4", tree=fw)
        check("a proposed row reads draft and is dashed", p.js("var r=document.querySelector('[data-row=\"pad:hull:U4:7\"]'); return r.querySelector('.af-prov').textContent + getComputedStyle(r).borderTopStyle") == "draftdashed")
        p.shot("thing")

        # the source pane
        p.js("document.querySelector('[data-row=\"part:hull:U4\"] .af-cite').click()")
        check("a cite opens the document's page", p.wait("var i=document.querySelector('#af-source img'); return i && i.naturalWidth > 300") and "hull-schematic-a p3" in p.text("#af-source"))
        p.shot("source-page")
        p.js("document.activeElement.blur()")
        p.keys("Escape")
        check("Escape closes the source", p.js("return document.getElementById('af-source').hidden"))
        p.link(ask="code", symbol="beacon_start", tree=fw)
        p.js("document.querySelector('.af-cite').click()")
        cited = p.wait("var l=[...document.querySelectorAll('#af-source .af-cited')]; return l.length ? l.map(x => x.textContent).join('') : null")
        check("a cite opens the code, its line marked", cited and "30int beacon_start(void) {" in cited, cited)
        check("code is text, never markup", p.js("return !window.pwned && !document.querySelector('#af-source .af-code img')") and "<img src=x" in p.text("#af-source"))
        p.shot("source-code")

        # the ask box, by the keyboard alone
        p.load()
        p.js("document.activeElement.blur()")
        p.keys("/", *"lamp_e")
        check("typing offers the names that match", p.wait("return document.querySelectorAll('#af-names [role=option]').length > 1"), p.text("#af-names"))
        p.shot("ask-names")
        p.keys("Down", "Enter")
        p.ready()
        first = p.js("return atlasFacts.state().view.args.thing")
        check("an arrow and Enter ask about the first name", first and first in p.text(".af-head"), first)
        p.js("document.activeElement.blur()")
        p.keys("/", *"QQ_NO_SUCH", "Enter")
        p.ready()
        check("a miss says so and offers the server's next call", "Not covered" in p.text() and "no fact is named 'QQ_NO_SUCH'" in p.text() and p.js("return document.querySelector('[data-next]').dataset.next") == 'search("QQ_NO_SUCH")')
        p.shot("miss")
        p.click("[data-next]")
        check("the next call is asked as written", p.js("return atlasFacts.state().view.tool") == "search")
        p.click("#af-back")
        check("Back shows the view before", "Not covered" in p.text())
        p.click(".af-vias .chip:nth-of-type(3)")
        check("a walk's button asks that walk", p.js("return atlasFacts.state().view.args.via") == "power")

        # findings
        p.click("[data-af-view=findings]")
        r = ask("findings", {}, fw)
        everything = r["rows"] + ask("findings", {"offset": 12}, fw)["rows"]
        got = p.js("return [...document.querySelectorAll('.af-state-group')].map(g => [g.dataset.state, [...g.querySelectorAll('[data-row]')].map(x => x.dataset.row), (g.querySelector('.af-count')||{}).textContent])")
        check("findings in the server's order, counts as listed", [a for _, rows, _ in got for a in rows] == [x["a"] for x in everything] and len(everything) == r["total"]
              and all(int(n) == len(rows) == sum(x["state"] == s for x in everything) for s, rows, n in got), got)
        check("the states stand in order", [s for s, _, _ in got] == [s for s in ("raised", "lapsed", "fixed", "waived", "not-run") if any(x["state"] == s for x in everything)], [s for s, _, _ in got])
        check("the total is the reply's", p.js("return document.querySelector('[data-total]').dataset.total") == str(r["total"]))
        sides = p.js("return Object.fromEntries([...document.querySelectorAll('.af-finding')].map(f => [f.dataset.row, [...f.querySelectorAll('.af-side')].map(s => [s.dataset.side, s.querySelector('.af-value').textContent, [...s.querySelectorAll('.af-cite')].map(c => c.textContent)])]))")
        check("both sides of each finding stand with their cites", all(sides[x["a"]] == [[s["side"], s["text"], [c["text"] for c in s["cites"]]] for s in x["sides"]] for x in everything), sides)
        lapsed = p.text("[data-state=lapsed]")
        check("a lapsed waiver shows who, when, their words and what changed", all(x in lapsed for x in ("Ada", "2031-05-06", "the sheet is right, order 330 <b>now</b>", "bom:hull:R7 changed")), lapsed)
        waived = p.text("[data-state=waived]")
        check("a waiver that holds shows who, when and their words", all(x in waived for x in ("Called wrong by Ada on 2031-05-06", "the sheet is right")), waived)
        check("fixed names the rework", "rw:hull:lamp-swap" in p.text("[data-state=fixed]"))
        check("a finding of another configuration names it", "Not in the active hardware configuration. It holds in: hwc:hull-a-lampfix" in p.text())
        idle = p.text("[data-state=not-run]")
        check("rules that did not run have their heading and reasons", "Did not run" in idle and "Not a pass" in idle and all(x["reason"] in idle for x in everything if x["state"] == "not-run") and all(n in idle for n in r["notes"]), idle)
        check("the view never says there are no problems", "no problem" not in p.text().lower())
        p.shot("findings")
        p.js("document.querySelector('[data-state=lapsed]').scrollIntoView()")
        p.shot("findings-lapsed")
        p.js("document.querySelector('[data-state=raised] [data-copy]').click()")
        check("a raised finding has a sentence for the chat with its id", everything[0]["a"] in p.js("return document.querySelector('.af-copied:not([hidden])').value"))
        p.link(ask="findings", scope="R7", tree=fw)
        check("a scope is asked as given", "Findings about R7" in p.text() and p.js("return document.querySelector('[data-total]').dataset.total") == str(ask("findings", {"scope": "R7"}, fw)["total"]))

        # waiting
        p.click("[data-af-view=waiting]")
        waits = rq_plain("/api/atlas/waiting?" + urllib.parse.urlencode({"tree": fw}))
        counts = p.js("return Object.fromEntries([...document.querySelectorAll('[data-waiting]')].map(g => [g.dataset.waiting, [g.querySelectorAll('.af-finding').length, +g.querySelector('.af-count').textContent]]))")
        check("waiting lists what `relay open` lists", counts == {k: [len(v), len(v)] for k, v in waits.items() if v} and len(counts) == 5, counts)
        check("an answer no store holds reads answered, waits for a build", "answered, waits for a build" in p.text("[data-waiting=answers]"), p.text("[data-waiting=answers]"))
        check("each waiting item has its sentence, with the id", made["draft"] in p.js("return document.querySelector('[data-waiting=drafts] [data-copy]').dataset.copy") and "pad:hull:U4:7" in p.js("return document.querySelector('[data-waiting=pads] [data-copy]').dataset.copy"))
        p.js("document.querySelector('[data-waiting=pads] [data-cite]').click()")
        check("a disputed pad shows the sheet's page beside it", p.wait("var i=document.querySelector('#af-source img'); return i && i.naturalWidth > 300") and "p3" in p.text("#af-source"))
        p.shot("waiting")
        p.js("document.querySelector('[data-close]').click()")

        # trees, images, links
        p.link(ask="net", net="LAMP_EN", tree=made["moved"], state="fs-000000000000")
        check("a link of another state says so", "fs-000000000000" in p.text("#af-notice"), p.text("#af-notice"))
        check("a commit with no store: hardware only, in part", "no store at this commit" in p.text("#af-strip") and "In part" in p.text("[data-end]") and p.js("return document.getElementById('af-tree').value") == made["moved"], p.text("#af-strip"))
        p.shot("in-part")
        p.js("var t=document.getElementById('af-tree'); t.value=arguments[0]; t.dispatchEvent(new Event('change'))", fw)
        p.ready()
        check("another tree asks again", p.rows() == expected(ask("net", {"net": "LAMP_EN"}, fw)))
        p.js("var t=document.getElementById('af-image'); t.value='img:loader'; t.dispatchEvent(new Event('change'))")
        p.ready()
        check("an image asks again for that image", p.rows() == expected(ask("net", {"net": "LAMP_EN", "image": "img:loader"}, fw)) and p.js("return document.getElementById('af-image').value") == "img:loader")
        p.link(ask="about", thing="U4", tree="/not/a/tree")
        check("a link to an unknown tree says which tree answers", "/not/a/tree" in p.text("#af-notice") and fw in p.text("#af-notice"))
        p.link(ask="about", thing="<img src=x onerror=window.pwned=1>", tree=fw)
        check("a link's text stays text", p.js("return !window.pwned && !document.querySelector('#af-page img')") and "Not covered" in p.text())
        p.load("#atlas?" + urllib.parse.urlencode({"ask": "about", "thing": "part:hull:U4", "tree": fw}))
        check("a link opens in a fresh page", "part:hull:U4" in p.text(".af-head"), p.text())

        # links of the old map
        for focus, thing in [("hw:hull:U4", "part:hull:U4"), ("net:hull:LAMP_EN", "net:hull:LAMP_EN"), ("pad:hull:U4-7", "pad:hull:U4:7"), ("pin:PB4", "pin:stm32g071:PB4"),
                             ("periph:TIM3", "periph:stm32g071:TIM3"), ("dt:lamp_en", "node:app:/leds/lamp_en"), ("code:fw:app/src/beacon.c", "unit:app:app/src/beacon.c"),
                             ("feat:beacon", "feat:beacon"), ("grp:hull:lamp-drive", "grp:hull:lamp-drive"), ("req:REQ-7", "req:REQ-7")]:
            p.link(focus=focus, atlas="app@0123456789ab", mark="net:hull:GND")
            check(f"an old link to {focus} opens {thing}", p.js("return atlasFacts.state().view.args.thing") == thing and thing in p.text(".af-head")
                  and p.rows() and p.js("return document.getElementById('af-notice').hidden"), p.text())
        for focus in ("hw:hull:QQ9", "hw:attic:U4", "ext:charger", "prob:M1", "nonsense", "<img src=x onerror=window.pwned=1>"):
            p.link(focus=focus)
            check(f"an old link to {focus} opens the overview and says so", "What the atlas holds here" in p.text() and focus in p.text("#af-notice")
                  and p.js("return !window.pwned && !document.querySelector('#af-page [role=alert]')"), p.text())
        for params in ({"view": "map"}, {"lens": "proposed", "plane": "code"}, {"panel": "violations"}):
            p.link(**params)
            check(f"an old link with only {params} opens the overview", "What the atlas holds here" in p.text() and p.js("return document.getElementById('af-notice').hidden"), p.text())
        p.load("#atlas?focus=hw:hull:U4")
        check("an old link opens in a fresh page", p.wait("return (atlasFacts.state().view.args || {}).thing === 'part:hull:U4'") and p.ready() and "part:hull:U4" in p.text(".af-head"), p.text())
        check("nothing was written in the project", snapshot(fw) == before, [x for x in snapshot(fw) if x not in before][:5])

        # an edit
        source = Path(fw, "app/src/beacon.c")
        source.write_text(source.read_text().replace("15999", "7999"))
        p.link(ask="code", symbol="beacon_start", image="img:app", tree=fw)
        r = ask("code", {"symbol": "beacon_start", "image": "img:app"}, fw)
        check("after an edit the rows read stale and name the file", p.rows() == expected(r) and any(x["mark"] == "stale: app/src/beacon.c" for x in p.rows()), p.rows())
        check("the strip names the changed file and what is stale", "1 changed: app/src/beacon.c" in p.text("#af-strip") and "stale: app/src/beacon.c" in p.text("#af-strip"), p.text("#af-strip"))
        p.shot("stale")
        p.size(760, 900)
        time.sleep(0.2)
        check("a narrow window has no sideways scroll", p.js("return document.querySelector('#af-page').scrollWidth <= document.querySelector('#af-page').clientWidth + 1"))
        p.shot("narrow")
        p.size(1600, 1000)
    finally:
        if p:
            try:
                rq("DELETE", p.b)
            except Exception:
                pass
        ui.terminate()
        ui.wait(10)
    print("ALL PASS" if not fails else f"{len(fails)} FAILED: " + "; ".join(fails))
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
