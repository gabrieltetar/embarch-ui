// embarch-ui Atlas tab: the Findings view (the `findings` lookup) and the
// Waiting view (`relay open --json`), drawn with atlas-facts.js's parts.
//
// The tab never writes: an engineer answers in the chat, in their own words.
// "Copy for the chat" hands over a sentence with the id and room for those.

(function () {
  "use strict";

  const F = window.atlasFacts;
  if (!F) return;
  const { el, button } = F;

  /** Pages of one findings reply read before the reader is asked: 25 rows of 12. */
  const MOST_PAGES = 25;
  const STATES = { raised: "Raised", lapsed: "Lapsed waivers", fixed: "Fixed", waived: "Waived", "not-run": "Did not run" };
  const BADGE = { raised: "danger", lapsed: "warning", fixed: "success", waived: "neutral", "not-run": "warning" };

  /** The sentence for the chat, shown under the button and put on the clipboard. */
  function copy(sentence) {
    const text = el("textarea", { class: "af-copied mono", readonly: true, rows: "3", "aria-label": "For the chat", hidden: true });
    const said = el("span", { class: "af-dim", role: "status" });
    const press = button("Copy for the chat", () => {
      text.hidden = false;
      text.value = sentence;
      text.focus();
      text.select();
      const done = () => { said.textContent = "copied: paste it in the chat and finish it"; };
      const byHand = () => { said.textContent = document.execCommand("copy") ? "copied: paste it in the chat and finish it" : "select the text and copy it"; };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(sentence).then(done, byHand); else byHand();
    }, { "data-copy": sentence });
    return el("div", { class: "af-copy" }, press, said, text);
  }

  // ---------------------------------------------------------------- findings
  function side(s, names) {
    return el("div", { class: "af-side" + (s.absent ? " af-side-absent" : ""), "data-side": s.side },
      el("div", { class: "af-side-head" }, s.side, s.absent ? el("span", { class: "af-status" }, "states nothing") : null),
      el("div", { class: "af-value" }, F.linkedText(s.text, s.fact ? [...names, s.fact] : names)),
      el("div", {}, s.cites.length ? s.cites.map(F.cite) : el("span", { class: "af-dim" }, "no cite")));
  }

  function finding(r, active) {
    const elsewhere = active && r.configs.length && !r.configs.includes(active);
    const w = r.waiver;
    return el("li", { class: "card af-finding af-is-" + r.state + (r.prov === "proposed" ? " af-draft" : ""), "data-row": r.a },
      el("div", { class: "af-finding-head" },
        el("span", { class: "badge badge-" + (BADGE[r.state] || "neutral") }, r.state), r.state === "not-run" ? null : el("span", { class: "af-status" }, r.severity),
        el("b", { class: "mono" }, r.rule), F.address(r.a),
        r.prov ? F.prov(r.prov) : null, F.mark(r), r.image ? el("span", { class: "af-dim mono" }, r.image) : null),
      r.reason ? el("p", {}, el("b", {}, "Why it did not run: "), r.reason) : null,
      r.sides.length ? el("div", { class: "af-sides" }, r.sides.map((s) => side(s, r.names))) : el("div", { class: "af-value" }, F.linkedText(r.value, r.names)),
      r.searched.length ? el("p", { class: "af-dim" }, "searched: " + r.searched.join(", ")) : null,
      r.fixed_by.length ? el("p", {}, el("b", {}, "Fixed by the rework "), r.fixed_by.map((x) => [F.address(x), " "])) : null,
      w ? el("p", { class: "af-waiver" }, el("b", {}, `${w.verdict === "wrong" ? "Called wrong" : "Accepted"} by ${w.by} on ${w.on}: `), w.text) : null,
      w && w.lapsed ? el("p", { class: "af-warn" }, el("b", {}, "The waiver lapsed: "), w.lapsed) : null,
      el("p", { class: "af-dim" + (elsewhere ? " af-warn" : "") }, elsewhere ? `Not in the active hardware configuration. It holds in: ${r.configs.join(", ")}` : `holds in: ${r.configs.join(", ")}`),
      r.state === "raised" || r.state === "lapsed" ? copy(`Atlas ${r.a} (${r.rule}). My verdict, accepted or wrong: ____ . My reason: ____`) : null);
  }

  /** Every page of the lookup, one after the other, so that a heading's count is of all rows. */
  async function everyPage(args, live) {
    const first = await F.ask("findings", args), rows = [...first.rows], feet = [first.foot];
    for (let n = 1; live() && n < MOST_PAGES && first.offset + rows.length < first.total; n++) {
      const more = await F.ask("findings", { ...args, offset: first.offset + rows.length });
      if (!more.rows.length) break;
      rows.push(...more.rows);
      feet.push(more.foot);
    }
    // What each page rests on, together. The server names the weakest source of one page only.
    const every = (of) => [...new Map(feet.flatMap(of).map((x) => [x.root || x, x])).values()];
    const foot = feet.length > 1 ? { ...first.foot, weakest: null, stale: every((f) => f.stale), unchecked: every((f) => f.unchecked).map((u) => ({ root: u.root, facts: 0 })) } : first.foot;
    return { ...first, foot, rows, all: first.offset + rows.length >= first.total };
  }

  function scopeForm(scope) {
    const input = el("input", { type: "search", class: "mono", "aria-label": "Findings about", placeholder: "part, net, node or rule", value: scope || "" });
    return el("form", {
      class: "af-scope", role: "search",
      on: { submit: (e) => { e.preventDefault(); const typed = input.value.trim(); F.open("findings", typed ? { scope: typed } : {}); } },
    }, input, el("button", { class: "btn af-small", type: "submit" }, "Show"), scope ? button("All findings", () => F.open("findings", {})) : null);
  }

  F.views.findings = async function (view, live) {
    const args = view.args || {}, r = await everyPage(args, live);
    if (!live()) return null;
    F.strip(r.foot, true);
    const findings = r.rows.filter((x) => x.a !== undefined), listed = r.rows.filter((x) => x.a === undefined);
    const idle = r.notes.filter((x) => /^not run\b|\bnot-run\b/.test(x)), notes = r.notes.filter((x) => !idle.includes(x));
    const active = r.foot && r.foot.config;
    const sections = [];
    for (const f of findings) {         // in the server's order
      const last = sections[sections.length - 1];
      if (last && last.state === f.state) last.rows.push(f); else sections.push({ state: f.state, rows: [f] });
    }
    if (idle.length && !sections.some((s) => s.state === "not-run")) sections.push({ state: "not-run", rows: [] });
    return [
      F.heading(args.scope ? `Findings about ${args.scope}` : "Findings"),
      scopeForm(args.scope),
      F.ending(r),
      r.foot ? el("p", { "data-total": String(r.total) }, `${r.total} ${r.total === 1 ? "row" : "rows"} in the ledger${args.scope ? " for this" : ""}.`,
        findings.length && !findings.some((x) => x.state === "raised") ? " None of them is raised; see also what did not run." : "") : null,
      r.absent.length || notes.length ? el("ul", { class: "af-notes" }, r.absent.map((x) => F.note(x, "Absent")), notes.map((x) => F.note(x))) : null,
      sections.map((s) => el("section", { class: "af-state-group", "data-state": s.state },
        el("h3", {}, STATES[s.state] || s.state, s.rows.length ? el("span", { class: "af-count" }, String(s.rows.length) + (r.all ? "" : " so far")) : null),
        s.state === "not-run" ? el("p", { class: "af-dim" }, "Not a pass: these rules judged nothing here.") : null,
        s.state === "not-run" && idle.length ? el("ul", { class: "af-notes" }, idle.map((x) => F.note(x))) : null,
        el("ul", { class: "af-findings" }, s.rows.map((f) => finding(f, active))))),
      listed.length ? el("section", { class: "card" }, el("h3", {}, "The differences, one by one"), el("ul", { class: "af-rows" }, listed.map((x) => el("li", { class: "af-said" }, F.linkedText(x.text, x.names))))) : null,
      r.all ? null : button(`More rows, from ${r.offset + r.rows.length + 1}`, () => F.go({ view: "findings", args: { ...args, offset: r.offset + r.rows.length } })),
      r.offset ? button("From the first row", () => F.go({ view: "findings", args: { ...args, offset: undefined } })) : null,
      r.walks.map(F.walk),
      r.end.state === "answered" ? F.next(r.next) : null,
    ];
  };

  // ---------------------------------------------------------------- waiting
  /** A cite of the list as the store holds it: it names no file, a reply about the fact does. */
  function storeCite(c, about) {
    const where = [c.page && `p${c.page}`, c.line && `line ${c.line}`, c.label, c.key].filter(Boolean).join(" ");
    const text = `${c.src.replace(/^src:/, "")}${where ? " " + where : ""}`;
    if (!about) return el("span", { class: "mono af-dim" }, text);
    return button(c.page ? `Show the page: ${text}` : text, async (e) => {
      const press = e.currentTarget;
      press.disabled = true;
      try {
        const r = await F.ask("about", { thing: about });
        const same = (x) => ["src", "page", "line", "key"].every((k) => x[k] === c[k]);
        const found = r.rows.flatMap((x) => x.cites || []).find(same);
        F.source(found || { ...c, text, file: null });
      } catch (x) {
        press.after(el("span", { class: "af-warn" }, " " + x.message));
      } finally {
        press.disabled = false;
      }
    }, { "data-cite": c.src });
  }

  const cites = (r, about) => el("div", { class: "af-waiting-cites" }, (r.cites || []).map((c) => storeCite(c, about)));
  const claimText = (d) => d.claim ? `${d.claim.subject} ${d.claim.predicate} ${d.claim.object}` : `bridge ${(d.bridge || {}).id || ""}`;

  function facts(r) {
    return el("ul", { class: "af-says" }, r.facts.map((a) => el("li", {}, F.address(a), " ", el("span", { class: "af-value" }, r.says[a] || ""))));
  }

  const KINDS = {
    drafts: ["Drafts", "Proposed by a model. Each needs a yes or a no.", (d) => [
      el("div", { class: "af-finding-head" }, F.prov("proposed"), el("span", { class: "mono" }, d.id), d.config ? el("span", { class: "af-dim mono" }, d.config) : null),
      d.claim ? el("p", {}, F.address(d.claim.subject), ` ${d.claim.predicate} `, F.linkedText(String(d.claim.object), /^[a-z]+:\S+$/.test(d.claim.object) ? [d.claim.object] : []))
        : el("p", { class: "mono af-value" }, JSON.stringify(d.bridge)),
      d.why ? el("p", {}, el("b", {}, "Why: "), d.why) : null,
      d.by || d.at ? el("p", { class: "af-dim" }, [d.by, d.at].filter(Boolean).join(", ")) : null,
      cites(d, d.claim && d.claim.subject), copy(`Atlas draft ${d.id} (${claimText(d)}). My answer, confirmed or refused: ____ . My reason: ____`)]],
    pads: ["Disputed pads", "The drawing and the PDF's own netlist disagree. The sheet settles it.", (r) => [
      el("p", {}, el("b", {}, "On "), r.net ? F.address(r.net) : "no net"), facts(r), el("p", {}, el("b", {}, "In doubt: "), r.why),
      cites(r, r.facts[0]), copy(`Atlas disputed pad${r.facts.length > 1 ? "s" : ""} ${r.facts.join(", ")} on ${r.net || "no net"}. My answer, right or the net it should be: ____ . What I looked at: ____`)]],
    values: ["Inferred firmware values", "Read by inference, not stated by the build.", (r) => [
      facts(r), el("p", {}, r.why), cites(r, r.facts[0]), copy(`Atlas inferred value${r.facts.length > 1 ? "s" : ""} ${r.facts.join(", ")}. My answer, confirmed or wrong: ____ . My reason: ____`)]],
    waivers: ["Lapsed waivers", "What a waiver rested on has changed since.", (r) => [
      el("div", { class: "af-finding-head" }, el("b", { class: "mono" }, r.key.split("|")[0]), F.address(r.finding)),
      el("p", { class: "af-waiver" }, el("b", {}, `${r.waiver.verdict === "wrong" ? "Called wrong" : "Accepted"} by ${r.waiver.by} on ${r.waiver.on}: `), r.waiver.text),
      el("p", { class: "af-warn" }, el("b", {}, "Since then: "), r.since),
      copy(`Atlas ${r.finding} (${r.key.split("|")[0]}), whose waiver lapsed. My verdict, accepted or wrong: ____ . My reason: ____`)]],
    answers: ["Answers no store holds yet", "Given already. They count when a build takes them.", (r) => [
      el("div", { class: "af-finding-head" }, el("span", { class: "badge badge-" + (r.why ? "warning" : "neutral") }, r.why ? r.state : `answered, ${r.state}`), el("span", { class: "mono" }, r.id)),
      el("p", {}, r.left.map((a) => [/^[a-z]+:/.test(a) ? F.address(a) : el("span", { class: "mono" }, a), " "])),
      el("p", { class: "af-waiver" }, el("b", {}, `${r.by} on ${r.on}: `), r.text), r.why ? el("p", { class: "af-warn" }, r.why) : null]],
  };

  F.views.waiting = async function (view, live) {
    const [found, holds] = await Promise.all([F.get("waiting", {}).then((r) => r.json()), F.ask("about", { thing: "" })]);
    if (!live()) return null;
    F.strip(holds.foot, false);
    const names = Object.keys(found).filter((k) => found[k].length);
    return [
      F.heading("Waiting for you"),
      el("p", { class: "af-dim" }, "You answer in the chat, in your own words. This page changes nothing."),
      names.length ? null : el("p", { class: "card", "data-nothing": true }, "Nothing waits for an answer."),
      names.map((k) => {
        const [title, what, draw] = KINDS[k] || [k, "", (r) => [el("pre", { class: "af-code" }, JSON.stringify(r, null, 1))]];
        return el("section", { class: "af-state-group", "data-waiting": k }, el("h3", {}, title, el("span", { class: "af-count" }, String(found[k].length))),
          what ? el("p", { class: "af-dim" }, what) : null,
          el("ul", { class: "af-findings" }, found[k].map((r) => el("li", { class: "card af-finding" }, draw(r)))));
      }),
    ];
  };
})();
