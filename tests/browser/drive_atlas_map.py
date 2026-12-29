import json, os, shutil, subprocess, sys, tempfile, time, urllib.request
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
FIXTURE = REPO / "tests" / "fixtures" / "atlas" / "pl1" / "graph.v2.json"

rq = drive_atlas.rq
fails = []


def check(name, cond, extra=""):
    print(("PASS  " if cond else "FAIL  ") + name + (("  — " + str(extra)) if extra else ""))
    if not cond:
        fails.append(name)


def project(tmp: Path) -> tuple[Path, str, dict]:
    fw = tmp / "pl1-fw"
    (fw / "boards" / "pl1").mkdir(parents=True)
    (fw / "boards" / "pl1" / "pl1.dts").write_text("/ {\n" + "\n" * 86 + "\tshunt-resistor-micro-ohms = <20000>;\n};\n" + "\n" * 20)
    git = lambda *a: subprocess.run(["git", "-C", str(fw), *a], check=True, capture_output=True, text=True).stdout.strip()
    git("init", "-q")
    git("add", "-A")
    git("-c", "user.name=t", "-c", "user.email=tetar.gabriel@gmail.com", "commit", "-q", "-m", "pl1")
    head = git("rev-parse", "HEAD")
    aid = "pl1@" + head[:12]
    ad = fw / "embarch" / "atlas"
    atl = ad / "atlases" / aid
    atl.mkdir(parents=True)
    g = json.loads(FIXTURE.read_text())
    g["atlas"], g["commit"] = aid, head
    next(f for f in g["features"] if f["id"] == "feat:ble-link")["modules"].append(
        {"id": "code:fw:drivers/gone", "prov": "deterministic", "basis": None, "cite": None, "missing": True})
    pdf = tmp / "doc.pdf"
    drive_atlas.one_page_pdf(pdf)
    for d in g["docs"].values():
        d["pdf"] = str(pdf)
    (atl / "graph.json").write_text(json.dumps(g))
    (atl / "atlas.json").write_text(json.dumps({"id": aid, "target": "pl1", "board": "pl1", "commit": head,
                                                "created": "2026-01-01T00:00:00Z", "build": {}}))
    return fw, aid, g


def every_address(g: dict) -> list[str]:
    out = [n["id"] for n in g["nodes"]] + ["net:" + k for k in g["nets"]]
    out += [f["id"] for f in g["map"]["footprints"]]
    for item in g["groups"] + g["features"]:
        out += [item["id"]] + item.get("aliases", [])
    for grp in g["groups"]:
        out += [m["id"] for m in grp["members"] if not m.get("missing")]
        out += [p["net"] for p in grp["ports"]] + grp.get("internal_nets", [])
    out += [e["id"] for e in g["entities"]] + ["prob:" + p["id"] for p in g["problems"]] + [t["id"] for t in g["trails"]]
    for trail in g["trails"]:
        out += [h["entity"] for h in trail["hops"]]
    for rungs in g["why"].values():
        out += [r["target"] for r in rungs if r.get("target")]
    for lens in g["map"]["lenses"]:
        out += lens["marks"]
    part = next(n for n in g["nodes"] if n["kind"] == "part" and n["sym"]["pins"])
    out.append("pad:%s:%s-%s" % (part["board"], part["ref"], part["sym"]["pins"][0]["n"]))
    return sorted(set(out))


