"""Work in flight on the Atlas tab, and a link that names another project's atlas, in a real browser.

Brings its own project: a throwaway git repo and an `embarch/atlas/` holding the PL-1 schema-3 fixture with the
store-to-send hop broken, plus a `flight.json` (embarch-atlas's work-in-flight ledger) whose branch closes that break by
text. Checks what `cargo test` cannot see: the hatched hop spans the break and the break mark stays under it, the ghost
module sits in its feature's tile, the lens is on and can be turned off, the panel lists what is in flight, a link with
`flight=` turns the lens on, the page with no `flight.json` draws none of it, and a link naming an atlas of another
project leaves the tab where it is with one notice.

    cargo build --release
    geckodriver --port 4444 &
    python3 tests/browser/drive_atlas_flight.py
"""
import copy, json, os, subprocess, sys, tempfile, time, urllib.error, urllib.request
import addr
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import drive_atlas

REPO = Path(__file__).resolve().parents[2]
BIN = os.environ.get("EMBARCH_UI_BIN", str(REPO / "target" / "release" / "embarch-ui"))
PORT = addr.ui_port(4894)
UI = "http://127.0.0.1:" + PORT
BASE = addr.gecko_url()
V3 = REPO / "tests" / "fixtures" / "atlas" / "pl1" / "graph.v3.json"
REF = "flight:feature-log-sync"
GHOST = "code:fw:apps/pl1/src/log_sync.c"

rq = drive_atlas.rq
fails = []


def check(name, cond, extra=""):
    print(("PASS  " if cond else "FAIL  ") + name + (("  — " + str(extra)) if extra else ""))
    if not cond:
        fails.append(name)


def broken(g):
    g = copy.deepcopy(g)
    ch = g["map"]["chains"][0]
    ch["breaks"] = [5]
    for c in ch["chips"]:
        if c["stage"] == 5:
            c["hop"] = None
    return g


def flight_doc(g, aid):
    chips = {c["stage"]: c for c in g["map"]["chains"][0]["chips"]}
    a, b = chips[4], chips[5]
    y = a["y"] - 12
    tile = next(f for f in g["map"]["footprints"] if f["id"] == "feat:log-storage")
    gx, gy = tile["x"] + 22, tile["y"] + tile["h"] - 30
    row = {"id": REF, "ref": "feature/log-sync", "aliases": [], "state": "in-flight", "local": True, "tip": "f7f3a0fb157e",
           "was_tip": None, "rebased": False, "base": "84ae2e07ad3f", "ahead": 2, "behind": 0, "last_commit": "2026-11-30",
           "subject": "Notify from the BLE service", "stack_on": None, "upstream_gone": False, "work_item": None, "evidence": "text",
           "built_atlas": None, "errors": [], "counts": {"product": 3}, "files": [], "files_more": 0,
           "entities": [{"id": GHOST, "kind": "module", "name": "log_sync.c", "change": "added", "class": "product",
                         "feature": "feat:log-storage", "evidence": "text", "gate": None, "basis": "apps/pl1/src/log_sync.c", "also_on": []}],
           "links": [], "closes": [{"chain": g["map"]["chains"][0]["id"], "stage": 5, "from": "feat:log-storage", "to": "feat:ble-link",
                                    "label": "store ⌿ send", "evidence": "link", "basis": "log_sync.c includes logstore.h and ble_svc.h"}]}
    return {"schema": 1, "atlas": aid, "commit": "84ae2e07ad3f", "commit_on_trunk": True, "commit_ref": None, "trunk": None,
            "refs_key": "sha256:" + "0" * 64, "read": "2026-12-06T14:02:11Z", "note": "read from text", "config": {"exclude": [], "dormant_days": 60, "max_refs": 12},
            "counts": {"refs": 1, "built": 0, "landed-unbuilt": 0, "landed": 0, "skipped": 0, "duplicate": 0, "dormant": 0, "in-flight": 1},
            "refs": [row], "landed_unbuilt": [], "skipped": [], "dormant": [], "landed": [], "more": 0, "more_refs": [], "answers": {},
            "lens": {"on": True, "count": 1, "marks": [GHOST], "reason": "a branch would close a break in a chain"},
            "strips": [], "marks": [],
            "ghosts": [{"id": GHOST, "kind": "module", "in": "feat:log-storage", "x": gx, "y": gy, "w": 96.0, "h": 14.0,
                        "name": "log_sync.c", "ref": REF, "chip": "log-sync", "gate": "off by default"}],
            "hops": [{"chain": g["map"]["chains"][0]["id"], "stage": 5, "ref": REF, "chip": "log-sync", "evidence": "link", "answered": False,
                      "pts": [[a["x"] + a["w"], y], [b["x"], y]], "mid": [(a["x"] + a["w"] + b["x"]) / 2, y]}],
            "near": {"feat:log-storage": {"flight": [[GHOST, "log_sync.c (feature/log-sync)", "⇡"]]},
                     GHOST: {"label": "log_sync.c", "kind": "module", "feature": "feat:log-storage", "up": [["feat:log-storage", "Log storage", ""]],
                             "flight": [[REF, "feature/log-sync", "⇡"]]}},
            "errors": []}


