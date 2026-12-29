"""The engineer and the agent get the same answer (embarch-atlas's UI_design.md, "The fixed check"), in a real browser.

Twelve questions on the made-up project of atlas_facts_project.py, every lookup among them. Each is put to `embarch-atlas mcp`
as a session puts it, whose reply is text, and to the Atlas tab as an engineer puts it: typed, picked and clicked. Both are read
into one form, the reply from its lines and the tab from what is on the page, and must be equal and in the same order: the call,
each row's address, value, cites, provenance, freshness and image, each walk's hops and steps, the parts it goes through or stops
at, the notes, how the reply ends, the next call, and what the strip says it rests on.

The form is read off the two surfaces alone: neither side is compared with `serve --data`, which the tab is drawn from.

The tab adds to the agent's words in four places, each allowed for by name below: every cite of a finding's side (the agent has
the first of each, and none where a rule did not run); the end of a value cut short; the configurations of a finding that holds in
all of them; and, said to be so on the page, where a walk stops that the text prints without it. The tab joins the pages of the
findings, so it names no weakest source there.

    cargo build --release
    geckodriver --port 4444 &
    EMBARCH_ATLAS_REPO=<embarch-atlas 1.0> EMBARCH_ATLAS_PYTHON=<its .venv/bin/python> python3 tests/browser/drive_atlas_same_answer.py
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import addr
from drive_atlas_facts import Page, check, fails, rq, start

FINDING = re.compile(r"(?P<state>[a-z-]+)=(?P<rule>\S+)(?: \((?P<severity>[a-z]+)\))? a=(?P<a_side>.*?) b=(?P<b_side>.*?)(?: parts=.*?)?(?: why=(?P<why>.*?))?(?: by=(?P<by>\S+))?"
                     r"(?: waiver=(?P<waiver>.*?))?(?: since=(?P<since>.*?))?(?: config=(?P<config>\S+))?$")
CROSS = re.compile(r"cross signal: (\S+) at (\S+?)(?: \(.*?\))? -> through (\S+) -> (\S+?)(?: \(.*?\))? at (\S+), two nets(?:, when (.*?))? \| (\S+) \| (.*) \| (\S+)$")
STOP = re.compile(r"stop signal: (\S+) (pad .*?): (.*) \| (\S+) \| (.*) \| (\S+)$")


# ---------------------------------------------------------------- the agent's side: the lines of a reply
class Agent:
    """A session's server: started by its command line in the project's folder, asked over stdio."""

    def __init__(self, tmp, fw):
        env = {**os.environ, "HOME": str(tmp / "home")}
        self.p = subprocess.Popen([str(tmp / "bin" / "embarch-atlas"), "mcp"], cwd=fw, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        self.say("initialize", {"protocolVersion": "2025-06-18"})

    def say(self, method, params):
        self.p.stdin.write(json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}) + "\n")
        self.p.stdin.flush()
        return json.loads(self.p.stdout.readline())["result"]

    def ask(self, tool, args):
        r = self.say("tools/call", {"name": tool, "arguments": args})
        assert set(r) == {"content", "isError"} and not r["isError"], r
        return r["content"][0]["text"]

    def end(self):
        self.p.stdin.close()
        self.p.wait(20)


def cites_of(cell):
    return [] if cell == "-" else cell.split("; ")


def walk_of(line):
    head, *rest = line[5:].split(" | ")
    name, _, path = head.partition(": ")
    if name == "relations":
        steps = []
        for x in rest:
            step, _, to = x.partition(" ")
            more = re.search(r" \(\+(\d+)\)$", to)
            named = [] if to.startswith("×") else to[:more.start() if more else None].split(", ")
            steps.append([step, named, int(to[1:]) if not named else len(named) + int(more[1] if more else 0)])
        return {"walk": name, "steps": steps}
    more = re.search(r" \(\+(\d+)\)$", path)
    said = {k: next((x[len(k) + 1:] for x in rest if x.startswith(k + " ")), None) for k in ("when", "by", "stops:")}
    return {"walk": name, "path": [] if path == "none" else path[:more.start() if more else None].split(" > "), "past": int(more[1]) if more else 0,
            "when": said["when"], "steps": said["by"].split(", ") if said["by"] else [], "stops": said["stops:"]}


def finding_of(row):
    if " a=" not in row["value"]:       # it has no two sides: the reply's words stand as they are
        return row
    m = FINDING.match(row["value"])
    assert m, row
    g = m.groupdict()
    return {**{k: row[k] for k in ("a", "prov", "mark", "image")}, **g, "cites": sorted(row["cites"])}


def foot_of(line):
    cells = line[3:].split(" | ")
    get = lambda key: next((c[len(key):] for c in cells if c.startswith(key)), "")
    commit, _, tree = get("state ").partition(", ")
    unchecked = re.match(r"(\d+) roots, here (.*)", get("unchecked: "))
    return {"weakest": get("weakest: "), "stale": [] if get("stale: ") == "none" else get("stale: ").split(","), "config": get("config "), "image": get("image "),
            "commit": commit, "tree": tree, "unchecked": [int(unchecked[1]), unchecked[2].split(", ")] if unchecked else None}, get("next: ") or None


def agent_view(tool, args, text, offset=0):
    """A reply's text, read line by line. A line that fits no form fails the check: nothing of it is passed over."""
    *lines, last = text.split("\n")
    out = {"rows": [], "walks": [], "crossed": [], "stops": [], "bare": [], "notes": [], "images": None, "end": None, "total": None}
    left = 0
    for x in lines:
        if x.startswith("more: "):
            left = int(x.split()[1])
        elif x.startswith("images: "):
            out["images"] = x[8:].split(";")[0].split(", ")
        elif x.startswith("walk "):
            out["walks"].append(walk_of(x))
        elif m := CROSS.match(x):
            near, pad, part, far, net, when, record, cites, prov = m.groups()
            out["crossed"].append({"addresses": [part, pad, far, near, net, record], "when": when, "cites": cites_of(cites), "prov": prov})
        elif m := STOP.match(x):
            part, pad, why, record, cites, prov = m.groups()
            out["stops"].append({"part": part, "at": pad, "why": why, "record": record, "cites": cites_of(cites), "prov": prov})
        elif x.startswith("not crossed, no pairing record: "):
            out["bare"] = x.split(": ")[1].split(", ")
        elif x.startswith("end: "):
            state, _, why = x[5:].removesuffix(" (logged)").partition(": ")
            out["end"] = {"state": state, "why": why or None}
        elif x.count(" | ") >= 4:
            cells = x.split(" | ")
            image = cells.pop() if cells[-1].startswith("img:") else None
            out["rows"].append({"a": cells[0], "value": " | ".join(cells[1:-3]), "cites": cites_of(cells[-3]), "prov": cells[-2], "mark": cells[-1], "image": image})
        else:
            out["notes"].append(x)
    out["total"] = offset + len(out["rows"]) + left
    out["foot"], out["next"] = foot_of(last)
    if tool == "findings":
        out["rows"] = [finding_of(r) for r in out["rows"]]
    return {"call": [tool, args], **out}


