(function () {
  "use strict";

  var STRIP_NAME = { "unassigned": "No feature yet", "not-grouped": "Not grouped", "no-home": "No home, serves a feature" };
  var TILE_KINDS = { "feature": 1, "unassigned": 1, "not-grouped": 1, "no-home": 1, "origin-card": 1, "portal": 1 };
  var BLOCK_KINDS = { "periph": 1, "periph-ref": 1, "periph-fold": 1 };
  var CHAIN_TIER = "core", CHANGED_LENS = "changed";

  var NODE_PLANE = { dt: "bind", req: "prod", act: "code", thr: "code", sm: "code", st: "code", obj: "code", api: "code", ifc: "prod", mode: "prod" };
  var READABLE_PX = 6.2;
  var TP_LABEL_CHAR_PX = 6.3, TP_LABEL_H_PX = 14;
  var PORT_CHAR_PX = 6.4, GROUP_PURPOSE_MIN_PX = 170;
  var HEAD_NAME_CHAR_PX = 8.2, HEAD_CHIP_PX = 76, HEAD_LINE_PX = 21;
  var ONE_LINE_PX = 46, ONE_LINE_UNDER_TABS_PX = 58;
  var TAB_NAME_CHAR_PX = 6.9, TAB_TAG_PX = 72, TAB_PAD_PX = 34, TAB_CHIP_PX = 84, TAB_KICK_PX = 70;
  var FILL_GAIN = 1.38;
  var FILL_MAX = 0.9;
  var ROLE_CHAR_W = 2.9;
  var CORE_PER_PLANE = 3;
  var FIT_PAD_X = 18, FIT_PAD_TOP = 52, FIT_PAD_BOTTOM = 14, FLY_SHIFT_Y = 14;
  var CHIP_LABEL_MIN_PX = 34, BLOCK_LABEL_MIN_PX = 30, ZONE_HEAD_MIN_PX = 130;
  var LANE_LABEL_LIFT_PX = 22, LANE_LABEL_CHAR_PX = 7, LANE_LABEL_PAD_PX = 18, LANE_LABEL_H_PX = 17;
  var PURPOSE_MIN_PX = 110, NAME_KEEP_SHARE = 2 / 3, OUT_NOTE_MIN_PX = 90;
  var NAME_CHAR_PX = 7.2, NAME_LINE_PX = 16, NAME_PAD_PX = 22, TWO_LINE_HEAD_PX = 38, FACE_GAP_PX = 12, BLOCK_CHAR_PX = 6.9, BLOCK_PAD_PX = 14;
  var TAB_UNDER_CHILDREN_PX = 32, TAB_HALF_PX = 9;
  var KEYS = [
    ["click · Enter", "in: the first member"], ["Esc · Backspace", "out: the container"], ["[ ]", "the same thing a plane down, up"], ["arrows", "west, east, north, south on the map"],
    [". ,", "next, previous along the flow"], ["b", "beside: a peer"], ["a", "across: a portal's far side"], ["w", "why panel"], ["n p", "next, previous problem"], ["/", "search"], ["f", "fit"],
    ["u", "hide unconfirmed"], ["1 2 3", "lenses"], ["shift click", "select, stay"]
  ];
  var MOVE_KEY = { Enter: "down", Escape: "up", Backspace: "up", "[": "below", "]": "above", ".": "next", ",": "prev", b: "beside", a: "across", ArrowLeft: "w", ArrowRight: "e", ArrowUp: "n", ArrowDown: "s" };
  var SPATIAL_MOVE = { w: 1, e: 1, n: 1, s: 1 };
  var KEEP_ZOOM_MOVE = { w: 1, e: 1, n: 1, s: 1, next: 1, prev: 1, beside: 1, across: 1 };
  var MOVE_WORD = { down: "member", up: "container", below: "plane below", above: "plane above", next: "next stage", prev: "previous stage", beside: "peer", across: "far side", w: "west", e: "east", n: "north", s: "south" };
  var ROOT_ROW = "product", ORIGIN_ROW = "origin", UP_CHAIN_MAX = 12, PLANE_CHAIN_MAX = 8, HINT_MS = 2200;
  var KEYS_ORGANIZED = [["f", "home, then the core"]];

  function open(H, G) {
    var svg = H.svg, wrap = H.wrap, ins = H.ins, el = H.el, esc = H.esc, fx = H.fx, clamp = H.clamp, cam = H.cam, view = H.view;
    var VOC = G.vocab, MAP = G.map, FONT = G.layout.font;
    var labels = document.getElementById("atlas-labels");
    var crumbsEl = document.getElementById("atlas-crumbs");
    var elevEl = document.getElementById("atlas-elev");
    var coreEl = document.getElementById("atlas-core");
    var lensEl = document.getElementById("atlas-lens-chips");
    var levelEl = document.getElementById("atlas-level");
    var uncBtn = document.getElementById("atlas-hide-unc");
    var noteEl = document.getElementById("atlas-note");
    var zoomEl = document.getElementById("atlas-zoom");
    var inspectorPane = ins;

    var fp = {}, kids = {}, feats = {}, groups = {}, alias = {}, ents = {}, trails = {}, probs = {}, tiers = {}, periphUse = {};
    var ORIGIN = MAP.origin || null, STORY = G.story || null, CHANGES = G.changes || null;
    var PLATFORM = G.platform || null, SW = {};
    (G.sw || []).forEach(function (s) { SW[s.id] = s; });
    var FLIGHT = H.flight || null, FLIGHT_LENS = "in-flight";
    MAP.footprints.forEach(function (f) {
      fp[f.id] = f;
      var k = f.parent || "";
      (kids[k] = kids[k] || []).push(f);
    });
    (VOC.tiers || []).forEach(function (t) { tiers[t.id] = t; });
    G.features.forEach(function (f) {
      (f.peripherals || []).forEach(function (p) { (periphUse[p.id] = periphUse[p.id] || []).push({ feature: f.id, scope: p.scope, prov: p.prov, via: p.via }); });
    });
    G.features.forEach(function (f) { feats[f.id] = f; (f.aliases || []).forEach(function (a) { alias[a] = f.id; }); });
    G.groups.forEach(function (g) { groups[g.id] = g; (g.aliases || []).forEach(function (a) { alias[a] = g.id; }); });
    (G.entities || []).forEach(function (e) { ents[e.id] = e; });
    var PORTALS = {};
    (G.portals || []).forEach(function (p) { PORTALS[p.id] = p; });
    (G.trails || []).forEach(function (t) { trails[t.id] = t; });
    (G.problems || []).forEach(function (p) { probs["prob:" + p.id] = p; });

    var planes = G.planes.slice().sort(function (a, b) { return b.order - a.order; });
    var planeById = {};
    planes.forEach(function (p) { planeById[p.id] = p; });
    var drawn = planes.filter(function (p) { return p.drawn; });
    var plane = (drawn.filter(function (p) { return p.stage === 1; })[0] || drawn[0] || planes[0]).id;
    var partPlane = drawn.length ? drawn[drawn.length - 1].id : plane;
    var layerPlane = {};
    (VOC.planes || []).forEach(function (p) { (p.layers || []).forEach(function (l) { layerPlane[l] = p.id; }); });

    var levelIx = {};
    MAP.levels.forEach(function (lv, i) { levelIx[lv.container] = i; });

    var CHANGED = CHANGES && CHANGES.entities ? CHANGES.entities : {};
    var LENSES = MAP.lenses.slice(), changedLens = LENSES.filter(function (l) { return l.id === CHANGED_LENS; })[0] || null;
    if (!changedLens && CHANGES) {
      changedLens = { id: CHANGED_LENS, name: "Changed", on: false, marks: Object.keys(CHANGED), count: Object.keys(CHANGED).length, note: "what changed since " + (CHANGES.base || "the base atlas") };
      LENSES.push(changedLens);
    }
    if (FLIGHT && FLIGHT.lens) LENSES.push({ id: FLIGHT_LENS, name: "In flight", on: !!FLIGHT.lens.on, marks: FLIGHT.lens.marks || [], count: FLIGHT.lens.count,
      note: "work on unmerged branches, read from local refs, not built · refs read " + String(FLIGHT.read || "").replace("T", " ").slice(0, 16) });
    var changedBase = changedLens && changedLens.on && CHANGES ? CHANGES.base : null;
    var lensOn = {}, lensMarks = {}, tpSet = {};
    LENSES.forEach(function (l) {
      lensOn[l.id] = !!l.on;
      l.marks.forEach(function (a) { (lensMarks[a] = lensMarks[a] || []).push(l.id); });
      if (l.id === "test-points") l.marks.forEach(function (a) { tpSet[a] = 1; });
    });

    var ap = {}, partsIn = {}, posSch = (MAP.pos || {})[partPlane] || {};
    Object.keys(posSch).forEach(function (id) {
      var p = posSch[id], f = fp[p["in"]], n = H.node(id);
      if (!f || !n || n.kind !== "part") return;
      ap[id] = { x: f.x + p.x, y: f.y + p.y, c: f.id };
      n.px = ap[id].x; n.py = ap[id].y;
      (partsIn[f.id] = partsIn[f.id] || []).push(id);
    });

    var drawFps = MAP.footprints.filter(function (f) { return TILE_KINDS[f.kind]; });
    var featFps = drawFps.filter(function (f) { return f.kind !== "not-grouped"; });
    var contFps = MAP.footprints.filter(function (f) { return f.kind === "group" || f.kind === "not-grouped"; });
    var blockFps = MAP.footprints.filter(function (f) { return BLOCK_KINDS[f.kind]; });
    var outFps = MAP.footprints.filter(function (f) { return f.kind === "outside"; });
    var ghosts = {}, ghostFps = (MAP.ghosts || []).map(function (gh) {
      var part = gh.kind === "part", r = { id: gh.id, kind: gh.kind, "in": gh["in"] || null, name: gh.name,
        x: part ? gh.x - gh.w / 2 : gh.x, y: part ? gh.y - gh.h / 2 : gh.y, w: gh.w, h: gh.h };
      ghosts[gh.id] = r;
      return r;
    });
    var blocksIn = {};
    blockFps.forEach(function (f) { if (f.parent) blocksIn[f.parent] = 1; });

    var tierOf = {};
    MAP.footprints.forEach(function (f) {
      var top = fp[featChain(f.id)[0]];
      tierOf[f.id] = top && top.tier ? top.tier : null;
    });
    ghostFps.forEach(function (gh) { tierOf[gh.id] = gh["in"] ? tierOf[gh["in"]] || null : null; });
    var headH = {}, zoneTier = {};
    MAP.footprints.forEach(function (f) {
      var all = f.h, fonly = f.h;
      (kids[f.id] || []).forEach(function (c) {
        all = Math.min(all, c.y - f.y);
        if (c.kind !== "group" && !BLOCK_KINDS[c.kind]) fonly = Math.min(fonly, c.y - f.y);
      });
      headH[f.id] = f.head != null ? { all: f.head, feat: fonly } : { all: all, feat: fonly };
    });
    (MAP.zones || []).forEach(function (zn) { (zn.tiles || []).forEach(function (t) { if (zn.tier) zoneTier[t] = zn.tier; }); });

    var level = 0, focus = { f: null, g: null, p: null }, tokCache = {}, tokEls = [];
    var sel = null, selR = null, selNet = null, selPin = null, selLink = null, focusProb = null;
    var marks = [], trail = null, hideUnc = false, uncNote = false, keysOpen = false, lastZ = -1, lastSig = "", layoutDirty = true;
    var zMin = 0.02, zMax = 40, stopIx = 0;
    var NEAR = G.near || null, coreLabel = {}, hintEl = null, hintTimer = null, planeStack = [], keysEl = null;
    var VIOL = G.violations || null, showViol = false, violHide = { map: true }, violOpen = {}, VROW = {};
    var PLX = {};
    function planeResolve(addr) {
      var ks = Object.keys(PLX), i, r;
      for (i = 0; i < ks.length; i++) { r = PLX[ks[i]].resolve(addr, plane); if (r) return r; }
      return null;
    }
    if (VIOL) VIOL.rows.forEach(function (v) { VROW[v.id] = v; });

    function tokensOf(tier) {
      var key = tier || "";
      if (tokCache[key]) return tokCache[key];
      var lv = MAP.levels[level], pl = (lv.planes || {})[plane] || { draw: [], label: [] };
      var src = (tier && pl.by_tier && pl.by_tier[tier]) || pl, set = {}, cls = [];
      (src.draw || []).forEach(function (t) { set["d-" + t] = 1; cls.push("d-" + t); });
      (src.label || []).forEach(function (t) { set["l-" + t] = 1; cls.push("l-" + t); });
      tokCache[key] = { set: set, cls: cls };
      return tokCache[key];
    }
    function tok(id) { return tokensOf(tierOf[id]).set; }
    function tokEl(e, tier) { tokEls.push({ e: e, t: tier || null, on: [] }); return e; }
    function applyTokens() {
      tokCache = {};
      tokEls.forEach(function (x) {
        var cls = tokensOf(x.t).cls;
        if (x.on.length) DOMTokenList.prototype.remove.apply(x.e.classList, x.on);
        if (cls.length) DOMTokenList.prototype.add.apply(x.e.classList, cls);
        x.on = cls;
      });
    }

    function pv(p) { return (VOC.prov || {})[p] || { name: p || "", outline: "solid", tag: null, proposed: false }; }
    function tagHTML(p) { var t = pv(p).tag; return t ? '<span class="mp-tag" title="' + esc(t) + '">' + esc(t) + "</span>" : ""; }
    function olClass(p) { return " ol-" + pv(p).outline + (pv(p).proposed ? " unc" : ""); }
    function isTP(n) { return !!tpSet[n.id] || n.sym_kind === "testpoint"; }
    function lens(id) { return LENSES.filter(function (l) { return l.id === id; })[0]; }
    function stripName(f) {
      if (f.name) return f.name;
      if (f.kind === "origin-card") return "MCU" + (ORIGIN && ORIGIN.entity ? " · " + nameOf(ORIGIN.entity) : "");
      return (STRIP_NAME[f.kind] || f.kind) + (f.board ? " · " + f.board : "");
    }
    function tierName(id) { return id && tiers[id] ? tiers[id].name : id || ""; }
    function gapText(e) { return "driven by " + e.target + (e.board ? " (" + e.board + ")" : "") + (e.commit ? " at " + e.commit : "") + ", not this build"; }
    function gapHTML(o) {
      if ((o.elsewhere || []).length) return o.elsewhere.map(function (e) { return '<span class="badge badge-neutral mp-gap" title="' + esc(e.what || "") + '">' + esc(gapText(e)) + "</span>" + tagHTML(e.prov); }).join(" ");
      return o.unused ? '<span class="badge badge-neutral" title="no devicetree use reaches it in this build">unused by this build</span>' : "";
    }
    function variantHTML(o) { return o.variant ? '<span class="badge mp-variant" title="' + esc(o.variant.text) + '">variant</span>' : ""; }
    function tierTagHTML(t) {
      if (!t || !t.id) return "";
      var v = pv(t.prov), title = "tier " + tierName(t.id) + " · " + v.name + (t.basis ? " · " + t.basis : "");
      return '<span class="mp-tier tk-tier-tag ol-' + esc(v.outline) + (v.proposed ? " unc-t" : "") + '" title="' + esc(title) + '">' + esc(tierName(t.id)) + (v.tag ? " ?" : "") + "</span>";
    }
    function periphEntry(block) {
      var use = periphUse[block.of] || [], own = use.filter(function (u) { return u.feature === block.parent; })[0];
      return own || use[0] || null;
    }
    function netName(key) { var n = H.net(key); return n ? n.name : key; }
    function netKey(addr) { return String(addr).replace(/^net:/, ""); }

    function provLine(p, o) {
      if (!p) return "";
      var v = pv(p), s = v.name;
      if (o && o.confirmed && !v.proposed) s += " " + o.confirmed;
      if (o && o.origin && o.origin !== p) s += " · first " + pv(o.origin).name + (o.drafted ? " " + o.drafted : "");
      else if (o && o.drafted && v.proposed) s += " " + o.drafted;
      if (v.tag) s += " · not confirmed";
      return s;
    }

    function resolve(addr) {
      if (!addr) return null;
      var n, m, k;
      if (ghosts[addr]) return { kind: "ghost", id: addr, o: ghosts[addr] };
      if (addr === "map:origin" && fp[addr]) return { kind: "origin", id: addr, o: fp[addr] };
      if (/^ref:/.test(addr)) return fp[addr] && fp[addr].of && fp[addr].of !== addr ? resolve(fp[addr].of) : null;
      if (/^map:/.test(addr)) return fp[addr] ? { kind: "strip", id: addr, o: fp[addr] } : null;
      if (/^portal:/.test(addr)) return fp[addr] && PORTALS[addr] ? { kind: "strip", id: addr, o: fp[addr], portal: PORTALS[addr] } : null;
      if (/^feat:/.test(addr)) { n = feats[addr] || feats[alias[addr]]; return n ? { kind: "feature", id: n.id, o: n } : null; }
      if (/^grp:/.test(addr)) { n = groups[addr] || groups[alias[addr]]; return n ? { kind: "group", id: n.id, o: n } : null; }
      if (/^hw:/.test(addr)) { n = H.node(addr); return n && n.kind === "part" ? { kind: "part", id: n.id, o: n } : null; }
      if (/^ext:/.test(addr) && fp[addr] && fp[addr].kind === "outside") return { kind: "outside", id: addr, o: fp[addr] };
      if (/^(pin|periph|code|ext):/.test(addr)) { n = H.node(addr); return n ? { kind: "node", id: n.id, o: n } : null; }
      if (/^net:/.test(addr)) { n = H.net(addr.slice(4)); return n ? { kind: "net", id: addr, key: addr.slice(4), o: n } : null; }
      if (/^pad:/.test(addr)) {
        m = /^pad:([^:]+):(.+)-([^-]+)$/.exec(addr);
        n = m && H.node("hw:" + m[1] + ":" + m[2]);
        if (!n || n.kind !== "part") return null;
        for (k = 0; k < n.sym.pins.length; k++) {
          if (String(n.sym.pins[k].n).split(/[\s,]+/).indexOf(m[3]) >= 0) return { kind: "pad", id: addr, part: n.id, k: k, o: n };
        }
        return null;
      }
      var pr = planeResolve(addr);
      if (pr) return pr;
      if (/^(dt|req):/.test(addr)) return ents[addr] ? { kind: "entity", id: addr, o: ents[addr] } : null;
      if (/^prob:/.test(addr)) return probs[addr] ? { kind: "problem", id: addr, o: probs[addr] } : null;
      if (/^trail:/.test(addr)) return trails[addr] ? { kind: "trail", id: addr, o: trails[addr] } : null;
      if (/^sw:/.test(addr)) return SW[addr] && PLATFORM ? { kind: "sw", id: addr, o: SW[addr] } : null;
      return null;
    }

    function featChain(id) {
      var out = [];
      while (id && fp[id]) { out.unshift(id); id = fp[id].parent; }
      return out;
    }
    function pathOf(r) {
      if (!r) return [];
      if (r.kind === "feature" || r.kind === "strip" || r.kind === "origin") return featChain(r.id);
      if (r.kind === "ghost") return featChain(r.o["in"] || "").concat([r.id]);
      if (r.kind === "group") return featChain(r.id);
      if (r.kind === "plane") return featChain(r.holder || "");
      if (r.kind === "node" && fp[r.id]) return featChain(r.id);
      if (r.kind === "part" || r.kind === "pad") {
        var pid = r.kind === "pad" ? r.part : r.id, a = ap[pid];
        return a ? featChain(a.c).concat([pid]) : [pid];
      }
      return [];
    }
    function nameOf(id) {
      if (feats[id]) return feats[id].name;
      if (groups[id]) return groups[id].name;
      if (ghosts[id]) return ghosts[id].name || ghostName(ghosts[id]);
      var n = H.node(id);
      if (n) return n.kind === "part" ? n.ref : n.label;
      if (fp[id]) return stripName(fp[id]);
      if (ents[id]) return ents[id].label;
      if (probs[id]) return probs[id].id;
      if (trails[id]) return trails[id].title;
      if (/^net:/.test(id)) return netName(id.slice(4));
      var r = resolve(id);
      if (r && r.kind === "pad") return r.o.ref + "-" + r.o.sym.pins[r.k].n;
      return id;
    }
    function crumbText(id) { return pathOf(resolve(id)).map(nameOf).join(" › "); }

    function planeOf(id) {
      var m = /^([a-z]+):/.exec(id), pre = m ? m[1] : "";
      if (pre === "feat") return "feat";
      if (pre === "grp" || pre === "hw" || pre === "net" || pre === "pad") return partPlane;
      if (NODE_PLANE[pre]) return NODE_PLANE[pre];
      var n = H.node(id);
      return n ? (layerPlane[n.layer] || null) : null;
    }

    while (labels.firstChild) labels.removeChild(labels.firstChild);
    var root = el("g", { "class": "mp-root" }, svg);
    var gLinks = el("g", { "class": "mp-links" }, root);
    var gFeats = el("g", { "class": "mp-feats" }, root);
    var gGroups = el("g", { "class": "mp-groups" }, root);
    var gGhosts = el("g", { "class": "mp-ghosts" }, root);
    var gChains = el("g", { "class": "mp-chains" }, root);
    var gOver = el("g", { "class": "mp-over" }, root);
    var gSample = el("g", { "class": "mp-sghosts" }, root), SAMPLE = G.sample || {};
    var pulse = el("circle", { "class": "at-pulse", r: 10 }, gOver);
    var gRw = el("g", { "class": "mp-rws" }, gOver), HWD = G.hardware || null, RW = {}, selRw = null;
    if (HWD) (HWD.reworks || []).forEach(function (r) { RW[r.id] = r; });
    (MAP.marks || []).forEach(function (m) {
      var pts = m.pts || [];
      if (!pts.length) return;
      var r = RW[m.rw] || {}, draft = r.status === "proposed";
      var g = el("g", { "class": "mp-rw k-" + m.kind + " st-" + m.state + (draft ? " unc" : ""), "data-rw": m.rw }, gRw);
      el("title", {}, g).textContent = m.rw.split(":")[2] + (draft ? " (proposed)" : "") + " · " + m.state + " · " + m.text;
      var x = pts[0][0], y = pts[0][1];
      if (m.kind === "wire" && pts.length > 1) el("path", { "class": "mp-rw-wire", d: pathD(pts) }, g);
      else if (m.kind === "cut") {
        el("path", { "class": "mp-rw-cut", d: "M" + fx(x - 7) + "," + fx(y - 12) + "L" + fx(x - 1) + "," + fx(y + 12) + "M" + fx(x + 1) + "," + fx(y - 12) + "L" + fx(x + 7) + "," + fx(y + 12) }, g);
      } else if (m.kind === "dnp") el("path", { "class": "mp-rw-dnp", d: "M" + fx(x - 9) + "," + fx(y - 9) + "L" + fx(x + 9) + "," + fx(y + 9) + "M" + fx(x - 9) + "," + fx(y + 9) + "L" + fx(x + 9) + "," + fx(y - 9) }, g);
      else if (m.kind === "fit") el("circle", { "class": "mp-rw-fit", cx: fx(x), cy: fx(y), r: 14 }, g);
      else if (m.kind === "note") el("path", { "class": "mp-rw-note", d: "M" + fx(x + 10) + "," + fx(y - 22) + "l8,0l-4,8z" }, g);
      else {
        el("circle", { "class": "mp-rw-tag", cx: fx(x + 12), cy: fx(y - 12), r: 7 }, g);
        var t = el("text", { "class": "mp-rw-tag-t", x: fx(x + 12), y: fx(y - 9), "text-anchor": "middle" }, g);
        t.textContent = m.kind === "swap" ? "S" : "R";
      }
    });
    var elOf = {}, lblOf = {}, partsG = {}, shown = {}, ports = [], linkEls = [], billboards = {}, tpEls = [];
    var zoneEls = [], blockEls = [], chipEls = [], faceEls = [], ghostEls = [], originEl = null;

    function rollHTML(r) {
      var h = "", lp = lens("proposed"), lt = lens("test-points"), ln = lens("not-grouped");
      if (r.mis) h += '<span class="mp-chip mis">✗ ' + r.mis + "</span>";
      if (r.unv) h += '<span class="mp-chip unv">? ' + r.unv + "</span>";
      if (r.proposed && lp) h += '<span class="mp-chip prop">' + r.proposed + " " + esc(lp.name.toLowerCase()) + "</span>";
      if (r.not_grouped && ln) h += '<span class="mp-chip ng">' + r.not_grouped + " " + esc(ln.name.toLowerCase()) + "</span>";
      if (r.test_points && lt) h += '<span class="mp-chip tp">◉ ' + r.test_points + "</span>";
      return h;
    }
    function violBadge(id) {
      var v = (fp[id] || {}).viol;
      if (!v) return "";
      var live = (v.error || 0) + (v.warning || 0) + (v.info || 0), worst = v.error ? "error" : v.warning ? "warning" : "info";
      return (live ? '<span class="mp-chip viol sev-' + worst + '" title="' + esc(v.error + " errors, " + v.warning + " warnings, " + v.info + " info") + '">▲ ' + live + "</span>" : "") +
        (v.fixed ? '<span class="mp-chip viol-fixed" title="fixed by a confirmed rework: the board as fabricated has it">✓ ' + v.fixed + " fixed</span>" : "");
    }
    function vFocus(v) { return String(v.focus || "").replace(/^#atlas\?focus=/, ""); }
    function vRowHTML(v, fold) {
      var to = vFocus(v), ok = to && resolve(to), lapsed = v.state === "lapsed";
      var head = '<div class="mp-vrow' + (fold ? " fold-" + fold : "") + '" data-vid="' + esc(v.id) + '">' +
        (ok ? '<button type="button" class="at-link" data-vgo="' + esc(to) + '">' + esc(nameOf(to)) + "</button>" : '<span class="mp-vent">' + esc(v.entity) + "</span>") +
        '<span class="mp-vsum">' + esc(v.summary) + "</span>" + (v.tier ? '<span class="mp-vtier">' + esc(v.tier) + "</span>" : "") +
        (v["new"] ? '<span class="mp-chip vnew">new</span>' : "") + (lapsed ? '<span class="mp-chip vlapsed">waiver lapsed</span>' : "");
      if (fold === "fixed") head += '<span class="mp-vfix">fixed by ' + esc((v.fixed_by || []).join(", ")) + (v.fixed_kind === "build-dependency" ? " · this build needs it" : "") + "</span>";
      if (fold === "waived") head += '<span class="mp-vwhy">' + esc((v.waiver || {}).reason || "") + " · " + esc((v.waiver || {}).date || "") + "</span>";
      if (fold === "excepted") head += '<span class="mp-vwhy">' + esc((v.exception || {}).says || "") + "</span>";
      if (fold === "not_evaluated") head += '<span class="mp-vwhy">' + esc(v.not_evaluated || "") + "</span>";
      if ((v.fix || []).length) head += '<span class="mp-vwhy">' + esc((v.fix.length > 1 ? "reworks " : "rework ") + v.fix.join(", ") + " fixes this") + "</span>";
      if ((v.would_fix_by || []).length) head += '<span class="mp-vwhy">would be fixed by proposed ' + esc(v.would_fix_by.join(", ")) + "</span>";
      var body = (v.evidence || []).map(function (e) { return '<div class="mp-vev"><b>' + esc(e.src) + "</b> " + esc(e.says) + "</div>"; }).join("") +
        '<div class="mp-vev">settle: ' + esc(v.settle || "") + "</div>" +
        (v.settle_cmd ? copyRow(v.settle_cmd) : "") + (v.waive_cmd && !fold ? copyRow(v.waive_cmd) : "");
      return head + '<details class="mp-vdet"><summary>evidence</summary>' + body + "</details></div>";
    }
    function violationsPanel() {
      var c = VIOL.counts, ja = VIOL.judged_against || {}, cfg = VIOL.config || {};
      var h = '<div class="at-kicker">Rule check</div><div class="at-title">' + esc(G.atlas) + " on " + esc(cfg.expr || "default") + "</div>" +
        '<div class="at-path">' + esc((G.build_kind || "bring-up") + " build") + (ja.built_for ? " · this firmware was built for " + esc(ja.built_for) : "") +
        (ja.newer ? " · a newer revision " + esc(ja.newer) + " exists" : "") + "</div>" +
        '<div class="mp-vcounts">' + c.error + " errors · " + c.warning + " warnings · " + c.info + " info · " + c.fixed + " fixed by rework · " +
        c.waived + " waived · " + (c.not_evaluated || 0) + " not evaluated</div>" +
        '<div class="mp-vnote">Two cited sources that disagree, never a measurement of the board. The tab writes nothing: copy a command to act.</div>' +
        '<button type="button" class="btn" data-vclose="1">Close</button>';
      var classes = {};
      VIOL.groups.forEach(function (gr) { classes[gr.cls] = 1; });
      h += '<div class="mp-vcls">' + Object.keys(classes).sort().map(function (k) {
        return '<button type="button" class="at-chip" data-vcls="' + esc(k) + '" aria-pressed="' + (violHide[k] ? "false" : "true") + '">' + esc(k) + "</button>";
      }).join("") + "</div>";
      ["error", "warning", "info"].forEach(function (sev) {
        var gs = VIOL.groups.filter(function (gr) { return gr.severity === sev && !violHide[gr.cls]; });
        if (!gs.length) return;
        h += '<div class="at-sec mp-vsev sev-' + sev + '"><h4>' + esc(sev) + " · " + gs.reduce(function (n, gr) { return n + gr.n; }, 0) + "</h4>";
        gs.forEach(function (gr) {
          h += '<div class="mp-vgroup" data-vrule="' + esc(gr.rule) + '"><div class="mp-vrule">' + esc(gr.rule) + " · " + gr.n +
            (gr.measured === "unmeasured" ? ' <span class="mp-chip vunm" title="fewer than five judged findings on real atlases: its severity is the designed one">unmeasured</span>' : "") + "</div>";
          if (gr.collapsed && !violOpen[gr.rule]) {
            h += '<button type="button" class="at-link mp-vcollapsed" data-vexp="' + esc(gr.rule) + '">rule ' + esc(gr.rule) + ": " + gr.n + " findings, likely one cause</button>";
          } else gr.rows.forEach(function (id) { if (VROW[id]) h += vRowHTML(VROW[id]); });
          h += "</div>";
        });
        h += "</div>";
      });
      [["fixed", "Fixed by rework", "the board as fabricated has these; the next layout must take the fix in"], ["waived", "Waived", null],
       ["excepted", "Excepted", null], ["not_evaluated", "Not evaluated", "counted: the rule could not check them here"],
       ["built_for", "Firmware built for another configuration", "outside this view's counts"]].forEach(function (fd) {
        var ids = (VIOL.folds || {})[fd[0]] || [];
        if (!ids.length) return;
        h += '<div class="at-sec mp-vfold fold-' + fd[0] + '"><h4>' + esc(fd[1]) + " · " + ids.length + "</h4>" + (fd[2] ? '<div class="mp-vnote">' + esc(fd[2]) + "</div>" : "");
        ids.forEach(function (id) { if (VROW[id]) h += vRowHTML(VROW[id], fd[0]); });
        h += "</div>";
      });
      return h;
    }
    function openViolations() { if (!VIOL) return; showViol = true; inspect(); }
    function headChips(o) {
      var r = o.roll || {};
      return (r.mis ? 1 : 0) + (r.unv ? 1 : 0) + (r.proposed && lensOn.proposed ? 1 : 0) + (r.not_grouped && lensOn["not-grouped"] ? 1 : 0) + (r.test_points && lensOn["test-points"] ? 1 : 0);
    }
    function countsText(o) {
      var r = o.roll || {}, out = [];
      if (r.groups != null) out.push(r.groups + (r.groups === 1 ? " group" : " groups"));
      if (r.parts != null) out.push(r.parts + (r.parts === 1 ? " part" : " parts"));
      if (o.modules && o.modules.length) out.push(o.modules.length + (o.modules.length === 1 ? " module" : " modules"));
      return out.join(" · ");
    }

    function depthOf(f) { return featChain(f.id).length; }
    function tileFlags(f, o) {
      var t = tiers[f.tier], s = "";
      if (f.tier) s += " tier-" + f.tier + (t && t.emph ? " emph-" + t.emph : "");
      if (ORIGIN && ORIGIN.tile === f.id) s += " origin";
      if (f.card) s += " nohw";
      if (f.chip) s += " oneline";
      if (o) return "feat k-" + o.kind + (f.parent ? " sub" : "") + olClass(o.prov) + " w-" + o.worst + s;
      if (f.kind === "portal" && PORTALS[f.id]) s += " portal-" + PORTALS[f.id].kind + (PORTALS[f.id].status === "proposed" ? " unc" : "");
      return (f.kind === "origin-card" ? "ocard" : "strip") + " k-" + f.kind + s;
    }
    function stripCount(f) { return (kids[f.id] || []).length + (partsIn[f.id] || []).length; }
    function chgHTML(id) {
      var ch = CHANGED[id];
      return ch ? '<span class="mp-chg" title="' + esc(ch.kind + (ch.why ? ": " + ch.why : "")) + '">Δ</span>' : "";
    }
    drawFps.slice().sort(function (a, b) { return depthOf(a) - depthOf(b); }).forEach(function (f) {
      var o = feats[f.id], flags = tileFlags(f, o);
      var g = tokEl(el("g", { "class": "mp-f " + flags, "data-id": f.id }, gFeats), tierOf[f.id]);
      el("rect", { "class": "mp-f-rect", x: fx(f.x), y: fx(f.y), width: fx(f.w), height: fx(f.h), rx: f.chip ? Math.min(f.h / 2, 18) : 9 }, g);
      if (ORIGIN && ORIGIN.tile === f.id) el("rect", { "class": "mp-f-origin", x: fx(f.x + 5), y: fx(f.y + 5), width: fx(Math.max(0, f.w - 10)), height: fx(Math.max(0, f.h - 10)), rx: 6 }, g);
      elOf[f.id] = g;
      var l = tokEl(document.createElement("div"), tierOf[f.id]);
      l.className = "mp-fl " + flags;
      l.setAttribute("data-for", f.id);
      if (o) {
        var tierTag = f.parent || (o.tier && zoneTier[f.id] === o.tier.id) ? "" : tierTagHTML(o.tier);
        l.innerHTML = '<div class="mp-fl-head tk-feature-name">' + (o.kind !== "product" && !tierTag ? '<span class="mp-kick">' + esc(o.kind) + "</span>" : "") +
          '<span class="mp-name">' + esc(o.name) + "</span>" + tagHTML(o.prov) + tierTag + variantHTML(o) + chgHTML(f.id) + '<span class="mp-roll tk-feature-roll">' + rollHTML(o.roll || {}) + violBadge(f.id) + "</span></div>" +
          '<div class="mp-fl-purpose tk-feature-purpose">' + tagHTML(o.prov) + esc(o.purpose || "") + "</div>" +
          (f.card ? '<div class="mp-fl-meta mp-fl-card">no circuit group and no peripheral found for it</div>' : "") +
          ((o.elsewhere || []).length ? '<div class="mp-fl-meta mp-fl-gap">' + esc(gapText(o.elsewhere[0])) + "</div>" : "") +
          '<div class="mp-fl-meta tk-feature-roll">' + esc(countsText(o)) + '</div><div class="mp-fl-meta tk-feature-prov"><i class="mp-pv ol-' + pv(o.prov).outline + '"></i>' + esc(provLine(o.prov, o)) + "</div>";
      } else if (f.kind === "origin-card") {
        l.innerHTML = '<div class="mp-fl-head"><span class="mp-kick">origin</span><span class="mp-name">' + esc(stripName(f)) + "</span></div>" +
          (ORIGIN && ORIGIN.reason ? '<div class="mp-fl-meta mp-fl-reason">' + esc(ORIGIN.reason) + "</div>" : "");
      } else {
        l.innerHTML = '<div class="mp-fl-head"><span class="mp-name">' + esc(stripName(f)) + (f.chip ? " · " + stripCount(f) : "") + "</span></div>";
      }
      labels.appendChild(l);
      lblOf[f.id] = l;
    });

    function portMark(p) {
      var ox = p.side === "l" ? -1 : p.side === "r" ? 1 : 0, oy = p.side === "t" ? -1 : p.side === "b" ? 1 : 0;
      if (p.dir === "in" || p.dir === "out") {
        var d = p.dir === "out" ? 1 : -1, ux = ox * d, uy = oy * d;
        return "M" + (5 * ux) + "," + (5 * uy) + "L" + (-4 * ux - 4 * uy) + "," + (-4 * uy + 4 * ux) + "L" + (-4 * ux + 4 * uy) + "," + (-4 * uy - 4 * ux) + "Z";
      }
      if (p.dir === "bidir") return "M0,-4.5L4.5,0L0,4.5L-4.5,0Z";
      return "M-3.5,-3.5h7v7h-7Z";
    }

    function buildPort(parent, f, p) {
      var key = netKey(p.net), name = netName(key);
      var g = el("g", { "class": "mp-port dir-" + p.dir + olClass(p.prov), "data-net": key, transform: "translate(" + fx(f.x + p.x) + "," + fx(f.y + p.y) + ")" }, parent);
      var inner = el("g", {}, g);
      el("path", { "class": "mp-port-mark", d: portMark(p) }, inner);
      var at = p.side === "l" ? { x: 9, y: 3.5, a: "start" } : p.side === "r" ? { x: -9, y: 3.5, a: "end" } : p.side === "t" ? { x: 0, y: 16, a: "middle" } : { x: 0, y: -9, a: "middle" };
      var t = el("text", { "class": "mp-port-lbl", x: at.x, y: at.y, "text-anchor": at.a }, inner);
      t.textContent = name;
      el("title", {}, g).textContent = name + " · " + ((VOC.port_dirs || {})[p.dir] || p.dir) + ((p.to || []).length ? " → " + p.to.map(nameOf).join(", ") : "");
      ports.push({ inner: inner, t: t, f: f, p: p, name: name, shown: name });
    }

    function buildTestPoint(parent, n, cid) {
      var a = ap[n.id], p0 = n.sym.pins[0], key = p0 && p0.net;
      var g = el("g", { "class": "mp-tp" + olClass(n.member_prov), "data-id": n.id, transform: "translate(" + fx(a.x) + "," + fx(a.y) + ")" }, parent);
      el("circle", { "class": "mp-tp-dot", r: 2.8 }, g);
      var lg = el("g", { "class": "mp-tp-l" }, g), t = el("text", { "class": "mp-tp-lbl", x: 8, y: 3.5 }, lg);
      t.textContent = n.ref;
      var chars = n.ref.length;
      if (key) {
        el("tspan", { "class": "net" }, t).textContent = " " + netName(key);
        chars += 1 + netName(key).length;
      }
      el("title", {}, g).textContent = n.ref + (n.role && n.role.text ? " — " + n.role.text : "");
      elOf[n.id] = g;
      tpEls.push({ g: g, l: lg, net: key, x: a.x, y: a.y, w: 10 + chars * TP_LABEL_CHAR_PX, c: cid });
    }

    contFps.forEach(function (f) {
      var o = groups[f.id], host;
      if (o) {
        host = el("g", { "class": "mp-g" + olClass(o.prov) + " w-" + o.worst + (o.empty ? " empty" : ""), "data-id": o.id }, gGroups);
        el("rect", { "class": "mp-g-rect", x: fx(f.x), y: fx(f.y), width: fx(f.w), height: fx(f.h), rx: 5 }, host);
        elOf[o.id] = host;
      } else {
        host = el("g", { "class": "mp-g bare", "data-id": f.id }, gGroups);
      }
      tokEl(host, tierOf[f.id]);
      var tg = el("g", { "class": "mp-tps" }, host);
      (partsIn[f.id] || []).forEach(function (pid) { var n = H.node(pid); if (isTP(n)) buildTestPoint(tg, n, f.id); });
      partsG[f.id] = { host: host, built: false };
      if (!o) return;
      var pg = el("g", { "class": "mp-ports" }, host);
      (o.ports || []).forEach(function (p) { if (p.x != null && p.y != null) buildPort(pg, f, p); });
      var l = tokEl(document.createElement("div"), tierOf[f.id]);
      l.className = "mp-gl" + olClass(o.prov) + " w-" + o.worst + (o.empty ? " empty" : "") + ((o.stage || []).length ? " stage" : "");

      l.innerHTML = '<div class="mp-gl-tab tk-group-name"><span class="mp-name">' + esc(o.name) + "</span>" + tagHTML(o.prov) + chgHTML(o.id) +
        '<span class="mp-roll tk-group-roll">' + rollHTML(o.roll || {}) + "</span></div>" +
        '<div class="mp-gl-body"><div class="mp-gl-purpose tk-group-purpose">' + tagHTML(o.prov) + esc(o.purpose || "") + "</div>" +
        '<div class="mp-gl-meta tk-group-roll">' + esc(countsText(o)) + (o.status !== "confirmed" && o.status !== "proposed" ? " · " + esc((VOC.item_status || {})[o.status] || o.status) : "") + "</div></div>";
      labels.appendChild(l);
      lblOf[o.id] = l;
    });

    function inRect(r, x, y) { return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h; }
    function clipMid(l) {
      var a = fp[l.a], b = fp[l.b], pts = l.pts, len = [0], i, total = 0, N = 80;
      for (i = 1; i < pts.length; i++) { total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); len.push(total); }
      function at(t) {
        var d = t * total;
        for (var j = 1; j < pts.length; j++) {
          if (d <= len[j] || j === pts.length - 1) {
            var seg = len[j] - len[j - 1] || 1, k = (d - len[j - 1]) / seg;
            return [pts[j - 1][0] + (pts[j][0] - pts[j - 1][0]) * k, pts[j - 1][1] + (pts[j][1] - pts[j - 1][1]) * k];
          }
        }
        return pts[0];
      }
      var best = [0, -1], run = null;
      for (i = 0; i <= N; i++) {
        var p = at(i / N), free = !(a && inRect(a, p[0], p[1])) && !(b && inRect(b, p[0], p[1]));
        if (free) { if (run === null) run = i; if (i - run > best[1] - best[0]) best = [run, i]; }
        else run = null;
      }
      return at(best[1] < 0 ? 0.5 : (best[0] + best[1]) / 2 / N);
    }

    function pathD(pts) { return "M" + pts.map(function (p) { return fx(p[0]) + "," + fx(p[1]); }).join("L"); }
    (MAP.links || []).forEach(function (l, i) {
      var d = pathD(l.pts);
      var g = tokEl(el("g", { "class": "mp-link k-" + l.kind + (l.prov ? olClass(l.prov) : ""), "data-link": i }, gLinks), null);

      if (l.id) elOf[l.id] = g;
      el("path", { "class": "mp-link-hit", d: d }, g);
      el("path", { "class": "mp-link-line", d: d, "stroke-width": fx(1.4 + Math.min(l.n, 6) * 0.75) }, g);
      el("title", {}, g).textContent = nameOf(l.a) + " ↔ " + nameOf(l.b) + " · " + l.n + " " + l.kind + " · " + l.nets.map(function (n) { return netName(netKey(n)); }).join(", ");
      var mid = clipMid(l);
      var pill = tokEl(el("g", { "class": "mp-link-pill k-" + l.kind, transform: "translate(" + fx(mid[0]) + "," + fx(mid[1]) + ")" }, gOver), null);
      var inner = el("g", {}, pill), txt = l.n + " " + l.kind, w = txt.length * 6.2 + 14;
      el("rect", { x: fx(-w / 2), y: -9, width: fx(w), height: 18, rx: 9 }, inner);
      el("text", { "text-anchor": "middle", y: 3.6 }, inner).textContent = txt;
      linkEls.push({ g: g, pill: pill, inner: inner, l: l });
    });

    (MAP.zones || []).forEach(function (zn) {
      if (!(zn.w > 0 && zn.h > 0)) return;
      var l = document.createElement("div");
      l.className = "mp-zl" + (zn.tier ? " tier-" + zn.tier : "") + " zone-" + zn.id;
      l.setAttribute("data-zone", zn.id);
      l.innerHTML = '<span class="mp-zl-name">' + esc(zn.name || zn.id) + "</span>" +
        (zn.drafted ? '<span class="mp-zl-drafted" title="' + esc(zn.drafted + " of its tiles have a tier no engineer has confirmed") + '">' + zn.drafted + " drafted</span>" : "");
      labels.appendChild(l);
      zoneEls.push({ z: zn, l: l });
    });

    function periphName(label) {
      return String(label).replace(/^GLOBAL_/, "").replace(/_(S|NS)$/, "");
    }
    blockFps.forEach(function (f) {
      if (f.kind === "periph-fold") { buildFold(f); return; }
      var ref = f.kind === "periph-ref", real = ref ? fp[f.of] : f, ent = periphEntry({ of: f.of, parent: real ? real.parent : f.parent });
      var n = H.node(f.of), prov = f.prov || (ent ? ent.prov : null), scope = f.scope || (ent ? ent.scope : null);
      var name = f.name || periphName(n ? n.label : String(f.of).replace(/^periph:/, ""));
      var warn = !ref && !!f.warn, change = !ref && f.change ? f.change : null;
      var g = tokEl(el("g", { "class": "mp-p" + (ref ? " ref" : "") + (warn ? " warn" : "") + (change ? " change" : "") + olClass(prov), "data-id": ref ? f.id : f.of }, gGroups), tierOf[f.id]);
      if (ref && (f.pts || []).length > 1) el("path", { "class": "mp-p-line", d: pathD(f.pts) }, g);
      el("rect", { "class": "mp-p-rect", x: fx(f.x), y: fx(f.y), width: fx(f.w), height: fx(f.h), rx: warn ? fx(f.h / 2) : 3 }, g);
      el("title", {}, g).textContent = (f.full || name) + (change ? " · decided: " + change.status + " in the devicetree" : (warn ? " · enabled in the devicetree, serves no feature: is it needed?" : (scope ? " · " + scope : ""))) +
        (ent && ent.via ? " · " + ent.via : "") + (ref ? " · stands in for the block on the origin tile" : "");
      if (!ref) elOf[f.of] = g;
      var l = tokEl(document.createElement("div"), tierOf[f.id]);
      l.className = "mp-pl" + (ref ? " ref" : "") + (warn ? " warn" : "") + (change ? " change" : "") + olClass(prov);
      l.innerHTML = change ? '<span class="mp-pl-name">⊘ ' + esc(name) + '</span><span class="mp-pl-scope">decided: ' + esc(change.status) + "</span>" : warn ? '<span class="mp-pl-name">⚠ ' + esc(name) + '</span><span class="mp-pl-scope">no feature · needed?</span>' :
        '<span class="mp-pl-name">' + esc(name) + "</span>" + tagHTML(prov) + (scope ? '<span class="mp-pl-scope">' + esc(scope) + "</span>" : "");
      labels.appendChild(l);
      if (!ref) lblOf[f.of] = l;
      blockEls.push({ f: f, g: g, l: l, ref: ref, name: name, nameEl: l.querySelector(".mp-pl-name"), prefix: change ? "⊘ " : warn ? "⚠ " : "", shown: name });
    });
    function buildFold(f) {
      var g = tokEl(el("g", { "class": "mp-p fold", "data-id": f.id }, gGroups), tierOf[f.id]);
      el("rect", { "class": "mp-p-rect", x: fx(f.x), y: fx(f.y), width: fx(f.w), height: fx(f.h), rx: 3 }, g);
      el("title", {}, g).textContent = (f.name || "") + ": " + (f.members || []).map(function (m) { return periphName(String(m).replace(/^periph:/, "")); }).join(", ");
      elOf[f.id] = g;
      var l = tokEl(document.createElement("div"), tierOf[f.id]);
      l.className = "mp-pl fold";
      l.innerHTML = '<span class="mp-pl-name">' + esc(f.name || "") + "</span>";
      labels.appendChild(l);
      lblOf[f.id] = l;
      blockEls.push({ f: f, g: g, l: l, ref: false, name: f.name || "", nameEl: l.querySelector(".mp-pl-name"), prefix: "", shown: f.name || "" });
    }

    function fmtVal(v) {
      if (v == null || v === "") return "none";
      if (typeof v === "string") return resolve(v) ? nameOf(v) : v;
      if (typeof v !== "object") return String(v);
      if (Array.isArray(v)) return v.length ? v.map(fmtVal).join(", ") : "none";
      return Object.keys(v).map(function (k) { return k + " " + fmtVal(v[k]); }).join(", ");
    }
    function ghostName(f) {
      if (f.name) return f.name;
      var ch = CHANGED[f.id], was = ch ? ch.was : null;
      if (typeof was === "string" && was && !/^[a-z]+:/.test(was)) return was;
      if (was && typeof was === "object" && (was.name || was.ref || was.label)) return was.name || was.ref || was.label;
      return String(f.id).replace(/^[a-z]+:([^:]+:)?/, "");
    }
    ghostFps.forEach(function (f) {
      if (f.kind === "activity") return;
      var ch = CHANGED[f.id];
      var g = tokEl(el("g", { "class": "mp-ghost k-" + f.kind, "data-id": f.id }, gGhosts), tierOf[f.id]);
      el("rect", { "class": "mp-ghost-rect", x: fx(f.x), y: fx(f.y), width: fx(f.w), height: fx(f.h), rx: 5 }, g);
      el("path", { "class": "mp-ghost-strike", d: "M" + fx(f.x) + "," + fx(f.y) + "L" + fx(f.x + f.w) + "," + fx(f.y + f.h) }, g);
      el("title", {}, g).textContent = ghostName(f) + " · removed" + (CHANGES && CHANGES.base ? " since " + CHANGES.base : "") + (ch && ch.why ? " · " + ch.why : "");
      elOf[f.id] = g;
      var l = tokEl(document.createElement("div"), tierOf[f.id]);
      l.className = "mp-ghl k-" + f.kind;
      l.innerHTML = '<span class="mp-ghl-name">' + esc(ghostName(f)) + '</span><span class="mp-ghl-k">removed</span>';
      labels.appendChild(l);
      lblOf[f.id] = l;
      ghostEls.push({ f: f, g: g, l: l });
    });

    var invEls = [], laneLbls = [], sideEls = {};
    function breakMark(parent, p, q) {
      var g = el("g", { "class": "mp-chain-break", transform: "translate(" + fx((p[0] + q[0]) / 2) + "," + fx((p[1] + q[1]) / 2) + ")" }, parent);
      var inner = el("g", {}, g);
      el("rect", { x: -9, y: -9, width: 18, height: 18, rx: 4 }, inner);
      el("path", { d: "M-4,5L1,-5M1,5L6,-5" }, inner);
      invEls.push(inner);
      return g;
    }
    var laned = {}, outEls = [];
    outFps.forEach(function (f) {
      var g = el("g", { "class": "mp-out", "data-id": f.id }, gChains);
      el("rect", { "class": "mp-out-rect", x: fx(f.x), y: fx(f.y), width: fx(f.w), height: fx(f.h), rx: 10 }, g);
      var o = f.outside || {};
      el("title", {}, g).textContent = (f.name || f.id) + " · " + (o.note || "outside the product") + (o.combines ? " · combines " + o.combines : "");
      var l = document.createElement("div");
      l.className = "mp-out-l";
      l.innerHTML = '<span class="mp-out-name">' + esc(f.name || f.id) + '</span><span class="mp-out-note">' + esc(o.note || "outside the product") + "</span>" +
        (o.combines ? '<span class="mp-out-combines">' + esc(o.combines) + "</span>" : "");
      labels.appendChild(l);
      outEls.push({ f: f, l: l });
    });
    (MAP.lanes || []).forEach(function (ln) {
      laned[ln.chain] = 1;
      var v = pv(ln.prov), brk = {}, pts = ln.pts || [], i, labelled = {};
      (ln.breaks || []).forEach(function (b) { brk[b] = 1; });
      var g = tokEl(el("g", { "class": "mp-lane lane-" + ln.lane + " ol-" + v.outline + (v.proposed ? " drafted unc" : ""), "data-chain": ln.chain }, gChains), CHAIN_TIER);
      el("title", {}, g).textContent = (ln.name || ln.chain) + " · lane " + (ln.lane + 1) + " · " + v.name + ((ln.breaks || []).length ? " · " + ln.breaks.length + " hop not found" : "");
      var markAt = {};
      (ln.marks || []).forEach(function (m) { markAt[m.i] = m; });
      for (i = 1; i < pts.length; i++) {
        var merged = ln.merge != null && i > ln.merge;
        el("path", { "class": "mp-lane-seg" + (brk[i - 1] ? " break" : "") + (merged ? " merged" : ""), d: pathD([pts[i - 1], pts[i]]) }, g);
        if (brk[i - 1]) breakMark(g, pts[i - 1], pts[i]).appendChild(el("title", {})).textContent = "no hop found into " + ((markAt[i] || {}).label || "the next stage");
      }
      (ln.marks || []).forEach(function (m) {
        var p = pts[m.i];
        if (!p) return;
        var shared = m.i === 0 || (ln.merge != null && m.i >= ln.merge);
        var dot = el("circle", { "class": "mp-lane-dot" + (m.i === 0 ? " source" : "") + (shared ? " shared" : ""), cx: fx(p[0]), cy: fx(p[1]), r: m.i === 0 ? 9 : 6 }, g);
        el("title", {}, dot).textContent = m.label + " · " + nameOf(m.at) + (m.hop ? " · " + m.hop.kind + (m.hop.medium ? " (" + m.hop.medium + ")" : "") + ": " + m.hop.basis : "");
        if ((shared && ln.lane !== 0) || m.i === 0 || m.i === pts.length - 1 || labelled[m.at]) return;
        labelled[m.at] = 1;
        var l = tokEl(document.createElement("div"), CHAIN_TIER), text = (m.name || m.label) + (m.hop && m.hop.kind === "physical" && m.hop.medium ? " · " + m.hop.medium : "");
        l.className = "mp-cl mp-lane-l lane-" + ln.lane + " ol-" + v.outline + (v.proposed ? " unc" : "");
        l.textContent = text;
        l.title = m.label;
        labels.appendChild(l);
        laneLbls.push({ l: l, p: p, text: text });
      });
    });
    (MAP.chains || []).forEach(function (ch) {
      if (laned[ch.id]) return;
      var v = pv(ch.prov), brk = {}, pts = ch.pts || [], chips = ch.chips || [], i;
      (ch.breaks || []).forEach(function (b) { brk[b] = 1; });
      var g = tokEl(el("g", { "class": "mp-chain ol-" + v.outline + (v.proposed ? " drafted" : "") + " route-" + (ch.route || "axis"), "data-chain": ch.id }, gChains), CHAIN_TIER);
      el("title", {}, g).textContent = (ch.name || ch.id) + " · " + v.name + ((ch.breaks || []).length ? " · " + ch.breaks.length + " hop not found" : "");
      if (pts.length === chips.length && pts.length > 1) {
        for (i = 1; i < pts.length; i++) {
          el("path", { "class": "mp-chain-seg" + (brk[chips[i].stage] ? " break" : ""), d: pathD([pts[i - 1], pts[i]]) }, g);
          if (brk[chips[i].stage]) breakMark(g, pts[i - 1], pts[i]).appendChild(el("title", {})).textContent = "no hop found into " + chips[i].label;
        }
      } else if (pts.length > 1) el("path", { "class": "mp-chain-seg", d: pathD(pts) }, g);
      chips.forEach(function (c) {
        var ok = !!resolve(c.at);
        var cg = el("g", { "class": "mp-chip-b" + (c["in"] ? "" : " ext") + (brk[c.stage] ? " after-break" : "") + (ok ? "" : " loose"), "data-chip": c.at }, g);
        el("rect", { x: fx(c.x), y: fx(c.y), width: fx(c.w), height: fx(c.h), rx: fx(Math.min(c.h / 2, 12)) }, cg);
        el("title", {}, cg).textContent = c.label + " · " + nameOf(c.at) + (c.hop ? " · " + c.hop.kind + ": " + c.hop.basis : brk[c.stage] ? " · no hop found into this stage" : "");
        var l = tokEl(document.createElement("div"), CHAIN_TIER);
        l.className = "mp-cl" + (c["in"] ? "" : " ext") + " ol-" + v.outline;
        l.textContent = c.label;
        labels.appendChild(l);
        chipEls.push({ c: c, l: l, g: cg });
      });
    });

    var flightEls = [], flightRef = {};
    if (FLIGHT) {
      (FLIGHT.refs || []).forEach(function (r) { flightRef[r.id] = r; });
      var gFlight = el("g", { "class": "mp-flight" }, root);
      var defs = svg.querySelector("defs") || el("defs", {}, svg);
      if (!svg.querySelector("#mp-flight-hatch")) {
        var pat = el("pattern", { id: "mp-flight-hatch", width: 8, height: 8, patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)" }, defs);
        el("line", { "class": "mp-flight-hatch-line", x1: 0, y1: 0, x2: 0, y2: 8 }, pat);
      }
      var refWords = function (id) { var r = flightRef[id]; return r ? r.ref + " at " + r.tip + (r.state === "landed-unbuilt" ? ", on the trunk, not built" : ", not in the built commit") : id; };
      (FLIGHT.strips || []).forEach(function (s) {
        var g = el("g", { "class": "mp-flight-strip", "data-id": s.id }, gFlight);
        el("rect", { x: fx(s.x), y: fx(s.y), width: fx(s.w), height: fx(s.h), rx: 6 }, g);
        var l = document.createElement("div");
        l.className = "mp-flight-l strip";
        l.textContent = s.name;
        labels.appendChild(l);
        flightEls.push({ r: { x: s.x + 4, y: s.y + 2, w: s.w - 8, h: 14 }, l: l });
      });
      (FLIGHT.ghosts || []).forEach(function (gh) {
        var r = flightRef[gh.ref] || {};
        var g = el("g", { "class": "mp-flight-ghost k-" + gh.kind + (r.state === "landed-unbuilt" ? " landed" : ""), "data-id": gh.id, "data-flight": gh.ref }, gFlight);
        el("rect", { x: fx(gh.x), y: fx(gh.y), width: fx(gh.w), height: fx(gh.h), rx: 3 }, g);
        el("title", {}, g).textContent = (gh.kind === "more" ? gh.name + " more in flight" : gh.name + " · " + gh.kind) + " · on " + refWords(gh.ref) + (gh.gate ? " · " + gh.gate : "");
        if (!elOf[gh.id]) elOf[gh.id] = g;
        var l = document.createElement("div");
        l.className = "mp-flight-l ghost";
        l.innerHTML = '<span class="mp-flight-name">' + esc(gh.name) + "</span>" + (gh.kind !== "more" ? '<span class="mp-flight-chip">' + esc(gh.chip) + "</span>" : "") +
          (gh.gate ? '<span class="mp-flight-gate">' + esc(gh.gate) + "</span>" : "");
        labels.appendChild(l);
        flightEls.push({ r: gh, l: l });
      });
      (FLIGHT.marks || []).forEach(function (mk) {
        var f = fp[mk.id];
        if (!f) return;
        var g = el("g", { "class": "mp-flight-mark", "data-id": mk.id }, gFlight);
        el("path", { d: "M" + fx(f.x + f.w - 14) + "," + fx(f.y) + "H" + fx(f.x + f.w) + "V" + fx(f.y + 14) + "Z" }, g);
        el("title", {}, g).textContent = "changed in flight on " + mk.refs.map(refWords).join("; ");
      });
      (FLIGHT.hops || []).forEach(function (hp) {
        if (!hp.pts || hp.pts.length < 2) return;
        var g = el("g", { "class": "mp-flight-hop ev-" + hp.evidence + (hp.answered ? " answered" : ""), "data-chain": hp.chain, "data-stage": hp.stage, "data-flight": hp.ref }, gFlight);
        var a = hp.pts[0], b = hp.pts[hp.pts.length - 1];
        el("rect", { "class": "mp-flight-band", x: fx(Math.min(a[0], b[0])), y: fx(a[1] - 4), width: fx(Math.abs(b[0] - a[0])), height: 8, rx: 4 }, g);
        el("path", { "class": "mp-flight-line", d: pathD(hp.pts) }, g);
        el("title", {}, g).textContent = "in flight on " + refWords(hp.ref) + " (" + hp.evidence + (hp.evidence === "link" ? ", read from the branch's text" : "") + ")" + (hp.answered ? " · answered: in flight" : "");
        if (hp.mid) {
          var l = document.createElement("div");
          l.className = "mp-flight-l hopchip";
          l.textContent = "⇢ " + hp.chip;
          labels.appendChild(l);
          flightEls.push({ r: { x: hp.mid[0] - 60, y: hp.mid[1] - 22, w: 120, h: 16 }, l: l });
        }
      });
    }
    function flightPanel(id) {
      var row = FLIGHT && FLIGHT.near ? FLIGHT.near[id] : null;
      if (!row || !(row.flight || []).length) return "";
      var items = row.flight.map(function (p) {
        return "<li><code>" + esc(p[0]) + "</code> " + esc(p[1]) + "</li>";
      }).join("");
      return '<div class="at-sec mp-flight-sec"><div class="at-h">In flight</div><p class="mp-flight-note">On unmerged branches, read from local refs as text, not in the built commit · refs read ' +
        esc(String(FLIGHT.read || "").replace("T", " ").slice(0, 16)) + "</p><ul>" + items + "</ul></div>";
    }

    var FACE_PATH = { w: "M-7,0L0,-5L0,5Z", e: "M7,0L0,-5L0,5Z", n: "M0,-7L-5,0L5,0Z", s: "M0,7L-5,0L5,0Z" };
    var FACE_TEXT = { w: { x: 6, y: 3.5, a: "start" }, e: { x: -6, y: 3.5, a: "end" }, n: { x: 0, y: 14, a: "middle" }, s: { x: 0, y: -8, a: "middle" } };
    var originUnc = ORIGIN && feats[ORIGIN.tile] ? pv(feats[ORIGIN.tile].prov).proposed : false;
    if (ORIGIN) (ORIGIN.sides || []).forEach(function (sd) {
      var l = tokEl(document.createElement("div"), tierOf[ORIGIN.tile]);
      l.className = "mp-side side-" + sd.side + (originUnc ? " unc" : "");
      l.textContent = sd.count + " · " + sd.names.join(", ") + (sd.count > sd.names.length ? " …" : "");
      l.title = sd.count + " shared peripherals face " + (sd.zone || "this side");
      labels.appendChild(l);
      sideEls[sd.side] = { l: l, sd: sd };
    });
    if (ORIGIN) (ORIGIN.faces || []).forEach(function (fc) {
      var n = H.node(fc.periph), name = periphName(n ? n.label : String(fc.periph).replace(/^periph:/, "")), side = FACE_PATH[fc.side] ? fc.side : "e";
      var g = tokEl(el("g", { "class": "mp-face side-" + side + (originUnc ? " unc" : ""), "data-face": fc.block || fc.periph, transform: "translate(" + fx(fc.x) + "," + fx(fc.y) + ")" }, gOver), tierOf[ORIGIN.tile]);
      var inner = el("g", {}, g), at = FACE_TEXT[side];
      el("path", { "class": "mp-face-mark", d: FACE_PATH[side] }, inner);
      el("text", { "class": "mp-face-lbl", x: at.x, y: at.y, "text-anchor": at.a }, inner).textContent = name;
      el("title", {}, g).textContent = name + (fc.to ? " → " + nameOf(fc.to) : "");
      faceEls.push({ fc: fc, g: g, inner: inner });
    });
    if (ORIGIN && ORIGIN.x != null && ORIGIN.y != null) {
      var og = el("g", { "class": "mp-origin-mark", transform: "translate(" + fx(ORIGIN.x) + "," + fx(ORIGIN.y) + ")" }, gOver);
      var oin = el("g", {}, og);
      el("path", { d: "M-11,0H11M0,-11V11" }, oin);
      el("circle", { r: 4.5 }, oin);
      el("title", {}, og).textContent = "origin · rung " + ORIGIN.rung + (ORIGIN.reason ? ": " + ORIGIN.reason : "");
      originEl = { g: og, inner: oin };
    }

    function decoratePart(n, g, cid) {
      var s = n.sym, own = groups[cid];
      if (pv(n.member_prov).proposed) {
        g.classList.add("unc");
        if (!own || !pv(own.prov).proposed) {
          var hw = s.w + 12, hh = s.h + (s.w <= 12 ? 2 * 8 : 0) + 12;
          el("rect", { "class": "mp-halo ol-" + pv(n.member_prov).outline, x: fx(-hw / 2), y: fx(-hh / 2), width: fx(hw), height: fx(hh), rx: 4 }, g);
        }
      }
      if (n.role && n.role.kind) {
        var lines = (s.lab && s.lab.t ? s.lab.t : n.label).split("\n").length;
        var above = s.lab && s.lab.a === "middle", word = (VOC.roles || {})[n.role.kind] || n.role.kind;
        var lx = s.lab ? s.lab.x : 0, anchor = s.lab ? s.lab.a : "start", box = fp[cid], me = ap[n.id];
        if (anchor === "start" && box) {
          var room = box.x + box.w - me.x - lx - 2;
          (partsIn[cid] || []).forEach(function (other) {
            var o = ap[other], on = H.node(other);
            if (other === n.id || o.x <= me.x || Math.abs(o.y - me.y) > on.sym.h / 2 + FONT * 3) return;
            room = Math.min(room, o.x - on.sym.w / 2 - me.x - lx - 2);
          });
          var fit = Math.floor(room / ROLE_CHAR_W);
          if (fit < word.length) word = fit >= 5 ? word.slice(0, fit - 1) + "…" : "";
        }
        var t = el("text", { "class": "mp-role", x: lx, y: fx((s.lab ? s.lab.y : 0) + (above ? -1 : lines) * FONT * 1.2), "text-anchor": anchor }, g.querySelector(".at-near"));
        t.textContent = word;
      }
      if (n.role && n.role.text) el("title", {}, g).textContent = n.ref + " — " + n.role.text;
      g.querySelectorAll(".at-nl").forEach(function (t2) { t2.classList.add("nl-key"); });
      if (n.bb) billboards[n.id] = n;
    }

    function ensureParts(cid) {
      var c = partsG[cid];
      if (!c || c.built) return;
      c.built = true;
      c.p = el("g", { "class": "mp-parts" }, c.host);
      (partsIn[cid] || []).forEach(function (pid) {
        var n = H.node(pid);
        if (isTP(n)) return;
        var g = H.buildPart(n, c.p);
        g.setAttribute("transform", "translate(" + fx(ap[pid].x) + "," + fx(ap[pid].y) + ")");
        decoratePart(n, g, cid);
        elOf[pid] = g;
        (lensMarks[pid] || []).forEach(function (l) { g.classList.add("lm-" + l); });
      });
      paintSel();
      paintMarks();
      lastZ = -1;
    }

    Object.keys(lensMarks).forEach(function (a) {
      lensMarks[a].forEach(function (l) {
        if (elOf[a]) elOf[a].classList.add("lm-" + l);
        if (lblOf[a]) lblOf[a].classList.add("lm-" + l);
      });
    });

    function fillOf(container) { var i = levelIx[container]; return i == null ? Infinity : MAP.levels[i].fill; }
    function flyFill(container) { return Math.min(FILL_MAX, fillOf(container) * FILL_GAIN); }
    function ratio(w, h) { return Math.max(w * cam.z / (view.w || 1), h * cam.z / (view.h || 1)); }
    function rectDist(r, x, y) {
      var dx = Math.max(r.x - x, 0, x - r.x - r.w), dy = Math.max(r.y - y, 0, y - r.y - r.h);
      return Math.hypot(dx, dy);
    }
    function pickAt(list, x, y) {
      var best = null, bd = Infinity;
      list.forEach(function (r) {
        var d = rectDist(r, x, y);
        if (d < bd || (d === bd && best && r.w * r.h < best.w * best.h)) { bd = d; best = r; }
      });
      return best;
    }
    function viewRect() {
      var w = view.w / cam.z, h = view.h / cam.z;
      return { x: cam.x - w / 2, y: cam.y - h / 2, w: w, h: h };
    }
    function hits(a, b) { return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y; }

    function computeLevel() {
      var f = pickAt(featFps, cam.x, cam.y), g = pickAt(contFps, cam.x, cam.y), L = 0, p = null, vr = viewRect();
      if (f) {
        var top = fp[featChain(f.id)[0]] || f;
        if (levelIx.feature != null && (ratio(f.w, f.h) >= fillOf("feature") || ratio(top.w, top.h) >= fillOf("feature"))) L = levelIx.feature;
      }
      if (g && hits(g, vr) && levelIx.group != null && ratio(g.w, g.h) >= fillOf("group")) {
        L = levelIx.group;
        var big = 0, bd = Infinity;
        (partsIn[g.id] || []).forEach(function (pid) {
          var n = H.node(pid), a = ap[pid];
          if (!hits({ x: a.x - n.sym.w / 2, y: a.y - n.sym.h / 2, w: n.sym.w, h: n.sym.h }, vr)) return;
          big = Math.max(big, ratio(n.sym.w, n.sym.h));
          var d = Math.hypot(a.x - cam.x, a.y - cam.y);
          if (d < bd) { bd = d; p = pid; }
        });
        if (levelIx.part != null && big >= fillOf("part")) L = levelIx.part;
        else p = null;
        if (p && selR && selR.kind === "part" && ap[sel] && ap[sel].c === g.id) p = sel;
      } else g = L >= 1 ? g : null;
      focus = { f: f ? f.id : null, g: g ? g.id : null, p: p };
      return L;
    }

    function blockShown(id) {
      var t = fp[id] ? tok(id) : null;
      return !!t && !!t["d-periph-block"];
    }
    function syncClasses() {
      var lv = MAP.levels[level];
      applyTokens();
      faceEls.forEach(function (fe) {
        var b = fp[fe.fc.block];
        fe.g.classList.toggle("with-block", !!b && !!ORIGIN && b.parent === ORIGIN.tile && blockShown(b.id));
      });

      var c = ["atlas-map-wrap", "mp-on", "pl-" + plane, "lv-" + level];
      LENSES.forEach(function (l) { if (lensOn[l.id]) c.push("lens-" + l.id); });
      if (changedOn()) c.push("show-changed");
      if (hideUnc) c.push("hide-unc");
      if (sel || selNet || selLink != null) c.push("mp-sel");
      if (FONT * cam.z >= READABLE_PX) c.push("lod-read");
      wrap.className = c.join(" ");
      Object.keys(PORTALS).forEach(function (id) { if (elOf[id]) elOf[id].classList.toggle("mp-mate", !!(selR && selR.portal && selR.portal.mate === id)); });
      levelEl.textContent = lv.id + " · " + lv.name;
      layoutDirty = true;
    }

    (function () {
      var rows = {};
      ports.forEach(function (p) {
        if (p.p.side !== "t" && p.p.side !== "b") return;
        var k = p.f.id + "|" + p.p.side;
        (rows[k] = rows[k] || []).push(p);
      });
      Object.keys(rows).forEach(function (k) {
        var row = rows[k].sort(function (a, b) { return a.p.x - b.p.x; });
        row.forEach(function (p, i) {
          var left = i ? p.p.x - row[i - 1].p.x : Infinity, right = i < row.length - 1 ? row[i + 1].p.x - p.p.x : Infinity;
          p.gap = row.length > 1 ? Math.min(left, right) : null;
        });
      });
    })();

    function placeBox(l, r, z) {
      l.style.left = fx(r.x * z) + "px"; l.style.top = fx(r.y * z) + "px";
      l.style.width = fx(r.w * z) + "px"; l.style.height = fx(r.h * z) + "px";
    }
    function layoutLabels() {
      var z = cam.z;
      drawFps.forEach(function (f) {
        var t = tok(f.id), groupsDrawn = t["d-group-block"] || t["d-group-outline"];
        var l = lblOf[f.id], w = f.w * z, hh = (groupsDrawn ? headH[f.id].all : headH[f.id].feat) * z;
        var fo = feats[f.id], tab = !!fo && w >= 60 && !!t["l-feature-name"] && hh < (groupsDrawn || blocksIn[f.id] && t["d-periph-block"] ? TAB_UNDER_CHILDREN_PX : 16);

        l.classList.toggle("tab", tab);
        var tagPx = canvasTags() && pv(fo ? fo.prov : null).tag ? TAB_TAG_PX : 0;
        if (tab) {
          l.style.left = fx(f.x * z + 8) + "px"; l.style.top = fx(f.y * z - TAB_HALF_PX) + "px";
          l.style.width = ""; l.style.maxWidth = fx(w - 16) + "px"; l.style.height = "";
          l.classList.remove("xs", "sm");
          l.classList.add("one");
          l.classList.toggle("tight", HEAD_NAME_CHAR_PX * fo.name.length + tagPx + (fo.tier && !f.parent && t["l-tier-tag"] && zoneTier[f.id] !== fo.tier.id ? TAB_TAG_PX : 0) + 24 > w - 16);
          return;
        }
        l.style.left = fx(f.x * z) + "px"; l.style.top = fx(f.y * z) + "px";
        l.style.width = fx(w) + "px"; l.style.height = fx(hh) + "px"; l.style.maxWidth = "";
        l.classList.toggle("xs", w < 60 || hh < 16);
        l.classList.toggle("sm", w < 150 || hh < 30);
        var headPxNow = (f.head != null ? f.head : headH[f.id].all) * z;
        var oneLine = fo ? headPxNow < TWO_LINE_HEAD_PX && hh < (groupsDrawn ? ONE_LINE_UNDER_TABS_PX : ONE_LINE_PX) : hh < (groupsDrawn ? ONE_LINE_UNDER_TABS_PX : ONE_LINE_PX);
        l.classList.toggle("one", oneLine);
        if (fo && f.parent && level === 0 && NAME_CHAR_PX * (oneLine ? fo.name.length : name_chars(fo.name)) * NAME_KEEP_SHARE > w - NAME_PAD_PX) l.classList.add("xs");
        l.classList.toggle("tight", !!fo && oneLine && !!tagPx && HEAD_NAME_CHAR_PX * fo.name.length + TAB_TAG_PX + (fo.kind !== "product" ? TAB_KICK_PX : 0) > w - 22);
        var pur = l.querySelector(".mp-fl-purpose");
        if (pur && t["l-feature-name"] && w >= 60 && hh >= 16) {
          var chips = t["l-feature-roll"] && !oneLine ? headChips(feats[f.id]) : 0;
          var nameLines = NAME_CHAR_PX * feats[f.id].name.length + NAME_PAD_PX + (chips ? HEAD_CHIP_PX * chips : 0) > w ? 2 : 1;
          var headPx = Math.max(nameLines * NAME_LINE_PX + 6, Math.min(headPxNow, HEAD_LINE_PX * 2));
          var avail = hh - 16 - headPx, metas = l.querySelectorAll(".mp-fl-meta"), wide = w >= PURPOSE_MIN_PX;
          var wantPur = wide && t["l-feature-purpose"] && avail >= 21, i;
          for (i = 0; i < metas.length; i++) {
            var on = wide && (metas[i].classList.contains("mp-fl-card") || t[metas[i].classList.contains("tk-feature-prov") ? "l-feature-prov" : "l-feature-roll"]) && avail >= (wantPur ? 21 : 0) + 19 * (i + 1);
            metas[i].classList.toggle("nofit", !on);
            if (on) avail -= 19;
          }
          var lines = Math.floor((avail - 4) / 17);
          pur.style.webkitLineClamp = Math.max(1, lines);
          pur.classList.toggle("nofit", lines < 1 || !wide);
        }
      });
      contFps.forEach(function (f) {
        var l = lblOf[f.id], o = groups[f.id];
        if (!l || !o) return;
        var t = tok(f.id), portsDrawn = t["d-group-port"];
        var w = f.w * z, bodyH = f.h;
        if (portsDrawn) (o.ports || []).forEach(function (p) { if (p.y != null && p.y > 8) bodyH = Math.min(bodyH, p.y); });
        var hpx = bodyH * z - (portsDrawn && bodyH < f.h ? 20 : 12);
        l.style.left = fx(f.x * z) + "px"; l.style.top = fx(f.y * z) + "px"; l.style.width = fx(w) + "px";
        l.classList.toggle("xs", w < 50 || level === 0 && TAB_NAME_CHAR_PX * o.name.length * NAME_KEEP_SHARE > w - TAB_PAD_PX);
        var softChips = t["l-group-roll"] ? headChips(o) - (o.roll && o.roll.mis ? 1 : 0) - (o.roll && o.roll.unv ? 1 : 0) : 0;
        l.classList.toggle("tight", TAB_NAME_CHAR_PX * o.name.length + (pv(o.prov).tag ? TAB_TAG_PX : 0) + TAB_CHIP_PX * softChips + TAB_PAD_PX > w);
        var body = l.querySelector(".mp-gl-body");
        body.style.height = fx(Math.max(0, hpx)) + "px";
        var lines = Math.floor((hpx - 14 - (t["l-group-roll"] ? 18 : 0)) / 16);
        var pur = l.querySelector(".mp-gl-purpose");
        pur.style.webkitLineClamp = Math.max(1, lines);
        pur.classList.toggle("nofit", lines < 1 || w < GROUP_PURPOSE_MIN_PX);
        l.querySelector(".mp-gl-meta").classList.toggle("nofit", hpx < 30 || w < 110);
      });
      blockEls.forEach(function (b) {
        placeBox(b.l, b.f, z);
        var txt = blockText(b.name, Math.floor((b.f.w * z - BLOCK_PAD_PX) / BLOCK_CHAR_PX));
        if (txt !== b.shown && b.nameEl) { b.shown = txt; b.nameEl.textContent = b.prefix + txt; }
        b.l.classList.toggle("xs", !txt || b.f.w * z < BLOCK_LABEL_MIN_PX || b.f.h * z < 14);
        b.l.classList.toggle("sm", b.f.h * z < 34);
      });
      layoutFaces(z);
      layoutLanes(z);
      Object.keys(PLX).forEach(function (p) { PLX[p].layout(z, level); });
      ghostEls.forEach(function (gh) {
        placeBox(gh.l, gh.f, z);
        gh.l.classList.toggle("xs", gh.f.w * z < BLOCK_LABEL_MIN_PX || gh.f.h * z < 12);
      });
      flightEls.forEach(function (x) {
        placeBox(x.l, x.r, z);
        x.l.classList.toggle("xs", x.r.w * z < CHIP_LABEL_MIN_PX || x.r.h * z < 9);
      });
      chipEls.forEach(function (c) {
        placeBox(c.l, c.c, z);
        c.l.style.lineHeight = fx(c.c.h * z) + "px";
        c.l.classList.toggle("xs", c.c.w * z < CHIP_LABEL_MIN_PX || c.c.h * z < 11);
      });
      outEls.forEach(function (o) { placeBox(o.l, o.f, z); o.l.classList.toggle("xs", o.f.w * z < BLOCK_LABEL_MIN_PX); o.l.classList.toggle("sm", o.f.w * z < OUT_NOTE_MIN_PX); });
      zoneEls.forEach(function (zl) {
        zl.l.style.left = fx(zl.z.x * z) + "px"; zl.l.style.top = fx(zl.z.y * z) + "px";
        zl.l.style.maxWidth = fx(Math.max(zl.z.w * z, ZONE_HEAD_MIN_PX)) + "px";
        zl.l.classList.toggle("lift", (zl.z.tiles || []).some(function (id) { return lblOf[id] && lblOf[id].classList.contains("tab") && fp[id] && Math.abs(fp[id].y - zl.z.y) < 1; }));
      });

      var inv = "scale(" + (1 / z).toFixed(5) + ")";
      faceEls.forEach(function (fe) { fe.inner.setAttribute("transform", inv); });
      if (originEl) originEl.inner.setAttribute("transform", inv);
      invEls.forEach(function (e) { e.setAttribute("transform", inv); });
      ports.forEach(function (p) {
        if (!tok(p.f.id)["d-group-port"]) return;
        p.inner.setAttribute("transform", inv);
        var room = Math.floor((p.f.w * z * 0.46 - 12) / PORT_CHAR_PX);
        if (p.gap != null) room = Math.min(room, Math.floor((p.gap * z - 6) / PORT_CHAR_PX));
        var txt = room >= p.name.length ? p.name : room >= 3 ? p.name.slice(0, room - 1) + "…" : "";
        if (txt !== p.shown) { p.shown = txt; p.t.textContent = txt; }
      });
      linkEls.forEach(function (le) { le.inner.setAttribute("transform", inv); });
      if (lensOn["test-points"]) {
        var placed = [];
        ports.forEach(function (p) {
          var t = tok(p.f.id);
          if (!t["d-group-port"] || !t["l-port-net"] || t["d-part-symbol"]) return;
          var pw = p.shown.length * PORT_CHAR_PX + 12, px = (p.f.x + p.p.x) * z, py = (p.f.y + p.p.y) * z;
          placed.push({ x: p.p.side === "r" ? px - pw : p.p.side === "l" ? px : px - pw / 2, y: py - TP_LABEL_H_PX / 2, w: pw, h: TP_LABEL_H_PX });
        });
        tpEls.forEach(function (t) {
          if (!tok(t.c)["d-test-point-dot"]) return;
          var r = { x: t.x * z + 4, y: t.y * z - TP_LABEL_H_PX / 2, w: t.w, h: TP_LABEL_H_PX };
          var free = !(hideUnc && t.g.classList.contains("unc")) && !placed.some(function (q) { return hits(r, q); });
          t.l.style.display = free ? "" : "none";
          if (!free) return;
          placed.push(r);
          t.l.setAttribute("transform", inv);
        });
      }
      Object.keys(billboards).forEach(function (id) {
        var n = billboards[id], show = n.sym.w * z >= 20;
        n.bb.style.display = show ? "" : "none";
        if (show) n.bb.setAttribute("transform", "translate(0," + fx(-n.sym.h / 2 - 4) + ") " + inv);
      });
      pulse.setAttribute("r", fx(12 / z));
      zoomEl.textContent = (z * 100 < 10 ? (z * 100).toFixed(1) : Math.round(z * 100)) + "%";
    }

    function blockText(name, room) {
      if (room >= name.length) return name;
      var m = /^(.*?[A-Za-z])(\d+)$/.exec(name);
      if (m && room >= m[2].length + 2) return m[1].slice(0, room - m[2].length - 1) + "·" + m[2];
      return m ? "" : (room >= 3 ? name.slice(0, room - 1) + "…" : "");
    }
    function layoutFaces(z) {
      var bySide = {};
      faceEls.forEach(function (fe) { (bySide[fe.fc.side] = bySide[fe.fc.side] || []).push(fe); });
      Object.keys(bySide).forEach(function (side) {
        var list = bySide[side].sort(function (a, b) { return a.fc.order - b.fc.order; }), axis = side === "w" || side === "e" ? "y" : "x", hid = 0;
        list.forEach(function (fe, i) {
          var prev = i ? Math.abs(fe.fc[axis] - list[i - 1].fc[axis]) * z : Infinity;
          var next = i < list.length - 1 ? Math.abs(list[i + 1].fc[axis] - fe.fc[axis]) * z : Infinity;
          var off = Math.min(prev, next) < FACE_GAP_PX || level === 0 && !!sideEls[side];
          fe.g.classList.toggle("nolbl", off);
          if (off) hid++;
        });
        var se = sideEls[side];
        if (se) se.l.classList.toggle("on", hid > 0);
      });
      Object.keys(sideEls).forEach(function (side) {
        var se = sideEls[side], t = fp[ORIGIN.tile];
        if (!t) return;
        var x = side === "w" ? t.x : t.x + t.w, y = side === "n" ? t.y : side === "s" ? t.y + t.h : t.y + t.h / 2;
        se.l.style.left = fx(x * z) + "px"; se.l.style.top = fx(y * z) + "px";
      });
    }
    function layoutLanes(z) {
      var placed = [];
      laneLbls.forEach(function (ll) {
        var w = ll.text.length * LANE_LABEL_CHAR_PX + LANE_LABEL_PAD_PX, r = { x: ll.p[0] * z - w / 2, y: ll.p[1] * z - LANE_LABEL_LIFT_PX, w: w, h: LANE_LABEL_H_PX };
        var free = !placed.some(function (q) { return hits(r, q); });
        ll.l.classList.toggle("clash", !free);
        if (free) placed.push(r);
        ll.l.style.left = fx(r.x) + "px"; ll.l.style.top = fx(r.y) + "px"; ll.l.style.width = fx(w) + "px";
      });
    }
    function canvasTags() { return level > 1; }
    function name_chars(name) {
      var words = String(name).split(/\s+/), best = String(name).length, k;
      for (k = 1; k < words.length; k++) best = Math.min(best, Math.max(words.slice(0, k).join(" ").length, words.slice(k).join(" ").length));
      return best;
    }

    function cull() {
      var vr = viewRect();
      contFps.forEach(function (f) {
        var c = partsG[f.id], vis = !!tok(f.id)["d-part-symbol"] && hits(f, vr);
        if (vis) ensureParts(f.id);
        if (c.built && shown[f.id] !== vis) {
          shown[f.id] = vis;
          c.p.style.display = vis ? "" : "none";
        }
      });
    }

    function render() {
      var z = cam.z;
      root.setAttribute("transform", "translate(" + fx(view.w / 2) + "," + fx(view.h / 2) + ") scale(" + z.toFixed(5) + ") translate(" + fx(-cam.x) + "," + fx(-cam.y) + ")");
      labels.style.transform = "translate(" + fx(view.w / 2 - cam.x * z) + "px," + fx(view.h / 2 - cam.y * z) + "px)";
      var L = computeLevel(), readable = FONT * z >= READABLE_PX;
      if (L !== level || readable !== wrap.classList.contains("lod-read")) { level = L; syncClasses(); }
      cull();
      if (z !== lastZ || layoutDirty) { lastZ = z; layoutDirty = false; layoutLabels(); }
      drawCrumbs();
    }

    function fitZoom(r) {
      var z = Math.min((view.w - FIT_PAD_X * 2) / r.w, (view.h - FIT_PAD_TOP - FIT_PAD_BOTTOM) / r.h);
      return z > 0 ? z : 0.3;
    }
    function fitRect(r, now) {
      var z = fitZoom(r), cx = r.x + r.w / 2, cy = r.y + r.h / 2 + (FIT_PAD_BOTTOM - FIT_PAD_TOP) / 2 / z;
      if (now) { cam.x = cx; cam.y = cy; cam.z = z; render(); }
      else H.animateCam(cx, cy, z, 380);
    }
    function stops() {
      return [MAP.home, MAP.core].filter(function (r) { return r && r.w > 0 && r.h > 0; });
    }
    function fit(now) {
      var whole = { x: 0, y: 0, w: MAP.w, h: MAP.h };
      zMin = fitZoom(whole) * 0.6;
      H.zoomRange(zMin, zMax);
      stopIx = 0;
      fitRect(stops()[0] || whole, now);
    }
    function cycle() {
      var s = stops();
      if (s.length < 2) { fit(); return; }
      stopIx = (stopIx + 1) % s.length;
      fitRect(s[stopIx]);
    }
    function flyRect(r, fill) {
      var z = clamp(Math.min(fill / Math.max(r.w / view.w, r.h / view.h), (view.h - FIT_PAD_TOP * 2) / r.h), zMin, zMax);
      H.animateCam(r.x + r.w / 2, r.y + r.h / 2 - FLY_SHIFT_Y / z, z, 420);
    }
    function keepView(rect) {
      if (!rect) return;
      var vr = viewRect();
      if (rect.x >= vr.x && rect.y >= vr.y && rect.x + rect.w <= vr.x + vr.w && rect.y + rect.h <= vr.y + vr.h) return;
      H.animateCam(rect.x + rect.w / 2, rect.y + rect.h / 2, cam.z, 320);
    }
    function rectOf(r) {
      if (!r) return null;
      if (r.kind === "plane") return r.rect || fp[r.holder] || null;
      if (fp[r.id]) return fp[r.id];
      if (r.kind === "part" || r.kind === "pad") {
        var a = ap[r.kind === "pad" ? r.part : r.id], n = r.kind === "pad" ? H.node(r.part) : r.o;
        return a && n ? { x: a.x - n.sym.w / 2, y: a.y - n.sym.h / 2, w: n.sym.w, h: n.sym.h } : null;
      }
      var rel = related(r).map(function (id) { return fp[id]; }).filter(Boolean);
      return rel.length ? bbox(rel) : null;
    }
    function flyTo(id) {
      var r = resolve(id);
      if (!r) return;
      if (r.kind === "feature" || r.kind === "strip" || r.kind === "origin") flyRect(fp[r.id], r.o.kind === "not-grouped" ? flyFill("group") : flyFill("feature"));
      else if (r.kind === "group") flyRect(fp[r.id], flyFill("group"));
      else if (r.kind === "plane" && fp[r.holder]) flyRect(fp[r.holder], flyFill(fp[r.holder].kind === "feature" ? "feature" : "group"));
      else if (r.kind === "ghost") flyRect(r.o.kind === "part" && fp[r.o["in"]] ? fp[r.o["in"]] : r.o, flyFill("group"));

      else if (r.kind === "node" && fp[r.id]) flyRect(fp[fp[r.id].parent] || fp[r.id], flyFill("feature"));
      else if (r.kind === "part" || r.kind === "pad") {
        var pid = r.kind === "pad" ? r.part : r.id, a = ap[pid], n = r.o;
        if (!a) return;
        H.animateCam(a.x, a.y, clamp(flyFill("part") / Math.max(n.sym.w / view.w, n.sym.h / view.h), zMin, zMax), 420);
      }
    }
    function bbox(list) {
      var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      list.forEach(function (f) { x0 = Math.min(x0, f.x); y0 = Math.min(y0, f.y); x1 = Math.max(x1, f.x + f.w); y1 = Math.max(y1, f.y + f.h); });
      return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }

    function setPlane(id) {
      if (!planeById[id] || !planeById[id].drawn || id === plane) return;
      plane = id;
      syncClasses();
      drawElev();
      inspect(focusProb);
      lastSig = "";
      H.schedule();
    }
    function planeStep(d) {
      var ix = drawn.map(function (p) { return p.id; }).indexOf(plane) - d;
      if (ix >= 0 && ix < drawn.length) setPlane(drawn[ix].id);
    }
    function drawsParts(pid) {
      return MAP.levels.some(function (lv) { return ((lv.planes || {})[pid] || { draw: [] }).draw.indexOf("part-symbol") >= 0; });
    }

    function related(r) {
      var out = {};
      function add(id) { if (fp[id]) out[id] = 1; }
      if (!r) return [];
      if (r.kind === "node") {
        (r.o.features || []).forEach(function (f) { add(f.id); });
        if (r.o.net && H.net(r.o.net)) (H.net(r.o.net).groups || []).forEach(add);
        G.features.forEach(function (f) { if ((f.externals || []).some(function (x) { return x.id === r.id; })) add(f.id); });
        (periphUse[r.id] || []).forEach(function (u) { add(u.feature); });
      } else if (r.kind === "entity") (r.o.features || []).forEach(add);
      else if (r.kind === "net") (r.o.groups || []).forEach(add);
      return Object.keys(out);
    }

    function paintSel() {
      root.querySelectorAll(".sel, .core, .on, .net-on").forEach(function (x) { x.classList.remove("sel", "core", "on", "net-on"); });
      labels.querySelectorAll(".sel, .core, .on").forEach(function (x) { x.classList.remove("sel", "core", "on"); });
      linkEls.forEach(function (le) { le.pill.classList.remove("on"); });
      Object.keys(PLX).forEach(function (p) { PLX[p].highlight(plane === p ? sel : null); });
      function cls(id, c) {
        if (elOf[id]) elOf[id].classList.add(c);
        if (lblOf[id]) lblOf[id].classList.add(c);
      }
      if (selNet) {
        root.querySelectorAll('[data-net="' + CSS.escape(selNet) + '"]').forEach(function (x) { x.classList.add("net-on"); });
        ((H.net(selNet) || {}).groups || []).forEach(function (g) { cls(g, "on"); });
        tpEls.forEach(function (t) { if (t.net === selNet) t.g.classList.add("on"); });
      }
      if (selLink != null && linkEls[selLink]) {
        var le = linkEls[selLink];
        le.g.classList.add("sel"); le.pill.classList.add("on");
        cls(le.l.a, "on"); cls(le.l.b, "on");
      }
      if (!selR) return;
      var path = pathOf(selR), last = path[path.length - 1];
      path.forEach(function (id) { cls(id, id === last ? "sel" : "core"); });
      related(selR).forEach(function (id) { cls(id, "on"); });
      if (selR.kind === "feature") {
        linkEls.forEach(function (le2) {
          if (le2.l.a !== sel && le2.l.b !== sel) return;
          le2.g.classList.add("on"); le2.pill.classList.add("on");
        });
      }
      if ((selR.kind === "part" || selR.kind === "pad") && !selNet) {
        selR.o.sym.pins.forEach(function (p) {
          var net = p.net && H.net(p.net);
          if (!net || net.rail || net.ground) return;
          root.querySelectorAll('.mp-w[data-net="' + CSS.escape(p.net) + '"], .mp-port[data-net="' + CSS.escape(p.net) + '"]').forEach(function (x) { x.classList.add("on"); });
        });
      }
    }
    function paintMarks() {
      root.querySelectorAll(".mark").forEach(function (x) { x.classList.remove("mark"); });
      labels.querySelectorAll(".mark").forEach(function (x) { x.classList.remove("mark"); });
      marks.forEach(function (id) {
        if (elOf[id]) elOf[id].classList.add("mark");
        if (lblOf[id]) lblOf[id].classList.add("mark");
      });
    }

    function afterSelect() {
      paintSel();
      syncClasses();
      inspect(focusProb);
      drawCore();
      drawElev();
      lastSig = "";
      H.schedule();
    }
    function select(addr) {
      var r = resolve(addr);
      if (r && r.kind === "pad") { selectNet(r.o.sym.pins[r.k].net, r.part, r.k); return; }
      if (r && r.kind === "net") { selectNet(r.key); return; }
      sel = r ? r.id : null; selR = r; selNet = null; selPin = null; selLink = null; focusProb = null; selRw = null;
      afterSelect();
    }
    function selectNet(key, partId, pinIx) {
      if (!H.net(key)) return;
      selNet = key; selPin = pinIx == null ? null : pinIx; selLink = null; focusProb = null; selRw = null;
      selR = partId ? resolve(partId) : null; sel = selR ? selR.id : null;
      afterSelect();
    }
    function selectLink(i) {
      sel = null; selR = null; selNet = null; selLink = i; focusProb = null; selRw = null;
      afterSelect();
    }

    function pulseAt(id, unv) {
      var a = ap[id];
      if (!a) return;
      pulse.setAttribute("cx", fx(a.x)); pulse.setAttribute("cy", fx(a.y));
      pulse.classList.remove("go");
      void pulse.getBBox();
      pulse.classList.toggle("unv", !!unv);
      pulse.classList.add("go");
    }

    function go(addr, opts) {
      opts = opts || {};
      if (/^rw:/.test(String(addr))) return showRework(addr);
      selRw = null;
      var r = resolve(addr);
      if (!r) return false;
      if (opts.keep && r.kind !== "problem" && r.kind !== "trail" && r.kind !== "net" && r.kind !== "pad") {
        if (r.kind === "part" && !drawsParts(plane)) setPlane(partPlane);
        select(r.id);
        keepView(rectOf(r));
        return true;
      }
      if (r.kind === "problem") { H.gotoProblem(G.problems.indexOf(r.o)); return true; }
      if (r.kind === "trail") { showTrail(r.o); return true; }
      if (r.kind === "net") {
        if (!drawsParts(plane)) setPlane(partPlane);
        selectNet(r.key);
        var gs = (r.o.groups || []).map(function (g) { return fp[g]; }).filter(Boolean);
        if (r.o.group && fp[r.o.group]) flyRect(fp[r.o.group], flyFill("group"));
        else if (gs.length && gs.length <= 4) flyRect(bbox(gs), flyFill("feature"));
        return true;
      }
      if (r.kind === "pad") {
        setPlane(partPlane);
        selectNet(r.o.sym.pins[r.k].net, r.part, r.k);
        flyTo(r.id);
        return true;
      }
      if (r.kind === "part") {
        if (!drawsParts(plane)) setPlane(partPlane);
        select(r.id);
        var a = ap[r.id];
        if (a && fp[a.c]) {
          if (!(level >= levelIx.group && focus.g === a.c && inRect(viewRect(), a.x, a.y))) flyRect(fp[a.c], flyFill("group"));
          pulseAt(r.id);
        }
        return true;
      }
      if (r.kind === "group") {
        if (opts.link) setPlane(opts.plane || partPlane);
        select(r.id);
        flyTo(r.id);
        return true;
      }
      if (r.kind === "ghost" && r.o.kind === "part" && !drawsParts(plane)) setPlane(partPlane);
      if (r.kind === "feature" || r.kind === "strip" || r.kind === "origin" || r.kind === "ghost" || r.kind === "outside" || (r.kind === "node" && fp[r.id])) {

        if (opts.link && opts.plane) setPlane(opts.plane);
        select(r.id);
        flyTo(r.id);
        return true;
      }
      if (r.kind === "plane") {
        setPlane(r.plane);
        select(r.id);
        flyTo(r.id);
        return true;
      }
      select(r.id);
      var rel = related(r).map(function (id) { return fp[id]; });
      if (rel.length) flyRect(bbox(rel), flyFill("feature"));
      return true;
    }

    function enter(id) {
      var r = resolve(id);
      if (!r) { select(null); return; }
      if (r.kind === "part") {
        select(r.id);
        var a = ap[r.id];
        if (a && fp[a.c] && level < levelIx.group) flyRect(fp[a.c], flyFill("group"));
        return;
      }
      var path = pathOf(r), target = level === 0 && path.length ? path[0] : r.id;
      var here = (target === focus.g && level >= levelIx.group) || (target === focus.f && level >= levelIx.feature && level < levelIx.group) ||
        (featChain(focus.f || "").indexOf(target) >= 0 && level >= levelIx.feature && fp[target] && ratio(fp[target].w, fp[target].h) >= fillOf("feature") && level < levelIx.group);
      select(target);
      if (!here) flyTo(target);
    }
    function reworkPanel(id) {
      var r = RW[id];
      if (!r) return '<div class="at-sec">' + esc(id) + " is not a rework of this revision</div>";
      var slug = id.split(":")[2], st = r.state === "absorbed" ? "absorbed in a later revision" : r.on ? "on in this configuration" : "off in this configuration";
      var h = '<div class="at-kicker">Rework</div><div class="at-title">' + esc(r.name) + '</div><div class="at-path">' + esc(id) + "</div>" +
        '<div class="at-badges"><span class="badge badge-neutral">' + esc(r.status) + "</span>" + tagHTML(r.prov) + '<span class="badge badge-neutral">' + esc(st) + "</span></div>";
      if (r.status === "proposed") h += '<div class="mp-vnote">A draft: switched on it previews, and fixes nothing until the engineer confirms it.</div>';
      h += '<div class="at-sec"><h4>Operations</h4>' + (r.ops || []).map(function (o) { return '<div class="mp-vev">' + esc(o.text) + "</div>"; }).join("") + "</div>";
      if ((r.touched || []).length) h += '<div class="at-sec"><h4>Touches</h4><div class="mp-row">' + r.touched.map(function (a) { return goBtn(a); }).join(" ") + "</div></div>";
      h += '<div class="at-sec"><h4>Fixes · ' + (r.fixes || []).length + "</h4>" + (r.fixes || []).map(function (k) { return '<div class="mp-vev mono">' + esc(k) + "</div>"; }).join("") + "</div>";
      if ((r.introduces || []).length) h += '<div class="at-sec"><h4>Introduces · ' + r.introduces.length + "</h4>" + r.introduces.map(function (k) { return '<div class="mp-vev mono">' + esc(k) + "</div>"; }).join("") + "</div>";
      var units = (HWD.units || []).filter(function (u) { return String(u.config).split("+").indexOf(slug) > 0; });
      if (units.length) h += '<div class="at-sec"><h4>Units that carry it</h4>' + units.map(function (u) { return '<div class="mp-vev">' + esc(u.name || u.id) + " (declared)</div>"; }).join("") + "</div>";
      if (r.confirm_cmd) h += '<div class="at-sec"><h4>Confirm</h4>' + copyRow(r.confirm_cmd) + "</div>";
      return h;
    }
    function showRework(id) {
      if (!RW[id]) return false;
      sel = null; selR = null; selNet = null; selLink = null; selRw = id; showViol = false;
      var hit = (RW[id].touched || []).map(resolve).filter(Boolean).map(rectOf).filter(Boolean);
      if (hit.length) flyRect(bbox(hit), flyFill("group"));
      inspect();
      H.schedule();
      return true;
    }
    function click(ev) {
      var t = ev.target, rwEl = t.closest("[data-rw]");
      if (rwEl && t.closest(".mp-rws")) { showRework(rwEl.getAttribute("data-rw")); return; }
      var nl = t.closest("[data-net]");
      if (nl) {
        var pg = t.closest(".at-part");
        selectNet(nl.getAttribute("data-net"), pg ? pg.getAttribute("data-id") : null, nl.hasAttribute("data-pin") ? +nl.getAttribute("data-pin") : null);
        return;
      }
      var lk = t.closest(".mp-link");
      if (lk) { selectLink(+lk.getAttribute("data-link")); return; }
      var direct = t.closest("[data-face], [data-chip], .mp-p.ref");
      if (direct) {
        var to = direct.getAttribute("data-face") || direct.getAttribute("data-chip") || (resolve(direct.getAttribute("data-id")) || {}).id;
        if (to && resolve(to)) go(to);
        return;
      }
      var n = t.closest("[data-id]");
      if (!n) { select(null); return; }
      if (ev.shiftKey) select(n.getAttribute("data-id"));
      else enter(n.getAttribute("data-id"));
    }
    function dblclick(ev) {
      var n = ev.target.closest("[data-id]");
      if (!n) return;
      select(n.getAttribute("data-id"));
      flyTo(n.getAttribute("data-id"));
    }

    function rowOf(key) { return NEAR && key ? NEAR[key] || null : null; }
    function selKey() {
      if (selNet) return "net:" + selNet;
      return selR ? (selR.kind === "pad" ? selR.part : selR.id) : null;
    }
    function pointers(row, m) {
      var v = row ? row[m] : null;
      if (!v || !v.length) return [];
      return typeof v[0] === "string" ? [v] : v;
    }
    function landOn(addr, keep) {
      if (addr === ROOT_ROW) { select(null); fit(); return true; }
      if (!resolve(addr)) return false;
      go(addr, keep ? { keep: true } : null);
      return true;
    }
    function follow(row, m) {
      var ps = pointers(row, m), i, seen = {}, at, up, hops = 0, keep = !!KEEP_ZOOM_MOVE[m];
      for (i = 0; i < ps.length; i++) {
        if (!landOn(ps[i][0], keep)) continue;
        var pl = (m === "below" || m === "above") ? planeOf(ps[i][0]) : null;
        if (pl && planeById[pl] && planeById[pl].drawn) setPlane(pl);
        return true;
      }

      if (m !== "up" || !ps.length) return false;
      at = ps[0][0];
      while (at && !seen[at] && hops++ < UP_CHAIN_MAX) {
        seen[at] = 1;
        up = pointers(rowOf(at), "up")[0];
        if (!up) return false;
        if (landOn(up[0])) return true;
        at = up[0];
      }
      return false;
    }
    function contain(m) {
      if (m === "up") {
        if (!selR) return false;
        var path = pathOf(selR), parent = path.length > 1 ? path[path.length - 2] : null;
        if (parent) go(parent); else { select(null); fit(); }
        return true;
      }
      var id = selR ? selR.id : null, next = null;
      if (!id) next = (drawFps.filter(function (f) { return !f.parent && f.kind === "feature"; })[0] || {}).id;
      else if (groups[id]) next = (groups[id].anchors || [])[0] || (partsIn[id] || [])[0];
      else if (fp[id]) next = ((kids[id] || [])[0] || {}).id || (partsIn[id] || [])[0];
      if (!next || !resolve(next)) return false;
      go(next);
      return true;
    }
    function hint(text) {
      if (!hintEl) {
        hintEl = document.createElement("div");
        hintEl.className = "atlas-overlay atlas-hint";
        wrap.appendChild(hintEl);
      }
      hintEl.textContent = text;
      hintEl.hidden = false;
      clearTimeout(hintTimer);
      hintTimer = setTimeout(function () { hintEl.hidden = true; }, HINT_MS);
    }
    function move(m) {
      if (m === "up" && (selNet || selLink != null)) { select(sel); return; }
      var was = plane, key = selKey(), row = key ? rowOf(key) : rowOf(SPATIAL_MOVE[m] ? ORIGIN_ROW : ROOT_ROW) || rowOf(ROOT_ROW);
      if (m === "up") {
        if (!(row && follow(row, m)) && !contain(m)) { select(null); fit(); }
        if (planeStack.length) setPlane(planeStack.pop());
        return;
      }
      if (row && follow(row, m)) { if (m === "down" && plane !== was) planeStack.push(was); return; }
      var brk = pointers(row, m).filter(function (p) { return p && p[0] == null && p[1]; })[0];
      if (brk) { hint((brk[2] ? brk[2] + " " : "") + brk[1]); return; }
      if ((m === "below" || m === "above") && !pointers(row, m).length) { planeStep(m === "below" ? -1 : 1); return; }
      if (m === "down" && !row && contain(m)) { if (plane !== was) planeStack.push(was); return; }
      hint(NEAR ? "no " + MOVE_WORD[m] + (key ? " from " + nameOf(key) : "") + " in the neighbour table"
        : "this atlas has no neighbour table (graph.json schema " + G.schema + "): rebuild it with embarch-atlas graph");
    }
    function upChain(key) {
      var out = [], seen = {}, at = key, row, up;
      while (at && out.length < UP_CHAIN_MAX) {
        row = rowOf(at);
        if (!row) {
          var r = resolve(at), path = r ? pathOf(r) : [];
          if (path[path.length - 1] === at) path = path.slice(0, -1);
          path.reverse().forEach(function (id) { if (!seen[id]) out.push([id, nameOf(id), ""]); });
          break;
        }
        up = pointers(row, "up")[0];
        if (!up || up[0] === ROOT_ROW || seen[up[0]]) break;
        seen[up[0]] = 1;
        out.push(up);
        at = up[0];
      }
      return out.reverse();
    }
    function planeChain(key, m) {
      var out = [], seen = {}, at, nxt;
      pointers(rowOf(key), m).forEach(function (p) { if (!seen[p[0]]) { seen[p[0]] = 1; out.push(p); } });
      at = out.length ? out[0][0] : null;
      while (at && out.length < PLANE_CHAIN_MAX) {
        nxt = pointers(rowOf(at), m)[0];
        if (!nxt || seen[nxt[0]]) break;
        seen[nxt[0]] = 1;
        out.push(nxt);
        at = nxt[0];
      }
      return out;
    }

    function setLens(id, on) {
      if (!lens(id)) return;
      lensOn[id] = on == null ? !lensOn[id] : !!on;
      if (id === CHANGED_LENS) { changedBase = lensOn[id] && CHANGES ? CHANGES.base : null; drawElev(); inspect(focusProb); }
      drawLensChips();
      syncClasses();
      H.schedule();
    }
    function setHideUnc(on) {
      hideUnc = on == null ? !hideUnc : !!on;
      uncBtn.classList.toggle("on", hideUnc);
      uncBtn.setAttribute("aria-pressed", hideUnc ? "true" : "false");
      var drafts = function (o) { return pv(o.prov).proposed; };
      if (hideUnc && G.features.every(drafts) && G.groups.every(drafts)) {
        noteEl.textContent = "Nothing on this map is confirmed yet: its " + G.features.length + " features and " + G.groups.length +
          " groups are drafts. Select one for the command that confirms it.";
        noteEl.hidden = false;
        uncNote = true;
      } else if (uncNote) {
        noteEl.textContent = "";
        noteEl.hidden = true;
        uncNote = false;
      }
      syncClasses();
      H.schedule();
    }
    function drawLensChips() {
      lensEl.innerHTML = LENSES.map(function (l, i) {
        return '<button type="button" class="at-chip mp-lens lens-k-' + esc(l.id) + (lensOn[l.id] ? " on" : "") + '" data-lens="' + esc(l.id) + '" aria-pressed="' + (lensOn[l.id] ? "true" : "false") +
          '" title="' + esc((l.note || l.name) + " (" + (i + 1) + ")") + '">' + esc(l.name) + " <b>" + l.count + "</b></button>";
      }).join("");
    }

    function key(e) {
      var k = e.key;
      if (MOVE_KEY[k]) move(MOVE_KEY[k]);
      else if (k === "w") inspectorPane.classList.toggle("closed");
      else if (k === "u") setHideUnc();
      else if (k === "f") cycle();
      else if (k === "?") { keysOpen = !keysOpen; drawLegend(); }
      else if (/^[1-9]$/.test(k) && LENSES[+k - 1]) setLens(LENSES[+k - 1].id);
      else if (k === "t") return true;
      else return false;
      if (inspectorPane.classList.contains("closed") !== wasClosed) { wasClosed = !wasClosed; H.measure(); H.schedule(); }
      return true;
    }
    var wasClosed = false;
    inspectorPane.classList.remove("closed");

    function locationPath() {
      var out = [];
      if (level >= levelIx.group && focus.g) out = featChain(focus.g);
      else if (level >= levelIx.feature && focus.f) {
        out = featChain(focus.f);
        while (out.length > 1 && ratio(fp[out[out.length - 1]].w, fp[out[out.length - 1]].h) < fillOf("feature")) out.pop();
      }
      if (level >= levelIx.part && focus.p) out = out.concat([focus.p]);
      return out;
    }
    function drawCrumbs() {
      var loc = locationPath(), key = selR ? (selR.kind === "pad" ? selR.part : selR.id) : null;
      var items = key ? upChain(key).concat([[key, nameOf(key), ""]]) : loc.map(function (id) { return [id, nameOf(id), ""]; });
      var sig = plane + "|" + level + "|" + loc.join(",") + "|" + items.map(function (p) { return p[0]; }).join(",");
      if (sig === lastSig) return;
      lastSig = sig;
      var h = '<button type="button" class="mp-crumb root" data-crumb="">' + esc((G.product || {}).name || G.target || "product") + "</button>";
      items.forEach(function (p) {
        var id = p[0], o = feats[id] || groups[id], n = H.node(id), cls = loc.indexOf(id) >= 0 ? "loc" : "ext";
        var tag = o ? tagHTML(o.prov) : n && n.kind === "part" ? tagHTML(n.member_prov) : p[2] === "?" ? '<span class="mp-tag">?</span>' : "";
        h += '<span class="mp-crumb-sep">›</span>' + (resolve(id) ? '<button type="button" class="mp-crumb ' + cls + '" data-crumb="' + esc(id) + '">' + esc(nameOf(id)) + "</button>"
          : '<span class="mp-crumb ' + cls + ' loose" title="' + esc(id) + '">' + esc(p[1] || id) + "</span>") + tag;
      });
      crumbsEl.innerHTML = h + '<span class="atlas-spacer"></span><span class="mp-crumb-plane">' + esc(planeById[plane].name) + " plane</span>";
    }

    function stateText(p) {
      if (!p.drawn) return "stage " + p.stage + ", not drawn yet";
      if (p.reason) return p.reason;
      return String(p.state || "").replace(/-/g, " ");
    }
    function coreIds() {
      var out = [], seen = {}, key = selKey();
      function add(id) { if (id && !seen[id] && planeOf(id)) { seen[id] = 1; out.push(id); } }
      if (key && rowOf(key)) {
        coreLabel = {};
        var keep = function (p) { coreLabel[p[0]] = p[1]; add(p[0]); };
        planeChain(key, "below").reverse().forEach(keep);
        upChain(key).forEach(keep);
        add(key);
        planeChain(key, "above").forEach(keep);
        return out;
      }
      if (selNet) {
        var net = H.net(selNet);
        ((net.fw || {}).port || []).forEach(function (p) { add("pin:" + p); });
        (net.groups || []).slice(0, CORE_PER_PLANE).forEach(function (g) { featChain(g).forEach(add); });
        return out;
      }
      if (!selR) return out;
      var r = selR, why = (G.why || {})[r.id] || [];
      why.forEach(function (w) { if (!w.empty && w.target && w.rung !== "problem" && !(w.rung === "implemented-by" && /^grp:/.test(w.target))) add(w.target); });
      if (r.kind === "part" || r.kind === "pad") {
        r.o.sym.pins.forEach(function (p) { var n2 = p.net && H.net(p.net); if (n2 && n2.fw) (n2.fw.port || []).forEach(function (q) { add("pin:" + q); }); });
      }
      if (r.kind === "node") {
        H.chainIds(r.id).forEach(add);
        (r.o.features || []).forEach(function (f) { add(f.id); });
      }
      if (r.kind === "entity") {
        (r.o.features || []).forEach(add);
        G.features.forEach(function (f) {
          if (!(f.dt || []).concat(f.requirements || []).some(function (x) { return x.id === r.id; })) return;
          (f.modules || []).forEach(function (x) { add(x.id); });
        });
      }
      pathOf(r).forEach(add);
      add(r.kind === "pad" ? r.part : r.id);
      return out;
    }
    function coreByPlane() {
      var by = {};
      coreIds().forEach(function (id) { var p = planeOf(id); (by[p] = by[p] || []).push(id); });
      return by;
    }

    function drawElev() {
      var by = coreByPlane(), any = Object.keys(by).length > 0;
      elevEl.className = "atlas-elev" + (any ? " has-core" : "");
      elevEl.innerHTML = '<div class="mp-elev-h">Stack</div><div class="mp-elev-slabs">' + planes.map(function (p) {
        var cls = "mp-slab" + (p.id === plane ? " on" : "") + (p.drawn ? "" : " off") + " st-" + esc(p.state) + (by[p.id] ? " cut" : "");
        return '<button type="button" class="' + cls + '" data-plane="' + esc(p.id) + '" aria-pressed="' + (p.id === plane ? "true" : "false") + '"' + (p.drawn ? "" : ' aria-disabled="true"') +
          ' title="' + esc(p.name + " · " + (p.key || "") + " · " + stateText(p)) + '"><span class="mp-slab-edge"></span><span class="mp-slab-name">' + esc(p.name) + "</span>" +
          (by[p.id] ? '<span class="mp-slab-cut">' + by[p.id].length + "</span>" : "") +
          (p.drawn ? '<span class="mp-slab-key">' + esc(p.key || "") + "</span>" : "") + '<span class="mp-slab-state">' + esc(stateText(p)) + "</span>" + (p.id === "feat" && STORY ? '<span class="mp-slab-story">' + esc(storyLine()) + "</span>" : "") + "</button>";
      }).join("") + '</div><div class="mp-elev-foot"><kbd>[</kbd> <kbd>]</kbd> step a plane</div>' + changedHTML() + legendHTML();
    }

    function chipLabel(id) {
      var e = ents[id];
      if (e && e.kind === "req") return e.label + (e.text ? " “" + e.text + "”" : "");
      if (!resolve(id) && coreLabel[id]) return coreLabel[id];
      return nameOf(id);
    }
    function drawCore() {
      if (trail) {
        coreEl.innerHTML = '<span class="mp-core-h">trail</span><span class="mp-core-title">' + esc(trail.title || "") + "</span>" + tagHTML(trail.prov) +
          trail.hops.map(function (hp, i) {
            var ok = !!resolve(hp.entity);
            return (i ? '<span class="mp-core-sep">▸</span>' : "") + '<button type="button" class="mp-core-chip' + (ok ? "" : " gone") + (hp.entity === sel ? " cur" : "") + '" data-core="' + esc(hp.entity) + '"' + (ok ? "" : " disabled") + ">" +
              esc(nameOf(hp.entity)) + (hp.caption ? '<span class="cap">' + esc(hp.caption) + "</span>" : "") + "</button>";
          }).join("") + '<span class="atlas-spacer"></span><button type="button" class="mp-core-x" data-trail-close="1" title="Close the trail">✕</button>';
        return;
      }
      var by = coreByPlane(), cur = selR ? (selR.kind === "pad" ? selR.part : selR.id) : null, h = '<span class="mp-core-h">core sample</span>', n = 0;
      var probsHere = cur ? (G.problems || []).filter(function (p) { return (p.marks || p.nodes || []).indexOf(cur) >= 0; }) : [];
      if (cur && SAMPLE[cur]) {
        SAMPLE[cur].forEach(function (c, i) {
          var pl = planeById[c.plane] || { name: c.plane };
          h += (i ? '<span class="mp-core-sep">▸</span>' : "") + '<span class="mp-core-cell" data-cell="' + esc(c.plane) + '"><span class="mp-core-pl' + (pl.drawn ? "" : " off") + '">' + esc(pl.name) + "</span>";
          c.chips.forEach(function (ch) {
            h += '<button type="button" class="mp-core-chip' + (ch[0] === cur ? " cur" : "") + '" data-core="' + esc(ch[0]) + '" title="' + esc(ch[0]) + '">' + esc(chipLabel(ch[0]) || ch[1]) + "</button>";
          });
          if (c.more) h += '<span class="mp-core-more">+' + c.more + "</span>";
          if (c["break"]) h += '<span class="mp-core-sbreak brk-' + esc(c["break"]["class"]) + '" title="' + esc(c["break"]["class"] + ": " + c["break"].words) + '">⌿ ' + esc(c["break"].words) + "</span>";
          h += "</span>";
        });
        if (probsHere.length) h += '<button type="button" class="mp-core-break ' + esc(probsHere[0].sev) + '" data-core="prob:' + esc(probsHere[0].id) + '" title="' + esc(probsHere[0].title) + '">✗ ' + esc(probsHere[0].id) + "</button>";
        coreEl.innerHTML = h;
        return;
      }
      var sources = probsHere.length ? probsHere[0].planes || [] : [], cutAfter = null;
      var order = planes.filter(function (p) { return by[p.id]; });
      if (sources.length === 2) {
        for (var i = 0; i < order.length - 1 && !cutAfter; i++) {
          if (sources.indexOf(order[i].source) < 0) continue;
          for (var j = i + 1; j < order.length; j++) {
            if (sources.indexOf(order[j].source) >= 0 && order[j].source !== order[i].source) {
              var k = j - 1;
              while (k > i && order[k].source !== order[i].source) k--;
              cutAfter = order[k].id;
              break;
            }
          }
        }
      }
      order.forEach(function (p) {
        var ids = by[p.id];
        h += (n++ ? '<span class="mp-core-sep">▸</span>' : "") + '<span class="mp-core-pl' + (p.drawn ? "" : " off") + '">' + esc(p.name) + "</span>";
        ids.slice(0, CORE_PER_PLANE).forEach(function (id) {
          h += '<button type="button" class="mp-core-chip' + (id === cur ? " cur" : "") + '" data-core="' + esc(id) + '" title="' + esc(id) + '">' + esc(chipLabel(id)) + "</button>";
        });
        if (ids.length > CORE_PER_PLANE) h += '<span class="mp-core-more">+' + (ids.length - CORE_PER_PLANE) + "</span>";
        if (cutAfter === p.id) h += '<button type="button" class="mp-core-break ' + esc(probsHere[0].sev) + '" data-core="prob:' + esc(probsHere[0].id) + '" title="' + esc(probsHere[0].title) + '">✗ ' + esc(probsHere[0].id) + "</button>";
      });
      if (!cutAfter && probsHere.length) h += '<button type="button" class="mp-core-break ' + esc(probsHere[0].sev) + '" data-core="prob:' + esc(probsHere[0].id) + '" title="' + esc(probsHere[0].title) + '">✗ ' + esc(probsHere[0].id) + "</button>";
      if (!n) h += '<span class="mp-core-hint">select anything: its cut through every plane shows here. <kbd>Enter</kbd> goes in, <kbd>Esc</kbd> out, <kbd>[</kbd> <kbd>]</kbd> a plane down or up, arrows move on the map, <kbd>?</kbd> all keys</span>';
      coreEl.innerHTML = h;
    }
    function showTrail(t) {
      trail = t;
      var first = t.hops.map(function (hp) { return hp.entity; }).filter(function (id) { var r = resolve(id); return r && r.kind !== "problem" && r.kind !== "trail"; })[0];
      drawCore();
      if (first) go(first);
    }

    function goBtn(id, label, prov) {
      var ok = !!resolve(id);
      return (ok ? '<button type="button" class="at-link" data-go="' + esc(id) + '">' + esc(label || nameOf(id)) + "</button>" : '<span class="muted">' + esc(label || id) + "</span>") + (prov ? tagHTML(prov) : "");
    }
    function changedRung(id) {
      var ch = changedOn() ? CHANGED[id] : null;
      if (!ch) return "";
      return '<div class="mp-rung chg" data-rung="changed"><span class="mp-rung-k">changed</span><div class="mp-rung-b"><div class="mp-rung-t">' +
        esc(ch.kind) + (ch.was != null || ch.now != null ? ": " + esc(fmtVal(ch.was)) + " → " + esc(fmtVal(ch.now)) : "") + "</div>" +
        (ch.why ? '<div class="mp-rung-d">because ' + esc(ch.why) + "</div>" : "") + '<div class="mp-rung-p">since ' + esc(CHANGES.base || "the base atlas") + "</div></div></div>";
    }
    function whyHTML(id) {
      var rungs = (G.why || {})[id] || [], chg = changedRung(id);
      if (!rungs.length && !chg) return "";
      var h = '<div class="at-sec"><h4>Why is this here</h4><div class="mp-why">' + chg;
      rungs.forEach(function (r) {
        var t = r.target && resolve(r.target), o = t && (t.kind === "feature" || t.kind === "group") ? t.o : null;
        h += '<div class="mp-rung' + (r.empty ? " empty" : "") + (r.rung === "problem" ? " prob" : "") + '" data-rung="' + esc(r.rung) + '"><span class="mp-rung-k">' + esc(String(r.rung).replace(/-/g, " ")) + '</span><div class="mp-rung-b"><div class="mp-rung-t">' +
          (t && !r.empty && t.id !== id ? '<button type="button" class="at-link" data-go="' + esc(r.target) + '">' + esc(r.text) + "</button>" : "<span>" + esc(r.text) + "</span>") + tagHTML(r.prov) + "</div>";
        if (r.detail) h += '<div class="mp-rung-d">' + esc(r.detail) + "</div>";
        if (r.prov || r.basis) h += '<div class="mp-rung-p">' + (r.prov ? '<i class="mp-pv ol-' + pv(r.prov).outline + '"></i>' + esc(provLine(r.prov, o)) : "") + (r.prov && r.basis ? " · " : "") + esc(r.basis || "") + "</div>";
        if (r.cite) h += H.citeHTML(r.cite);
        h += "</div></div>";
      });
      return h + "</div></div>";
    }
    function confirmHTML(o) {
      if (!o.confirm_cmd) return "";
      return '<div class="mp-confirm"><div class="mp-confirm-h">' + (tagHTML(o.prov) || '<span class="mp-tag">' + esc((VOC.item_status || {})[o.status] || o.status) + "</span>") +
        " to confirm, run this in a terminal — the map writes nothing</div>" +
        '<div class="mp-confirm-row"><code>' + esc(o.confirm_cmd) + '</code><button type="button" class="btn" data-copy="' + esc(o.confirm_cmd) + '">Copy</button></div></div>';
    }
    function linkOf(id) { return location.origin + location.pathname + "#atlas?focus=" + encodeURIComponent(id); }
    function refBlock(r) {
      var line = "@atlas " + G.atlas + " " + r.id + " (" + (crumbText(r.id) || nameOf(r.id)) + ")", more = [];
      if (r.kind === "group") {
        more.push("parts " + (r.o.members || []).filter(function (m) { return !m.missing; }).map(function (m) { return nameOf(m.id); }).join(" "));
        if ((r.o.ports || []).length) more.push("ports " + r.o.ports.map(function (p) { return netName(netKey(p.net)); }).join(" "));
      }
      if (r.kind === "part" && r.o.role && r.o.role.text) more.push(r.o.role.text);
      var rb = ((G.why || {})[r.id] || []).filter(function (w) { return w.rung === "read-by" && !w.empty; })[0];
      if (rb) more.push("read by " + rb.text);
      return line + (more.length ? "\n" + more.join(" · ") : "");
    }
    function actionsHTML(r) {
      return '<div class="mp-actions"><button type="button" class="btn" data-copy="' + esc(linkOf(r.id)) + '" title="A link that opens the map here">Copy link</button>' +
        '<button type="button" class="btn" data-copy="' + esc(refBlock(r)) + '" title="A reference to paste into a session">Copy reference</button>' +
        '<span class="mono mp-addr">' + esc(r.id) + "</span></div>";
    }
    function probsOf(ids) {
      var set = {}, h = "";
      ids.forEach(function (i) { set[i] = 1; });
      (G.problems || []).forEach(function (p, i) {
        if (!(p.marks || p.nodes || []).some(function (m) { return set[m]; })) return;
        h += '<button type="button" class="at-link ' + esc(p.sev) + ' at-prob" data-prob="' + i + '"><b>' + esc(p.id) + "</b> · " + esc(p.title) + "</button>";
      });
      return h ? '<div class="at-sec"><h4>Problems inside</h4>' + h + "</div>" : "";
    }
    function citesHTML(o) {
      var h = "";
      if ((o.basis || []).length) h += '<div class="mp-basis">' + o.basis.map(esc).join(" · ") + "</div>";
      (o.cites || []).forEach(function (c) { h += H.citeHTML(c); });
      return h ? '<div class="at-sec"><h4>Sources</h4>' + h + "</div>" : "";
    }
    function badgesHTML(o) {
      return '<div class="at-badges">' + H.statusBadge(o.worst || "ok") + '<span class="badge badge-neutral">' + esc((VOC.item_status || {})[o.status] || o.status) + "</span>" +
        '<span class="badge badge-neutral"><i class="mp-pv ol-' + pv(o.prov).outline + '"></i>' + esc(pv(o.prov).name) + "</span>" +
        '<span class="mp-roll">' + rollHTML(o.roll || {}) + "</span></div>";
    }
    function purposeHTML(o) {
      return o.purpose ? '<div class="mp-purpose">' + tagHTML(o.prov) + esc(o.purpose) + "</div>" : "";
    }
    function tierHTML(o) {
      var t = o.tier;
      if (!t || !t.id) return VOC.tiers && !o.parent ? '<div class="at-sec mp-tier-sec"><h4>Tier</h4><div class="muted">no tier yet</div></div>' : "";
      var also = (t.also || []).map(function (a) { return tierName(a.id || a.tier || a); }).filter(Boolean);
      return '<div class="at-sec mp-tier-sec"><h4>Tier' + (o.parent ? " · from " + esc(nameOf(o.parent)) : "") + '</h4><div class="mp-row">' + tierTagHTML(t) +
        '<span class="mp-tier-test">' + esc(tiers[t.id] ? tiers[t.id].test : "") + "</span></div>" +
        (t.basis ? '<div class="mp-basis">' + esc(t.basis) + "</div>" : "") +
        (also.length ? '<div class="mp-count-line">also passes: ' + esc(also.join(", ")) + "</div>" : "") +
        (t.cite ? H.citeHTML(t.cite) : "") + "</div>";
    }
    function stageHTML(o) {
      if (!(o.stage || []).length) return "";
      var byId = {};
      (MAP.chains || []).forEach(function (c) { byId[c.id] = c; });
      return '<div class="at-sec"><h4>Chain stage</h4>' + o.stage.map(function (s) {
        var ch = byId[s.chain];
        return '<div class="mp-row"><span class="mp-stage-chip">' + esc(s.label) + "</span>" + '<span class="mp-member-role">stage ' + (s.index + 1) + " of " + esc(ch ? ch.name || ch.id : s.chain) + "</span>" + (ch ? tagHTML(ch.prov) : "") + "</div>";
      }).join("") + "</div>";
    }
    function periphHTML(o) {
      if (!(o.peripherals || []).length) return "";
      return '<div class="at-sec"><h4>Inside the MCU · ' + o.peripherals.length + '</h4><div class="mp-members">' + o.peripherals.map(function (p) {
        return '<div class="mp-member">' + goBtn(p.id, null, p.prov) + '<span class="badge badge-neutral">' + esc(p.scope) + '</span><span class="mp-member-role">' + esc(p.via || "") + "</span></div>";
      }).join("") + "</div></div>";
    }
    function enablesHTML(o) {
      if (!(o.enables || []).length) return "";
      return '<div class="at-sec"><h4>Enables</h4><div class="mp-members">' + o.enables.map(function (e) {
        return '<div class="mp-member mp-enable">' + goBtn(e.net, netName(netKey(e.net))) + '<span class="badge badge-neutral">' + esc(e.scope) + "</span>" +
          (e.to ? goBtn(e.to, null, e.prov) : tagHTML(e.prov)) + '<span class="mp-member-role">' + esc(e.basis || "") + "</span></div>";
      }).join("") + "</div></div>";
    }
    function copyRow(cmd) {
      return '<div class="mp-confirm-row"><code>' + esc(cmd) + '</code><button type="button" class="btn" data-copy="' + esc(cmd) + '">Copy</button></div>';
    }
    function storyHTML() {
      if (!STORY) return VOC.tiers ? '<div class="at-sec mp-story"><h4>Product story</h4><div class="muted">no product story yet: the map is not organized by purpose</div></div>' : "";
      var st = (VOC.item_status || {})[STORY.status] || STORY.status, q = STORY.questions || {}, h = '<div class="at-sec mp-story"><h4>Product story</h4>';
      h += '<div class="mp-row"><span class="badge badge-neutral"><i class="mp-pv ol-' + pv(STORY.prov).outline + '"></i>' + esc(st) + "</span>" + tagHTML(STORY.prov) +
        (q.open ? '<span class="badge badge-warning">' + q.open + (q.open === 1 ? " question open" : " questions open") + "</span>" : "") + "</div>";
      if (STORY.organized === false) h += '<div class="mp-warn">Not organized by purpose yet' + (STORY.reason ? ": " + esc(STORY.reason) : "") + "</div>";
      if (q.open && q.cmd) h += '<div class="mp-confirm-h">answer them in a terminal — the map writes nothing</div>' + copyRow(q.cmd);
      if (STORY.confirm_cmd) h += '<div class="mp-confirm-h">confirm the story</div>' + copyRow(STORY.confirm_cmd);
      return h + "</div>";
    }
    function tierFeatureHTML(f) {
      return '<button type="button" class="mp-ov-feat k-' + esc(f.kind) + olClass(f.prov) + '" data-go="' + esc(f.id) + '"><span class="mp-ov-name">' + esc(f.name) + tagHTML(f.prov) +
        '<span class="mp-roll">' + rollHTML({ mis: (f.roll || {}).mis, unv: (f.roll || {}).unv }) + "</span>" + (f.tier ? tierTagHTML(f.tier) : f.kind !== "product" ? '<span class="mp-kick">' + esc(f.kind) + "</span>" : "") + "</span>" +
        '<span class="mp-ov-purpose">' + esc(f.purpose || "") + "</span></button>";
    }
    function panelHTML() {
      var h = "";
      MAP.panel.forEach(function (s) {
        if (s.kind === "purpose") {
          h += '<div class="at-sec mp-ov-purpose-sec"><h4>' + esc(s.title || "") + '</h4><div class="mp-purpose">' + tagHTML(s.prov) + esc(s.text || "") + "</div></div>" + storyHTML();
          return;
        }
        if (s.kind === "path") {
          h += '<div class="at-sec mp-ov-path"><h4>' + esc(s.title || "") + tagHTML(s.prov) + "</h4>" + (s.lines || []).map(function (ln) {
            return '<div class="mp-path-line"><span class="mp-path-name">' + esc(ln.name) + '</span><span class="mp-path-steps">' + (ln.steps || []).map(function (st, i) {
              return (i ? '<span class="mp-core-sep">→</span>' : "") + (resolve(st.at) ? '<button type="button" class="at-link" data-go="' + esc(st.at) + '">' + esc(st.name) + "</button>" : "<span>" + esc(st.name) + "</span>");
            }).join("") + "</span></div>";
          }).join("") + "</div>";
          return;
        }
        var ids = (s.ids || []).filter(function (id) { return resolve(id); });
        if (!ids.length) return;
        if (s.kind === "drawer") {
          h += '<div class="at-sec"><h4>' + esc(s.title || "") + '</h4><div class="mp-row">' + ids.map(function (id) { return goBtn(id, stripName(fp[id]) + " · " + stripCount(fp[id])); }).join("") + "</div></div>";
          return;
        }
        h += '<div class="at-sec mp-ov-tier tier-' + esc(s.tier || "none") + '"><h4>' + esc(s.title || tierName(s.tier)) + '</h4><div class="mp-ov-feats">' +
          ids.map(function (id) { var r = resolve(id); return r.kind === "feature" ? tierFeatureHTML(r.o) : goBtn(id); }).join("") + "</div></div>";
      });
      if (!MAP.panel.some(function (s) { return s.kind === "purpose"; })) h = storyHTML() + h;
      return h;
    }
    function originPanel(r) {
      var h = '<div class="at-kicker">Origin</div><div class="at-title">' + esc(stripName(r.o)) + "</div>";
      if (ORIGIN) {
        h += '<div class="mp-purpose">' + esc(ORIGIN.reason || "") + "</div>";
        h += '<div class="at-kv"><span class="k">rung</span><span class="mono">' + esc(ORIGIN.rung) + "</span>" + (ORIGIN.entity ? '<span class="k">MCU</span><span>' + goBtn(ORIGIN.entity) + "</span>" : "") + "</div>";
      }
      return h + platformRowHTML() + actionsHTML(r);
    }
    function platformRowHTML() {
      if (!PLATFORM || !PLATFORM.row) return "";
      var row = PLATFORM.row;
      return '<div class="at-sec mp-platform-sec"><h4>Platform</h4><button type="button" class="mp-platform-row tone-' + esc(row.tone) + '" data-go="' + esc(row.target) + '">' +
        '<span class="mp-platform-chip">' + esc(row.tone) + "</span>" + esc(row.text) + "</button></div>";
    }
    function swRowHTML(s) {
      var c = s.counts || {}, ver = s.version || (/^[0-9a-f]{7,40}$/.test(s.revision) ? s.revision.slice(0, 8) : s.revision);
      var used = c.tu ? c.tu + " TUs" : c.header ? "headers only" : "";
      return '<div class="mp-sw-row st-' + esc(s.status) + '" data-sw="' + esc(s.id) + '"><span class="mp-sw-name">' + esc(s.name) + '</span><span class="mono">' + esc(ver) + "</span>" +
        (s.patches.length ? '<span class="badge badge-neutral">+' + s.patches.length + "</span>" : "") + '<span class="badge mp-sw-status">' + esc(s.status) + "</span>" +
        (used ? '<span class="mp-member-role">' + esc(used) + "</span>" : "") + "</div>";
    }
    function timelineHTML() {
      var runs = (PLATFORM && PLATFORM.timeline) || [];
      if (!runs.length) return "";
      var total = runs.reduce(function (n, r) { return n + r.commits; }, 0) || 1;
      var past = runs.filter(function (r) { return !r.candidate; }), cands = runs.length - past.length;
      return '<div class="at-sec"><h4>Timeline</h4><div class="mp-timeline">' + runs.slice().reverse().map(function (r) {
        if (r.candidate) {
          var shown = PLATFORM.preview && PLATFORM.preview.key12 === r.preview;
          return '<button type="button" class="mp-run candidate' + (shown ? " shown" : "") + '" data-preview="' + esc(shown ? "" : r.preview) + '" title="' +
            esc("candidate · preview " + r.preview + " of " + r.newest.slice(0, 7) + " · " + r.date + (shown ? " · shown: click for the atlas as built" : " · click to show its findings")) + '">' + esc(r.zephyr) + "</button>";
        }
        return '<span class="mp-run' + (r.current ? " current" : "") + '" style="flex-grow:' + r.commits + '" title="' +
          esc(r.newest.slice(0, 7) + ".." + r.oldest.slice(0, 7) + " · " + r.commits + " commits since " + r.date) + '">' + esc(r.zephyr) + "</span>";
      }).join("") + '</div><div class="mp-member-role">' + past.length + " platforms over " + total + " commits, oldest left" +
        (cands ? " · " + cands + " candidate" + (cands === 1 ? "" : "s") + " dashed, right" : "") + "</div></div>";
    }
    function previewsHTML() {
      var pv = (PLATFORM && PLATFORM.previews) || [];
      if (!pv.length) return "";
      return '<div class="at-sec"><h4>Previews · ' + pv.length + "</h4>" + pv.map(function (p) {
        var c = p.counts || {}, shown = PLATFORM.preview && PLATFORM.preview.key12 === p.key12, can = p.file && !p.stale;
        var n = function (k, w) { var v = c[k] || 0; return v + " " + w + (v === 1 ? "" : "s"); };
        var what = !p.built ? "not built: " + (p.why || "") : n("error", "error") + " · " + n("warning", "warning") + " · " + p.added + " new, " + p.removed + " gone (" + p.findings_from + ")";
        return '<div class="mp-preview' + (shown ? " shown" : "") + '" data-key="' + esc(p.key12) + '"><span class="mono">' + esc(p.label) + "</span>" +
          (p.cross ? '<span class="badge badge-neutral">cross build</span>' : '<span class="badge badge-neutral">candidate</span>') +
          (p.stale ? '<span class="badge mp-preview-stale">stale</span>' : "") +
          (can ? '<button type="button" class="btn mp-preview-show" data-preview="' + esc(shown ? "" : p.key12) + '">' + (shown ? "As built" : "Show") + "</button>" : "") +
          '<div class="mp-member-role">' + esc(what) + "</div>" + (p.headline ? '<div class="mp-member-role">' + esc(p.headline.replace(/^Platform: /, "")) + "</div>" : "") + "</div>";
      }).join("") + "</div>";
    }
    function platformPanel(r) {
      var P = PLATFORM, s = r.o, h = '<div class="at-kicker">Platform' + (P.preview ? " · preview" : "") + '</div><div class="at-title">' + esc(P.headline.replace(/^Platform: /, "")) + "</div>";
      if (P.preview) h += '<div class="mp-warn mp-preview-on">A platform preview: this commit built on ' + esc(P.preview.label) + ', not the atlas as built. <button type="button" class="btn" data-preview="">As built</button></div>';
      if (P.warning) h += '<div class="mp-warn mp-platform-warn">' + esc(P.warning.replace(/^> /, "").replace(/\*\*/g, "")) + "</div>";
      var used = (G.sw || []).filter(function (x) { return x.used !== false && x.status !== "inactive"; });
      var unused = (G.sw || []).filter(function (x) { return x.used === false; });
      h += '<div class="at-sec"><h4>West projects · ' + used.length + " used</h4>" + used.map(swRowHTML).join("") +
        (unused.length ? '<details class="mp-sw-unused"><summary>not used · ' + unused.length + "</summary>" + unused.map(swRowHTML).join("") + "</details>" : "") + "</div>";
      var patches = [];
      (G.sw || []).forEach(function (x) { x.patches.forEach(function (p) { patches.push({ sw: x, p: p }); }); });
      if (patches.length) h += '<div class="at-sec"><h4>Patches · ' + patches.length + "</h4>" + patches.map(function (q) {
        return '<div class="mp-patch"><span class="mono">' + esc(q.p.path) + '</span><span class="badge badge-neutral">' + esc(q.p["class"]) + '</span><span class="badge badge-neutral">' + esc(q.p.state) + "</span>" +
          (q.p.reason ? '<div class="mp-member-role">' + esc(q.p.reason) + "</div>" : "") + (q.p.drop_when ? '<div class="mp-member-role">' + esc(q.p.drop_when) + "</div>" : "") + "</div>";
      }).join("") + "</div>";
      h += timelineHTML() + previewsHTML();
      h += '<div class="at-kv"><span class="k">selected</span><span class="mono">' + esc(s.id) + '</span><span class="k">key</span><span class="mono">' + esc(P.key || "none") + "</span></div>";
      return h;
    }
    function platformMovedHTML() {
      var pm = CHANGES && CHANGES.platform;
      if (!pm || !pm.moved || !changedOn()) return "";
      return '<div class="mp-platform-moved"><b>Platform moved</b> since ' + esc(CHANGES.base) + ": " + pm.projects.map(function (x) {
        return esc(x.name + " " + (x.from || "-") + " → " + (x.to || "-"));
      }).join(" · ") + (pm.bindings ? " · " + pm.bindings + " binding " + (pm.bindings === 1 ? "difference" : "differences") : "") + "</div>";
    }

    function featurePanel(r) {
      var o = r.o, h = '<div class="at-kicker">Feature · ' + esc(o.kind) + '</div><div class="at-title">' + esc(o.name) + tagHTML(o.prov) + "</div>" + badgesHTML(o) + purposeHTML(o) + confirmHTML(o);
      if (ORIGIN && ORIGIN.tile === o.id) h += platformRowHTML();
      h += '<div class="mp-count-line">' + esc(countsText(o)) + (gapHTML(o) ? " · " + gapHTML(o) : "") + "</div>";
      if (o.variant) h += '<div class="mp-variant-line">' + variantHTML(o) + " " + esc(o.variant.text) + tagHTML(o.variant.prov) + (o.variant.basis ? '<div class="mp-basis">' + esc(o.variant.basis) + "</div>" : "") + "</div>";
      if (fp[o.id] && fp[o.id].card) h += '<div class="mp-warn">No circuit group and no MCU peripheral was found for this feature: the question round asks which part or peripheral carries it.</div>';
      h += tierHTML(o) + stageHTML(o) + whyHTML(o.id) + periphHTML(o);
      var lk = (MAP.links || []).map(function (l, i) { return { l: l, i: i }; }).filter(function (x) { return x.l.a === o.id || x.l.b === o.id; });
      if (lk.length) {
        h += '<div class="at-sec"><h4>Links to other features</h4>';
        lk.forEach(function (x) {
          var far = x.l.a === o.id ? x.l.b : x.l.a;
          h += '<div class="mp-row"><span class="mp-lk k-' + esc(x.l.kind) + '">' + x.l.n + " " + esc(x.l.kind) + "</span>" + goBtn(far) +
            '<span class="mp-nets">' + x.l.nets.map(function (n) { return goBtn(n, netName(netKey(n))); }).join("") + "</span></div>";
        });
        h += "</div>";
      }
      if ((o.children || []).length) h += '<div class="at-sec"><h4>Sub-features</h4><div class="mp-row">' + o.children.map(function (c) { return goBtn(c, null, (feats[c] || {}).prov); }).join("") + "</div></div>";
      if ((o.served_by || []).length) h += '<div class="at-sec"><h4>Also served by</h4><div class="mp-row">' + o.served_by.map(function (s) { return goBtn(s.id || s, null, s.prov); }).join("") + "</div></div>";
      if ((o.requirements || []).length) {
        h += '<div class="at-sec"><h4>Requirements</h4>';
        o.requirements.forEach(function (q) {
          var e = ents[q.id] || {};
          h += '<div class="mp-req' + (q.historic ? " historic" : "") + '">' + goBtn(q.id, null, q.prov) +
            (q.historic ? '<span class="badge badge-neutral" title="drafted from a section the engineer declared history">history</span>' : "") +
            ' <span class="mp-req-text">' + esc(e.text || "") + "</span>" + (q.cite ? H.citeHTML(q.cite) : "") + "</div>";
        });
        h += "</div>";
      }
      if ((o.externals || []).length) h += '<div class="at-sec"><h4>External systems</h4><div class="mp-row">' + o.externals.map(function (x) { return goBtn(x.id, null, x.prov); }).join("") + "</div></div>";
      var gone = [];
      ["modules", "dt", "requirements", "externals"].forEach(function (k) { (o[k] || []).forEach(function (x) { if (x.missing || !resolve(x.id)) gone.push(x); }); });
      if (gone.length) {
        h += '<div class="at-sec"><h4>Linked, but not in this atlas · ' + gone.length + '</h4><div class="mp-members">';
        gone.forEach(function (x) { h += '<div class="mp-member missing"><span class="mono">' + esc(x.id) + '</span><span class="badge badge-warning">missing</span>' + tagHTML(x.prov) + "</div>"; });
        h += "</div></div>";
      }
      var inside = (o.groups || []).map(function (g) { return g.id; });
      inside.slice().forEach(function (g) { ((groups[g] || {}).members || []).forEach(function (m) { inside.push(m.id); }); });
      return h + probsOf(inside.concat((o.modules || []).map(function (m) { return m.id; }), (o.dt || []).map(function (d) { return d.id; }))) + citesHTML(o) + actionsHTML(r);
    }

    function groupPanel(r) {
      var o = r.o, h = '<div class="at-kicker">' + esc(((VOC.entity_kinds || {}).group || {}).name || "") + " · board " + esc(o.board) + '</div><div class="at-title">' + esc(o.name) + tagHTML(o.prov) + "</div>" + badgesHTML(o) + purposeHTML(o) + confirmHTML(o);
      if (o.empty) h += '<div class="mp-warn">Every part of this group has left the board: <code>--drop</code> removes it; it cannot be confirmed.</div>';
      h += stageHTML(o) + whyHTML(o.id) + enablesHTML(o);
      if ((o.serves || []).length) h += '<div class="at-sec"><h4>Also serves</h4><div class="mp-row">' + o.serves.map(function (s) { return goBtn(s.feature || s.id || s, null, s.prov); }).join("") + "</div></div>";
      h += '<div class="at-sec"><h4>Parts · ' + (o.members || []).length + '</h4><div class="mp-members">';
      (o.members || []).forEach(function (m) {
        var n = H.node(m.id), role = m.role || (n && n.role);
        h += '<div class="mp-member' + (m.missing ? " missing" : "") + '">' + (m.missing ? '<span class="mono muted">' + esc(m.id.replace(/^hw:[^:]*:/, "")) + '</span><span class="badge badge-warning">missing</span>' : goBtn(m.id, null, m.prov)) +
          '<span class="mp-member-role">' + esc(role && role.text ? role.text : n ? (n.mpn || n.value || "") : "") + "</span>" + wasNowHTML(m.changed) + wasNowHTML(sinceBase(m.id)) + "</div>";
      });
      h += "</div></div>";
      if ((o.ports || []).length) {
        h += '<div class="at-sec"><h4>Ports</h4><table class="at-pins"><tr><th>net</th><th>direction</th><th>to</th></tr>';
        o.ports.forEach(function (p) {
          h += "<tr><td>" + goBtn(p.net, netName(netKey(p.net)), p.prov) + "</td><td>" + esc((VOC.port_dirs || {})[p.dir] || p.dir) + '</td><td class="mp-row">' + (p.to || []).map(function (t) { return goBtn(t); }).join("") + "</td></tr>";
        });
        h += "</table></div>";
      }
      if ((o.internal_nets || []).length) h += '<div class="at-sec"><h4>Nets inside only</h4><div class="mp-row">' + o.internal_nets.map(function (n) { return goBtn(n, netName(netKey(n))); }).join("") + "</div></div>";
      h += probsOf((o.members || []).map(function (m) { return m.id; }));
      if (o.page) h += '<div class="at-sec"><h4>Schematic</h4>' + H.citeHTML({ t: "doc", doc: o.page.doc, p: o.page.p, sec: o.page.sheet, box: o.page.box || null }) + "</div>";
      return h + citesHTML(o) + actionsHTML(r);
    }

    function partPanel(r, focus) {
      var n = r.o, h = '<div class="at-kicker">' + esc(H.kindName(n)) + " · " + esc(planeById[partPlane].name) + '</div><div class="at-title mono">' + esc(n.ref) + (n.value || n.mpn ? '<span class="mp-title-sub">' + esc(n.value || n.mpn) + "</span>" : "") + "</div>";
      h += '<div class="at-badges">' + H.statusBadge(n.status) + (n.dni ? '<span class="badge badge-warning">DNI</span>' : "") +
        (n.member_prov ? '<span class="badge badge-neutral"><i class="mp-pv ol-' + pv(n.member_prov).outline + '"></i>membership ' + esc(pv(n.member_prov).name) + "</span>" : "") + "</div>";
      if (n.role && n.role.text) h += '<div class="mp-purpose">' + esc(n.role.text) + tagHTML(n.role.prov) + "</div>";
      var mem = n.group && groups[n.group] ? (groups[n.group].members || []).filter(function (m) { return m.id === n.id; })[0] : null;
      if ((mem && (mem.changed || []).length) || sinceBase(n.id).length) h += '<div class="mp-row mp-was">' + wasNowHTML(mem ? mem.changed : []) + wasNowHTML(sinceBase(n.id)) + "</div>";
      return h + whyHTML(n.id) + H.nodeBody(n, focus) + actionsHTML({ kind: "part", id: n.id, o: n });
    }
    function sinceBase(id) {
      var ch = changedOn() ? CHANGED[id] : null, keys = {};
      if (!ch || ch.kind !== "changed" || !ch.was || !ch.now || typeof ch.was !== "object" || Array.isArray(ch.was)) return [];
      Object.keys(ch.was).concat(Object.keys(ch.now)).forEach(function (k) { keys[k] = 1; });
      return Object.keys(keys).map(function (k) { return { field: k, was: ch.was[k], now: ch.now[k], since: true }; });
    }
    function wasNowHTML(list) {
      return (list || []).map(function (c) {
        return '<span class="mp-wn' + (c.since ? " since" : "") + '" title="' + (c.since ? "changed since " + esc(CHANGES.base) : "changed since it was confirmed") + '">' + esc(c.field) + " " + "<s>" + esc(fmtVal(c.was)) + "</s> → <b>" + esc(fmtVal(c.now)) + "</b></span>";

      }).join("");
    }
    function ghostPanel(r) {
      var ch = CHANGED[r.id] || {}, f = r.o;
      var h = '<div class="at-kicker">Removed' + (CHANGES && CHANGES.base ? " since " + esc(CHANGES.base) : "") + '</div><div class="at-title mp-ghost-title">' + esc(ghostName(f)) + "</div>";
      if (ch.was != null && fmtVal(ch.was) !== ghostName(f)) h += '<div class="mp-purpose">was ' + esc(fmtVal(ch.was)) + "</div>";

      if (ch.why) h += '<div class="mp-count-line">because ' + esc(ch.why) + "</div>";
      if (f["in"]) h += '<div class="at-sec"><h4>Where it was</h4><div class="mp-row">' + goBtn(f["in"]) + "</div></div>";
      return h + '<div class="mp-actions"><span class="mono mp-addr">' + esc(r.id) + "</span></div>";
    }

    function nodePanel(r, focus) {
      var n = r.o, h = H.nodeHead(n), warnFp = fp[n.id] && fp[n.id].warn, changeFp = fp[n.id] && fp[n.id].change;
      if (fp[n.id] && (fp[n.id].full || fp[n.id].name)) h += '<div class="at-sec mp-pfull">' + esc(fp[n.id].full || fp[n.id].name) + (fp[n.id].vendor ? ' <span class="muted">· ' + esc(fp[n.id].vendor) + "</span>" : "") + "</div>";
      if (changeFp) h += '<div class="mp-warn mp-p-change"><b>Decided change</b> · the engineer decided status ' + esc(changeFp.status) + ' for this peripheral; this build still enables it. The change to make in the firmware\'s devicetree:<div class="mp-cmd"><span class="mono">' + esc(changeFp.overlay || "") + '</span><button type="button" class="btn" data-copy="' + esc(changeFp.overlay || "") + '">Copy</button></div></div>' + probsOf([n.id]);
      if (warnFp) h += '<div class="mp-warn mp-p-warn"><b>Warning</b> · enabled in the devicetree and serves no feature the atlas can trace (devicetree references, drivers, pins, register access, interrupts, activities). Is it needed? The question round asks: <span class="mono">embarch-atlas story ask</span></div>' + probsOf([n.id]);
      if (periphUse[n.id]) {
        h += '<div class="at-sec mp-serves"><h4>Features it serves · ' + periphUse[n.id].length + '</h4><div class="mp-members">' + periphUse[n.id].map(function (u) {

          return '<div class="mp-member">' + goBtn(u.feature, null, u.prov) + '<span class="badge badge-neutral">' + esc(u.scope) + '</span><span class="mp-member-role">' + esc(u.via || "") + "</span></div>";
        }).join("") + "</div></div>";
      }
      var fs = (n.features || []);
      if (fs.length) h += '<div class="at-sec"><h4>Features</h4><div class="mp-row">' + fs.map(function (f) { return goBtn(f.id, null, f.prov); }).join("") + "</div></div>";
      else if (n.kind === "module") h += '<div class="at-sec"><h4>Features</h4><div class="muted">no feature has taken this module</div></div>';
      return h + H.nodeBody(n, focus) + actionsHTML(r);
    }

    function entityPanel(r) {
      var e = r.o, kindName = ((VOC.entity_kinds || {})[e.kind] || {}).name || e.kind;
      var h = '<div class="at-kicker">' + esc(kindName) + " · " + esc((planeById[planeOf(e.id)] || {}).name || "") + '</div><div class="at-title mono">' + esc(e.label) + "</div>";
      h += '<div class="at-badges">' + H.statusBadge(e.status || "ok") + (e.okay === false ? '<span class="badge badge-warning">disabled</span>' : "") + "</div>";
      if (e.text) h += '<div class="mp-purpose">' + esc(e.text) + "</div>";
      var kv = [];
      if (e.node) kv.push(["DT node", e.node]);
      if (e.compat) kv.push(["compatible", e.compat]);
      if (kv.length) h += '<div class="at-kv">' + kv.map(function (x) { return '<span class="k">' + esc(x[0]) + '</span><span class="mono">' + esc(x[1]) + "</span>"; }).join("") + "</div>";
      h += '<div class="at-sec"><h4>Features</h4>' + ((e.features || []).length ? '<div class="mp-row">' + e.features.map(function (f) {
        var link = (feats[f] ? (feats[f].dt || []).concat(feats[f].requirements || []) : []).filter(function (x) { return x.id === e.id; })[0];
        return goBtn(f, null, link && link.prov);
      }).join("") + "</div>" : '<div class="muted">no feature has taken this ' + esc(kindName.toLowerCase()) + "</div>") + "</div>";
      if (e.cite) h += '<div class="at-sec"><h4>Source</h4>' + H.citeHTML(e.cite) + "</div>";
      var ph = "";
      (G.problems || []).forEach(function (p) { if ((p.marks || []).indexOf(e.id) >= 0) ph += '<div class="at-sec">' + H.problemHTML(p) + "</div>"; });
      return h + ph + actionsHTML(r);
    }

    function netPanel(key) {
      var net = H.net(key), h = H.netInspector(key);
      if ((net.groups || []).length) h += '<div class="at-sec"><h4>' + (net.group ? "Inside one group" : "Groups on this net · " + net.groups.length) + '</h4><div class="mp-row">' + net.groups.map(function (g) { return goBtn(g, null, (groups[g] || {}).prov); }).join("") + "</div></div>";
      return h + actionsHTML({ kind: "net", id: "net:" + key, o: net });
    }

    function linkPanel(i) {
      var l = MAP.links[i];
      return '<div class="at-kicker">Link between features</div><div class="at-title">' + l.n + " " + esc(l.kind) + '</div><div class="mp-row">' + goBtn(l.a, null, (feats[l.a] || {}).prov) + '<span class="muted">↔</span>' + goBtn(l.b, null, (feats[l.b] || {}).prov) + "</div>" +
        '<div class="at-sec"><h4>Nets · ' + l.nets.length + '</h4><div class="mp-row">' + l.nets.map(function (n) { return goBtn(n, netName(netKey(n))); }).join("") + "</div></div>";
    }

    function outsidePanel(r) {
      var f = r.o, o = f.outside || {}, key = "timebase:" + f.id;
      var h = '<div class="at-kicker">Outside the product</div><div class="at-title">' + esc(f.name || f.id) + '</div><div class="at-path">' + esc(f.id + " · " + (o.note || "")) + "</div>";
      if (o.combines) h += '<div class="mp-purpose">' + esc(o.combines) + "</div>";
      var lanes = (MAP.lanes || []).filter(function (l) { return l.sink === f.id || l.source === f.id; });
      if (lanes.length) {
        h += '<div class="at-sec"><h4>Chains · ' + lanes.length + '</h4><div class="mp-members">';
        lanes.forEach(function (l) {
          var steps = l.marks.map(function (m) { return esc(m.label) + (m.hop && m.hop.medium ? " (" + esc(m.hop.medium) + ")" : ""); }).join(" → ");
          h += '<div class="mp-member"><span class="mp-member-role"><b>' + esc(l.name) + "</b> · " + steps + "</span></div>";
        });
        h += "</div></div>";
      }
      var found = [];
      Object.keys(G.info || {}).forEach(function (cls) { G.info[cls].forEach(function (p) { if (p.key === key) found.push(p); }); });
      (G.problems || []).forEach(function (p) { if (p.key === key) found.push(p); });
      found.forEach(function (p) { h += '<div class="at-sec">' + H.problemHTML({ id: p.id || p.cls, title: p.title, settle: p.settle, sev: p.sev, rows: p.rows || [] }) + "</div>"; });
      return h;
    }

    function portalPanel(r) {
      var p = r.portal, far = p.far.unit === "same" ? "board " + p.far.board + " of this product" : "another module of the same boards";
      var h = '<div class="at-kicker">Portal · board ' + esc(p.board) + " " + esc(p.refs.join(", ")) + '</div><div class="at-title">' + esc(p.label) + tagHTML(p.prov) + "</div>";
      h += '<div class="mp-purpose">The far side is ' + esc(far) + ": " + esc(p.far.refs.join(", ")) + ". Press <kbd>a</kbd> to walk across.</div>";
      h += '<div class="at-kv"><span class="k">mate</span><span>' + goBtn(p.mate, (PORTALS[p.mate] || {}).label ? "board " + PORTALS[p.mate].board + " " + PORTALS[p.mate].refs.join(", ") : null) + '</span><span class="k">status</span><span>' + esc(p.status) + "</span></div>";
      if (p.confirm_cmd) h += '<div class="mp-confirm-row"><code>' + esc(p.confirm_cmd) + '</code><button type="button" class="btn" data-copy="' + esc(p.confirm_cmd) + '">Copy</button></div>';
      if (p.note) h += '<div class="mp-basis">' + esc(p.note) + "</div>";
      h += '<div class="at-sec"><h4>Nets that cross · ' + p.nets.length + '</h4><div class="mp-row mp-nets">' + p.nets.map(function (n) {
        return goBtn(n.net, netName(netKey(n.net)) + (n.far && netName(netKey(n.far)) !== netName(netKey(n.net)) ? " → " + netName(netKey(n.far)) : ""));
      }).join("") + "</div></div>";
      if ((p.groups || []).length) h += '<div class="at-sec"><h4>Its contacts are in</h4><div class="mp-row">' + p.groups.map(function (g) { return goBtn(g, null, (groups[g] || {}).prov); }).join("") + "</div></div>";
      return h;
    }

    function stripPanel(r) {
      if (r.portal) return portalPanel(r);
      var f = r.o, ln = lens("not-grouped");
      var h = '<div class="at-kicker">Strip</div><div class="at-title">' + esc(stripName(f)) + "</div>" + (ln && ln.note ? '<div class="mp-purpose">' + esc(ln.note) + "</div>" : "");
      var inside = (kids[f.id] || []).map(function (c) { return c.id; }).concat(partsIn[f.id] || []);
      h += '<div class="at-sec"><h4>Here · ' + inside.length + '</h4><div class="mp-members">';
      inside.forEach(function (id) {
        var o = groups[id];
        h += '<div class="mp-member">' + goBtn(id, null, o ? o.prov : null) + '<span class="mp-member-role">' + esc(o ? (o.confirm_cmd || "") : (H.node(id) || {}).desc || "") + "</span></div>";
      });
      return h + "</div></div>";
    }

    function overviewPanel() {
      var c = G.counts || {}, tops = G.features.filter(function (f) { return !f.parent; });
      var h = '<div class="at-kicker">Product</div><div class="at-title">' + esc((G.product || {}).name || G.target || "") + '</div><div class="at-path">' + esc(G.atlas) + "</div>";
      h += '<div class="at-badges"><span class="badge badge-danger">' + c.mismatches + " " + esc(VOC.status.mis) + '</span><span class="badge badge-warning">' + c.unverified + " " + esc(VOC.status.unv) +
        '</span><span class="badge badge-neutral">' + c.features + " features · " + c.groups + " groups · " + c.part + " parts</span></div>";
      if (changedOn()) (CHANGES.warnings || []).forEach(function (w) { h += '<div class="mp-warn">' + esc(w) + "</div>"; });
      (MAP.warnings || []).forEach(function (w) { h += '<div class="mp-warn">' + esc(w.text || w.message || w.kind || JSON.stringify(w)) + "</div>"; });
      if (MAP.panel) h += panelHTML();

      else h += '<div class="at-sec"><h4>What it does</h4><div class="mp-ov-feats">' + tops.map(tierFeatureHTML).join("") + "</div></div>";
      var drafts = G.features.concat(G.groups).filter(function (o) { return o.confirm_cmd; });
      if (drafts.length) {
        h += '<div class="at-sec"><h4>Waiting for your confirmation · ' + drafts.length + '</h4><details class="mp-drafts"><summary>the commands, one per draft — the map writes nothing</summary>';
        drafts.forEach(function (o) {
          h += '<div class="mp-draft">' + goBtn(o.id, o.name, o.prov) + '<div class="mp-confirm-row"><code>' + esc(o.confirm_cmd) + '</code><button type="button" class="btn" data-copy="' + esc(o.confirm_cmd) + '">Copy</button></div></div>';
        });
        h += '<button type="button" class="btn" data-copy="' + esc(drafts.map(function (o) { return o.confirm_cmd; }).join("\n")) + '">Copy all ' + drafts.length + "</button></details></div>";
      }
      if (!MAP.panel && (c.not_grouped || c.unassigned)) {
        h += '<div class="at-sec"><h4>Not placed yet</h4><div class="mp-row">';
        MAP.footprints.forEach(function (f) { if (f.kind === "unassigned" || f.kind === "not-grouped") h += goBtn(f.id, stripName(f) + " · " + ((kids[f.id] || []).length + (partsIn[f.id] || []).length)); });
        h += "</div></div>";
      }
      if ((G.trails || []).length) {
        h += '<div class="at-sec"><h4>Trails</h4>';
        G.trails.forEach(function (t) { h += '<div class="mp-row">' + goBtn(t.id, t.title, t.prov) + "</div>"; });
        h += "</div>";
      }
      return h + H.overviewTail();
    }

    function inspect(focus) {
      H.resetCites();
      focusProb = focus || null;
      var h = focus ? '<div class="at-sec">' + H.problemHTML(focus) + "</div>" : "";
      if (showViol && VIOL) h += violationsPanel();
      else if (selRw && !selR && !selNet) h += reworkPanel(selRw);
      else if (selNet) h += netPanel(selNet);
      else if (selLink != null) h += linkPanel(selLink);
      else if (!selR) h += (PLX[plane] ? PLX[plane].overview() : "") + overviewPanel();
      else if (selR.kind === "plane") h += PLX[selR.plane].panel(selR);
      else if (selR.kind === "feature") h += (PLX[plane] ? PLX[plane].tilePanel(selR.id) : "") + featurePanel(selR);
      else if (selR.kind === "group") h += groupPanel(selR);
      else if (selR.kind === "part") h += partPanel(selR, focus);
      else if (selR.kind === "node") h += nodePanel(selR, focus);
      else if (selR.kind === "entity") h += entityPanel(selR);
      else if (selR.kind === "strip") h += stripPanel(selR);
      else if (selR.kind === "origin") h += originPanel(selR);
      else if (selR.kind === "sw") h += platformPanel(selR);
      else if (selR.kind === "ghost") h += ghostPanel(selR);
      else if (selR.kind === "outside") h += outsidePanel(selR);
      if (selR && selR.id) h += flightPanel(selR.id);
      ins.innerHTML = h;
      ins.scrollTop = 0;
      H.wireCites();
    }

    function problem(p) {
      var ids = (p.marks || []).concat(p.nodes || []);
      var part = ids.filter(function (i) { var r = resolve(i); return r && r.kind === "part" && ap[i]; })[0];
      var first = part || ids.filter(function (i) { return resolve(i); })[0];
      if (!first) return;
      if (part) {
        setPlane(partPlane);
        select(part);
        flyRect(fp[ap[part].c], flyFill("group"));
        pulseAt(part, p.sev !== "mis");
      } else go(first);
      inspect(p);
    }

    function copy(text, btn) {
      function done() {
        var was = btn.textContent;
        btn.textContent = "Copied";
        setTimeout(function () { btn.textContent = was; }, 1100);
      }
      function fallback() {
        var ta = document.createElement("textarea");
        ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
        document.body.appendChild(ta); ta.select();
        try { document.execCommand("copy"); done(); } catch (_) { btn.textContent = "Select and copy"; }
        document.body.removeChild(ta);
      }
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, fallback);
      else fallback();
    }
    function insClick(ev) {
      var c = ev.target.closest("[data-copy]");
      if (c) { ev.stopPropagation(); copy(c.getAttribute("data-copy"), c); return; }
      var pvb = ev.target.closest("[data-preview]");
      if (pvb && H.platformPreview) { ev.stopPropagation(); H.platformPreview(pvb.getAttribute("data-preview")); return; }
      var vg = ev.target.closest("[data-vgo]");
      if (vg) { ev.stopPropagation(); go(vg.getAttribute("data-vgo")); return; }
      var vc = ev.target.closest("[data-vcls]");
      if (vc) { ev.stopPropagation(); violHide[vc.getAttribute("data-vcls")] = !violHide[vc.getAttribute("data-vcls")]; inspect(); return; }
      var ve = ev.target.closest("[data-vexp]");
      if (ve) { ev.stopPropagation(); violOpen[ve.getAttribute("data-vexp")] = true; inspect(); return; }
      if (ev.target.closest("[data-vclose]")) { ev.stopPropagation(); showViol = false; inspect(); }
    }
    ins.addEventListener("click", insClick, true);
    var peeked = null;
    function insPeek(ev) {
      var b = ev.target.closest("[data-go]"), id = b ? b.getAttribute("data-go") : null;
      if (id === peeked) return;
      if (peeked) peek(peeked, false);
      peeked = id;
      if (id) peek(id, true);
    }
    function insLeave() { if (peeked) peek(peeked, false); peeked = null; }
    ins.addEventListener("mouseover", insPeek);
    ins.addEventListener("mouseleave", insLeave);

    crumbsEl.onclick = function (ev) {
      var b = ev.target.closest("[data-crumb]");
      if (!b) return;
      var id = b.getAttribute("data-crumb");
      if (!id) { select(null); fit(); return; }
      go(id);
    };
    elevEl.onchange = function (ev) {
      var s = ev.target.closest(".mp-changed-pick");
      if (s) setChangedBase(s.value);
    };
    elevEl.onclick = function (ev) {
      if (ev.target.closest("[data-keys]")) { keysOpen = !keysOpen; drawElev(); return; }
      var b = ev.target.closest("[data-plane]");
      if (b) setPlane(b.getAttribute("data-plane"));
    };
    function peek(id, on) {
      var r = resolve(id), ids = r ? pathOf(r).slice(-1).concat(related(r)) : [];
      if (r && r.kind === "node" && fp[r.id]) ids.push(r.id);
      if (r && r.kind === "outside") ids.push(r.id);
      ids.forEach(function (x) {
        if (elOf[x]) elOf[x].classList.toggle("peek", on);
        if (lblOf[x]) lblOf[x].classList.toggle("peek", on);
      });
    }
    coreEl.onclick = function (ev) {
      if (ev.target.closest("[data-trail-close]")) { trail = null; drawCore(); return; }
      var b = ev.target.closest("[data-core]");
      if (b) { peek(b.getAttribute("data-core"), false); go(b.getAttribute("data-core")); }
    };
    function sampleGhost(cell) {
      while (gSample.firstChild) gSample.removeChild(gSample.firstChild);
      if (!cell) return;
      cell.querySelectorAll("[data-core]").forEach(function (b) {
        var r = rectOf(resolve(b.getAttribute("data-core")));
        if (r) el("rect", { "class": "mp-sghost", "data-of": b.getAttribute("data-core"), x: fx(r.x), y: fx(r.y), width: fx(r.w), height: fx(r.h), rx: 4 }, gSample);
      });
    }
    coreEl.onmouseover = function (ev) {
      var b = ev.target.closest("[data-core]"), c = ev.target.closest(".mp-core-cell");
      if (b) peek(b.getAttribute("data-core"), true);
      if (c) sampleGhost(c);
    };
    coreEl.onmouseout = function (ev) {
      var b = ev.target.closest("[data-core]"), c = ev.target.closest(".mp-core-cell");
      if (b) peek(b.getAttribute("data-core"), false);
      if (c && !c.contains(ev.relatedTarget)) sampleGhost(null);
    };
    lensEl.onclick = function (ev) {
      var b = ev.target.closest("[data-lens]");
      if (b) setLens(b.getAttribute("data-lens"));
    };
    uncBtn.onclick = function () { setHideUnc(); };

    function drawLegend() { drawElev(); }
    function legendHTML() {
      var h = '<div class="mp-legend"><div class="mp-elev-h">Outlines</div>';
      Object.keys(VOC.prov || {}).forEach(function (k) {
        var v = VOC.prov[k];
        h += '<span><i class="mp-pv ol-' + esc(v.outline) + '"></i>' + esc(v.name) + (v.tag ? ' <span class="mp-tag">' + esc(v.tag) + "</span>" : "") + "</span>";
      });
      var kinds = {};
      (MAP.links || []).forEach(function (l) { kinds[l.kind] = 1; });
      if (Object.keys(kinds).length) h += '<div class="mp-elev-h">Links</div>';
      Object.keys(kinds).forEach(function (k) { h += '<span><i class="mp-lk-line k-' + esc(k) + '"></i>' + esc(k) + "</span>"; });
      var lanes = MAP.lanes || [], marks = [];
      lanes.forEach(function (ln) { marks.push('<span><i class="mp-lg-lane lane-' + ln.lane + '"></i>' + esc(ln.name || ln.chain) + "</span>"); });
      if (lanes.some(function (ln) { return (ln.breaks || []).length; }) || (MAP.chains || []).some(function (c) { return (c.breaks || []).length; })) marks.push('<span><i class="mp-lg-break"></i>no hop found</span>');
      if (lanes.some(function (ln) { return ln.merge != null; })) marks.push('<span><i class="mp-lg-lane merged"></i>lanes merged</span>');
      if (outFps.length) marks.push('<span><i class="mp-lg-out"></i>outside the product</span>');
      if (ORIGIN) marks.push('<span><i class="mp-lg-origin">⌖</i>origin: the MCU</span>');
      if (MAP.core) marks.push('<span><i class="mp-lg-core"></i>core tier</span>');
      if (blockFps.some(function (f) { return f.warn; })) marks.push('<span><i class="mp-lg-sym">⚠</i>enabled, serves no feature</span>');
      if (blockFps.some(function (f) { return f.change; })) marks.push('<span><i class="mp-lg-sym">⊘</i>a decided devicetree change</span>');
      if (marks.length) h += '<div class="mp-elev-h">On the map</div>' + marks.join("");
      h += '<button type="button" class="mp-keys-btn" data-keys="1" aria-expanded="' + (keysOpen ? "true" : "false") + '" title="Keys (?)">? keys</button>';
      drawKeys();
      return h + "</div>";
    }
    function drawKeys() {
      if (!keysEl) {
        keysEl = document.createElement("div");
        keysEl.className = "atlas-overlay mp-keys-ov";
        keysEl.onclick = function () { keysOpen = false; drawElev(); };
        wrap.appendChild(keysEl);
      }
      keysEl.hidden = !keysOpen;
      keysEl.innerHTML = keysOpen ? '<div class="mp-elev-h">Keys</div><div class="mp-keys">' + KEYS.map(function (k) { if (k[0] === "f" && stops().length > 1) k = KEYS_ORGANIZED[0]; return "<span><kbd>" + esc(k[0]) + "</kbd>" + esc(k[1]) + "</span>"; }).join("") + "</div>" : "";
    }

    function searchIndex() {
      var out = [];
      function lc() { return Array.prototype.join.call(arguments, " ").toLowerCase(); }
      G.features.forEach(function (f) {
        out.push({ key: lc(f.name, f.purpose || "", f.id, (f.aliases || []).join(" "), pv(f.prov).tag || ""), addr: f.id, label: f.name, where: f.parent ? crumbText(f.id) : "feature" });
      });
      G.groups.forEach(function (g) {
        out.push({ key: lc(g.name, g.purpose || "", g.id, (g.aliases || []).join(" "), pv(g.prov).tag || ""), addr: g.id, label: g.name, where: crumbText(g.id) || "group" });
      });
      H.nodes().forEach(function (n) {
        if (n.kind === "part") {
          out.push({ key: lc(n.ref, n.label, n.mpn || "", n.value || "", n.role ? n.role.text + " " + ((VOC.roles || {})[n.role.kind] || "") : ""), addr: n.id,
            label: n.ref + (n.role && n.role.text ? " · " + n.role.text : n.value || n.mpn ? " · " + (n.value || n.mpn) : ""), where: crumbText(n.id) });
          return;
        }
        out.push({ key: lc(n.label, n.sub || ""), addr: n.id, label: n.label, where: H.kindName(n) + ((n.features || []).length ? " · " + n.features.map(function (f) { return nameOf(f.id); }).join(", ") : "") });
        (n.functions || []).forEach(function (f) { out.push({ key: f.name.toLowerCase(), addr: n.id, label: f.name + "()", where: n.label }); });
      });
      H.netKeys().forEach(function (k) {
        var n = H.net(k);
        out.push({ key: lc(n.name, n.fw ? n.fw.text : ""), addr: "net:" + k, label: n.name, where: "net · " + (n.group ? nameOf(n.group) : n.board) });
      });
      (G.entities || []).forEach(function (e) {
        out.push({ key: lc(e.label, e.node || "", e.compat || "", e.text || ""), addr: e.id, label: e.label + (e.text ? " · " + e.text : ""),
          where: (((VOC.entity_kinds || {})[e.kind] || {}).name || e.kind) + ((e.features || []).length ? " · " + e.features.map(nameOf).join(", ") : "") });
      });
      (G.problems || []).forEach(function (p) { out.push({ key: lc(p.id, p.title), addr: "prob:" + p.id, label: p.id + " · " + p.title, where: VOC.status[p.sev] || p.sev }); });
      (G.trails || []).forEach(function (t) { out.push({ key: lc(t.title, t.id), addr: t.id, label: t.title, where: "trail" }); });
      LENSES.forEach(function (l) { out.push({ key: lc(l.name, l.id.replace(/-/g, " "), l.note || ""), lens: l.id, label: l.name, where: "lens · " + l.count }); });
      return out;
    }
    function pick(it) {
      if (it.lens) { setLens(it.lens, true); return; }
      go(it.addr);
    }

    function route(p) {
      var missing = [];
      marks = [];
      trail = null;
      if (p.lens) String(p.lens).split(",").forEach(function (id) { setLens(id, true); });
      if (p.flight && FLIGHT) setLens(FLIGHT_LENS, true);
      var flyGhost = p.focus && !resolve(p.focus) && FLIGHT ? (FLIGHT.ghosts || []).filter(function (gh) { return gh.id === p.focus; })[0] : null;
      if (flyGhost) { setLens(FLIGHT_LENS, true); flyRect({ x: flyGhost.x - 120, y: flyGhost.y - 80, w: flyGhost.w + 240, h: flyGhost.h + 160 }); p = Object.assign({}, p, { focus: null }); }
      if (p.trail) {
        var hops = String(p.trail).split(",").map(function (id) { return { entity: id, caption: null, cite: null }; });
        hops.forEach(function (hp) { if (!resolve(hp.entity)) missing.push(hp.entity); });
        trail = { id: "trail:link", title: p.note || "", hops: hops, prov: null };
      }
      if (p.focus) { if (!go(p.focus, { link: true, plane: p.plane })) missing.push(p.focus); }
      else if (p.plane) setPlane(p.plane);
      if (p.mark) String(p.mark).split(",").forEach(function (a) { var r = resolve(a); if (r) marks.push(r.kind === "pad" ? r.part : r.id); else missing.push(a); });
      paintMarks();
      drawCore();
      noteEl.textContent = p.note || "";
      noteEl.hidden = !p.note;
      if (p.panel === "violations") openViolations();
      if (missing.length) H.note("this atlas has no " + missing.join(", "));
    }
    function routeDone() {
      marks = [];
      paintMarks();
      noteEl.textContent = "";
      noteEl.hidden = true;
    }

    function changedOn() { return !!changedBase && !!CHANGES && changedBase === CHANGES.base; }
    function changedMsg() {
      if (!changedBase) return "";
      if (changedBase === G.atlas && !changedOn()) return "no change: this is the atlas on the map";
      var since = changedBase === G.atlas ? "an earlier build of this atlas" : changedBase;
      if (changedOn()) return changedLens && changedLens.count ? changedLens.count + " changed since " + since : "no change since " + since;
      return "this atlas holds what changed since " + (CHANGES && CHANGES.base ? CHANGES.base : "no base") + " only. To compare with " + changedBase + ": embarch-atlas join " + G.atlas + " --base " + changedBase;

    }
    function changedHTML() {
      var list = (H.atlases ? H.atlases() : []).slice();
      if (CHANGES && CHANGES.base && !list.some(function (a) { return a.id === CHANGES.base; })) list.push({ id: CHANGES.base, graph: false });
      if (!list.length) return "";
      var opts = '<option value="">nothing</option>' + list.map(function (a) {
        var base = CHANGES && a.id === CHANGES.base;
        return '<option value="' + esc(a.id) + '"' + (a.id === changedBase ? " selected" : "") + ">" + esc(a.id) +
          (base ? " · base, " + (changedLens ? changedLens.count : 0) + " changed" : a.id === G.atlas ? " · on the map" : "") + "</option>";
      }).join("");
      var warn = changedOn() ? (CHANGES.warnings || []).map(function (w) { return '<div class="mp-changed-warn">' + esc(w) + "</div>"; }).join("") : "";
      return '<div class="mp-changed"><div class="mp-elev-h">Changed since</div>' + platformMovedHTML() + warn + '<select class="mp-changed-pick" title="Mark what changed since another atlas">' + opts + "</select>" +
        (changedMsg() ? '<div class="mp-changed-state' + (changedOn() ? " on" : "") + '">' + esc(changedMsg()) + "</div>" : "") + "</div>";
    }
    function setChangedBase(id) {
      changedBase = id || null;
      if (changedLens) lensOn[CHANGED_LENS] = changedOn();
      drawLensChips();
      drawElev();
      syncClasses();
      inspect(focusProb);
      H.schedule();
    }
    function storyLine() {
      var q = STORY.questions || {};
      return "story " + ((VOC.item_status || {})[STORY.status] || STORY.status) + (q.open ? " · " + q.open + (q.open === 1 ? " question" : " questions") : "");
    }
    var movedEl = null;
    if (MAP.moved && MAP.moved.mode && MAP.moved.mode !== "none") {
      var movedNames = (MAP.moved.ids || []).map(nameOf);
      movedEl = document.createElement("div");
      movedEl.className = "atlas-overlay atlas-moved";
      movedEl.innerHTML = '<span class="mp-moved-t">Map layout: ' + esc(MAP.moved.reason || MAP.moved.mode) +

        (movedNames.length ? " · " + esc(movedNames.slice(0, 6).join(", ")) + (movedNames.length > 6 ? " +" + (movedNames.length - 6) : "") : "") +
        '</span><button type="button" class="mp-core-x" data-moved-close="1" title="Dismiss">✕</button>';
      movedEl.onclick = function (ev) { if (ev.target.closest("[data-moved-close]")) movedEl.hidden = true; };
      wrap.appendChild(movedEl);
    }

    function close() {
      ins.removeEventListener("click", insClick, true);
      ins.removeEventListener("mouseover", insPeek);
      ins.removeEventListener("mouseleave", insLeave);
      if (keysEl && keysEl.parentNode) keysEl.parentNode.removeChild(keysEl);
      crumbsEl.onclick = elevEl.onclick = elevEl.onchange = coreEl.onclick = coreEl.onmouseover = coreEl.onmouseout = lensEl.onclick = uncBtn.onclick = null;
      [crumbsEl, elevEl, coreEl, lensEl, levelEl, noteEl].forEach(function (e) { e.textContent = ""; });
      while (labels.firstChild) labels.removeChild(labels.firstChild);
      if (movedEl && movedEl.parentNode) movedEl.parentNode.removeChild(movedEl);
      if (hintEl && hintEl.parentNode) hintEl.parentNode.removeChild(hintEl);
      clearTimeout(hintTimer);

      labels.style.transform = "";
      wrap.className = "atlas-map-wrap";
      inspectorPane.classList.remove("closed");
      noteEl.hidden = true;
    }

    function viewBox() {
      var r = viewRect();
      return { x: r.x, y: r.y, w: r.w, h: r.h, top: FIT_PAD_TOP / cam.z, bottom: FIT_PAD_BOTTOM / cam.z };
    }
    function state() {
      var built = 0;
      Object.keys(partsG).forEach(function (k) { if (partsG[k].built) built++; });
      return { plane: plane, level: MAP.levels[level].id, sel: sel, net: selNet, link: selLink, z: cam.z, focus: focus, lenses: lensOn, hideUnc: hideUnc, built: built,
        crumbs: Array.prototype.map.call(crumbsEl.querySelectorAll(".mp-crumb"), function (b) { return b.textContent; }), trail: trail ? trail.id : null, marks: marks.slice(),
        stop: stops().length ? ["home", "core"][stopIx] : null, view: viewBox(), schema: G.schema, changed: changedBase, changedOn: changedOn(),
        violations: showViol, rework: selRw };
    }

    var PLANES = window.EmbarchAtlasPlanes || {};
    Object.keys(PLANES).forEach(function (p) {
      if (!planeById[p] || !planeById[p].drawn) return;
      PLX[p] = PLANES[p]({ G: G, MAP: MAP, VOC: VOC, fp: fp, el: el, esc: esc, fx: fx, pathD: pathD, tokEl: tokEl, tierOf: tierOf, labels: labels,
                           root: gOver.parentNode, nameOf: nameOf, tagHTML: tagHTML, originTile: function () { return ORIGIN ? ORIGIN.tile : null; },
                           lensOf: function (a) { return lensMarks[a] || []; }, changeOf: function (a) { return CHANGED[a] || null; }, changes: CHANGED,
                           changeBase: CHANGES ? CHANGES.base || null : null,
                           ghosts: ghostFps.filter(function (gh) { return gh.kind === "activity"; }) });
    });
    drawLensChips();
    setHideUnc(false);
    syncClasses();
    drawElev();
    drawCore();
    drawLegend();

    return {
      render: render, fit: fit, select: select, selectNet: selectNet, go: go, click: click, dblclick: dblclick, key: key, inspect: inspect,
      problem: problem, searchIndex: searchIndex, pick: pick, route: route, routeDone: routeDone, close: close, state: state,
      violations: openViolations,
      selected: function () { return sel; },
      resolves: function (a) { return !!resolve(a); }
    };
  }

  window.EmbarchAtlasMap = { open: open };
})();
