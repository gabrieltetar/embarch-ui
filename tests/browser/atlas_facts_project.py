"""The made-up project drive_atlas_facts.py asks: a firmware repo with a 1.0 atlas, its documents real PDFs.

Run with embarch-atlas's Python, its `src` and `tests` on PYTHONPATH (the facts are its brinewatch fixture, all invented):

    python3 atlas_facts_project.py <an empty folder>

It prints one JSON line: `fw` the open project, `moved` a worktree at a commit no store is of, `draft` the open draft's id.
"""
import json
import subprocess
import sys
from pathlib import Path

import pymupdf

import factstore_fixture as fx
import serve_calls as sc
from embarch_atlas import relay
from embarch_atlas.factstore import store as st
from embarch_atlas.factstore import waivers
from states_fixture import rehash
from test_serve_crossing import NETS, PAIRS, pair, shifter

BEACON = "".join(f"/* line {n} */\n" for n in range(1, 27)) + """// blink the lamp at 2 Hz
#include "lamp.h"

int beacon_start(void) {
	if (!device_is_ready(lamp.port)) return -ENODEV;
	gpio_pin_configure_dt(&lamp, GPIO_OUTPUT_INACTIVE);
	/* <img src=x onerror="window.pwned=1"> */
	TIM3->PSC = 15999;
	return 0;
}
"""
SAID = {"by": "Ada", "on": "2031-05-06", "text": "the sheet is right, order 330 <b>now</b>"}


def pdf(title: str, pages: int) -> bytes:
    doc = pymupdf.open()
    for n in range(1, pages + 1):
        p = doc.new_page(width=595, height=420)
        p.draw_rect(pymupdf.Rect(20, 20, 575, 400))
        p.insert_text((40, 60), f"{title}, page {n}", fontsize=18)
        p.insert_text((40, 90), "an invented document", fontsize=11)
    return doc.tobytes()


def make(top: Path) -> dict:
    sc.FILES["app/src/beacon.c"] = BEACON
    more = shifter([pair("A1", "B1", when="OE = high"), PAIRS[1]], nets=NETS)
    repo = top / "fw"
    for rel, text in sc.FILES.items():
        (repo / rel).parent.mkdir(parents=True, exist_ok=True)
        (repo / rel).write_text(text)
    sc.git(top, "init", "-q", str(repo))
    sc.git(repo, "add", *sc.FILES)
    sc.git(repo, "commit", "-qm", "fixture")
    (repo / ".git" / "info" / "exclude").write_text("embarch/\nhardware/\n")
    m, sources, facts = fx.parts(label=sc.git(repo, "rev-parse", "HEAD")[:12])
    for src in sources:
        if src["kind"] == "file" and src.get("root") == "fw" and src["path"] in sc.FILES:
            src["version"] = sc.file_hash(repo / src["path"])
        if src["kind"] == "document":
            path = repo / src["path"]
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(pdf(src["id"], 40) if path.suffix.lower() == ".pdf" else
                             "".join(f"line {n},an invented part\n" for n in range(1, 30)).encode())
            src.update(root="fw", version=sc.file_hash(path))
    for f in facts:
        if f["a"] == "pad:hull:U4:7":
            f["prov"] = "proposed"
    atlas = repo / "embarch" / "atlas"
    fx.written(atlas / "states" / fx.STORE_NAME, m, rehash(sources), facts + more)
    netlist = {"board": "hull", "source": {"file": "hull-schematic-A.pdf", "sha256": "ab" * 32}, "counts": {"geometry": {"pins_disputed": 1}},
               "components": {"U4": {"mpn": "LPS22HBTR", "pages": [3], "pins": {
                   "7": {"name": "INT_DRDY", "net": "SENSE_INT", "outline_net": "LAMP_EN", "disputed": True, "crosscheck": "disagree"}}}},
               "nets": {"SENSE_INT": {"pins": ["U4-7"]}}}
    (atlas / "boards" / "hull").mkdir(parents=True)
    (atlas / "boards" / "hull" / "netlist.json").write_text(json.dumps(netlist))
    store = relay.newest(atlas)
    draft = relay.draft(atlas, {"claim": {"subject": "part:hull:R7", "predicate": "pulls", "object": "net:hull:LAMP_EN"},
                                "cites": [{"src": "src:doc:hull-schematic-a", "page": 3}], "why": "the sheet draws it so", "by": "a model"})
    waivers.waive(atlas, store, {"finding": f"bom-vs-schematic:value|{fx.BASE}|part:hull:R7", **SAID})
    held = next(atlas.rglob("waivers*"))
    held.write_text(held.read_text().replace(st.digest(st.canon(store.get("bom:hull:R7")["v"])), "0" * 64))
    waivers.waive(atlas, store, {"finding": f"pin-label-vs-net|{fx.BASE}|use:app:pin:PB3#function", **SAID, "verdict": "wrong"})
    relay.answer(atlas, {"kind": "confirm", "fact": ["use:probe:pin:PA5#speed"], **SAID})
    moved = top / "moved"
    sc.git(repo, "worktree", "add", "-q", "-b", "elsewhere", str(moved))
    (moved / "app/src/sense.c").write_text("int sense2;\n")
    sc.git(moved, "commit", "-qam", "another state")
    return {"fw": str(repo), "moved": str(moved), "draft": draft}


if __name__ == "__main__":
    print(json.dumps(make(Path(sys.argv[1]).resolve())))