def main() -> int:
    tmp = Path(tempfile.mkdtemp(prefix="atlas-map-drive-"))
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

        def settle():
            time.sleep(0.75)

        def state():
            return js("return window.__atlas.map()")

        def shown(sel):
            return js("return [...document.querySelectorAll(arguments[0])].filter(e => getComputedStyle(e).display !== 'none' && e.getClientRects().length).length", [sel])

        rq("POST", b + "/url", {"url": UI + "/#atlas?view=map"})
        st = wait("return window.__atlas && window.__atlas.map() ? window.__atlas.map() : null")
        settle()
        planes = sorted(g["planes"], key=lambda p: p["order"])
        top_drawn = [p["id"] for p in planes if p["drawn"]][-1]
        tops = [f for f in g["features"] if not f["parent"]]
        check("a schema-2 atlas opens as the map, on the top drawn plane at the product level",
              st and st["plane"] == top_drawn and st["level"] == g["map"]["levels"][0]["id"], st)
        check("the breadcrumb starts at the product", st and st["crumbs"] == [g["product"]["name"]], st and st["crumbs"])
        check("every feature is a tile", shown("#atlas-map .mp-f.feat") == len(g["features"]))
        first = js("return [...document.querySelectorAll('.mp-fl.feat .mp-fl-purpose')].filter(e => getComputedStyle(e).display !== 'none').map(e => e.textContent)")
        check("the first screen says what the board is for, on the tiles and in the panel",
              len(first) >= 3 and js("return document.querySelectorAll('#atlas-inspector .mp-ov-feat').length") == len(tops), len(first))
        check("the stack shows five planes, three of them not drawn yet",
              js("return document.querySelectorAll('#atlas-elev .mp-slab').length") == len(g["planes"])
              and js("return document.querySelectorAll('#atlas-elev .mp-slab.off').length") == sum(1 for p in g["planes"] if not p["drawn"]))
        check("no Louvain column is drawn", js("return document.querySelectorAll('#atlas-map .at-cluster, #atlas-map .at-rgn').length") == 0)
        check("links between features are drawn as bundles", shown("#atlas-map .mp-link") == len(g["map"]["links"]))

        dash = lambda fid: js("var r=document.querySelector('.mp-f[data-id=\"'+arguments[0]+'\"] rect'); return getComputedStyle(r).strokeDasharray", [fid])
        by_outline = {}
        for f in g["features"]:
            by_outline.setdefault(g["vocab"]["prov"][f["prov"]]["outline"], f)
        check("a confirmed feature has a solid outline", dash(by_outline["solid"]["id"]) == "none", dash(by_outline["solid"]["id"]))
        check("an LLM draft is dashed and a rule draft dotted, and they differ",
              dash(by_outline["dashed"]["id"]) != "none" and dash(by_outline["dotted"]["id"]) != "none"
              and dash(by_outline["dashed"]["id"]) != dash(by_outline["dotted"]["id"]))
        tag = g["vocab"]["prov"][by_outline["dashed"]["prov"]]["tag"]
        tags = js("return [...document.querySelectorAll('.mp-fl[class*=ol-dashed] .mp-fl-head .mp-tag')].map(e => e.textContent)")
        check("every LLM draft's name carries the served tag", tags and all(t == tag for t in tags)
              and len(tags) == sum(1 for f in g["features"] if g["vocab"]["prov"][f["prov"]]["tag"]), tags)
        boxes = js("return [...document.querySelectorAll('.mp-fl.feat:not(.sub)')].filter(e => getComputedStyle(e).display !== 'none').map(e => { var r = e.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; })")
        clash = [(i, j) for i in range(len(boxes)) for j in range(i) if boxes[i][0] < boxes[j][2] - 1 and boxes[j][0] < boxes[i][2] - 1
                 and boxes[i][1] < boxes[j][3] - 1 and boxes[j][1] < boxes[i][3] - 1]
        check("no two feature labels overlap", not clash, clash)

        js("window.__atlas.key('[')")
        check("[ steps down to the schematic plane, same place", state()["plane"] == planes[0]["id"])
        check("at the product level the schematic plane draws blocks and no part", shown("#atlas-map .mp-g-rect") == len(g["groups"]) and shown("#atlas-map .at-part") == 0)

        feat = next(f for f in g["features"] if f["id"] == "feat:charging")
        js("window.__atlas.go(arguments[0])", [feat["id"]])
        settle()
        st = state()
        check("a feature fills the view at the feature level", st["level"] == "Z1" and st["crumbs"] == [g["product"]["name"], feat["name"]], st)
        check("its groups show a name, a purpose and port nets", shown(".mp-gl .mp-gl-tab") >= len(feat["groups"]) and shown(".mp-gl-purpose") >= 1 and shown("#atlas-map .mp-port-lbl") >= 1)

        grp = next(x for x in g["groups"] if x["id"] == "grp:main:charge-sense")
        js("window.__atlas.go(arguments[0])", [grp["id"]])
        settle()
        st = state()
        check("a group fills the view at the group level", st["level"] == "Z2" and st["crumbs"][-1] == grp["name"], st)
        drawn_parts = js("return [...document.querySelectorAll('.mp-g[data-id=\"grp:main:charge-sense\"] .at-part')].map(e => e.dataset.id)")
        tps = [n["id"] for n in g["nodes"] if n.get("sym_kind") == "testpoint"]
        want = [m["id"] for m in grp["members"] if not m.get("missing") and m["id"] not in tps]
        check("its parts are drawn as symbols, its test point as a dot", sorted(drawn_parts) == sorted(want)
              and js("return document.querySelectorAll('.mp-g[data-id=\"grp:main:charge-sense\"] .mp-tp').length") == len([m for m in grp["members"] if m["id"] in tps]))
        check("only the groups in view were built", st["built"] < len(g["groups"]), st["built"])
        roles = js("return [...document.querySelectorAll('.at-part[data-id=\"hw:main:R17\"] .mp-role')].map(e => e.textContent)")
        check("a part carries its role word from the served vocabulary", roles == [g["vocab"]["roles"]["shunt"]], roles)
        check("nets inside the group are named on their pins, and the tab routes no wire of its own",
              shown(".mp-g[data-id=\"grp:main:charge-sense\"] .at-nl") >= 2 and js("return document.querySelectorAll('#atlas-map .mp-w, #atlas-map .mp-wires').length") == 0)


        js("window.__atlas.select('hw:main:R17')")
        settle()
        lit = set(js("return [...document.querySelectorAll('#atlas-map [data-id].sel, #atlas-map [data-id].core')].map(e => e.dataset.id)"))
        drawn_ids = set(js("return [...document.querySelectorAll('#atlas-map [data-id]')].map(e => e.dataset.id)"))
        want = {x for x in g["walks"]["part_path"]["hw:main:R17"] if x in drawn_ids}
        check("selecting a part lights exactly the backend's path to it", lit == want, sorted(lit ^ want))
        ins = js("return document.getElementById('atlas-inspector').textContent")
        rungs = js("return [...document.querySelectorAll('#atlas-inspector .mp-rung')].map(e => e.dataset.rung)")
        check("the why panel lists the precomputed ladder in order", rungs == [r["rung"] for r in g["why"]["hw:main:R17"]], rungs)
        check("with the role sentence, the group, the feature and the requirement",
              all(r["text"] in ins for r in g["why"]["hw:main:R17"]), ins[:120])
        check("each cited rung keeps the cite chain", js("return document.querySelectorAll('#atlas-inspector .mp-rung .at-tiers').length") >= 3)
        check("the breadcrumb runs product, feature, group, part", state()["crumbs"] == [g["product"]["name"], "Charging", grp["name"], "R17"], state()["crumbs"])
        core = js("return [...document.querySelectorAll('#atlas-core .mp-core-chip')].map(e => e.dataset.core)")
        check("the core sample cuts from the requirement down to the part",
              core[0].startswith("req:") and core[-1] == "hw:main:R17" and "feat:charging" in core and "grp:main:charge-sense" in core, core)
        check("and shows the mismatch as a break in it", js("return document.querySelectorAll('#atlas-core .mp-core-break').length") == 1)
        check("the stack marks the planes the selection cuts", js("return document.querySelectorAll('#atlas-elev .mp-slab.cut').length") >= 3)

        js("window.__atlas.go('pad:main:U4-1')")
        settle()
        st = state()
        check("a pad address lands on the part level with its net selected", st["level"] == "Z3" and st["net"] == "main:ICHG_SENSE" and st["sel"] == "hw:main:U4", st)
        check("close up, pin names and firmware names are drawn", shown(".at-part[data-id=\"hw:main:U4\"] .at-pn") >= 3 and shown(".at-nl .at-fw") >= 1)
        js("window.__atlas.key('Escape'); window.__atlas.key('Escape')")
        settle()
        check("Esc ascends one level at a time", state()["level"] == "Z2", state())
        js("window.__atlas.key('Escape')")
        settle()
        js("window.__atlas.key('Escape')")
        settle()
        check("down to the feature, then the whole product", state()["level"] == "Z0", state())
        js("window.__atlas.key('ArrowRight')")
        arrow = js("var h=document.querySelector('.atlas-hint'); return h && !h.hidden ? h.textContent : ''")
        js("window.__atlas.key('Enter')")
        settle()
        st = state()
        check("without a neighbour table the arrows say so, and Enter goes into the first tile", "no neighbour table" in arrow and st["level"] == "Z1" and (st["sel"] or "").startswith("feat:"), (arrow, st))


        draft = next(x for x in g["groups"] if x["confirm_cmd"])
        js("window.__atlas.go(arguments[0])", [draft["id"]])
        settle()
        check("a proposed item prints its confirm command, with a copy button",
              js("var c=document.querySelector('#atlas-inspector .mp-confirm code'); return c && c.textContent") == draft["confirm_cmd"]
              and js("return !!document.querySelector('#atlas-inspector .mp-confirm [data-copy]')"))
        check("and its drafted purpose carries the tag", js("return !!document.querySelector('#atlas-inspector .mp-purpose .mp-tag')"))
        js("window.__atlas.key('Escape'); window.__atlas.key('Escape'); window.__atlas.key('Escape'); window.__atlas.key('Escape')")
        settle()
        before = shown("#atlas-map .mp-g-rect")
        js("window.__atlas.key('u')")
        proposed_groups = sum(1 for x in g["groups"] if g["vocab"]["prov"][x["prov"]]["proposed"])
        dimmed = js("return [...document.querySelectorAll('#atlas-map .mp-g')].filter(e => e.querySelector('.mp-g-rect') && getComputedStyle(e).display !== 'none' && +getComputedStyle(e).opacity < 0.5).length")
        check("the toggle dims what is not confirmed and keeps the map's shape", shown("#atlas-map .mp-g-rect") == before and dimmed == proposed_groups and state()["hideUnc"],
              (before, shown("#atlas-map .mp-g-rect"), dimmed, proposed_groups))
        js("window.__atlas.key('u')")

        chips = js("return [...document.querySelectorAll('#atlas-lens-chips .mp-lens')].map(e => [e.dataset.lens, e.classList.contains('on')])")
        check("the three lenses come from the map, on or off as served", chips == [[l["id"], l["on"]] for l in g["map"]["lenses"]], chips)
        js("window.__atlas.go('feat:charging'); document.querySelector('[data-lens=\"test-points\"]').click()")
        settle()
        rects = js("return [...document.querySelectorAll('#atlas-map .mp-tp-lbl')].filter(e => getComputedStyle(e).display !== 'none' && getComputedStyle(e.parentNode).display !== 'none').map(e => { var r = e.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; })")
        clash = [(i, j) for i in range(len(rects)) for j in range(i) if rects[i][0] < rects[j][2] and rects[j][0] < rects[i][2]
                 and rects[i][1] < rects[j][3] and rects[j][1] < rects[i][3]]
        check("under its lens a test point is labelled, and no two labels overlap", len(rects) >= 1 and not clash, (len(rects), clash))
        js("document.querySelector('[data-lens=\"test-points\"]').click(); document.querySelector('[data-lens=\"not-grouped\"]').click()")
        marked = js("return document.querySelectorAll('#atlas-map .mp-g.lm-not-grouped').length")
        check("the not-grouped lens marks the groups no feature has taken", marked == sum(1 for m in g["map"]["lenses"][1]["marks"] if m.startswith("grp:")), marked)
        js("document.querySelector('[data-lens=\"not-grouped\"]').click()")

        def search(q):
            return js("var i=document.getElementById('atlas-search'); i.value=arguments[0]; i.dispatchEvent(new Event('input')); return [...document.querySelectorAll('#atlas-search-results button')].map(b => b.textContent)", [q])

        hits = search("shunt")
        check("search finds a part by its role, with its breadcrumb", any("R17" in h and "Charging › " + grp["name"] in h for h in hits), hits)
        check("and a group by a purpose word", any(grp["name"] in h for h in search("charge current")), search("charge current"))
        check("and a requirement and a devicetree node", any("PL-002" in h for h in search("PL-002")) and any("isense" in h for h in search("isense")))
        check("and offers a lens by name", any(g["map"]["lenses"][0]["name"] in h and "lens" in h for h in search("proposed")))
        js("var i=document.getElementById('atlas-search'); i.value='why R17'; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter'}))")
        settle()
        check("'why R17' opens the why panel on it", state()["sel"] == "hw:main:R17" and js("return !!document.querySelector('#atlas-inspector .mp-why')"))

        js("document.getElementById('atlas-p-next').click()")
        settle()
        check("next still walks to the first problem",
              js("return document.getElementById('atlas-p-count').textContent") == "1/" + str(len(g["problems"]))
              and js("return !!document.querySelector('#atlas-inspector .at-problem')") and state()["sel"] == "hw:main:R17", state())
        code = wait("var c=document.querySelector('#atlas-inspector .at-code-ex'); return c && c.textContent.indexOf('shunt-resistor')>=0 ? c.textContent : null")
        check("and its firmware citation shows the cited line", bool(code))
        roll = js("return [...document.querySelectorAll('.mp-gl .mp-chip.mis')].length")
        check("mismatches are rolled up on groups", roll == sum(1 for x in g["groups"] if x["roll"]["mis"]), roll)

        addrs = every_address(g)
        bad = [a for a in addrs if not js("return window.__atlas.resolve(arguments[0])", [a])]
        check("every address in the contract resolves, aliases included", not bad and len(addrs) > 200, (len(addrs), bad[:8]))

        js("location.hash = '#atlas?focus=grp:main:u4&mark=hw:main:R18&note=look+here'")
        settle()
        st = state()
        check("a link by an alias opens the map on the group, on the schematic plane",
              st["sel"] == "grp:main:charge-sense" and st["plane"] == planes[0]["id"] and st["level"] == "Z2", st)
        check("its mark and note show, and the parameters leave the address",
              st["marks"] == ["hw:main:R18"] and js("return document.getElementById('atlas-note').textContent") == "look here"
              and js("return location.hash") == "#atlas", js("return location.hash"))
        js("location.hash = '#atlas?focus=feat:ble-link&plane=feat'")
        settle()
        st = state()
        check("a link to a feature with a plane lands on that plane", st["sel"] == "feat:ble-link" and st["plane"] == "feat", st)
        gone = js("return [...document.querySelectorAll('#atlas-inspector .mp-member.missing')].map(e => e.textContent)")
        check("a feature link whose target the atlas does not hold is shown as missing", len(gone) == 1 and "code:fw:drivers/gone" in gone[0], gone)
        js("location.hash = '#atlas?focus=code:fw:drivers/isense'")
        settle()
        check("a link to a module selects it and marks its feature",
              state()["sel"] == "code:fw:drivers/isense" and js("return document.querySelectorAll('#atlas-map .mp-f.on').length") >= 1)
        js("location.hash = '#atlas?focus=trail:charge-current-readout'")
        settle()
        check("a link to a trail lays its hops along the bottom",
              js("return document.querySelectorAll('#atlas-core .mp-core-chip').length") == len(g["trails"][0]["hops"]))
        js("location.hash = '#atlas?focus=grp:main:nothing'")
        settle()
        note = js("var n=document.getElementById('route-note'); return n && !n.hidden ? n.textContent : ''")
        check("a link to nothing says so in one line", "grp:main:nothing" in note, note)
        js("location.hash = '#atlas?focus=%3Cimg%20src%3Dx%20onerror%3Dwindow.__pwned%3D1%3E'")
        settle()
        check("a parameter never becomes markup", js("return window.__pwned === undefined"))
        check("nothing threw", js("return document.getElementById('atlas-empty').style.display") == "none")
        rq("POST", b + "/url", {"url": UI + "/no-such-page"})
        rq("POST", b + "/url", {"url": UI + "/#atlas?focus=grp:main:u4"})
        wait("return window.__atlas && window.__atlas.map() ? 1 : 0")
        time.sleep(3.0)
        st = js("return window.__atlas.map()")
        check("a link that opens the page keeps its selection once the tab has finished loading",
              st["sel"] == "grp:main:charge-sense" and st["plane"] == "sch", st)
        js("window.__atlas.key('[')")
        js("window.__atlas.key('u')")
        note = js("var n=document.getElementById('atlas-note'); return n.hidden ? '' : n.textContent")
        hidden_all = js("return window.__atlas.map().hideUnc")
        check("hiding the unconfirmed never leaves a blank map without a word when all of it is a draft",
              hidden_all and (bool(note) == js("return !document.querySelector('#atlas-map .mp-g:not(.unc):not(.bare)')")), note)
    finally:
        if sid:
            try:
                rq("DELETE", BASE + "/session/" + sid)
            except Exception:
                pass
        ui.terminate()
        ui.wait(timeout=10)
        shutil.rmtree(tmp, ignore_errors=True)
    print(f"\n{len(fails)} failed" if fails else "\nall passed")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