def project(tmp):
    fw = tmp / "pl1-fw"
    fw.mkdir()
    (fw / "README.md").write_text("PL-1\n")
    git = lambda *a: subprocess.run(["git", "-C", str(fw), *a], check=True, capture_output=True, text=True).stdout.strip()
    git("init", "-q")
    git("add", "-A")
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "pl1")
    head = git("rev-parse", "HEAD")
    aid = "pl1@" + head[:12]
    atl = fw / "embarch" / "atlas" / "atlases" / aid
    atl.mkdir(parents=True)
    g = broken(json.loads(V3.read_text()))
    g["atlas"], g["commit"] = aid, head
    (atl / "graph.json").write_text(json.dumps(g))
    (atl / "atlas.json").write_text(json.dumps({"id": aid, "target": "pl1", "board": "pl1", "commit": head, "created": "2026-12-06T00:00:00Z", "build": {}}))
    (atl / "flight.json").write_text(json.dumps(flight_doc(g, aid), ensure_ascii=False))
    return fw, aid, atl, g


def main() -> int:
    tmp = Path(tempfile.mkdtemp(prefix="atlas-flight-drive-"))
    fw, aid, atl, g = project(tmp)
    cfg = tmp / "ui.toml"
    cfg.write_text('[core]\nbase_url = "http://127.0.0.1:1"\ntoken = "x"\n' f'[study_designer]\nfirmware_repo_path = "{fw}"\n')
    ui = subprocess.Popen([BIN], env={**os.environ, "EMBARCH_UI_CONFIG": str(cfg), "EMBARCH_UI_PORT": PORT},
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    sid = None
    try:
        for _ in range(60):
            try:
                urllib.request.urlopen(UI + "/api/atlas", timeout=2)
                break
            except OSError:
                time.sleep(0.25)
        served = urllib.request.urlopen(UI + "/api/atlas/" + aid + "/flight", timeout=10).read()
        check("GET /api/atlas/{id}/flight serves the file byte for byte", served == (atl / "flight.json").read_bytes())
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
                time.sleep(0.25)
            return None

        def load(hash_="#atlas?view=map"):
            rq("POST", b + "/url", {"url": UI + "/" + hash_})
            return wait("return window.__atlas && window.__atlas.map() ? true : null")

        check("the map opens on the fixture", load())
        hop = js("var p=document.querySelector('.mp-flight-hop .mp-flight-line'); return p ? p.getAttribute('d') : null")
        chips = {c["stage"]: c for c in g["map"]["chains"][0]["chips"]}
        nums = [float(x) for x in __import__("re").findall(r"-?\d+(?:\.\d+)?", hop or "")]
        check("the hatched hop spans the break from the store chip to the send chip",
              nums[:1] == [chips[4]["x"] + chips[4]["w"]] and nums[2:3] == [chips[5]["x"]] and nums[1] == nums[3] < chips[4]["y"], hop)
        check("the break mark of the build is still drawn under it", js("return document.querySelectorAll('.mp-chain-break').length") >= 1)
        check("the hop names its branch", wait("var l=[...document.querySelectorAll('.mp-flight-l.hopchip')]; return l.length && l[0].textContent.indexOf('log-sync')>=0"))
        check("the ghost module sits in its feature's tile, hatched", js("return !!document.querySelector('.mp-flight-ghost[data-id=\"%s\"] rect')" % GHOST))
        check("the lens is on, since a branch closes a break", js("return document.getElementById('atlas-wrap').classList.contains('lens-in-flight')"))
        chip = js("var c=document.querySelector('[data-lens=\"in-flight\"]'); return c ? c.textContent + '|' + c.title : null")
        check("the lens chip counts what is in flight and says when the refs were read", chip and chip.startswith("In flight 1") and "refs read 2026-12-06 14:02" in chip, chip)
        js("document.querySelector('[data-lens=\"in-flight\"]').click()")
        time.sleep(0.3)
        check("turning the lens off hides the overlay", js("return getComputedStyle(document.querySelector('.mp-flight')).display") == "none")
        js("window.__atlas.go('feat:log-storage')")
        sec = wait("var s=document.querySelector('#atlas-inspector .mp-flight-sec'); return s ? s.textContent : null")
        check("the panel lists what is in flight for the feature", sec and "log_sync.c (feature/log-sync)" in sec and "not in the built commit" in sec, sec)
        load("#atlas?focus=" + GHOST + "&flight=feature-log-sync")
        time.sleep(0.8)
        check("a link with flight= turns the lens on", js("return document.getElementById('atlas-wrap').classList.contains('lens-in-flight')"))

        load("#atlas?focus=feat:charging")
        time.sleep(0.6)
        before = js("return window.__atlas.map().sel")
        rq("POST", b + "/url", {"url": UI + "/#atlas?focus=hw:main:TP1&atlas=other@0123456789ab"})
        note = wait("var n=document.querySelector('.route-note, #route-note, .tab-note'); return n && n.textContent.indexOf('another project')>=0 ? n.textContent : null", 6) or \
            js("return document.body.textContent.indexOf('belongs to another project')>=0 ? 'shown' : null")
        check("a link naming another project's atlas says so in one notice", bool(note), note)
        check("and leaves the tab where it was", js("return window.__atlas.map().sel") == before, js("return window.__atlas.map().sel"))
        rq("POST", b + "/url", {"url": UI + "/#atlas?focus=hw:main:TP1&atlas=pl1@0123456789ab"})
        time.sleep(0.8)
        check("a link naming an older atlas of the same project still opens on the entity", js("return window.__atlas.map().sel") == "hw:main:TP1",
              js("return window.__atlas.map().sel"))

        (atl / "flight.json").unlink()
        load("?reload=1#atlas?view=map")
        time.sleep(0.5)
        check("with no flight.json the page draws none of it",
              js("return document.querySelectorAll('.mp-flight, .mp-flight-l, [data-lens=\"in-flight\"]').length") == 0)
        try:
            urllib.request.urlopen(UI + "/api/atlas/" + aid + "/flight", timeout=10)
            check("a missing flight.json is a 404", False)
        except urllib.error.HTTPError as e:
            check("a missing flight.json is a 404", e.code == 404, e.code)
    finally:
        if sid:
            try:
                rq("DELETE", BASE + "/session/" + sid)
            except Exception:
                pass
        ui.kill()
    print("ALL PASS" if not fails else "%d FAILED: %s" % (len(fails), "; ".join(fails)))
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
