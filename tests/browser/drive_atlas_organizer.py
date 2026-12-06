import copy, json, os, shutil, subprocess, sys, tempfile, time, urllib.request
import addr
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import drive_atlas

REPO = Path(__file__).resolve().parents[2]
BIN = os.environ.get("EMBARCH_UI_BIN", str(REPO / "target" / "release" / "embarch-ui"))
PORT = addr.ui_port(4895)
UI = "http://127.0.0.1:" + PORT
BASE = addr.gecko_url()
FIXTURES = REPO / "tests" / "fixtures" / "atlas" / "pl1"
V3 = FIXTURES / "graph.v3.json"
V2 = FIXTURES / "graph.v2.json"
SYNTH_CORE_GROUPS = 60
SYNTH_SUBS = 5

rq = drive_atlas.rq
fails = []


def check(name, cond, extra=""):
    print(("PASS  " if cond else "FAIL  ") + name + (("  — " + str(extra)) if extra else ""))
    if not cond:
        fails.append(name)


def big_core(g):
    g = copy.deepcopy(g)
    core = next(f for f in g["map"]["footprints"] if f["id"] == "feat:ph-measurement")
    old = {f["id"] for f in g["map"]["footprints"] if f.get("parent") in ("feat:ph-measurement", "feat:ph-temp-comp")}
    old.add("feat:ph-temp-comp")
    g["map"]["footprints"] = [f for f in g["map"]["footprints"] if f["id"] not in old]
    g["groups"] = [x for x in g["groups"] if x["id"] not in old]
    g["features"] = [f for f in g["features"] if f["id"] not in old]
    ph = next(f for f in g["features"] if f["id"] == "feat:ph-measurement")
    ph["groups"], ph["children"] = [], []
    pad, head, gap = 18.0, 52.0, 10.0
    row_h = (core["h"] - head - pad - gap * (SYNTH_SUBS - 1)) / SYNTH_SUBS
    per = SYNTH_CORE_GROUPS // SYNTH_SUBS
    gw = (core["w"] - 2 * pad - 2 * 8.0 - 6.0 * (per - 1)) / per
    for s in range(SYNTH_SUBS):
        sid = "feat:stage-%d" % (s + 1)
        sy = core["y"] + head + s * (row_h + gap)
        g["map"]["footprints"].append({"id": sid, "kind": "feature", "parent": "feat:ph-measurement", "board": None,
                                       "x": core["x"] + pad, "y": sy, "w": core["w"] - 2 * pad, "h": row_h})
        g["features"].append({"id": sid, "aliases": [], "name": "Stage %d of the front end" % (s + 1), "purpose": "", "kind": "product",
                              "parent": "feat:ph-measurement", "prov": "engineer-confirmed", "status": "confirmed", "basis": [], "cites": [],
                              "modules": [], "dt": [], "requirements": [], "externals": [], "children": [], "groups": [], "served_by": [],
                              "roll": {"mis": 0, "unv": 0, "info": 0, "proposed": 0, "not_grouped": 0, "parts": 0, "groups": per, "test_points": 0},
                              "worst": "ok", "confirm_cmd": None, "tier": ph["tier"]})
        ph["children"].append(sid)
        for k in range(per):
            gid = "grp:main:synth-%d-%d" % (s + 1, k + 1)
            g["map"]["footprints"].append({"id": gid, "kind": "group", "parent": sid, "board": "main",
                                           "x": core["x"] + pad + 8.0 + k * (gw + 6.0), "y": sy + 30.0, "w": gw, "h": row_h - 38.0})
            g["groups"].append({"id": gid, "aliases": [], "name": "Synthetic circuit %d.%d" % (s + 1, k + 1), "purpose": "", "prov": "engineer-confirmed",
                                "status": "confirmed", "board": "main", "members": [], "ports": [], "internal_nets": [], "anchors": [],
                                "home": {"feature": sid, "prov": "engineer-confirmed", "basis": None}, "serves": [], "worst": "ok",
                                "roll": {"mis": 0, "unv": 0, "info": 0, "proposed": 0, "not_grouped": 0, "parts": 0, "groups": 0, "test_points": 0},
                                "confirm_cmd": None, "layout": "packed", "page": None, "stage": [], "enables": [], "unused": False})
    z0 = g["map"]["levels"][0]["planes"]["feat"]["by_tier"]
    z0["core"] = {"draw": ["feature-tile", "feature-link", "chain-ribbon", "periph-block"], "label": ["feature-name", "tier-tag", "chip-label"]}
    return g


