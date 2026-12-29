"""The Atlas tab's code plane on the invented PL-1: strip marks at the whole-floor zoom, short names from the feature
zoom, driver cards, the API chip that lands on a card, a state that highlights the rows it starts, and the notice on a
tile whose calls the image does not follow, the two reach lenses; then, on a rebuilt atlas with a base, the Changed since
lens on added, renamed and removed activities and threads. Read-only: the tab writes nothing."""
import json, os, shutil, subprocess, sys, tempfile, time, urllib.request
import addr
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import drive_atlas

REPO = Path(__file__).resolve().parents[2]
BIN = os.environ.get("EMBARCH_UI_BIN", str(REPO / "target" / "release" / "embarch-ui"))
PORT = addr.ui_port(4899)
UI = "http://127.0.0.1:" + PORT
BASE = addr.gecko_url()
FIXTURE = REPO / "tests" / "fixtures" / "atlas" / "pl1-code"
FIXTURE_CHANGED = REPO / "tests" / "fixtures" / "atlas" / "pl1-code-changed"

rq = drive_atlas.rq
fails = []

TEXT_SCAN = """
var bad = [], n = 0;
document.querySelectorAll('#atlas-labels *').forEach(function (e) {
  var own = Array.prototype.some.call(e.childNodes, function (c) { return c.nodeType === 3 && c.textContent.trim(); });
  if (!own) return;
  var cs = getComputedStyle(e), r = e.getBoundingClientRect();
  if (cs.display === 'none' || cs.visibility === 'hidden' || r.width === 0 || r.height === 0) return;
  for (var p = e; p && p.id !== 'atlas-labels'; p = p.parentElement) { var s = getComputedStyle(p); if (s.display === 'none' || s.visibility === 'hidden') return; }
  n++;
  var size = parseFloat(cs.fontSize), text = e.textContent.trim();
  var ell = cs.textOverflow === 'ellipsis' || (cs.webkitLineClamp && cs.webkitLineClamp !== 'none');
  var clipped = e.scrollWidth > e.clientWidth + 1 && !/…$/.test(text) && !ell;
  if (size < 10 || clipped) bad.push([text.slice(0, 40), size, e.className, e.scrollWidth, e.clientWidth]);
});
return {n: n, bad: bad.slice(0, 8), nbad: bad.length};
"""


def check(name, cond, extra=""):
    print(("PASS  " if cond else "FAIL  ") + name + (("  — " + str(extra)) if extra else ""))
    if not cond:
        fails.append(name)


def project(tmp: Path, fixture: Path) -> tuple[Path, str, dict]:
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
    shutil.copytree(fixture, atl)
    g = json.loads((atl / "graph.json").read_text())
    (atl / "atlas.json").write_text(json.dumps({"id": aid, "target": "pl1", "board": "pl1", "commit": head,
                                                "created": "2026-01-01T00:00:00Z", "build": {}}))
    return fw, aid, g