# ---------------------------------------------------------------- the engineer's side: what is on the page
SEEN = r"""
const page = document.getElementById("af-page"), all = (css, at) => [...(at || page).querySelectorAll(css)], text = (e) => e ? e.textContent : null;
const addresses = (e) => all("[data-a]", e).map((x) => x.dataset.a), cites = (e) => all(".af-cite", e).map(text);
const shown = (e) => e.getClientRects().length > 0;
const row = (e) => ({ a: e.dataset.row, value: text(e.querySelector(".af-value")), cites: cites(e), without: text(e.querySelector(".af-row-cites .af-dim")),
  prov: text(e.querySelector(".af-prov")), mark: text(e.querySelector(".af-mark")), image: text(e.querySelector(".af-row-trust > .mono")), shown: shown(e) });
const finding = (e) => {
  const line = (head) => { const b = all("p > b", e).find((x) => text(x).startsWith(head)); return b ? text(b) + text(b.parentElement).slice(text(b).length) : null; };
  const sides = all(".af-side", e);
  return { a: e.dataset.row, state: text(e.querySelector(".badge")), rule: text(e.querySelector(".af-finding-head > b")), severity: text(e.querySelector(".af-finding-head > .af-status")),
    sides: sides.map((s) => [s.dataset.side, text(s.querySelector(".af-value")), cites(s)]), cites: cites(e), prov: text(e.querySelector(".af-prov")), mark: text(e.querySelector(".af-mark")),
    image: text(e.querySelector(".af-finding-head > .mono.af-dim")), value: sides.length ? null : text(e.querySelector(".af-value")), waiver: text(e.querySelector(".af-waiver")), since: line("The waiver lapsed: "),
    by: line("Fixed by the rework "), why: line("Why it did not run: "), config: all("p.af-dim", e).map(text).find((x) => /old(s)? in: /.test(x)), shown: shown(e) };
};
const walk = (w) => w.querySelector(".af-relations")
  ? { walk: w.dataset.walk, groups: all("dt", w).map((d) => [text(d), addresses(d.nextElementSibling), text(d.nextElementSibling.querySelector(".af-dim"))]), shown: shown(w) }
  : { walk: w.dataset.walk, path: all(".af-hops [data-a]", w).map((x) => x.dataset.a), past: text(w.querySelector("[data-past]")), when: text(w.querySelector(".af-when")),
      steps: text(w.querySelector(".af-steps")), stops: text(w.querySelector(".af-fail")), drawn: all(".af-node", w).map((x) => x.dataset.a), shown: shown(w) };
const crossing = (e) => ({ addresses: addresses(e), text: text(e), cites: cites(e), prov: text(e.querySelector(".af-prov")), untold: Boolean(e.closest(".af-walk").querySelector("[data-untold]")) });
const end = page.querySelector("[data-end]");
const image = document.getElementById("af-image");
return { head: text(page.querySelector(".af-head .mono")), rows: all(".af-row").map(row), findings: all(".af-finding").map(finding), walks: all(".af-walk").map(walk),
  crossed: all("[data-crossed]").map(crossing), stops: all("[data-stop]").map(crossing), notes: all(".af-notes li").map((x) => text(x).replace(/ Ask it$/, "")),
  total: page.querySelector("[data-total]") ? page.querySelector("[data-total]").dataset.total : text(page.querySelector(".af-pager span")),
  images: all("p.af-dim").filter((x) => text(x).startsWith("The rows are of ")).map((x) => all("button", x).map(text))[0] || null,
  end: end ? { state: end.dataset.end, why: text(end.querySelector("p:not(.af-dim)")), head: text(end.querySelector("b")) } : { state: (text(page.querySelector(".af-next span")) || "end: answered").slice(5), why: null },
  next: page.querySelector("[data-next]") ? page.querySelector("[data-next]").dataset.next : null,
  strip: [...document.querySelectorAll("#af-state > span")].map(text), image: image.value, images_held: image.options.length - 1 };
"""
PROV = {"draft": "proposed"}