def project(tmp: Path):
    fw = tmp / "pl1-fw"
    (fw / "boards").mkdir(parents=True)
    (fw / "boards" / "pl1.dts").write_text("/ {\n};\n")
    git = lambda *a: subprocess.run(["git", "-C", str(fw), *a], check=True, capture_output=True, text=True).stdout.strip()
    git("init", "-q")
    git("add", "-A")
    git("-c", "user.name=t", "-c", "user.email=tetar.gabriel@gmail.com", "commit", "-q", "-m", "pl1")
    head = git("rev-parse", "HEAD")
    pdf = tmp / "doc.pdf"
    drive_atlas.one_page_pdf(pdf)
    base = json.loads(V3.read_text())
    variant = copy.deepcopy(base)
    variant["map"]["moved"] = {"mode": "floor", "ids": ["feat:debug"], "reason": "answering a tier question moved Debug into its zone"}
    next(f for f in variant["map"]["footprints"] if f["id"] == "feat:debug")["card"] = True
    next(f for f in variant["features"] if f.get("requirements"))["requirements"][0]["historic"] = True
    drawer = variant["map"]["drawer"]
    variant["map"]["origin"] = {"x": drawer["x"] + drawer["w"] + 40.0, "y": drawer["y"], "entity": "grp:main:mcu-core", "tile": None, "rung": 3,
                                "reason": "no features file: the MCU's group has no feature to stand in", "faces": [], "unused": 0}
    variant["map"]["footprints"].append({"id": "map:origin", "kind": "origin-card", "parent": None, "board": None,
                                         "x": variant["map"]["origin"]["x"], "y": variant["map"]["origin"]["y"], "w": 300.0, "h": 90.0})
    proposed = next(l for l in variant["map"]["lenses"] if l["id"] == "proposed")
    proposed["marks"].append(variant["map"]["links"][0]["id"])
    future = copy.deepcopy(base)
    future["schema"] = 4
    atlases = {
        "head": (head[:12], base),
        "variant": ("0000000000a2", variant),
        "synth": ("0000000000a3", big_core(base)),
        "future": ("0000000000a4", future),
        "v2": ("0000000000a5", json.loads(V2.read_text())),
        "walk": ("0000000000a6", with_walk_rows(base)),
        "changed": ("0000000000a7", with_changes(base, "pl1@" + head[:12])),
    }
    ids = {}
    for k, (commit, g) in atlases.items():
        aid = "pl1@" + commit
        g = copy.deepcopy(g)
        g["atlas"], g["commit"] = aid, (head if k == "head" else commit)
        for d in g.get("docs", {}).values():
            d["pdf"] = str(pdf)
        atl = fw / "embarch" / "atlas" / "atlases" / aid
        atl.mkdir(parents=True)
        (atl / "graph.json").write_text(json.dumps(g))
        (atl / "atlas.json").write_text(json.dumps({"id": aid, "target": "pl1", "board": "pl1", "commit": g["commit"],
                                                    "created": "2026-12-0%dT00:00:00Z" % (6 if k == "head" else 1), "build": {}}))
        ids[k] = aid
    return fw, ids, base, atlases["synth"][1], variant, atlases["walk"][1], atlases["changed"][1]


MOVE_KEY = {"Enter": "down", "Escape": "up", "[": "below", "]": "above", ".": "next", ",": "prev", "b": "beside",
            "ArrowLeft": "w", "ArrowRight": "e", "ArrowUp": "n", "ArrowDown": "s"}
WALK_START = "feat:ph-measurement"
WALK_KEYS = ["Enter", "ArrowRight", ".", ",", ",", "b", "Escape", "ArrowRight", "ArrowLeft", "Escape"]


def ptr(addr, label, mark=""):
    return [addr, label, mark]


