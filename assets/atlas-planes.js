(function () {
  "use strict";

  var ROW_FONT_PX = 11, ROW_MIN_PX = 13, CHAR_PX = 6.4, TAG_PX = 64, MARK_W = 5, MARK_GAP = 3, COUNT_MIN_PX = 12;
  var CARD_FONT_PX = 10.5, NOTE_FONT_PX = 10.5, BLOCK_MARK_PX = 12;

  function code(ctx) {
    var G = ctx.G, MAP = ctx.MAP, VOC = ctx.VOC, el = ctx.el, esc = ctx.esc, fx = ctx.fx, fp = ctx.fp;
    var ROWS = (MAP.rows || {}).code || {}, POS = (MAP.pos || {}).code || {}, BLOCKS = (MAP.blocks || {}).code || {};
    var ROUTES = (MAP.routes || {}).code || [], LINKS = (MAP.plane_links || {}).code || [], ROSTER = MAP.roster || null;
    var REACH = VOC.reach || {}, HOP = VOC.hop || {}, TRIG = VOC.trigger || {}, DISCLAIMER = VOC.disclaimer || "";
    var acts = {}, cards = {}, thr = {}, sms = {}, sts = {}, objs = {}, apis = {}, cover = {};
    (G.activities || []).forEach(function (a) { acts[a.id] = a; });
    (G.cards || []).forEach(function (c) { cards[c.id] = c; });
    (G.threads || []).forEach(function (t) { thr[t.id] = t; });
    (G.machines || []).forEach(function (m) { sms[m.id] = m; m.states.forEach(function (s) { sts[s.id] = { s: s, m: m }; }); });
    (G.objects || []).forEach(function (o) { objs[o.id] = o; });
    (G.apis || []).forEach(function (x) { apis[x.id] = x; });
    G.features.forEach(function (f) { if (f.flow_cover) cover[f.id] = f.flow_cover; });
    var tileOfStrip = {};
    Object.keys(ROWS).forEach(function (fid) { tileOfStrip[ROWS[fid].strip] = fid; });

    var g = el("g", { "class": "mp-code" }, ctx.root);
    var gRoutes = el("g", { "class": "mp-croutes" }, g);
    var rowEls = {}, routeEls = [], lbls = [], hitOf = {};

    function tier(id) { return ctx.tierOf[id] || null; }
    function reachName(c) { return (REACH[c] || {}).name || c || ""; }
    function rowText(id) {
      var a = acts[id], m = sms[id];
      if (a) {
        var row = ROWS[a.feature] || ROWS[ctx.originTile()] || {}, fold = (row.folded || {})[id];
        return fold && fold.length ? a.name + " +" + fold.length : a.name;
      }
      if (m) {
        var none = m.states.filter(function (s) { return s.starts_nothing; }).length;
        return m.name + " · " + m.count + " states" + (none ? " · " + none + " start nothing" : "") + (m.transitions_read ? "" : " · transitions not read");
      }
      return id;
    }
    function cut(text, chars) {
      if (chars <= 1) return "";
      return text.length <= chars ? text : text.slice(0, Math.max(1, chars - 1)).replace(/\s+$/, "") + "…";
    }
    function addLabel(cls, html, world, t, extra) {
      var l = ctx.tokEl(document.createElement("div"), t);
      l.className = "mp-cl-code " + cls;
      l.innerHTML = html;
      ctx.labels.appendChild(l);
      var o = { l: l, r: world, kind: cls };
      Object.keys(extra || {}).forEach(function (k) { o[k] = extra[k]; });
      lbls.push(o);
      return o;
    }
    function chg(id, always) {
      var ch = ctx.changeOf ? ctx.changeOf(id) : null;
      if (!ch) return "";
      var t = ch.kind + (ch.kind === "renamed" && ch.was ? " from " + ch.was : "") + (ch.why ? ": " + ch.why : "") + (ctx.changeBase ? " · since " + ctx.changeBase : "");
      return '<span class="mp-chg' + (always ? " on" : "") + '" title="' + esc(t) + '">Δ</span>';
    }
    function lensed(e, id) {
      (ctx.lensOf ? ctx.lensOf(id) : []).forEach(function (l) { e.classList.add("lm-" + l); });
      return e;
    }
    function rectIn(p) {
      var h = fp[p["in"]];
      return h ? { x: h.x + p.x, y: h.y + p.y, w: p.w, h: p.h } : null;
    }

    Object.keys(ROWS).forEach(function (fid) {
      var row = ROWS[fid], s = fp[row.strip], t = tier(fid);
      if (!s) return;
      el("rect", { "class": "mp-cstrip", x: fx(s.x), y: fx(s.y), width: fx(s.w), height: fx(s.h) }, ctx.tokEl(el("g", { "class": "mp-cs" }, g), t));
      var mg = ctx.tokEl(el("g", { "class": "mp-cmarks" }, g), t), all = [];
      row.ids.forEach(function (id) {
        all.push(id);
        ((row.folded || {})[id] || []).forEach(function (x) { all.push(x); });
      });
      all.forEach(function (id, k) {
        var a = acts[id], m = sms[id], reach = a ? a.reach : (m ? "product" : "unreached");
        lensed(el("rect", { "class": "mp-cmark r-" + reach, x: fx(s.x + 6 + k * (MARK_W + MARK_GAP)), y: fx(s.y + s.h * 0.25), width: MARK_W, height: fx(s.h * 0.5), "data-id": id }, mg), id)
          .appendChild(el("title", {})).textContent = rowText(id) + " · " + reachName(reach);
      });
      (ctx.ghosts || []).filter(function (gh) { return gh["in"] === row.strip; }).forEach(function (gh, k) {
        el("rect", { "class": "mp-cmark mp-cghost", x: fx(s.x + 6 + (all.length + k) * (MARK_W + MARK_GAP)), y: fx(s.y + s.h * 0.25), width: MARK_W, height: fx(s.h * 0.5), "data-id": gh.id }, mg)
          .appendChild(el("title", {})).textContent = gh.name + " · removed" + (ctx.changeBase ? " since " + ctx.changeBase : "");
      });
      addLabel("mp-ccount", esc(row.count), s, t, { fid: fid, count: true });
      if (row.notice) addLabel("mp-cnotice", esc(row.notice), s, t, { fid: fid, notice: true });
      row.ids.slice(0, row.shown).forEach(function (id) {
        var p = POS[id], r = p ? rectIn(p) : null;
        if (!r) return;
        var a = acts[id], reach = a ? a.reach : "product";
        var hit = el("rect", { "class": "mp-crow-hit", x: fx(r.x), y: fx(r.y), width: fx(r.w), height: fx(r.h), "data-id": id }, ctx.tokEl(el("g", { "class": "mp-crow-g" }, g), t));
        hitOf[id] = hit;
        var tag = a ? ctx.tagHTML(a.prov) : "", chips = a && a.bounded.length ? a.bounded.map(function (b) { return '<span class="mp-cchip">one of ' + b.n + "</span>"; }).join("") : "";
        var m = sms[id], mark = a ? a.mark || (TRIG[a.kind] || {}).mark || "" : m ? (TRIG.state || {}).mark || "" : "";
        var extra = a ? (a.thread && thr[a.thread] ? '<span class="mp-crow-x mp-thr">' + esc(thr[a.thread].name) + "</span>" : "") +
          (a.rate ? '<span class="mp-crow-x mp-rate">' + esc(a.rate.value + " " + a.rate.unit) + "</span>" : "") +
          (a.states.length ? '<span class="mp-crow-x mp-st">' + esc(a.states.map(function (s) { return s.split(":").pop(); }).join(" ")) + "</span>" : "") : "";
        var o = addLabel("mp-crow r-" + reach + (m ? " k-sm" : ""), '<span class="mp-crow-m">' + esc(mark) + '</span><span class="mp-crow-t"></span>' + chg(id) + tag + chips + extra, r, t,
          { id: id, fid: fid, row: true, tag: !!tag, chips: a ? a.bounded.length : 0 });
        lensed(o.l, id);
        rowEls[id] = o;
      });
    });

    Object.keys(BLOCKS).forEach(function (fid) {
      var b = BLOCKS[fid], f = fp[fid];
      if (!f) return;
      addLabel("mp-cblock" + (b.mark === "!" ? " warn" : ""), esc(b.mark + " " + b.count), { x: f.x, y: f.y, w: f.w, h: Math.min(f.h, 30) }, tier(fid), { block: true });
    });
    Object.keys(cards).forEach(function (id) {
      var c = cards[id], p = POS[id], r = p ? rectIn(p) : null;
      if (!r) return;
      var cg = lensed(ctx.tokEl(el("g", { "class": "mp-ccard r-" + c.reach, "data-id": id }, g), tier(c["in"])), id);
      el("rect", { x: fx(r.x), y: fx(r.y), width: fx(r.w), height: fx(r.h), rx: 3 }, cg);
      el("title", {}, cg).textContent = c.name + " · " + c.module + " · " + reachName(c.reach);
      lensed(addLabel("mp-ccard-l r-" + c.reach, "", r, tier(c["in"]), { id: id, card: true, text: (c.reach === "bench-only" || c.reach === "unreached" ? "! " : "◈ ") + c.name }).l, id);
    });
    ROUTES.forEach(function (rt) {
      var pe = ctx.tokEl(el("path", { "class": "mp-croute", d: ctx.pathD(rt.pts), "data-of": rt.of }, gRoutes), tier((acts[rt.of] || {}).feature));
      routeEls.push({ of: rt.of, e: pe });
    });
    LINKS.forEach(function (lk) {
      var pe = ctx.tokEl(el("path", { "class": "mp-clink" + (lk.through_origin ? " via-origin" : ""), d: ctx.pathD(lk.pts) }, g), null);
      el("title", {}, pe).textContent = lk.n + " " + lk.kind + " · " + lk.items.join(", ");
    });
    (MAP.lanes || []).forEach(function (ln) {
      (ln.hops || []).forEach(function (h) {
        var a = ln.pts[h.i], b = ln.pts[h.i + 1];
        if (!a || !b) return;
        var mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, v = HOP[h.code] || {};
        var hg = ctx.tokEl(el("g", { "class": "mp-chop h-" + h.code }, g), "core");
        el("circle", { cx: fx(mx), cy: fx(my), r: 7 }, hg);
        el("title", {}, hg).textContent = (v.name || h.code) + (h.basis ? " · " + h.basis : "");
      });
    });

    function layout(z, levelIx) {
      var zKey = "Z" + Math.min(levelIx, 2);
      lbls.forEach(function (o) {
        var l = o.l, r = o.r, w = r.w * z, h = r.h * z, x = r.x * z, y = r.y * z;
        if (o.count || o.notice) {
          var hh = Math.min(h, 18);
          l.style.left = fx(o.count ? x + w - 160 : x + 6) + "px"; l.style.top = fx(y + (h - hh) / 2) + "px";
          l.style.width = fx(o.count ? 154 : Math.max(0, w - 170)) + "px"; l.style.height = fx(hh) + "px";
          var fits = h >= COUNT_MIN_PX && (o.count ? w >= 60 : w >= 220);
          l.classList.toggle("nofit", !fits);
          if (o.count) l.style.textAlign = "right";
          return;
        }
        if (o.block) {
          l.style.left = fx(x + w - 90) + "px"; l.style.top = fx(y + 2) + "px"; l.style.width = "86px"; l.style.height = "16px";
          l.classList.toggle("nofit", w < 120 || h < BLOCK_MARK_PX + 4);
          return;
        }
        l.style.left = fx(x) + "px"; l.style.top = fx(y) + "px"; l.style.width = fx(w) + "px"; l.style.height = fx(h) + "px";
        var row = o.row ? ROWS[o.fid] : null, budget = row ? (row.chars || {})[zKey] || 0 : 99;
        var room = Math.floor((w - 10 - (o.tag ? TAG_PX : 0) - (o.chips ? 56 * o.chips : 0)) / CHAR_PX);
        var chars = Math.min(budget || room, room), text = cut(o.row ? rowText(o.id) : o.text, chars);
        var fits = h >= ROW_MIN_PX && text.length > 1;
        l.classList.toggle("nofit", !fits);
        var t = o.row ? l.querySelector(".mp-crow-t") : l;
        if (t && t.textContent !== text) t.textContent = text;
      });
    }

    function holderOf(id) {
      var p = POS[id];
      if (p) return p["in"];
      var a = acts[id];
      if (a) return a.feature && ROWS[a.feature] ? ROWS[a.feature].strip : (ROWS[ctx.originTile()] || {}).strip || null;
      return null;
    }
    function tileOf(id) {
      var h = holderOf(id);
      if (h && tileOfStrip[h]) return tileOfStrip[h];
      if (h && fp[h]) return fp[h].parent || h;
      var o = thr[id] || sms[id] || objs[id] || (sts[id] || {}).m;
      if (o) return o.feature || ctx.originTile();
      return ctx.originTile();
    }
    function resolve(addr, plane) {
      var o = acts[addr] || thr[addr] || sms[addr] || objs[addr] || apis[addr] || (sts[addr] || {}).s;
      var sub = acts[addr] ? "act" : thr[addr] ? "thr" : sms[addr] ? "sm" : objs[addr] ? "obj" : apis[addr] ? "api" : sts[addr] ? "st" : null;
      if (!o && cards[addr] && plane === "code") { o = cards[addr]; sub = "card"; }
      if (!o) return null;
      var p = POS[addr], rect = p ? rectIn(p) : null, holder = holderOf(addr), tile = tileOf(addr);
      return { kind: "plane", plane: "code", sub: sub, id: addr, o: o, rect: rect || (holder && fp[holder]) || (tile && fp[tile]) || null,
               holder: (p && p["in"] && !tileOfStrip[p["in"]]) ? p["in"] : tile };
    }

    function highlight(sel) {
      Object.keys(rowEls).forEach(function (id) { rowEls[id].l.classList.remove("on"); });
      routeEls.forEach(function (re) { re.e.classList.remove("on"); });
      g.querySelectorAll(".mp-ccard.on").forEach(function (x) { x.classList.remove("on"); });
      if (!sel) return;
      var on = [];
      if (acts[sel]) on.push(sel);
      if (sts[sel]) sts[sel].s.starts.forEach(function (x) { on.push(x); });
      if (sms[sel]) on.push(sel);
      if (thr[sel]) thr[sel].activities.forEach(function (x) { on.push(x); });
      on.forEach(function (id) { if (rowEls[id]) rowEls[id].l.classList.add("on"); });
      routeEls.forEach(function (re) { if (re.of === sel) re.e.classList.add("on"); });
      if (cards[sel]) g.querySelectorAll('.mp-ccard[data-id="' + sel.replace(/"/g, '\\"') + '"]').forEach(function (x) { x.classList.add("on"); });
    }

    function goBtn(id, label) {
      return '<button type="button" class="at-link" data-go="' + esc(id) + '">' + esc(label) + "</button>";
    }
    function reachLine(c) {
      var v = REACH[c] || {};
      return '<span class="mp-creach r-' + esc(c) + '">' + esc((v.mark ? v.mark + " " : "") + (v.name || c)) + "</span>";
    }
    function foot() { return '<div class="at-sec mp-cdisc">' + esc(DISCLAIMER) + "</div>"; }
    function sec(title, body) { return '<div class="at-sec"><div class="at-h">' + esc(title) + "</div>" + body + "</div>"; }
    function short(m) { return String(m).split(":").slice(2).join(":") || m; }

    function actPanel(a) {
      var h = '<div class="at-kicker">Activity · Code</div><div class="at-title">' + esc(a.name) + ctx.tagHTML(a.prov) + "</div>";
      h += '<div class="at-path">' + esc(a.id) + "</div>";
      var lines = [esc(a.trigger) + (a.thread && thr[a.thread] ? " · " + goBtn(a.thread, "thread " + thr[a.thread].name) : a.thread ? "" : " · thread not read"),
                   reachLine(a.reach) + (a.gated ? " · gated: " + esc((REACH[a.gated] || {}).name || a.gated) : "")];
      if (a.rate) lines.push("declares " + esc(a.rate.value + " " + a.rate.unit) + " (" + esc(a.rate.on) + ")");
      h += '<div class="at-sec">' + lines.map(function (x) { return "<div>" + x + "</div>"; }).join("") + "</div>";
      var apiChips = ROUTES.filter(function (r) { return r.of === a.id; }).map(function (r) {
        return r.hops.map(function (hp) {
          var c = cards[hp.to];
          return c ? '<button type="button" class="mp-capi" data-go="' + esc(hp.to) + '">◇ ' + esc(String(c.api || "api").replace(/^api:/, "").replace(/_driver_api$/, "")) + " on " + esc(c.name) + "</button>" : "";
        }).join("");
      }).join("");
      var bounded = (a.bounded || []).map(function (b) {
        return '<div class="mp-cbound"><span class="mp-cchip">one of ' + b.n + "</span> " + esc(b.api.replace(/^api:/, "")) + ": " +
          b.candidates.map(function (c) { return cards[c] ? goBtn(c, cards[c].name) : esc(c); }).join(" · ") + "</div>";
      }).join("");
      if (apiChips || bounded) h += sec("Devices it calls", (apiChips ? '<div class="mp-capis">' + apiChips + "</div>" : "") + bounded);
      h += sec("Reaches, in no stated order", (a.reaches.length ? a.reaches.map(function (m) { return esc(short(m)); }).join(" · ") : "nothing outside its module") +
        (a.sinks.length ? '<div class="muted">sinks: ' + a.sinks.map(function (s) { return cards[s] ? goBtn(s, cards[s].name) : objs[s] ? goBtn(s, objs[s].name) : esc(s); }).join(" · ") + "</div>" : ""));
      if (a.states.length) h += sec("Started by", a.states.map(function (s) { return goBtn(s, s.split(":").pop()); }).join(" · "));
      h += sec("The rule's sentence", "<div>" + esc(a.sentence) + "</div>");
      return h + foot();
    }
    function cardPanel(c) {
      var h = '<div class="at-kicker">Driver card · Code</div><div class="at-title">' + esc(c.name) + "</div><div class=\"at-path\">" + esc(c.id) + "</div>";
      h += '<div class="at-sec"><div>' + esc(c.module) + "</div><div>" + reachLine(c.reach) + "</div>" + (c.api ? "<div>" + esc(c.api) + "</div>" : "") +
        "<div>on " + goBtn(c["in"], ctx.nameOf(c["in"])) + "</div></div>";
      var users = Object.keys(acts).filter(function (k) { return acts[k].sinks.indexOf(c.id) >= 0; });
      if (users.length) h += sec("Reached by", users.map(function (k) { return goBtn(k, acts[k].name); }).join(" · "));
      return h + foot();
    }
    function machinePanel(m) {
      var h = '<div class="at-kicker">State machine · Code</div><div class="at-title">' + esc(m.name) + "</div>";
      h += '<div class="at-sec">' + (m.transitions_read ? "" : "<div>transitions not read</div>") + m.states.map(function (s) {
        return "<div>" + goBtn(s.id, s.name) + (s.starts_nothing ? ' <span class="warn">⌿ starts nothing</span>' : s.starts.length ? " starts " + s.starts.map(function (x) { return acts[x] ? goBtn(x, acts[x].name) : esc(x); }).join(", ") : "") + "</div>";
      }).join("") + "</div>";
      return h + foot();
    }
    function statePanel(st) {
      var s = st.s;
      var h = '<div class="at-kicker">State · Code</div><div class="at-title">' + esc(st.m.name + " " + s.name) + "</div>";
      h += '<div class="at-sec">' + (s.starts_nothing ? '<div class="warn">⌿ starts nothing: its functions reach no module outside the state machine\'s own</div>' :
        "<div>starts " + s.starts.map(function (x) { return acts[x] ? goBtn(x, acts[x].name) : esc(x); }).join(", ") + "</div>") + "<div>of " + goBtn(st.m.id, st.m.name) + "</div></div>";
      return h + foot();
    }
    function threadPanel(t) {
      var h = '<div class="at-kicker">Thread · Code</div><div class="at-title">' + esc(t.name) + "</div>";
      h += '<div class="at-sec"><div>' + (t.prio == null ? "priority not read" : "priority " + esc(t.prio) + ' <span class="muted">(' + esc(t.prio_basis || "") + ")</span>") + "</div>" +
        (t.entry ? "<div>entry " + esc(t.entry) + "</div>" : "") + (t.created_in ? "<div>created in " + esc(t.created_in) + "</div>" : "") + "</div>";
      if (t.activities.length) h += sec("Activities", t.activities.map(function (x) { return acts[x] ? goBtn(x, acts[x].name) : esc(x); }).join(" · "));
      return h + foot();
    }
    function panel(r) {
      if (r.sub === "act") return actPanel(r.o);
      if (r.sub === "card") return cardPanel(r.o);
      if (r.sub === "sm") return machinePanel(r.o);
      if (r.sub === "st") return statePanel(sts[r.id]);
      if (r.sub === "thr") return threadPanel(r.o);
      var o = r.o;
      return '<div class="at-kicker">' + esc(r.sub) + ' · Code</div><div class="at-title">' + esc(o.name || r.id) + "</div>" +
        (o.writers ? sec("Written by", o.writers.map(function (x) { return goBtn(x, (acts[x] || {}).name || x); }).join(" · ") || "nothing") +
          sec("Read by", o.readers.map(function (x) { return goBtn(x, (acts[x] || {}).name || x); }).join(" · ") || "nothing") : "") +
        (o.devices ? sec("Devices", o.devices.map(function (d) { return cards[d] ? goBtn(d, cards[d].name) : esc(d); }).join(" · ")) : "") + foot();
    }
    function rowLines(fid) {
      var row = ROWS[fid];
      if (!row) return "";
      return row.ids.map(function (id) {
        var a = acts[id], m = sms[id];
        if (m) return "<div>" + goBtn(id, rowText(id)) + "</div>";
        var fold = ((row.folded || {})[id] || []).map(function (x) { return acts[x]; }).filter(Boolean);
        return '<div class="mp-cline">' + goBtn(id, a.name) + ctx.tagHTML(a.prov) + " " + reachLine(a.reach) + '<div class="muted">' + esc(a.sentence) + "</div>" +
          (fold.length ? '<div class="muted">and ' + fold.map(function (x) { return x.name; }).join(", ") + "</div>" : "") + "</div>";
      }).join("");
    }
    function rosterHTML() {
      if (!ROSTER) return "";
      var h = sec("Threads, priority read", ROSTER.read.map(function (t) {
        return '<div title="' + esc(t.basis) + '">' + esc(t.prio) + " · " + goBtn(t.id, (thr[t.id] || {}).name || t.id) + chg(t.id, true) + "</div>";
      }).join("") || "none");
      h += sec("Threads, priority not read", ROSTER.not_read.map(function (t) { return goBtn(t, (thr[t] || {}).name || t) + chg(t, true); }).join(" · ") || "none");
      var named = {};
      (ctx.ghosts || []).forEach(function (gh) { named[gh.id] = gh.name; });
      var gone = Object.keys(ctx.changes || {}).filter(function (k) { return /^(act|thr):/.test(k) && ctx.changes[k].kind === "removed"; });
      if (gone.length) h += sec("Removed since " + (ctx.changeBase || "the base atlas"), gone.map(function (k) {
        return '<span class="mp-cgone" data-id="' + esc(k) + '">' + esc(named[k] || k) + "</span>";
      }).join(" · "));
      if (ROSTER.objects.length || ROSTER.sdk_objects) h += sec("Objects no one feature owns", ROSTER.objects.map(function (o) { return goBtn(o, (objs[o] || {}).name || o); }).join(" · ") +
        (ROSTER.sdk_objects ? '<div class="muted">+ ' + esc(ROSTER.sdk_objects) + " in the SDK</div>" : ""));
      if (ROSTER.init.length) h += sec("Init, in order", ROSTER.init.map(function (x) { return goBtn(x, (acts[x] || {}).name || x); }).join(" · "));
      return h + '<div class="at-sec muted">' + esc(ROSTER.coverage) + "</div>";
    }
    function tilePanel(fid) {
      var row = ROWS[fid], cov = cover[fid];
      if (!row && fid !== ctx.originTile()) return "";
      var h = "";
      if (row && row.notice) h += '<div class="at-sec mp-cincomplete">The picture is incomplete here: ' + esc(row.notice) +
        " (" + esc((cov || {}).unresolved_indirect || 0) + " indirect calls in its modules are registered at run time and the image does not say where they go).</div>";
      h += sec("What the firmware does" + (row ? " · " + row.count : ""), rowLines(fid) || '<div class="muted">no activity is homed here</div>');
      if (fid === ctx.originTile()) h += rosterHTML();
      return h + foot();
    }
    function overview() {
      var order = (VOC.tiers || []).map(function (t) { return t.id; }), by = {};
      Object.keys(ROWS).forEach(function (fid) {
        var f = G.features.filter(function (x) { return x.id === fid; })[0];
        if (!f || f.parent || !ROWS[fid].ids.length) return;
        var t = (f.tier && f.tier.id) || "untiered";
        (by[t] = by[t] || []).push(f);
      });
      var h = '<div class="at-sec"><div class="at-h">What the firmware does</div></div>';
      order.concat(["untiered"]).forEach(function (t) {
        (by[t] || []).forEach(function (f) { h += sec(f.name + " · " + ((VOC.tiers || []).filter(function (x) { return x.id === t; })[0] || { name: t }).name, rowLines(f.id)); });
      });
      return h + foot();
    }

    return { layout: layout, resolve: resolve, panel: panel, tilePanel: tilePanel, overview: overview, highlight: highlight,
             counts: function () { return { rows: Object.keys(rowEls).length, labels: lbls.length }; } };
  }

  window.EmbarchAtlasPlanes = { code: code };
})();
