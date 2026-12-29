// embarch-ui Atlas tab: the six lookups an agent asks, asked by the engineer,
// and the replies drawn (embarch-atlas's UI_design.md).
//
// Everything on screen is in a reply of `embarch-atlas serve --data`
// (`schemas/factstore/reply.schema.json` there): this file places boxes, and
// works out no provenance, freshness, count or label. It reads only. Text of a
// reply goes into the page as text (`el`), never as markup.
//
// atlas-findings.js draws two more views through `window.atlasFacts`.

(function () {
  "use strict";

  const panel = document.querySelector('.tab-panel[data-tab="atlas"]');
  const root = document.getElementById("af");
  if (!panel || !root) return;
  const page = document.getElementById("af-page");
  const pane = document.getElementById("af-source");
  const notice = document.getElementById("af-notice");
  const treePick = document.getElementById("af-tree");
  const imagePick = document.getElementById("af-image");
  const stateEl = document.getElementById("af-state");
  const toolPick = document.getElementById("af-tool");
  const box = document.getElementById("af-q");
  const list = document.getElementById("af-names");
  const back = document.getElementById("af-back");
  const content = panel.closest(".content");

  /** The argument each lookup takes its subject by. */
  const SUBJECT = { about: "thing", net: "net", fw: "name", code: "symbol", search: "text", findings: "scope" };
  const VIAS = ["signal", "power", "clock", "irq", "bus"];

  // ---------------------------------------------------------------- the page's own small tools
  /** An element. A child that is no node becomes text. */
  function el(tag, attrs, ...children) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "on") for (const [name, f] of Object.entries(v)) e.addEventListener(name, f);
      else e.setAttribute(k, v === true ? "" : v);
    }
    e.append(...children.flat(9).filter((c) => c !== null && c !== undefined && c !== false && c !== ""));
    return e;
  }

  function button(text, press, attrs) {
    return el("button", { type: "button", class: "btn af-small", ...attrs, on: { click: press } }, text);
  }

  function request(url, options) {
    return fetch(url, options).then((r) => {
      if (r.ok) return r;
      return r.text().then((t) => { throw Object.assign(new Error(t || "HTTP " + r.status), { status: r.status }); });
    });
  }

  function query(path, params) {
    return path + "?" + new URLSearchParams(Object.entries(params).filter(([, v]) => v !== null && v !== undefined));
  }

  // ---------------------------------------------------------------- what is asked, and of which tree
  let trees = [], tree = null, image = null;
  let now = null, past = [];     // the view on the page, and those before it
  let turn = 0;                  // of the view asked last: a reply to an earlier one is dropped
  let foot = null;               // of the last reply of this tree: the strip's
  let stale = true;              // the project changed, or nothing is loaded yet
  let starting = null;           // the view to show once the working trees are read
  let linked = null;             // the state a followed link was printed at
  let names = null;              // the ask box's list: {tree, state, rows}
  const views = {};              // name -> function (view, mine): the view's drawing

  function ask(tool, args) {
    const sent = { ...args };
    if (image && !sent.image) sent.image = image;
    return request("/api/atlas/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tool, args: sent, tree }),
    }).then((r) => r.json());
  }

  const get = (path, params) => request(query("/api/atlas/" + path, { tree, ...params }));

  /** A lookup as the server writes one in `next`: `net("LAMP_EN", offset=12)`. */
  function written(tool, args) {
    const rest = Object.entries(args).filter(([k, v]) => k !== SUBJECT[tool] && v !== undefined && v !== null);
    const subject = args[SUBJECT[tool]];
    const parts = subject === undefined || subject === null ? [] : [JSON.stringify(subject)];
    return `${tool}(${parts.concat(rest.map(([k, v]) => `${k}=${JSON.stringify(v)}`)).join(", ")})`;
  }

  /** The call a text ends in, or null. The server puts its quotes around a name as it is. */
  function callIn(text) {
    const m = /\b(about|net|fw|code|search|findings)\("(.*?)"((?:, \w+="[^"]*")*)\)$/.exec(text || "");
    if (!m) return null;
    const args = { [SUBJECT[m[1]]]: m[2] };
    for (const [, k, v] of m[3].matchAll(/, (\w+)="([^"]*)"/g)) args[k] = v;
    return { tool: m[1], args };
  }

  function open(tool, args) {
    if (args.image) image = args.image;
    if (tool === "findings") go({ view: "findings", args });
    else if (tool === "about" && !args.thing && !args.via) go({ view: "overview" });
    else go({ view: "reply", tool, args });
  }

  /** Show a view. `keep`: in place of the one on the page. */
  function go(view, keep) {
    if (starting) { starting.view = view; return; }
    if (now && !keep) past.push(now);
    now = view;
    linked = view.state || null;
    say(null);
    const subject = view.view === "reply" ? view.args[SUBJECT[view.tool]] : "";
    if (document.activeElement !== box || subject) box.value = subject || "";
    draw();
  }

  function draw() {
    const mine = ++turn;
    back.disabled = !past.length;
    root.querySelectorAll("[data-af-view]").forEach((b) => {
      const on = b.dataset.afView === now.view;
      b.classList.toggle("active-filter", on);
      if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
    });
    page.setAttribute("aria-busy", "true");
    const late = setTimeout(() => { if (mine === turn) page.replaceChildren(el("p", { class: "placeholder-note" }, "asking the atlas…")); }, 250);
    const live = () => mine === turn;
    Promise.resolve()
      .then(() => views[now.view](now, live))
      .then((nodes) => { if (live()) put(nodes); }, (e) => { if (live()) put(refusal(e)); })
      .finally(() => { clearTimeout(late); if (live()) page.removeAttribute("aria-busy"); });
  }

  function put(nodes) {
    const held = page.contains(document.activeElement);
    page.replaceChildren(...[nodes].flat(9).filter(Boolean));
    page.scrollTop = 0;
    if (held || document.activeElement === document.body) page.focus({ preventScroll: true });
  }

  function refusal(e) {
    const said = e.status === 400 ? "The atlas refused the call" : e.status ? "No answer" : "The UI's server did not answer";
    return el("div", { class: "card af-end-card af-refused", role: "alert" }, el("b", {}, said), el("p", { class: "mono" }, e.message));
  }

  function say(text) {
    notice.textContent = text || "";
    notice.hidden = !text;
  }

  // ---------------------------------------------------------------- the strip
  const short = (commit) => commit ? commit.slice(0, 12) : "no commit";

  function drawTrees() {
    treePick.replaceChildren(...trees.map((t) => el("option", { value: t.path, title: t.path },
      `${t.path.split("/").pop()} · ${t.branch || short(t.commit)}${t.open ? " (open)" : ""}`)));
    treePick.value = tree;
    treePick.title = tree || "";
  }

  /** What the rows of one reply rest on: its foot, in words. */
  function restsOn(f) {
    const bits = [];
    if (f.weakest) bits.push(el("span", {}, "weakest source ", prov(f.weakest)));
    if (f.stale.length) bits.push(el("span", { class: "af-warn" }, "stale: ", el("span", { class: "mono" }, f.stale.join(", "))));
    if (f.unchecked.length) {
      bits.push(el("span", { title: "Roots whose files could not be compared, and how many printed facts rest on each" }, "not compared: ",
        f.unchecked.map((u) => u.facts ? `${u.root} (${u.facts} here)` : u.root).join(", ")));
    }
    return bits;
  }

  /** The strip of one reply. `whole`: with what the reply's own rows rest on. */
  function strip(f, whole) {
    foot = f;
    const images = f ? f.images : [];
    imagePick.replaceChildren(el("option", { value: "" }, images.length ? "all" : "none at this state"), ...images.map((x) => el("option", {}, x)));
    imagePick.value = (f && f.image) || "";
    imagePick.disabled = !images.length;
    if (!f) {
      stateEl.replaceChildren(el("span", { class: "badge badge-warning" }, "no store answers here"));
      return;
    }
    const s = f.state, bits = [];
    bits.push(el("span", { title: `${s.commit || "no commit"}\nstate ${s.id}` }, "commit ", el("b", { class: "mono" }, short(s.commit))));
    bits.push(s.changed.length
      ? el("span", { class: "af-warn", title: s.changed.join("\n") }, `${s.changed.length} changed: `, el("span", { class: "mono" }, s.changed.slice(0, 3).join(", ") + (s.changed.length > 3 ? ", …" : "")))
      : el("span", {}, "no changed files"));
    if (!s.matched) bits.push(el("span", { class: "badge badge-warning" }, `no store at this commit: hardware only, from ${s.label}`));
    for (const t of s.not_covered) bits.push(el("span", { class: "badge badge-warning" }, `not covered: ${t}`));
    const configs = f.config ? [f.config] : f.configs;
    bits.push(el("span", {}, "hardware ", el("b", { class: "mono" }, configs.join(", ") || "not named")));
    if (whole) bits.push(...restsOn(f));
    stateEl.replaceChildren(...bits);
    if (linked && linked !== s.id) {
      say(`The link was printed at state ${linked}. This working tree is now at ${s.id}, so the answer may differ from the one in the chat.`);
      linked = null;
    }
  }

  // ---------------------------------------------------------------- the words of a row
  const PROV = { proposed: "draft" };

  function prov(p) {
    return el("span", { class: "af-prov af-prov-" + p, title: p === "proposed" ? "proposed: no one has confirmed it" : p }, PROV[p] || p);
  }

  function mark(row) {
    if (row.mark === "stale") return el("span", { class: "af-mark af-stale" }, "stale: ", el("span", { class: "mono" }, row.files.join(", ") || "a file under it changed"));
    if (row.mark === "unknown") return el("span", { class: "af-mark af-unknown", title: "What it rests on could not be compared" }, "not compared");
    return el("span", { class: "af-mark" }, row.mark);
  }

  function address(a, text) {
    return el("button", { type: "button", class: "af-link mono", "data-a": a, title: a, on: { click: () => open(a.startsWith("finding:") ? "findings" : "about", { [a.startsWith("finding:") ? "scope" : "thing"]: a }) } }, text || a);
  }

  /** A text of a reply, with the addresses the reply says it names as links. */
  function linkedText(text, held) {
    if (!held || !held.length) return [text];
    const any = [...held].sort((a, b) => b.length - a.length).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
    return text.split(new RegExp(`(?<![\\w:])(${any})(?![\\w#:])`)).map((x, i) => i % 2 ? address(x) : x);
  }

  function cite(c) {
    return el("button", { type: "button", class: "af-cite mono", title: c.file ? `Open ${c.file}` : "No file to open", on: { click: () => source(c) } }, c.text);
  }

  const cites = (row) => row.cites.length ? row.cites.map(cite)
    : row.searched && row.searched.length ? [el("span", { class: "af-dim" }, "searched: " + row.searched.join(", "))] : [el("span", { class: "af-dim" }, "no cite")];

  function factRow(r) {
    if (r.text !== undefined) return el("li", { class: "af-said" }, linkedText(r.text, r.names));
    return el("li", { class: "af-row" + (r.prov === "proposed" ? " af-draft" : ""), "data-row": r.a },
      el("div", { class: "af-row-what" }, address(r.a), el("div", { class: "af-value" }, linkedText(r.value, r.names))),
      el("div", { class: "af-row-cites" }, cites(r)),
      el("div", { class: "af-row-trust" },
        r.prov ? prov(r.prov) : el("span", { class: "af-prov" }, r.status || "no provenance"),
        r.prov && r.status && r.status !== "held" ? el("span", { class: "af-status" }, r.status) : null,
        mark(r),
        r.image ? el("span", { class: "af-dim mono" }, r.image) : null));
  }

  const rows = (found) => el("ul", { class: "af-rows" }, found.map(factRow));

  // ---------------------------------------------------------------- how a reply ends, and what it adds in words
  /** Above the rows: "in part" and "not covered" with the server's reason. */
  function ending(r) {
    if (r.end.state === "answered") return null;
    return el("div", { class: "card af-end-card " + (r.end.state === "in part" ? "af-part" : "af-miss"), "data-end": r.end.state },
      el("b", {}, r.end.state === "in part" ? "In part" : "Not covered"), r.end.why ? el("p", {}, r.end.why) : null, next(r.next));
  }

  function next(text) {
    const call = callIn(text);
    if (!call) return text ? el("p", { class: "af-dim" }, "next: ", el("span", { class: "mono" }, text)) : null;
    if (/<\w+>/.test(text)) {        // `search("<words>")`: words the engineer gives
      return button("Next: " + text, () => {
        toolPick.value = call.tool;
        box.value = call.args[SUBJECT[call.tool]].replace(/<\w+>/, "");
        box.focus();
      });
    }
    return button("Next: " + text, () => open(call.tool, call.args), { "data-next": text });
  }

  function said(r) {
    const lines = [...r.absent.map((x) => ["Absent", x]), ...r.notes.map((x) => ["Note", x])];
    return lines.length ? el("ul", { class: "af-notes" }, lines.map(([head, x]) => note(x, head))) : null;
  }

  /** One line the server adds; the call it may end in can be pressed. */
  function note(text, head) {
    const call = callIn(text);
    return el("li", {}, head ? el("b", {}, head + ": ") : null, text, call ? [" ", button("Ask it", () => open(call.tool, call.args))] : null);
  }

  function pager(r, view) {
    const last = r.offset + r.rows.length, turnTo = (offset) => () => go({ ...view, args: { ...view.args, offset } });
    return el("div", { class: "af-pager" },
      el("span", {}, r.rows.length ? `rows ${r.offset + 1} to ${last} of ${r.total}` : `no rows here, ${r.total} in all`),
      r.offset > 0 ? button("First rows", turnTo(0)) : null,
      last < r.total && r.rows.length ? button("More rows", turnTo(last), { "data-more": true }) : null);
  }

  // ---------------------------------------------------------------- walks
  const COL = 176, GAP = 96, ROW = 46, STEP = 12, NS = "http://www.w3.org/2000/svg";
  let drawn = 0;

  function svg(tag, attrs, parent) {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }

  const kindOf = (a) => a.slice(0, a.indexOf(":"));
  const nameOf = (a) => a.slice(a.indexOf(":") + 1);
  const padText = (p) => `pad ${p.number === null ? "without a number" : p.number}${p.name ? ` (${p.name})` : ""}`;

  /** Columns by the number of edges from the walk's first hop; a part that is stopped at is left by none. */
  function placed(w, stops) {
    const beside = new Map(), order = [];
    const add = (a) => { if (!beside.has(a)) { beside.set(a, new Set()); order.push(a); } };
    w.path.forEach((a) => { if (w.edges.some((e) => e[0] === a || e[2] === a)) add(a); });
    w.edges.forEach(([s, , o]) => { add(s); add(o); beside.get(s).add(o); beside.get(o).add(s); });
    w.stops.forEach((s) => add(s.part));
    const at = new Map(), cols = [];
    for (const passing of [false, true]) {
      for (const start of order) {
        if (at.has(start) || (!passing && at.size)) continue;
        const queue = [start];
        at.set(start, { col: 0, from: null });
        while (queue.length) {
          const a = queue.shift();
          if (stops.has(a) && !passing && a !== start) continue;
          for (const b of beside.get(a)) if (!at.has(b)) { at.set(b, { col: at.get(a).col + 1, from: a }); queue.push(b); }
        }
      }
    }
    for (const [a, p] of at) {
      const why = stops.get(a) || [];
      p.h = ROW + (why.length ? 6 + 30 * why.length : 0);
      (cols[p.col] = cols[p.col] || []).push([a, p]);
    }
    let height = 0;
    cols.forEach((col) => {
      let y = 0;
      col.sort((x, z) => mid(at, x[1]) - mid(at, z[1]));
      const total = col.reduce((sum, [, p]) => sum + p.h + STEP, -STEP);
      const want = col.reduce((sum, [, p]) => sum + mid(at, p), 0) / col.length - total / 2;
      y = Math.max(0, want);
      col.forEach(([, p]) => { p.y = y; p.x = p.col * (COL + GAP); y += p.h + STEP; });
      height = Math.max(height, y - STEP);
    });
    return { at, width: cols.length * (COL + GAP) - GAP, height };
  }

  const mid = (at, p) => p.from && at.get(p.from).y !== undefined ? at.get(p.from).y + at.get(p.from).h / 2 : 0;

  /** The walk's edges, each a claim of the reply. The page only places the boxes. */
  function graph(w) {
    const stops = new Map();
    w.stops.forEach((s) => stops.set(s.part, [...(stops.get(s.part) || []), s]));
    const { at, width, height } = placed(w, stops);
    const id = "af-arrow-" + ++drawn;
    const wide = width + (w.edges.some(([s, , o]) => at.get(s).col === at.get(o).col) ? 70 : 4);
    const lines = svg("svg", { width: wide, height: height + 8, "aria-hidden": "true" });
    const m = svg("marker", { id, viewBox: "0 0 8 8", refX: 7, refY: 4, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" }, svg("defs", {}, lines));
    svg("path", { d: "M0 0L8 4L0 8z" }, m);
    const ends = new Map();
    w.edges.forEach(([s, , o]) => [s, o].forEach((a) => ends.set(a, (ends.get(a) || 0) + 1)));
    const labels = [];
    w.edges.forEach(([s, relation, o]) => {
      const a = at.get(s), b = at.get(o), ay = a.y + ROW / 2, by = b.y + ROW / 2;
      let d, x, y;
      if (a.col === b.col) {
        const right = a.x + COL;
        d = `M${right} ${ay}C${right + 44} ${ay} ${right + 44} ${by} ${right + 2} ${by}`;
        x = right + 36; y = (ay + by) / 2;
      } else {
        const on = b.x > a.x, x1 = on ? a.x + COL : a.x, x2 = on ? b.x : b.x + COL, half = (x1 + x2) / 2;
        d = `M${x1} ${ay}C${half} ${ay} ${half} ${by} ${x2 + (on ? -2 : 2)} ${by}`;
        const t = ends.get(s) > ends.get(o) ? 0.66 : ends.get(s) < ends.get(o) ? 0.34 : 0.5;
        x = half; y = ay + (by - ay) * (t === 0.5 ? 0.5 : t > 0.5 ? 0.8 : 0.2);
        x += (t - 0.5) * (x2 - x1) * 0.3;
      }
      svg("path", { d, class: "af-edge", "marker-end": `url(#${id})` }, lines);
      labels.push([x, y, relation]);
    });
    labels.forEach(([x, y, relation]) => { svg("text", { x, y: y + 3.5, "text-anchor": "middle", class: "af-edge-label" }, lines).textContent = relation; });
    const nodes = [...at].map(([a, p]) => {
      const why = stops.get(a) || [];
      const b = el("button", {
        type: "button", class: "af-node" + (why.length ? " af-stop" : ""), "data-a": a, title: a, style: `left:${p.x}px;top:${p.y}px;width:${COL}px;height:${p.h}px`,
        on: { click: () => open("about", { thing: a }) },
      }, el("span", { class: "af-node-kind" }, kindOf(a)), el("span", { class: "af-node-name mono" }, nameOf(a)),
      why.map((s) => el("span", { class: "af-node-why" }, `stops at ${padText(s)}: ${s.why}`)));
      return b;
    });
    return el("div", { class: "af-graph", role: "group", tabindex: "0", "aria-label": `The ${w.name} walk, drawn` },
      el("div", { class: "af-graph-in", style: `width:${wide}px;height:${height + 8}px` }, lines, nodes));
  }

  function walk(w) {
    if (w.groups) {
      return el("section", { class: "card af-walk", "data-walk": w.name },
        el("h3", {}, "Relations"), w.asks ? el("p", { class: "af-dim" }, w.asks) : null,
        el("dl", { class: "af-relations" }, w.groups.map((g) => [
          el("dt", { class: "mono" }, g.step),
          el("dd", {}, g.to.map((a) => address(a)), g.to.length ? (g.count > g.to.length ? el("span", { class: "af-dim" }, `${g.count} in all`) : null)
            : el("span", { class: "af-dim" }, `${g.count}, all in the rows above`)),
        ])));
    }
    if (!w.edges.length && !w.fail) return null;
    return el("section", { class: "card af-walk", "data-walk": w.name },
      el("h3", {}, w.name[0].toUpperCase() + w.name.slice(1), " walk", w.weakest ? prov(w.weakest) : null),
      el("p", { class: "af-dim" }, w.asks),
      w.when ? el("p", { class: "af-when" }, el("b", {}, "Only when "), el("span", { class: "mono" }, w.when)) : null,
      w.edges.length || w.stops.length ? graph(w) : null,
      // The walk as the agent reads it: the drawing has no order, and names each claim one way round.
      w.path.length ? el("p", { class: "af-hops" }, el("b", {}, "Hops "), w.path.map((a, i) => [i ? " > " : null, address(a)])) : null,
      w.past ? el("p", { class: "af-dim", "data-past": true }, `${w.past} more hops, not drawn`) : null,
      w.steps.length ? el("p", {}, el("b", {}, "By "), el("span", { class: "af-steps mono" }, w.steps.join(", "))) : null,
      w.crossed.map((c) => el("p", { "data-crossed": true }, el("b", {}, "Goes through "), address(c.part), " from ", address(c.near.pad, padText(c.near)), " to ", address(c.far.pad, padText(c.far)),
        `${c.when ? `, when ${c.when}` : ""}. It joins `, address(c.near.net), " to ", address(c.far.net), ", by ", address(c.record), " ", c.cites.map(cite), c.prov ? prov(c.prov) : null)),
      w.stops.map((s) => el("p", { class: "af-stop-line", "data-stop": true }, el("b", {}, "Stops at "), address(s.part), ` ${padText(s)}: ${s.why} `, s.record ? address(s.record) : null, s.cites.map(cite), s.prov ? prov(s.prov) : null)),
      w.under && (w.crossed.length || w.stops.length) ? el("p", { class: "af-dim", "data-untold": true }, "The agent's reply prints this walk without the parts it goes through or stops at: no row of the reply is of it.") : null,
      w.fail ? el("p", { class: "af-stop-line af-fail" }, el("b", {}, "Stops: "), w.fail) : null,
      w.edges.length ? el("details", {}, el("summary", {}, "The claims drawn, as text"),
        el("ul", { class: "af-claims" }, w.edges.map(([s, relation, o]) => el("li", { class: "mono" }, address(s), ` ${relation} `, address(o))))) : null);
  }

  // ---------------------------------------------------------------- the pages
  function heading(title, sub) {
    return el("header", { class: "af-head" }, el("h2", {}, title), sub ? el("p", { class: "af-dim mono" }, sub) : null);
  }

  views.reply = async function (view, live) {
    const r = await ask(view.tool, view.args);
    if (!live()) return null;
    strip(r.foot, true);
    const subject = view.args[SUBJECT[view.tool]], title = Array.isArray(subject) ? subject.join(", ") : String(subject === undefined ? view.tool : subject);
    return [
      heading(title, written(r.tool, r.args)),
      view.tool === "about" || view.tool === "net" ? walks(view, title) : null,
      ending(r),
      r.walks.filter((w) => !w.groups).map(walk),
      r.rows.length ? el("section", { class: "card" }, rows(r.rows), pager(r, view)) : r.offset ? pager(r, view) : null,
      r.images.length > 1 ? el("p", { class: "af-dim" }, "The rows are of ", r.images.map((x) => button(x, () => { image = x; go({ ...view, args: { ...view.args, image: x, offset: undefined } }); }, { title: `Only ${x}` }))) : null,
      said(r),
      r.walks.filter((w) => w.groups).map(walk),
      r.end.state === "answered" ? el("p", { class: "af-next" }, el("span", { class: "af-dim" }, "end: " + r.end.state), next(r.next)) : null,
    ];
  };

  /** One button a walk, from the thing on the page. */
  function walks(view, thing) {
    const via = view.args.via;
    const pick = (name, args, on) => el("button", { type: "button", class: "chip" + (on ? " active-filter" : ""), "aria-pressed": String(on), on: { click: () => open("about", args) } }, name);
    return el("div", { class: "af-vias", role: "group", "aria-label": "Walk from here" }, el("span", { class: "af-dim" }, "Walk"),
      pick("its own", { thing }, view.tool === "about" && !via), VIAS.map((v) => pick(v, { thing, via: v }, via === v)),
      button("Findings about it", () => open("findings", { scope: thing })));
  }

  views.overview = async function (view, live) {
    const holds = await ask("about", { thing: "" });
    if (!live()) return null;
    strip(holds.foot, false);
    const does = holds.foot ? await ask("search", { text: "feat:", plane: "product" }) : null;
    const part = (title, r, v) => el("section", { class: "card" }, el("h3", {}, title), ending(r), r.rows.length ? [rows(r.rows), pager(r, v)] : null, said(r),
      r.foot ? el("p", { class: "af-rests" }, restsOn(r.foot)) : null);
    return [
      heading("What the atlas holds here"),
      holds.foot ? part("Boards, chips, part types and images", holds, { view: "reply", tool: "about", args: { thing: "" } }) : ending(holds),
      does ? part("What the product does", does, { view: "reply", tool: "search", args: { text: "feat:", plane: "product" } }) : null,
      holds.end.state === "answered" ? next(holds.next) : null,
    ];
  };

  // ---------------------------------------------------------------- links of the old map
  /** The kinds of the old map's addresses that have another name now. The others kept theirs, or name nothing the atlas holds. */
  const OLD_KIND = { hw: "part", dt: "node", code: "unit", api: "symb", cfg: "sym" };

  /** `#atlas?focus=<address>`: what the atlas calls that thing now, or null. Only a name `about` answers is passed on. */
  function named(focus) {
    const old = kindOf(focus), kind = OLD_KIND[old] || old;
    const name = old === "code" ? nameOf(nameOf(focus)) : nameOf(focus);      // a module's root folder is no part of its name now
    const found = names.rows.filter(([a, given]) => kindOf(a) === kind && (a === `${kind}:${name}` || given.includes(name)));
    return found.length > 1 ? name : found.length ? found[0][0] : null;
  }

  views.old = async function (view, live) {
    await readNames();
    if (!live()) return null;
    const thing = named(view.focus);
    go(thing ? { view: "reply", tool: "about", args: { thing } } : { view: "overview" }, true);
    if (!thing) say(`The link is from the old map and names ${view.focus}. The atlas has nothing by that name, so this is the overview.`);
    return null;
  };

  // ---------------------------------------------------------------- the source pane
  let sourceTurn = 0, opener = null;

  function closeSource() {
    if (pane.hidden) return;
    sourceTurn++;
    pane.hidden = true;
    pane.replaceChildren();
    if (opener && opener.isConnected) opener.focus();
  }

  /** The document's page, or the lines, a cite names. */
  function source(c, at) {
    const mine = ++sourceTurn, n = at || c.page;
    if (!pane.contains(document.activeElement)) opener = document.activeElement;
    const body = el("div", { class: "af-source-body" }, el("p", { class: "placeholder-note" }, "opening…"));
    const turnTo = (to) => () => source(c, to);
    pane.replaceChildren(
      el("div", { class: "af-source-head" }, el("b", { class: "mono" }, c.text),
        n && c.file ? el("span", { class: "af-source-pages" }, button("‹", turnTo(n - 1), { "aria-label": "Page before", disabled: n < 2 }), `page ${n}${n === c.page ? "" : ", not the cited one"}`, button("›", turnTo(n + 1), { "aria-label": "Page after" })) : null,
        button("Close", closeSource, { title: "Close (Esc)", "data-close": true })),
      c.file ? el("p", { class: "af-dim mono af-source-file" }, c.file) : null, body);
    pane.hidden = false;
    const show = (...x) => { if (mine === sourceTurn) body.replaceChildren(...x.filter(Boolean)); };
    if (!c.file) {
      show(el("p", {}, "There is no file to open: the source is an output of the build, a declaration, or its folder is not known on this machine."));
      return;
    }
    if (n) {
      get("source/page", { file: c.file, page: n }).then((r) => r.blob()).then((b) => new Promise((done, fail) => {
        const img = el("img", { alt: `${c.text}, page ${n}`, title: "Click: the page at its full size" });
        img.addEventListener("click", () => img.classList.toggle("af-full"));
        img.onload = () => { URL.revokeObjectURL(img.src); done(img); };
        img.onerror = () => fail(new Error("the page is no picture"));
        img.src = URL.createObjectURL(b);
      })).then(show).catch((e) => show(refusal(e)));
      return;
    }
    get("source/code", { file: c.file, line: c.line, end: c.end }).then((r) => r.json()).then((x) => {
      const last = c.line ? Math.max(c.end || c.line, c.line) : 0;
      const lines = x.lines.map(([k, text]) => el("div", { class: "af-line" + (k >= c.line && k <= last ? " af-cited" : "") }, el("span", { class: "af-line-n" }, String(k)), text));
      show(c.line ? null : el("p", { class: "af-dim" }, "The cite names no line: this is the start of the file."),
        lines.length ? el("pre", { class: "af-code mono" }, lines) : el("p", {}, "The file has no such line any more."),
        /^vscode:/.test(x.link || "") ? el("a", { class: "btn af-small", href: x.link }, "Open in the editor") : null);
    }).catch((e) => show(refusal(e)));
  }

  // ---------------------------------------------------------------- the ask box
  let shown = [], at = -1;

  function readNames() {
    const state = foot && foot.state.id;
    if (names && names.tree === tree && names.state === state) return names.read;
    names = { tree, state, rows: [] };
    const mine = names;
    mine.read = get("names", {}).then((r) => r.json()).then((x) => { mine.rows = x; }, (e) => { mine.failed = e.message; });
    return mine.read;
  }

  /** The names that hold the typed words: whole, then at the start, then inside. */
  function matches(typed) {
    const low = typed.toLowerCase(), found = [[], [], []];
    for (const [a, given, where] of names.rows) {
      let best = 3, by = null;
      for (const n of [...given, a]) {
        const x = n.toLowerCase(), i = x.indexOf(low);
        const rank = i < 0 ? 3 : x === low ? 0 : i === 0 ? 1 : 2;
        if (rank < best) { best = rank; by = n; }
      }
      if (best < 3) found[best].push({ a, by, where });
    }
    return found.flat().slice(0, 10);
  }

  function suggest() {
    const typed = box.value.trim();
    if (!typed) return hideNames();
    readNames().then(() => {
      if (document.activeElement !== box || box.value.trim() !== typed) return;
      if (names.failed) {
        shown = []; at = -1;
        list.replaceChildren(el("div", { class: "af-dim af-names-failed" }, "no names to offer: " + names.failed));
      } else {
        shown = matches(typed); at = -1;
        list.replaceChildren(...shown.map((x, i) => el("div", { role: "option", id: "af-name-" + i, "aria-selected": "false", on: { mousedown: (e) => { e.preventDefault(); take(i); } } },
          el("span", { class: "mono" }, x.by), x.by === x.a ? null : el("span", { class: "af-dim mono" }, x.a), x.where ? el("span", { class: "af-dim af-where" }, x.where) : null)));
      }
      list.hidden = !list.childElementCount;
      box.setAttribute("aria-expanded", String(!list.hidden));
      box.removeAttribute("aria-activedescendant");
    });
  }

  function hideNames() {
    list.hidden = true; shown = []; at = -1;
    box.setAttribute("aria-expanded", "false");
    box.removeAttribute("aria-activedescendant");
  }

  function take(i) {
    const a = shown[i].a;
    box.value = a;
    hideNames();
    open("about", { thing: a });
  }

  box.addEventListener("input", suggest);
  box.addEventListener("blur", hideNames);
  box.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { if (list.hidden) box.blur(); hideNames(); e.stopPropagation(); return; }
    if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || !shown.length) return;
    e.preventDefault();
    at = (at + (e.key === "ArrowDown" ? 1 : at < 0 ? shown.length : shown.length - 1)) % shown.length;
    [...list.children].forEach((x, i) => x.setAttribute("aria-selected", String(i === at)));
    box.setAttribute("aria-activedescendant", "af-name-" + at);
  });
  document.getElementById("af-form").addEventListener("submit", (e) => {
    e.preventDefault();
    if (at >= 0) return take(at);
    const typed = box.value.trim(), tool = toolPick.value;
    if (!typed) { box.focus(); return; }
    hideNames();
    toolPick.value = "about";      // Enter runs `about`, unless another is picked for this once
    open(tool, { [SUBJECT[tool]]: typed });
  });

  // ---------------------------------------------------------------- the tab's life
  root.querySelectorAll("[data-af-view]").forEach((b) => b.addEventListener("click", () => go({ view: b.dataset.afView, args: {} })));
  back.addEventListener("click", () => { if (past.length) { now = past.pop(); linked = null; say(null); draw(); } });
  treePick.addEventListener("change", () => {
    tree = treePick.value;
    treePick.title = tree;
    image = null;
    closeSource();
    go(plain(now), true);
  });
  imagePick.addEventListener("change", () => { image = imagePick.value || null; go(plain(now), true); });

  /** The same question without what belongs to the tree or image it was asked of. */
  function plain(view) {
    const args = { ...view.args };
    delete args.image;
    delete args.offset;
    return { ...view, args, state: null };
  }

  document.addEventListener("keydown", (e) => {
    if (!panel.classList.contains("active") || !root.offsetParent || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Escape" && !pane.hidden) { closeSource(); return; }
    if (e.key === "/" && !/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) { e.preventDefault(); box.focus(); box.select(); }
  });

  /** Reads the working trees, then shows `view`, or the one asked for meanwhile. */
  function start(view, wanted) {
    const mine = starting = { view };
    stale = false;
    turn++;
    request("/api/atlas/trees").then((r) => r.json()).then((found) => {
      if (mine !== starting) return;
      starting = null;
      trees = found;
      const has = (path) => path && trees.some((t) => t.path === path);
      const before = tree, elsewhere = wanted && !has(wanted);
      tree = has(wanted) ? wanted : !wanted && has(tree) ? tree : (trees.find((t) => t.open) || trees[0]).path;
      if (tree !== before) { image = null; foot = null; }
      drawTrees();
      const next = mine.view;
      if (next.args && next.args.image) image = next.args.image;
      go(elsewhere ? { ...next, state: null } : next);
      if (elsewhere) say(`The link names the working tree ${wanted}, which is not one of the open project's. This is the answer for ${tree}.`);
    }).catch((e) => {
      if (mine !== starting) return;
      starting = null;
      stale = true;
      page.replaceChildren(refusal(e));
    });
  }

  function onShown() {
    const active = panel.classList.contains("active");
    content.classList.toggle("af-on", active);
    // A link's parameters come right after the tab is shown: they say what to open first.
    if (active && stale) setTimeout(() => { if (stale) start(now ? plain(now) : { view: "overview" }); });
  }
  new MutationObserver(onShown).observe(panel, { attributes: true, attributeFilter: ["class"] });

  document.addEventListener("embarch:project", (e) => {
    if (e.detail && e.detail.initial) return;      // the page's first read of the project it was served with
    stale = true; starting = null; turn++; tree = null; foot = null; names = null; now = null; past = [];
    closeSource();
    onShown();
  });

  // `#atlas?ask=<tool>&<its arguments>&tree=<worktree>&state=<fs-id>`: a link of the chat.
  // Any other parameter is of the old map, whose links are still in chats and reports.
  document.addEventListener("embarch:route", (e) => {
    const { tab, params } = e.detail || {};
    if (tab !== "atlas" || !params || !Object.keys(params).length) return;
    if (!params.ask) {
      closeSource();
      image = null;
      start(params.focus ? { view: "old", focus: params.focus } : { view: "overview" }, params.tree);
      return;
    }
    const { ask: tool, tree: wanted, state, ...args } = params;
    if (!SUBJECT[tool]) {
      document.dispatchEvent(new CustomEvent("embarch:route-note", { detail: { text: `The link asks "${tool}", which is no lookup of the atlas.` } }));
      return;
    }
    if (args.offset !== undefined) args.offset = Number(args.offset) || 0;
    closeSource();
    image = null;
    start({ view: tool === "findings" ? "findings" : tool === "about" && !args.thing ? "overview" : "reply", tool, args, state }, wanted);
  });

  window.atlasFacts = {
    views, el, button, ask, get, open, go, strip, footer: () => foot, source, cite, cites, address, linkedText, prov, mark, walk, note, next, ending, heading,
    // For the browser harness (tests/browser/drive_atlas_facts.py).
    state: () => ({ view: now, tree, image, busy: !!starting || page.hasAttribute("aria-busy") }),
  };
  onShown();
})();