def row(label, kind, tier, feature, up, **moves):
    r = {"label": label, "mark": "", "kind": kind, "at": {"tier": tier, "feature": feature, "group": None, "plane": None, "stage": None, "grid": None},
         "up": up, "down": [], "above": [], "below": [], "next": [], "prev": [], "beside": [], "flags": [], "w": None, "e": None, "n": None, "s": None}
    r.update(moves)
    return r


def with_walk_rows(g):
    g = copy.deepcopy(g)
    ph, mcu, product = ptr("feat:ph-measurement", "pH measurement"), ptr("feat:mcu-core", "MCU core"), ptr("product", "PL-1 pocket pH logger", "?")
    buf, gain, u5 = ptr("grp:main:probe-buffer", "Probe input buffer"), ptr("grp:main:gain-filter", "Gain and filter", "?"), ptr("grp:main:u5", "U5 REF3025", "?")
    adc = ptr("periph:ADC1", "ADC1")
    g["near"].setdefault("product", row("PL-1", "product", None, None, [], down=[ph, mcu]))
    g["near"].setdefault("origin", row("MCU core", "origin", "platform", "feat:mcu-core", [mcu], w=ph, e=ptr("feat:log-storage", "Log storage", "?")))
    g["near"].update({
        "feat:ph-measurement": row("pH measurement", "feature", "core", "feat:ph-measurement", [ptr("tier:core", "Core")], down=[buf, gain, u5], e=mcu, s=ptr("feat:charging", "Charging")),
        "tier:core": row("Core", "tier", "core", None, [product], down=[ph, ptr("feat:log-storage", "Log storage", "?")]),
        "grp:main:probe-buffer": row("Probe input buffer", "group", "core", "feat:ph-measurement", [ph], down=[ptr("hw:main:U3", "U3")], e=gain, next=[gain], beside=[u5]),
        "grp:main:gain-filter": row("Gain and filter", "group", "core", "feat:ph-measurement", [ph], w=buf, e=adc, next=[adc], prev=[buf]),
        "grp:main:u5": row("U5 REF3025", "group", "core", "feat:ph-measurement", [ph], down=[ptr("hw:main:U5", "U5")], beside=[buf], next=[buf, gain]),

        "periph:ADC1": row("ADC1", "periph", "platform", "feat:mcu-core", [mcu], below=[ptr("pin:PA0", "PA0")], above=[ptr("code:fw:drivers/adc_afe", "drivers/adc_afe")],
                           prev=[gain], w=gain),
        "feat:mcu-core": row("MCU core", "feature", "platform", "feat:mcu-core", [ptr("tier:platform", "Platform")], down=[ptr("grp:main:mcu-core", "MCU U1")], w=ph,
                             e=ptr("feat:log-storage", "Log storage", "?")),
        "tier:platform": row("Platform", "tier", "platform", None, [product]),
    })
    return g


def table_walk(near, start, keys):
    seen, cur = [start], start
    for k in keys:
        r = near.get(cur)
        v = r.get(MOVE_KEY[k]) if r else None
        ps = [] if not v else [v] if isinstance(v[0], str) else v
        if ps and ps[0][0] == "product":
            cur = None
        elif ps:
            cur = ps[0][0]
        if MOVE_KEY[k] == "up" and ps and cur and cur.startswith("tier:"):
            cur = None
        seen.append(cur)
    return seen


GHOST = "grp:main:u9"


def with_changes(g, base_id):
    g = copy.deepcopy(g)
    sense = next(x for x in g["groups"] if x["id"] == "grp:main:charge-sense")
    next(m for m in sense["members"] if m["id"] == "hw:main:R17")["changed"] = [{"field": "value", "was": "20 mΩ", "now": "25 mΩ"}]
    charging = next(f for f in g["map"]["footprints"] if f["id"] == "feat:charging")
    g["map"]["footprints"].append({"id": GHOST, "kind": "group", "parent": "feat:charging", "board": "main",
                                   "x": charging["x"] + charging["w"] - 240.0, "y": charging["y"] + 60.0, "w": 220.0, "h": 150.0, "ghost": True})
    g["changes"] = {"base": base_id, "warnings": [], "entities": {
        "hw:main:R17": {"kind": "changed", "was": {"value": "20 mΩ"}, "now": {"value": "25 mΩ"}, "why": None},
        "grp:main:j5": {"kind": "moved", "was": "feat:debug", "now": None, "why": "the driver code:fw:drivers/expansion is not in this build"},
        "feat:log-storage": {"kind": "changed", "was": {"tier": "transport"}, "now": {"tier": "core"}, "why": "made_at moved to store"},
        "net:main:VREF_2V5": {"kind": "renamed", "was": "net:main:VREF_RAW", "now": "net:main:VREF_2V5", "why": None},
        GHOST: {"kind": "removed", "was": "Old charge LED", "now": None, "why": "its parts left the board"},
    }}
    return g