def main(fixture: Path, phase: str) -> int:
    tmp = Path(tempfile.mkdtemp(prefix="atlas-planes-drive-"))
    fw, aid, g = project(tmp, fixture)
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
        js("window.__writes = []; var f = window.fetch; window.fetch = function (u, o) { if (o && o.method && o.method !== 'GET') window.__writes.push(o.method + ' ' + u); return f.apply(window, arguments); };")
        if phase == "plain":
            check("the map opens on the feature plane though the code plane is drawn", state()["plane"] == "feat" and
                  js("return !!document.querySelector('.mp-slab[data-plane=\"code\"]:not(.off)')"), state()["plane"])
            js(f"window.__atlas.go('{g['map']['origin']['tile']}')")
            time.sleep(0.8)
            title = js("var t = document.querySelector('.mp-p[data-id=\"periph:ADC1\"] > title'); return t ? t.textContent : ''")
            names = js("return [...document.querySelectorAll('.mp-pl-name')].filter(e => getComputedStyle(e.parentNode).display !== 'none').map(e => e.textContent)")
            check("a peripheral block shows its devicetree node's label and class", title.startswith("adc1 · ADC") and any(n.startswith("adc1 ") for n in names),
                  (title, names[:4]))
            js("window.__atlas.select(null)")
            js("document.querySelector('.mp-slab[data-plane=\"code\"]').click()")
            time.sleep(0.4)
            js("window.__atlas.fit()")
            time.sleep(0.8)
            st = state()
            check("the code plane is in view at the whole-floor zoom", st["plane"] == "code" and st["level"] == "Z0", (st["plane"], st["level"]))
            first = js("var s = document.querySelector('#atlas-inspector .at-sec'); return s ? s.textContent : ''")
            check("switching to the code plane opens the panel on what the firmware does", first.startswith("What the firmware does"), first[:60])
            rows = g["map"]["rows"]["code"]["feat:ph-measurement"]
            marks = js("return [...document.querySelectorAll('.mp-cmarks.d-strip-mark .mp-cmark')].map(e => e.getAttribute('data-id'))")
            ph = [m for m in marks if m in rows["ids"]]
            check("pH measurement shows its two activities as two marks at Z0", len(ph) == 2 == len(rows["ids"]), ph)
            named = js("return [...document.querySelectorAll('.mp-crow')].filter(e => getComputedStyle(e).display !== 'none').length")
            check("no row name is drawn at the whole-floor zoom", named == 0, named)
            scan = js(TEXT_SCAN)
            check("at Z0 no text on the map is under 10 px or cut mid-word without an ellipsis", scan["nbad"] == 0, scan)
            js("window.__atlas.go('feat:ph-measurement')")
            time.sleep(1.0)
            st = state()
            shown = js("return [...document.querySelectorAll('.mp-crow')].filter(e => getComputedStyle(e).display !== 'none').map(e => e.textContent)")
            ph_rows = [t for t in shown if "pH" in t or "ph" in t.lower()]
            check("at the feature zoom pH measurement shows two short names", st["level"] == "Z1" and len(ph_rows) == 2, (st["level"], shown))
            scan = js(TEXT_SCAN)
            check("at Z1 no text on the map is under 10 px or cut mid-word without an ellipsis", scan["nbad"] == 0, scan)
            cards = js("return [...document.querySelectorAll('.mp-ccard')].filter(e => getComputedStyle(e).display !== 'none').map(e => e.getAttribute('data-id'))")
            check("driver cards are drawn from the feature zoom", "dt:ph_afe" in cards, cards)
            js("window.__atlas.go('act:ph-sample')")
            time.sleep(0.8)
            text = js("return document.getElementById('atlas-inspector').textContent")
            check("an activity's panel says it is reached from a product entry, its reaches carry no order, and it ends on the disclaimer",
                  "reached from a product entry" in text and "Reaches, in no stated order" in text and text.strip().endswith(g["vocab"]["disclaimer"]), text[:160])
            route = js("return [...document.querySelectorAll('.mp-croute.on')].length")
            check("the selected row's route is drawn", route >= 1, route)
            js("document.querySelector('#atlas-inspector .mp-capi[data-go=\"dt:ph_afe\"]').click()")
            time.sleep(0.8)
            st = state()
            holder = g["map"]["pos"]["code"]["dt:ph_afe"]["in"]
            lit = js("return [...document.querySelectorAll('.mp-ccard.on')].map(e => e.getAttribute('data-id'))")
            check("clicking the API chip lands on the card in Gain and filter", st["sel"] == "dt:ph_afe" and holder == "grp:main:gain-filter" and lit == ["dt:ph_afe"],
                  (st["sel"], holder, lit))
            js("window.__atlas.go('st:pl1_sm:LOGGING')")
            time.sleep(0.6)
            on = js("return [...document.querySelectorAll('.mp-crow.on')].length")
            check("selecting the LOGGING state highlights one row and hides nothing", on == 1 and
                  js("return [...document.querySelectorAll('.mp-crow')].filter(e => getComputedStyle(e).display !== 'none').length") > 1, on)
            js("window.__atlas.go('feat:ble-link')")
            time.sleep(0.6)
            first = js("var s = document.querySelector('#atlas-inspector .at-sec'); return s ? s.textContent : ''")
            check("on a tile with calls the image does not follow, the panel's first line is the incomplete notice",
                  first.startswith("The picture is incomplete here"), first[:80])
            origin = g["map"]["origin"]["tile"]
            js(f"window.__atlas.go('{origin}')")
            time.sleep(0.6)
            text = js("return document.getElementById('atlas-inspector').textContent")
            check("the origin's panel lists the threads with a read priority apart from those without",
                  "Threads, priority read" in text and "Threads, priority not read" in text and g["map"]["roster"]["coverage"] in text, text[:120])
            own = g["map"]["roster"]["objects"]
            check("the origin lists only the firmware's own objects", all(js(f"return !!document.querySelector('#atlas-inspector [data-go=\"{o}\"]')") for o in own) and
                  ("in the SDK" in text) == bool(g["map"]["roster"].get("sdk_objects")), own)
            cards_ok = js("var bad = []; document.querySelectorAll('.mp-ccard').forEach(function (c) { var r = c.querySelector('rect'); var id = c.getAttribute('data-id'); bad.push([id, +r.getAttribute('y')]); }); return bad")
            pos = g["map"]["pos"]["code"]
            fpx = {f["id"]: f for f in g["map"]["footprints"]}
            low = [c for c, y in cards_ok if c in pos and fpx[pos[c]["in"]]["kind"] == "group" and y < fpx[pos[c]["in"]]["y"] + 24]
            check("a driver card starts under its group's name row", not low, low)
            brk_at = sorted(i for i, r in g["near"].items() if i.startswith("act:") and r.get("below") and all(p[0] is None for p in r["below"]))[0]
            words = g["near"][brk_at]["below"][0]
            js(f"window.__atlas.go('{brk_at}')")
            time.sleep(0.6)
            before = state()
            js("window.__atlas.key('[')")
            time.sleep(0.3)
            said = js("var h = document.querySelector('.atlas-hint'); return h && !h.hidden ? h.textContent : ''")
            after = state()
            check("a [ that meets a break says the break's own words and moves nothing",
                  said == words[2] + " " + words[1] and (after["sel"], after["plane"]) == (before["sel"], before["plane"]), (brk_at, said, words))
            lens_probe = ("var id = arguments[0], out = {}; out.wrap = document.querySelector('.atlas-map-wrap').classList.contains('lens-' + id);"
                          "out.marked = [...document.querySelectorAll('#atlas-map [data-id].lm-' + id + ', #atlas-map .mp-cmark.lm-' + id)].map(e => e.getAttribute('data-id'));"
                          "out.strokes = [...document.querySelectorAll('#atlas-map .mp-ccard.lm-' + id + ' > rect, #atlas-map .mp-g.lm-' + id + ' > rect')].map(e => getComputedStyle(e).strokeWidth);"
                          "out.dim = [...document.querySelectorAll('#atlas-map .mp-code .mp-ccard:not(.lm-' + id + ')')].map(e => getComputedStyle(e).opacity);"
                          "return out;")
            for lid in ("bench-only", "unreached"):
                lens = next(x for x in g["map"]["lenses"] if x["id"] == lid)
                js(f"document.querySelector('[data-lens=\"{lid}\"]').click()")
                time.sleep(0.4)
                got = js(lens_probe, [lid])
                drawn = [c["id"] for c in g["cards"] if c["id"] in lens["marks"] and c["id"] in g["map"]["pos"]["code"]]
                holders = sorted({g["map"]["pos"]["code"][c]["in"] for c in drawn})
                check(f"the {lens['name']} lens marks its cards, their footprints and its rows, and dims the other cards",
                      got["wrap"] and drawn and set(drawn + holders) <= set(got["marked"]) and all(s == "2.6px" for s in got["strokes"]) and
                      got["strokes"] and all(float(o) < 1 for o in got["dim"]), (lid, drawn, holders, got))
                js(f"document.querySelector('[data-lens=\"{lid}\"]').click()")
                time.sleep(0.3)
        if phase == "plain":
            visible = "return [...document.querySelectorAll(arguments[0])].filter(e => getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0).map(e => e.textContent)"
            js("window.__atlas.select(null)")
            js("document.querySelector('.mp-slab[data-plane=\"bind\"]').click()")
            time.sleep(0.4)
            js("window.__atlas.fit()")
            time.sleep(0.8)
            code_left = js(visible, [".mp-cl-code, .mp-code .mp-cmark"])
            check("on the binding plane nothing of the code plane is drawn", state()["plane"] == "bind" and not code_left, code_left[:4])
            scan = js(TEXT_SCAN)
            check("binding plane at Z0: no text under 10 px or cut mid-word without an ellipsis", scan["nbad"] == 0, scan)
            mis_marks = js("return [...document.querySelectorAll('.mp-bind .mp-pmarks.d-fw-strip .mp-pmark.mis')].filter(e => getComputedStyle(e.parentNode).display !== 'none').length")
            check("at Z0 the strip of the tile with the shunt mismatch carries its mark", mis_marks == 1, mis_marks)
            origin = g["map"]["origin"]["tile"]
            js(f"window.__atlas.go('{origin}')")
            time.sleep(1.0)
            pinout = g["map"]["rows"]["bind"][origin]
            shown = js(visible, [".mp-bpin"])
            check("the origin's pinout draws its pins as stand-ins, in the served order",
                  shown and shown == [p[4:] for p in pinout["ids"][:len(shown)]] and len(shown) == pinout["shown"], (shown, pinout["ids"][:pinout["shown"]]))
            fpx = {f["id"]: f for f in g["map"]["footprints"]}
            home = {p: gp["periph"] for gp in pinout["groups"] for p in gp["pins"]}
            far = next((p for p in pinout["ids"][:pinout["shown"]] if fpx[home[p]]["parent"] != origin), pinout["ids"][0])
            text = js("return document.getElementById('atlas-inspector').textContent")
            check("the origin's binding panel lists the pinout by peripheral", "Pinout · " + pinout["count"] in text and all(gp["name"] in text for gp in pinout["groups"]), text[:120])
            scan = js(TEXT_SCAN)
            check("binding plane at Z1: no text under 10 px or cut mid-word without an ellipsis", scan["nbad"] == 0, scan)
            js("var c = document.querySelector('.mp-bpin-hit[data-chip=\"' + arguments[0] + '\"]'); if (c) c.dispatchEvent(new MouseEvent('click', {bubbles: true}))", [home[far]])
            time.sleep(1.0)
            st = state()
            check("a pin stand-in flies to its peripheral block", st["sel"] == home[far] and st["plane"] == "bind", (st["sel"], st["plane"], far, home[far]))
            js("window.__atlas.go('grp:main:charge-sense')")
            time.sleep(1.2)
            st = state()
            rows = js(visible, [".mp-brow"])
            m1 = g["problems"][0]
            both = [r for r in rows if "20000" in r] and [r for r in rows if "10 mΩ" in r]
            check("at Z2 the shunt mismatch shows both values in its group", st["level"] == "Z2" and bool(both) and rows[0].startswith("✗ " + m1["id"]), (st["level"], rows[:3]))
            scan = js(TEXT_SCAN.replace("'#atlas-labels *'", "'#atlas-labels .mp-cl-bind, #atlas-labels .mp-cl-bind *'"))
            check("binding plane at Z2: none of its text is under 10 px or cut mid-word without an ellipsis", scan["n"] > 0 and scan["nbad"] == 0, scan)
            js("window.__atlas.go('dt:isense')")
            time.sleep(0.6)
            text = js("return document.getElementById('atlas-inspector').textContent")
            check("a node's binding panel gives the mismatch with both sides", "Mismatches, both sides" in text and "20000" in text and "10 mΩ" in text, text[:160])
            js("window.__atlas.select(null)")
            js("document.querySelector('.mp-slab[data-plane=\"prod\"]').click()")
            time.sleep(0.4)
            js("window.__atlas.fit()")
            time.sleep(0.8)
            scan = js(TEXT_SCAN)
            check("product plane at Z0: no text under 10 px or cut mid-word without an ellipsis", scan["nbad"] == 0, scan)
            js("window.__atlas.go('feat:ph-measurement')")
            time.sleep(1.0)
            bar = js(visible, [".mp-pcount .mp-pc"])
            cards = js(visible, [".mp-preq"])
            check("the bar of pH measurement reads 0 of 2 traced with its draft mark, and its card says linked",
                  "0 of 2 traced" in bar and js("return [...document.querySelectorAll('.mp-pcount')].some(e => getComputedStyle(e).display !== 'none' && e.textContent.indexOf('0 of 2 traced') >= 0 && e.querySelector('.mp-ptag'))") and
                  any(c.startswith(g["vocab"]["cover"]["linked"]["mark"] + "PL-001") for c in cards), (bar, cards))
            scan = js(TEXT_SCAN)
            check("product plane at Z1: no text under 10 px or cut mid-word without an ellipsis", scan["nbad"] == 0, scan)
            js(f"window.__atlas.go('{origin}')")
            time.sleep(1.0)
            modes = js(visible, [".mp-pmode"])
            want = g["map"]["rows"]["prod"][origin]
            check("the modes sit at the origin with their draft tag", modes and len(modes) == want["shown"] and all("◇" in m for m in modes) and
                  js("return [...document.querySelectorAll('.mp-pmode')].filter(e => getComputedStyle(e).display !== 'none').every(e => e.querySelector('.mp-ptag'))"), modes)
            js("window.__atlas.go('req:PL-001')")
            time.sleep(0.6)
            text = js("return document.getElementById('atlas-inspector').textContent")
            check("a requirement's product panel names its state in the atlas's words", "Traced into the firmware" in text and g["vocab"]["cover"]["linked"]["name"] in text, text[:160])
            tiles = {}
            for p in ("feat", "bind", "code", "prod"):
                js(f"document.querySelector('.mp-slab[data-plane=\"{p}\"]').click()")
                time.sleep(0.3)
                tiles[p] = js("return [...document.querySelectorAll('.mp-out[data-id=\"ext:phone-app\"]')].filter(e => getComputedStyle(e).display !== 'none').length + ':' + [...document.querySelectorAll('[data-id=\"ext:phone-app\"]')].length")
            check("ext:phone-app is one tile on every plane", all(v == "1:1" for v in tiles.values()), tiles)
            cells_js = "return [...document.querySelectorAll('#atlas-core .mp-core-cell')].map(c => [c.getAttribute('data-cell'), [...c.querySelectorAll('[data-core]')].map(b => b.getAttribute('data-core')), [...c.querySelectorAll('.mp-core-sbreak')].map(b => b.title)])"
            js("window.__atlas.select(null)")
            js("window.__atlas.go('hw:main:R17')")
            time.sleep(1.0)
            cells = js(cells_js)
            want = [[c["plane"], [x[0] for x in c["chips"]], ([c["break"]["class"] + ": " + c["break"]["words"]] if c["break"] else [])] for c in g["sample"]["hw:main:R17"]]
            check("the core sample of R17 draws the served cells, top plane first", cells == want and [c[0] for c in cells][:3] == ["prod", "code", "bind"], (cells, want))
            walk, at, near_walk = [], "hw:main:R17", []
            for _ in range(3):
                at = g["near"][at]["above"][0][0]
                near_walk.append(at)
                js("window.__atlas.key(']')")
                time.sleep(0.6)
                walk.append(state()["sel"])
            check("the scripted ] walk from R17 equals q near's plane-up pointers, and each stop is a chip of the R17 sample",
                  walk == near_walk and all(any(w in c[1] for c in want) for w in walk), (walk, near_walk))
            js("window.__atlas.go('hw:main:U6')")
            time.sleep(1.0)
            cells = js(cells_js)
            brk = [b for c in cells for b in c[2]]
            check("the U6 sample shows its break chips, by class", any(b.startswith("hop: ") and "Log storage to BLE link" in b for b in brk) and
                  any(b.startswith("no-requirement: ") for b in brk) and js("return document.querySelectorAll('#atlas-core .mp-core-sbreak.brk-hop').length") == 1, brk)
            js("var c = document.querySelector('#atlas-core .mp-core-cell[data-cell=\"bind\"] [data-core]'); c.dispatchEvent(new MouseEvent('mouseover', {bubbles: true}))")
            time.sleep(0.3)
            ghost = js("return [...document.querySelectorAll('#atlas-map .mp-sghost')].map(e => e.getAttribute('data-of'))")
            bind_cell = next(c for c in cells if c[0] == "bind")
            check("hovering a cell ghosts that plane's part of the cut on the map", ghost and set(ghost) <= set(bind_cell[1]), (ghost, bind_cell))
            js("var c = document.querySelector('#atlas-core .mp-core-cell[data-cell=\"bind\"]'); c.dispatchEvent(new MouseEvent('mouseout', {bubbles: true, relatedTarget: document.body}))")
            time.sleep(0.2)
            check("leaving the cell clears the ghost", js("return document.querySelectorAll('#atlas-map .mp-sghost').length") == 0)
        if phase == "changed":
            js("window.__atlas.select(null)")
            js("document.querySelector('.mp-slab[data-plane=\"prod\"]').click()")
            time.sleep(0.4)
            js("window.__atlas.go('feat:ph-measurement')")
            time.sleep(1.0)
            bar = js("return [...document.querySelectorAll('.mp-pcount .mp-pc')].filter(e => getComputedStyle(e.parentNode).display !== 'none').map(e => e.textContent)")
            check("once the engineer confirms the link, the bar of pH measurement reads 1 of 2 traced", "1 of 2 traced" in bar, bar)
            origin = g["map"]["origin"]["tile"]
            js("document.querySelector('.mp-slab[data-plane=\"code\"]').click()")
            time.sleep(0.4)
            js("window.__atlas.fit()")
            time.sleep(0.8)
            ents = g["changes"]["entities"]
            moved = sorted(i for i, e in ents.items() if i.startswith("act:") and e["kind"] != "removed")
            gone = sorted(i for i, e in ents.items() if i.startswith("act:") and e["kind"] == "removed")
            js("document.querySelector('[data-lens=\"changed\"]').click()")
            time.sleep(0.4)
            got = js("var out = {}; out.show = document.querySelector('.atlas-map-wrap').classList.contains('show-changed');"
                     "out.marked = [...document.querySelectorAll('#atlas-map .mp-cmark.lm-changed')].map(e => [e.getAttribute('data-id'), getComputedStyle(e).strokeWidth]);"
                     "out.chips = [...document.querySelectorAll('.mp-crow.lm-changed .mp-chg')].filter(e => getComputedStyle(e).display !== 'none').map(e => e.title);"
                     "out.ghosts = [...document.querySelectorAll('#atlas-map .mp-cghost')].map(e => [e.getAttribute('data-id'), getComputedStyle(e).display, e.querySelector('title').textContent]);"
                     "return out;")
            check("the Changed since lens marks the added and renamed activities, says the rename in the row's change mark, and draws a removed one as a struck mark in its strip",
                  got["show"] and moved and {m[0] for m in got["marked"]} >= set(moved) and all(m[1] == "2px" for m in got["marked"]) and
                  any("renamed from act:power-mon" in t for t in got["chips"]) and gone and [x[0] for x in got["ghosts"]] == gone and
                  all(x[1] != "none" and "removed since" in x[2] for x in got["ghosts"]), (moved, gone, got))
            js(f"window.__atlas.go('{origin}')")
            time.sleep(0.6)
            roster = js("var p = document.getElementById('atlas-inspector'); return {text: p.textContent, chips: [...p.querySelectorAll('.mp-chg')].filter(e => getComputedStyle(e).display !== 'none').map(e => e.title)};")
            thr_moved = sorted(i for i, e in ents.items() if i.startswith("thr:") and e["kind"] == "renamed")
            check("the origin's roster marks a renamed thread and lists the removed activities",
                  thr_moved and any("renamed from " + ents[t]["was"] in c for t in thr_moved for c in roster["chips"]) and
                  "Removed since" in roster["text"], (thr_moved, roster["chips"], roster["text"][-200:]))
            js("document.querySelector('[data-lens=\"changed\"]').click()")
        check("the tab wrote nothing", js("return window.__writes") == [], js("return window.__writes"))
    finally:
        if sid:
            try:
                rq("DELETE", BASE + "/session/" + sid)
            except Exception:
                pass
        ui.terminate()
        ui.wait(timeout=10)
    return 1 if fails else 0


if __name__ == "__main__":
    main(FIXTURE, "plain")
    main(FIXTURE_CHANGED, "changed")
    print(f"\n{'ALL PASS' if not fails else str(len(fails)) + ' FAIL'}")
    sys.exit(1 if fails else 0)