def mark_seen(text):
    return "unknown" if text == "not compared" else re.sub(r"^stale: (.*)$", lambda m: f"stale({m[1].replace(', ', ',')})", text)


def after(text, head):
    return text[len(head):].strip() if text else None


def tab_row(r):
    assert r["shown"], r
    without = r["without"]
    return {"a": r["a"], "value": r["value"], "cites": r["cites"] or ([] if without == "no cite" else [without.replace("searched: ", "searched ")]),
            "prov": PROV.get(r["prov"], r["prov"]), "mark": mark_seen(r["mark"]), "image": r["image"]}


def tab_finding(r):
    assert r["shown"], r
    trust = {"a": r["a"], "prov": PROV.get(r["prov"], r["prov"]) or r["state"], "mark": mark_seen(r["mark"]), "image": r["image"]}
    if not r["sides"]:
        return {**trust, "value": r["value"], "cites": r["cites"]}
    assert len(r["sides"]) == 2, r
    best = sorted({c[0] for _, _, c in r["sides"] if c})     # the agent is given the best cite of each side
    # Of a rule that judged nothing the agent is told first what it would have said, and no cite.
    idle, why = r["state"] == "not-run", after(r["why"], "Why it did not run: ")
    if idle and why:
        rests, _, outcome = why.partition("; if it holds, ")
        why = f"not judged, {outcome} if it holds: {rests}"
    waiver = re.match(r"(?:Called wrong|Accepted) by (.*?) on (.*?): (.*)$", r["waiver"] or "")
    return {**trust, "state": r["state"], "rule": r["rule"],
            "severity": r["severity"], "a_side": r["sides"][0][1], "b_side": r["sides"][1][1], "waiver": f"{waiver[1]} {waiver[2]}: {waiver[3]}" if waiver else None,
            "since": after(r["since"], "The waiver lapsed: "), "by": after(r["by"], "Fixed by the rework "), "why": why,
            "config": r["config"].split("in: ")[1], "cites": [] if idle else best}