def overlaps(rects):
    return [(i, j) for i in range(len(rects)) for j in range(i) if rects[i][0] < rects[j][2] - 1 and rects[j][0] < rects[i][2] - 1
            and rects[i][1] < rects[j][3] - 1 and rects[j][1] < rects[i][3] - 1]


def main() -> int:
    tmp = Path(tempfile.mkdtemp(prefix="atlas-organizer-drive-"))
    fw, ids, g, synth, variant, walked, changed = project(tmp)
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
            time.sleep(0.8)

        def state():
            return js("return window.__atlas.map()")

        def shown(sel):
            return js("return [...document.querySelectorAll(arguments[0])].filter(e => getComputedStyle(e).display !== 'none' && e.getClientRects().length).length", [sel])

        def boxes(sel):
            return js("return [...document.querySelectorAll(arguments[0])].filter(e => getComputedStyle(e).display !== 'none' && e.getClientRects().length).map(e => { var r = e.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; })", [sel])

        def open_atlas(aid):
            js("var p=document.getElementById('atlas-pick'); p.value=arguments[0]; p.dispatchEvent(new Event('change'))", [aid])
            wait("return window.__atlas.state().atlas === arguments[0] && window.__atlas.map() ? 1 : 0".replace("arguments[0]", json.dumps(aid)))
            settle()

        rq("POST", b + "/url", {"url": UI + "/#atlas"})
        st = wait("return window.__atlas && window.__atlas.map() ? window.__atlas.map() : null")
        settle()
        st = state()
        fpm = {f["id"]: f for f in g["map"]["footprints"]}
        tops = [f for f in g["map"]["footprints"] if f["kind"] == "feature" and not f["parent"]]
        v = st["view"]
        outside = [f["id"] for f in tops if not (f["x"] >= v["x"] and f["y"] >= v["y"] and f["x"] + f["w"] <= v["x"] + v["w"] and f["y"] + f["h"] <= v["y"] + v["h"])]
        check("a schema-3 atlas opens on map.home, with every top-level tile in view", st["schema"] == 3 and st["stop"] == "home" and not outside, (st["stop"], outside))
        zones = [z for z in g["map"]["zones"] if z["w"] > 0 and z["h"] > 0]
        heads = js("return [...document.querySelectorAll('.mp-zl')].map(e => [e.dataset.zone, e.textContent])")
        check("every zone with tiles has a heading, with its count of drafted tiers",
              sorted(h[0] for h in heads) == sorted(z["id"] for z in zones)
              and all((str(z["drafted"]) + " drafted" in dict(heads)[z["id"]]) == (z["drafted"] > 0) for z in zones), heads)
        core_tiles = [f["id"] for f in tops if f.get("tier") == "core"]
        tags = js("return [...document.querySelectorAll('.mp-fl.tier-core:not(.sub) .mp-tier')].filter(e => getComputedStyle(e).display !== 'none').map(e => e.textContent)")
        check("each core tile's head carries its tier tag, drafted ones marked", len(tags) == len(core_tiles) and all(t.endswith("?") for t in tags), tags)
        sw = lambda fid: js("return parseFloat(getComputedStyle(document.querySelector('.mp-f[data-id=\"'+arguments[0]+'\"] > .mp-f-rect')).strokeWidth)", [fid])
        power = next(f["id"] for f in tops if f.get("tier") == "power")
        check("the core tiles have the heavy outline", all(sw(c) > sw(power) for c in core_tiles), [sw(c) for c in core_tiles] + [sw(power)])
        origin = g["map"]["origin"]
        check("the origin tile keeps its own outline and the origin is marked at its top-left",
              js("return !!document.querySelector('.mp-f.origin[data-id=\"'+arguments[0]+'\"] .mp-f-origin')", [origin["tile"]])
              and js("var m=document.querySelector('.mp-origin-mark'); return m && m.getAttribute('transform')") == "translate(%.1f,%.1f)" % (origin["x"], origin["y"]))
        names = boxes(".mp-gl:not(.xs) .mp-gl-tab")
        core_groups = [x["id"] for x in g["groups"] if fpm.get(x["id"]) and fpm[x["id"]]["parent"] in core_tiles]
        drawn = js("return [...document.querySelectorAll('.mp-gl')].filter(e => !e.classList.contains('xs') && getComputedStyle(e.querySelector('.mp-gl-tab')).display !== 'none').length")
        heights = js("return [...document.querySelectorAll('.mp-gl .mp-gl-tab .mp-name')].filter(e => getComputedStyle(e).display !== 'none' && e.getClientRects().length).map(e => e.getBoundingClientRect().height)")
        check("at home the core's group names are drawn, none overlapping, each at least 11 px high",
              drawn >= len(core_groups) and not overlaps(names) and heights and min(heights) >= 11, (drawn, len(core_groups), overlaps(names), heights and min(heights)))
        power_groups = [x["id"] for x in g["groups"] if fpm.get(x["id"]) and fpm[x["id"]]["parent"] in [f["id"] for f in tops if f.get("tier") == "power"]]
        visible_power = js("return arguments[0].filter(id => { var e=document.querySelector('.mp-g[data-id=\"'+id+'\"] > .mp-g-rect'); return e && getComputedStyle(e).display !== 'none'; })", [power_groups])
        check("a power tile's groups are not drawn at the first screen", power_groups and not visible_power, visible_power)
        chips = sum(len(c["chips"]) for c in g["map"]["chains"])
        breaks = sum(len(c["breaks"]) for c in g["map"]["chains"])
        check("the chain ribbon has one chip per stage and a mark at each missing hop",
              shown(".mp-chip-b") == chips and shown(".mp-chain-break") == breaks, (shown(".mp-chip-b"), shown(".mp-chain-break")))
        check("a proposed chain is drawn dashed",
              js("return getComputedStyle(document.querySelector('.mp-chain .mp-chain-seg:not(.break)')).strokeDasharray") not in ("none", ""))
        blocks = [f for f in g["map"]["footprints"] if f["kind"] == "periph"]
        in_core = [f["id"] for f in blocks if f["parent"] in core_tiles]
        check("a peripheral dedicated to a core feature is a block inside its tile",
              in_core and all(js("var e=document.querySelector('.mp-p[data-id=\"'+arguments[0]+'\"]'); return !!e && getComputedStyle(e).display !== 'none'", [i]) for i in in_core), in_core)
        faces = origin["faces"]
        check("the origin tile has a face for every peripheral in use", shown(".mp-face") == len(faces))
        face = faces[0]
        js("var f=document.querySelector('.mp-face[data-face=\"'+arguments[0]+'\"]'); var r=f.getBoundingClientRect(); f.dispatchEvent(new MouseEvent('click', {bubbles: true, clientX: r.x + 2, clientY: r.y + 2}))", [face["block"]])
        settle()
        check("a click on a face selects its peripheral block", state()["sel"] == face["block"], state()["sel"])
        check("and the panel lists the features it serves",
              js("return [...document.querySelectorAll('#atlas-inspector .mp-serves .at-link')].map(e => e.dataset.go)") == [u["feature"] for u in [
                  {"feature": f["id"]} for f in g["features"] for p in f.get("peripherals", []) if p["id"] == face["periph"]]])
        js("window.__atlas.key('f')")
        settle()
        st = state()
        core = g["map"]["core"]
        v = st["view"]
        check("f goes to the core", st["stop"] == "core" and v["w"] < g["map"]["home"]["w"] and v["x"] <= core["x"] and v["x"] + v["w"] >= core["x"] + core["w"], st["stop"])
        js("window.__atlas.key('f')")
        settle()
        check("and f again comes home", state()["stop"] == "home")
        js("window.__atlas.select(null)")
        settle()
        h4 = js("return [...document.querySelectorAll('#atlas-inspector .at-sec h4')].map(e => e.textContent)")
        want = [s["title"] for s in g["map"]["panel"] if s["kind"] != "purpose"]
        purpose = next(s for s in g["map"]["panel"] if s["kind"] == "purpose")
        check("the panel opens with the purpose, then the tiers in the served order",
              h4 and h4[0] == purpose["title"] and [t for t in h4 if t in want] == want, h4)
        q = g["story"]["questions"]
        story_text = js("return document.querySelector('#atlas-inspector .mp-story').textContent")
        check("with the story's state, its open questions and the commands to copy",
              ((str(q["open"]) + " question") in story_text) == bool(q["open"])
              and js("return [...document.querySelectorAll('#atlas-inspector .mp-story code')].map(e => e.textContent)") == [c for c in [q["cmd"] if q["open"] else None, g["story"]["confirm_cmd"]] if c], story_text)
        check("the feature slab carries the story line", "story" in js("return document.querySelector('.mp-slab[data-plane=\"feat\"] .mp-slab-story').textContent"))
        drawer_chip = next(f for f in g["map"]["footprints"] if f.get("chip"))
        check("an empty drawer strip is a one-line chip", js("return !!document.querySelector('.mp-f.strip.oneline[data-id=\"'+arguments[0]+'\"]')", [drawer_chip["id"]]))
        moved = g["map"]["moved"]
        check("one notice from map.moved, none when nothing moved",
              shown(".atlas-moved") == (0 if moved["mode"] == "none" else 1)
              and (moved["mode"] == "none" or (moved["reason"] or "") in js("return document.querySelector('.atlas-moved').textContent")))


        js("location.hash = '#atlas?focus=feat:debug&atlas=' + arguments[0]", [ids["variant"]])
        wait("return window.__atlas.state().atlas === %s ? 1 : 0" % json.dumps(ids["variant"]))
        settle()
        st = state()
        check("a link that names another atlas opens that atlas, then its focus", js("return window.__atlas.state().atlas") == ids["variant"] and st["sel"] == "feat:debug", st["sel"])
        check("one notice says what moved since the last build",
              shown(".atlas-moved") == 1 and variant["map"]["moved"]["reason"] in js("return document.querySelector('.atlas-moved').textContent"))
        check("a feature with no hardware is a card, and its panel says so",
              js("return !!document.querySelector('.mp-f.nohw[data-id=\"feat:debug\"]')") and "No circuit group" in js("return document.getElementById('atlas-inspector').textContent"))
        js("window.__atlas.go(arguments[0])", [next(f["id"] for f in variant["features"] if f.get("requirements"))])
        settle()
        check("a requirement link from a history section is struck through",

              js("var e=document.querySelector('#atlas-inspector .mp-req.historic .mp-req-text'); return e && getComputedStyle(e).textDecorationLine") == "line-through")
        js("window.__atlas.go('map:origin')")
        settle()
        card = js("var e=document.querySelector('.mp-fl.ocard'); return e ? e.textContent : ''")
        check("a rung-3 origin is a card that names the MCU and says why", js("return !!document.querySelector('.mp-f.ocard[data-id=\"map:origin\"]')")
              and variant["map"]["origin"]["reason"] in card and state()["sel"] == "map:origin" and "rung" in js("return document.getElementById('atlas-inspector').textContent"), card)
        link_id = variant["map"]["links"][0]["id"]
        js("window.__atlas.select(null); window.__atlas.key('u')")
        settle()
        check("Hide unconfirmed hides a link the proposed lens marks by its id",
              js("var e=document.querySelector('.mp-link[data-link=\"0\"]'); return e && getComputedStyle(e).display") == "none", link_id)
        js("window.__atlas.key('u')")
        js("location.hash = '#atlas?focus=feat:debug&atlas=pl1@0000000000ff'")

        settle()
        note = js("var n=document.getElementById('route-note'); return n && !n.hidden ? n.textContent : ''")
        check("a link to an atlas the project lacks says so and stays", "pl1@0000000000ff" in note and js("return window.__atlas.state().atlas") == ids["variant"], note)

        open_atlas(ids["synth"])
        st = state()
        synth_core = [f["id"] for f in synth["map"]["footprints"] if f["kind"] == "group" and f["parent"].startswith("feat:stage-")]
        drawn_blocks = js("return arguments[0].filter(id => { var e=document.querySelector('.mp-g[data-id=\"'+id+'\"] > .mp-g-rect'); return e && getComputedStyle(e).display !== 'none'; }).length", [synth_core])
        sub_names = boxes(".mp-fl.feat.sub:not(.xs) .mp-name")
        sub_h = js("return [...document.querySelectorAll('.mp-fl.feat.sub .mp-name')].filter(e => getComputedStyle(e).display !== 'none' && e.getClientRects().length).map(e => e.getBoundingClientRect().height)")
        check("a 60-group core opens on its sub-feature tiles, as its budget says, not on 60 blocks",
              len(synth_core) == SYNTH_CORE_GROUPS and drawn_blocks == 0 and len(sub_names) == SYNTH_SUBS, (drawn_blocks, len(sub_names)))
        check("and those names do not overlap and are at least 11 px high", not overlaps(sub_names) and sub_h and min(sub_h) >= 11, (overlaps(sub_names), sub_h))
        v = st["view"]
        tops_s = [f for f in synth["map"]["footprints"] if f["kind"] == "feature" and not f["parent"]]
        check("and every top-level tile is still in view", all(f["x"] >= v["x"] and f["y"] >= v["y"] and f["x"] + f["w"] <= v["x"] + v["w"] and f["y"] + f["h"] <= v["y"] + v["h"] for f in tops_s))

        open_atlas(ids["walk"])
        js("window.__atlas.select(null)")
        js("window.__atlas.key('ArrowRight')")
        settle()
        check("with nothing selected, an arrow leaves the origin by its row", state()["sel"] == walked["near"]["origin"]["e"][0], state()["sel"])
        js("window.__atlas.go(arguments[0])", [WALK_START])
        settle()
        visited = [state()["sel"]]
        for k in WALK_KEYS:
            js("window.__atlas.key(arguments[0])", [k])
            settle()
            visited.append(state()["sel"])
        want = table_walk(walked["near"], WALK_START, WALK_KEYS)
        check("a scripted key walk visits what the neighbour table says, move for move", visited == want, list(zip(["start"] + WALK_KEYS, visited, want)))
        check("Esc out of a top-level tile climbs past its tier to the whole floor", visited[-1] is None and state()["stop"] == "home", state()["stop"])
        js("window.__atlas.go('grp:main:gain-filter')")
        settle()
        crumbs = js("return [...document.querySelectorAll('#atlas-crumbs .mp-crumb')].map(e => e.textContent)")
        check("the breadcrumb is the up chain, an address the map cannot draw shown as text",
              crumbs == [g["product"]["name"], "Core", "pH measurement", next(x["name"] for x in g["groups"] if x["id"] == "grp:main:gain-filter")]
              and js("return [...document.querySelectorAll('#atlas-crumbs .mp-crumb.loose')].map(e => e.textContent)") == ["Core"], crumbs)

        js("window.__atlas.go('periph:ADC1')")
        settle()
        core = js("return [...document.querySelectorAll('#atlas-core .mp-core-chip')].map(e => e.dataset.core)")
        check("the core sample is the below chain, the containers and the above chain", core == ["pin:PA0", "periph:ADC1", "feat:mcu-core", "code:fw:drivers/adc_afe"]
              or sorted(core) == sorted(["pin:PA0", "periph:ADC1", "feat:mcu-core", "code:fw:drivers/adc_afe"]), core)
        js("window.__atlas.key('[')")
        settle()
        check("[ follows below", state()["sel"] == "pin:PA0", state()["sel"])
        js("window.__atlas.go('grp:main:u5'); window.__atlas.key('ArrowUp')")
        settle()
        hint = js("var h=document.querySelector('.atlas-hint'); return h && !h.hidden ? h.textContent : ''")
        check("a move the table does not hold says so and stays", state()["sel"] == "grp:main:u5" and "north" in hint, hint)

        open_atlas(ids["changed"])
        pick = lambda aid: js("var s=document.querySelector('#atlas-elev .mp-changed-pick'); s.value=arguments[0]; s.dispatchEvent(new Event('change', {bubbles: true})); return s.value", [aid])
        check("an atlas with changes opens with the changed view off and its ghost hidden",
              state()["changed"] is None and shown(".mp-ghost") == 0 and js("return !!document.querySelector('#atlas-elev .mp-changed-pick')"))
        pick(ids["head"])
        settle()
        ents = changed["changes"]["entities"]
        drawn_ids = sorted(k for k in ents if any(f["id"] == k for f in changed["map"]["footprints"]))
        lit = sorted(set(js("return [...document.querySelectorAll('#atlas-map .lm-changed[data-id]')].map(e => e.dataset.id)")))
        chip = js("var c=document.querySelector('.mp-lens.lens-k-changed'); return c ? [c.classList.contains('on'), c.querySelector('b').textContent] : null")
        check("picking the base turns on the changed lens, and it marks exactly the entities of changes", state()["changedOn"] and lit == drawn_ids and chip == [True, str(len(ents))], (lit, drawn_ids, chip))
        hidden_at_home = shown(".mp-ghost[data-id=\"%s\"]" % GHOST) == 0
        js("window.__atlas.go('feat:charging')")
        settle()
        check("the removed group is a ghost at its old place, dashed and struck, drawn where its tile draws its groups",
              hidden_at_home and

              shown(".mp-ghost[data-id=\"%s\"]" % GHOST) == 1 and js("return !!document.querySelector('.mp-ghost[data-id=\"%s\"] .mp-ghost-strike')" % GHOST)
              and js("return getComputedStyle(document.querySelector('.mp-ghost[data-id=\"%s\"] .mp-ghost-rect')).strokeDasharray" % GHOST) not in ("none", ""))
        js("window.__atlas.go('grp:main:j5')")
        settle()
        first = js("var r=document.querySelector('#atlas-inspector .mp-rung'); return r ? [r.dataset.rung, r.textContent] : null")
        debug_name = next(f["name"] for f in changed["features"] if f["id"] == "feat:debug")
        check("the why panel opens with the changed rung: was, now and the reason", first and first[0] == "changed" and debug_name + " → none" in first[1] and "drivers/expansion" in first[1], first)

        js("window.__atlas.go('grp:main:charge-sense')")
        settle()
        badge = js("return [...document.querySelectorAll('#atlas-inspector .mp-wn')].map(e => e.textContent)")
        check("a member whose value changed carries its was → now badge", badge == ["value 20 mΩ → 25 mΩ"], badge)
        js("window.__atlas.go(arguments[0])", [GHOST])
        settle()
        check("a ghost selects as what was removed, and why", state()["sel"] == GHOST and "its parts left the board" in js("return document.getElementById('atlas-inspector').textContent"))
        pick(ids["changed"])
        settle()
        msg = js("var m=document.querySelector('#atlas-elev .mp-changed-state'); return m ? m.textContent : ''")
        check("picking the atlas against itself shows no change", "no change" in msg and not state()["changedOn"] and shown(".mp-ghost") == 0, msg)
        pick(ids["v2"])
        settle()
        msg = js("var m=document.querySelector('#atlas-elev .mp-changed-state'); return m ? m.textContent : ''")
        check("picking an atlas it holds no changes against prints the command that makes them", "join --base " + ids["v2"] in msg, msg)

        open_atlas(ids["v2"])

        st = state()
        check("a schema-2 atlas still draws as before: no zone, no ribbon, f fits the floor",
              st["schema"] == 2 and st["stop"] is None and shown(".mp-zl") == 0 and shown(".mp-chain") == 0 and shown("#atlas-map .mp-f.feat") >= 1, st["schema"])
        js("window.__atlas.key('ArrowRight')")
        hint = js("var h=document.querySelector('.atlas-hint'); return h && !h.hidden ? h.textContent : ''")
        check("on a schema-2 atlas the arrows say there is no neighbour table", "no neighbour table" in hint and state()["sel"] is None, hint)


        js("var p=document.getElementById('atlas-pick'); p.value=arguments[0]; p.dispatchEvent(new Event('change'))", [ids["future"]])
        refusal = wait("var e=document.getElementById('atlas-empty'); return e.style.display !== 'none' && e.textContent ? e.textContent : null")
        check("a schema-4 file is refused with one sentence", bool(refusal) and "schema 4" in refusal and refusal.count(".") <= 2 and not js("return window.__atlas.map()"), refusal)
        check("nothing threw", js("return window.__pwned === undefined"))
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