def tab_walk(w):
    assert w["shown"], w
    if "groups" in w:
        count = lambda named, said: int(re.match(r"\d+", said)[0]) if said else len(named)
        return {"walk": w["walk"], "steps": [[step, named, count(named, said)] for step, named, said in w["groups"]]}
    assert not w["drawn"] or set(w["path"]) <= set(w["drawn"]), f"a hop is not drawn: {w}"
    return {"walk": w["walk"], "path": w["path"], "past": int(w["past"].split()[0]) if w["past"] else 0, "when": after(w["when"], "Only when"),
            "steps": w["steps"].split(", ") if w["steps"] else [], "stops": after(w["stops"], "Stops:")}


def tab_foot(seen):
    strip = {k: next((x[len(head):] for x in seen["strip"] if x.startswith(head)), None) for k, head in
             {"commit": "commit ", "config": "hardware ", "weakest": "weakest source ", "stale": "stale: ", "unchecked": "not compared: "}.items()}
    tree = next(x for x in seen["strip"] if x == "no changed files" or " changed: " in x)
    roots = re.findall(r"(.+?)(?: \((\d+) here\))?(?:, |$)", strip["unchecked"] or "")
    return {"weakest": PROV.get(strip["weakest"], strip["weakest"]) or "-", "stale": strip["stale"].split(", ") if strip["stale"] else [], "config": strip["config"],
            "image": seen["image"] or f"all {seen['images_held']}", "commit": strip["commit"], "tree": "clean" if tree == "no changed files" else tree,
            "unchecked": [len(roots), [r for r, n in roots if n]] if roots else None}


def tab_view(seen, tool):
    # Of a walk under an answer that ran none the text leaves the crossings and stops out (reply.schema.json, `under`). The page
    # shows them and says that the agent was not told.
    told = [s for s in seen["stops"] if not s["untold"]]
    crossed = [{"addresses": c["addresses"], "when": (re.search(r", when (.*?)\. It joins", c["text"]) or [None, None])[1], "cites": c["cites"], "prov": PROV.get(c["prov"], c["prov"])} for c in seen["crossed"] if not c["untold"]]
    stops = [{"part": s["addresses"][0], "at": m[1], "why": m[2], "record": s["addresses"][1] if len(s["addresses"]) > 1 else None, "cites": s["cites"], "prov": PROV.get(s["prov"], s["prov"])}
             for s in told if (m := re.match(r"Stops at \S+ (pad .*?): (.*?) (?:[a-z]+:\S+.*)?$", s["text"]))]
    assert len(stops) == len(told), told
    end = seen["end"]
    assert end["state"] == "answered" or end["head"].lower() == end["state"], end
    return {"head": seen["head"], "rows": [tab_finding(r) for r in seen["findings"]] if tool == "findings" else [tab_row(r) for r in seen["rows"]], "walks": [tab_walk(w) for w in seen["walks"]],
            "crossed": crossed, "stops": stops, "notes": seen["notes"], "images": seen["images"], "total": seen["total"], "end": {"state": end["state"], "why": end["why"]}, "next": seen["next"], "foot": tab_foot(seen)}


# ---------------------------------------------------------------- one question, both sides
def written(tool, args):
    """The call as the page's heading writes it."""
    first, *rest = args.items()
    return f"{tool}({', '.join([json.dumps(first[1]), *(f'{k}={json.dumps(v)}' for k, v in rest)])})"


def same(name, what, agent, tab):
    if isinstance(agent, list) and isinstance(tab, list) and agent != tab:
        n = next((n for n, (x, y) in enumerate(zip(agent, tab)) if x != y), min(len(agent), len(tab)))
        check(f"{name}: {what}", False, f"{len(agent)} for the agent, {len(tab)} on the tab; number {n + 1}: agent {agent[n:n + 1]} tab {tab[n:n + 1]}")
    else:
        check(f"{name}: {what}", agent == tab, f"agent {agent} tab {tab}")


def compare(name, agent, seen):
    """`agent`: the pages of one answer, as many as the tab's view shows at once."""
    tool, args = agent[0]["call"]
    tab, first, last = tab_view(seen, tool), agent[0], agent[-1]
    rows = [r for a in agent for r in a["rows"]]
    one = first["foot"]["image"] if first["foot"]["image"].startswith("img:") else None
    if tool == "findings":
        active = first["foot"]["config"]
        check(f"{name}: a finding the agent reads with no configuration holds in the active one", all(active in t["config"].split(", ") for r, t in zip(rows, tab["rows"]) if "config" in r and not r["config"]))
        for r, t in zip(rows, tab["rows"]):
            if "config" in r and not r["config"]:
                r["config"] = t["config"]
            for k in ("a_side", "b_side", "why"):       # a long value is cut short for the agent
                if (r.get(k) or "").endswith("...") and (t.get(k) or "").startswith(r[k][:-3]):
                    r[k] = t[k]
    else:
        check(f"{name}: the call is the agent's", tab["head"] == written(tool, args), tab["head"])
    if one:         # the agent is told the one image under the rows, the tab on each row that is of it
        check(f"{name}: no row is of another image", all(t["image"] in (None, one) for t in tab["rows"]), tab["rows"])
        for t in tab["rows"]:
            t["image"] = None
    same(name, "the rows", rows, tab["rows"])
    for w, t in zip(first["walks"], tab["walks"]):      # a reason the end gives already is not printed twice for the agent
        if t.get("stops") and w.get("stops") is None and t["stops"] in (first["end"]["why"] or ""):
            w["stops"] = t["stops"]
    same(name, "the walks, hop by hop and step by step", first["walks"], tab["walks"])
    same(name, "the parts it goes through", first["crossed"], tab["crossed"])
    same(name, "the stops a record explains", first["stops"], [s for s in tab["stops"] if s["record"]])
    same(name, "the parts with no pairing record", first["bare"], list(dict.fromkeys(s["part"].split(":", 2)[2] for s in tab["stops"] if s["why"] == "no pairing record")))
    same(name, "the notes", [n.replace("absent: ", "Absent: ") for n in first["notes"]], [n.removeprefix("Note: ") for n in tab["notes"]])
    total = tab["total"] or ""
    same(name, "the total", str(first["total"]), re.search(r"(\d+)(?: in all)?$", total)[1] if total else "0")
    if first["images"] and tool != "findings":
        same(name, "the images of the rows", first["images"], tab["images"])
    same(name, "how it ends", first["end"], tab["end"])
    same(name, "the next call", last["next"], tab["next"])
    foot = first["foot"]
    if len(agent) > 1:      # the tab joins the pages: it names no weakest source, and which roots, not which weigh most
        foot = {**foot, "weakest": "-", "stale": sorted({x for a in agent for x in a["foot"]["stale"]}), "unchecked": [foot["unchecked"][0], []]}
    held = {**tab["foot"], "commit": tab["foot"]["commit"][:len(foot["commit"])], "unchecked": foot["unchecked"] and tab["foot"]["unchecked"] and [tab["foot"]["unchecked"][0], tab["foot"]["unchecked"][1][:2]]}
    same(name, "what it rests on", foot, held)


def main():
    print(f"browser {addr.gecko_url()}, the UI on port {addr.ui_port(4894)}")
    tmp = Path(tempfile.mkdtemp(prefix="atlas-same-drive-"))
    made, ui = start(tmp)
    agent = p = None
    asked = 0

    def typed(tool, subject):
        """The ask box: a lookup picked beside it, the words, Enter."""
        p.js("var t = document.getElementById('af-tool'); t.value = arguments[0]; var q = document.getElementById('af-q'); q.focus(); q.select();", tool)
        p.keys(*subject, "Enter")
        p.ready()

    def image(name):
        p.js("var t = document.getElementById('af-image'); t.value = arguments[0]; t.dispatchEvent(new Event('change'))", name)
        p.ready()

    def ask(tool, args, act, pages=1):
        nonlocal asked
        asked += 1
        act()
        replies, offset = [], args.get("offset", 0)
        for _ in range(pages):
            replies.append(agent_view(tool, args, agent.ask(tool, {**args, **({"offset": offset} if offset else {})}), offset))
            offset += len(replies[-1]["rows"])
        name = f"{asked}. {written(tool, args) if args else tool + '()'}"
        check(f"{name}: the agent has read every page the tab shows", tool != "findings" or offset == replies[0]["total"])
        compare(name, replies, p.js(SEEN))
        return replies

    try:
        agent = Agent(tmp, made["fw"])
        p = Page()
        p.load()
        ask("about", {"thing": "U4"}, lambda: typed("about", "U4"))
        r = ask("about", {"thing": "U4", "via": "power"}, lambda: p.click(".af-vias .chip:nth-of-type(3)"))
        check("   it is answered in part", r[0]["end"]["state"] == "in part")
        r = ask("net", {"net": "LAMP_EN"}, lambda: typed("net", "LAMP_EN"))
        ask("net", {"net": "LAMP_EN", "offset": len(r[0]["rows"])}, lambda: p.click("[data-more]"))
        r = ask("net", {"net": "REED_LV"}, lambda: typed("net", "REED_LV"))
        check("   it goes through a part", len(r[0]["crossed"]) == 1)
        r = ask("net", {"net": "RUNG_OE"}, lambda: typed("net", "RUNG_OE"))
        check("   it stops at a part", r[0]["bare"] == ["U7"])
        ask("fw", {"name": "/leds/lamp_en"}, lambda: typed("fw", "/leds/lamp_en"))
        code = ("code", {"symbol": "beacon_start", "image": "img:app"})
        ask(*code, lambda: (typed("code", "beacon_start"), image("img:app")))
        ask("search", {"text": "lamp"}, lambda: (image(""), typed("search", "lamp")))
        ask("findings", {}, lambda: p.click("[data-af-view=findings]"), pages=2)
        r = ask("about", {"thing": "QQ_NO_SUCH"}, lambda: typed("about", "QQ_NO_SUCH"))
        check("   it is not covered", r[0]["end"]["state"] == "not covered")
        source = Path(made["fw"], "app/src/beacon.c")
        source.write_text(source.read_text().replace("15999", "7999"))
        r = ask(*code, lambda: (typed("code", "beacon_start"), image("img:app")))
        check("   after the edit it is stale", any(x["mark"] == "stale(app/src/beacon.c)" for x in r[0]["rows"]) and r[0]["foot"]["tree"] == "1 changed: app/src/beacon.c", r[0]["foot"])
        check("twelve questions were asked", asked == 12, asked)
    finally:
        if p:
            rq("DELETE", p.b)
        if agent:
            agent.end()
        ui.terminate()
        ui.wait(10)
        shutil.rmtree(tmp, ignore_errors=True)
    print("ALL PASS" if not fails else f"{len(fails)} FAILED: " + "; ".join(fails))
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
