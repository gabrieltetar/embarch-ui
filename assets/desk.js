// embarch-ui Desk tab: one card per work item with recent activity, and the
// hand above them — every day's time waiting for a ✓ or ✕, as a row of cards
// (embarch-desk decision 57). Everything comes from
// embarch-desk through this server's /api/desk proxy; nothing is computed here
// that the desk already knows. Zero-build (decision 2): plain JS, no library.
//
// Two kinds of write, and the tab keeps them apart: a status move (an issue's
// state, a tile's ✓, ✕) happens on the click; anything carrying prose (a
// tile's note, an agent's draft) is shown in an editable box first and is
// sent only as the user left it.

(function () {
  "use strict";

  var panel = document.querySelector('.tab-panel[data-tab="desk"]');
  if (!panel) return;
  var cardsEl = document.getElementById("desk-cards");
  var errorEl = document.getElementById("desk-error");
  var settingsEl = document.getElementById("desk-settings");
  var draftsEl = document.getElementById("desk-drafts");
  var handEl = document.getElementById("desk-hand");
  var dayBody = document.getElementById("desk-day-body");
  var dayDate = document.getElementById("desk-day-date");
  var dayTotal = document.getElementById("desk-day-total");
  var formEl = document.getElementById("desk-form");
  var formBackdrop = document.getElementById("desk-form-backdrop");
  var newDeskSel = document.getElementById("desk-new-desk");
  var pickupBody = document.getElementById("desk-pickup-body");
  var pickupTitle = document.getElementById("desk-pickup-title");
  var pickupQ = document.getElementById("desk-pickup-q");
  var pickupDesk;          // the desk shown when the list was read
  var pickedDay = null;    // a date the user picked; null follows today
  var lastOpenId;          // the desk shown in the last pushed view
  var timerEl = document.getElementById("desk-timer");
  var dialogEl = document.getElementById("desk-dialog");
  var backdropEl = document.getElementById("desk-dialog-backdrop");
  var notesEl = document.getElementById("desk-notes");
  var notesBackdrop = document.getElementById("desk-notes-backdrop");

  var view = null;
  var states = {};           // item id -> [{id, name, type}], loaded on first open of the dropdown
  var targets = null;        // Harvest projects/tasks, loaded when a tile opens
  var openTileId = null;
  var moveOpen = false;      // the open tile's Move hours form is shown

  // ---------------------------------------------------------------- helpers

  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  function api(method, path, body) {
    var opts = { method: method, headers: {} };
    if (body !== undefined) {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body);
    }
    return fetch("/api/desk" + path, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) {
          var e = new Error(j.error || ("HTTP " + r.status));
          e.status = r.status;
          throw e;
        }
        return j;
      });
    });
  }

  function hours(h) {
    var n = Number(h) || 0;
    var hh = Math.floor(n);
    var mm = Math.round((n - hh) * 60);
    if (mm === 60) { hh += 1; mm = 0; }
    return hh + "h" + (mm < 10 ? "0" : "") + mm;
  }

  function dayLabel(date) {
    if (view && date === view.today) return "Today";
    var d = new Date(date + "T12:00:00");
    return isNaN(d) ? date : d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  }

  function ago(ms) {
    var s = Math.max(0, (Date.now() - ms) / 1000);
    if (s < 90) return "just now";
    if (s < 3600) return Math.round(s / 60) + " min ago";
    if (s < 86400) return Math.round(s / 3600) + " h ago";
    return Math.round(s / 86400) + " d ago";
  }

  // A flash stays its full time whatever view arrives meanwhile: a pushed
  // view used to clear it within seconds, so a failed Start work vanished
  // before it could be read. Only an unreachable desk — said by load() or
  // by the server's view-error push — is cleared by the next good view.
  var unreachable = false;

  function showError(msg) {
    unreachable = false;
    if (!msg) { errorEl.hidden = true; return; }
    errorEl.hidden = false;
    errorEl.innerHTML = '<div class="card-title" style="color:var(--danger);">Desk</div><p class="placeholder-note">' + esc(msg) + "</p>";
  }

  function flash(msg, ms) {
    showError(msg);
    setTimeout(function () { if (errorEl.textContent.indexOf(msg) >= 0) showError(null); }, ms || 8000);
  }

  // ---------------------------------------------------------------- render

  function prsHtml(prs) {
    if (!prs || !prs.length) return "";
    return '<div class="desk-prs">' + prs.map(function (p) {
      var st = p.state === "merged" ? "merged" : (p.draft ? "draft" : p.state);
      return '<div class="desk-pr"><a href="' + esc(p.url) + '" target="_blank" rel="noopener">' +
        esc(p.repo.split("/").pop()) + "#" + esc(p.number) + "</a> " +
        '<span class="desk-pr-title">' + esc(p.title) + "</span> " +
        '<span class="badge badge-neutral">' + esc(st) + "</span></div>";
    }).join("") + "</div>";
  }

  function benchHtml(bench) {
    if (!bench || !bench.length) return "";
    return bench.map(function (b) {
      return esc(b.tool.replace(/_/g, " ")) + " ×" + b.count + (b.failed ? ' <span style="color:var(--danger);">(' + b.failed + " failed)</span>" : "");
    }).join(" · ");
  }

  // ---------------------------------------------------------------- the hand
  //
  // Every tile waiting for a ✓ or ✕, on every desk, as a row of cards above
  // the work cards (embarch-desk decision 57): this desk's first, oldest
  // first. A card is dealt in once — a pushed view does not deal it again —
  // one sent flies to "Sent today", one discarded drops.
  //
  // Only this week's tiles sit in the row (embarch-desk decision 76). Earlier
  // weeks' wait behind a button in the head that keeps their count and hours
  // on screen, and open under it as one row per week, newest week first. A
  // week runs Monday to Sunday, as Harvest's does.
  var dealt = {};
  var lastSent = null;
  var olderOpen = false;     // earlier weeks shown; every load starts closed

  // The Monday of a YYYY-MM-DD's week, as YYYY-MM-DD. Read as UTC, so no
  // daylight-saving shift moves a day across midnight.
  function weekOf(date) {
    var d = new Date(date + "T00:00:00Z");
    if (isNaN(d)) return date;
    d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7);
    return d.toISOString().slice(0, 10);
  }

  function weekLabel(monday) {
    var d = new Date(monday + "T12:00:00");
    if (isNaN(d)) return "Week of " + monday;
    var opts = { month: "short", day: "numeric" };
    if (monday.slice(0, 4) !== view.today.slice(0, 4)) opts.year = "numeric";
    return "Week of " + d.toLocaleDateString(undefined, opts);
  }

  function tally(tiles) {
    var h = tiles.reduce(function (n, t) { return n + (Number(t.hours) || 0); }, 0);
    return tiles.length + " card" + (tiles.length === 1 ? "" : "s") + " · " + hours(h);
  }

  function handCardHtml(t, i) {
    var lines = (t.lines || []).length;
    var ready = t.harvest && t.note;
    var today = t.date === view.today;
    var other = !!view.open_desk && t.desk_id !== view.open_desk.id;
    var live = today && (view.cards || []).some(function (c) { return c.id === t.item_id && c.sessions && c.sessions.live; });
    var sub = t.logged_hours ? hours(t.logged_hours) + " already in Harvest" : lines + " line" + (lines === 1 ? "" : "s");
    return '<div class="desk-tile' + (today ? " today" : "") + (t.more ? " more" : "") + (dealt[t.id] ? "" : " dealt") + '" data-tile="' + esc(t.id) + '" style="--i:' + i + '">' +
      '<button class="desk-tile-body" type="button" data-open-tile="' + esc(t.id) + '" title="Open: lines, note, Harvest project">' +
      '<span class="desk-tile-top"><span class="desk-tile-key">' + esc(t.key || "no issue") + "</span>" +
      (other ? '<span class="desk-tile-desk">' + esc(t.desk || "no desk") + "</span>" : "") + "</span>" +
      '<span class="desk-tile-title">' + esc(t.item_title) + "</span>" +
      // A continuation (embarch-desk decision 64): time since the tile was
      // sent, added to the same entry.
      '<span class="desk-tile-hours">' + (t.more ? '<span class="desk-tile-plus" title="Time since this tile was sent: ✓ adds it to the same Harvest entry">+</span>' : "") + hours(t.hours) + "</span>" +
      '<span class="desk-tile-date">' + (live ? '<span class="desk-dot" title="A session is on it now; the time still counts"></span>' : "") + esc(dayLabel(t.date)) + "</span>" +
      '<span class="desk-tile-sub">' + esc(sub) + (ready ? " · <b>ready</b>" : "") + "</span>" +
      "</button>" +
      '<div class="desk-tile-actions">' +
      '<button class="desk-ok" type="button" data-approve="' + esc(t.id) + '" title="Add to Harvest">✓</button>' +
      '<button class="desk-no" type="button" data-discard="' + esc(t.id) + '" title="Discard">✕</button>' +
      "</div></div>";
  }

  function renderHand() {
    var hand = view.hand || [];
    var thisWeek = weekOf(view.today);
    var now = hand.filter(function (t) { return weekOf(t.date) === thisWeek; });
    var weeks = [];          // [{monday, tiles}], newest week first; each keeps the hand's order
    hand.forEach(function (t) {
      var w = weekOf(t.date);
      if (w === thisWeek) return;
      var g = weeks.filter(function (x) { return x.monday === w; })[0];
      if (!g) weeks.push(g = { monday: w, tiles: [] });
      g.tiles.push(t);
    });
    weeks.sort(function (a, b) { return a.monday < b.monday ? 1 : -1; });
    var older = [].concat.apply([], weeks.map(function (w) { return w.tiles; }));
    if (!older.length) olderOpen = false;
    var sent = view.day && view.day.date === view.today ? view.day.logged_hours || 0 : 0;
    handEl.innerHTML =
      '<div class="desk-hand-head"><span class="desk-hand-title">Your hand</span>' +
      '<span class="desk-detail">' + (now.length ? tally(now) + " unsent this week" : "nothing to pick this week") + "</span>" +
      (older.length ? '<button class="desk-hand-older" type="button" data-hand-older="1" aria-expanded="' + olderOpen + '"' +
        ' title="' + (olderOpen ? "Hide" : "Show") + ' the cards still waiting from earlier weeks">Earlier weeks · ' + tally(older) + (olderOpen ? " ▴" : " ▾") + "</button>" : "") +
      '<span class="desk-hand-sent' + (lastSent !== null && sent > lastSent ? " bump" : "") + '" id="desk-hand-sent" title="Hours in Harvest today, every desk">Sent today <b>' + hours(sent) + "</b></span></div>" +
      '<div class="desk-hand-row">' + (now.length ? now.map(handCardHtml).join("")
        : older.length ? '<div class="desk-hand-empty">No time waiting this week. Earlier weeks still hold ' + tally(older) + ".</div>"
        : '<div class="desk-hand-empty">No time waiting. A session\'s time is dealt here as a card, one per work item and day.</div>') + "</div>" +
      (olderOpen ? weeks.map(function (w) {
        return '<div class="desk-hand-week" data-week="' + esc(w.monday) + '"><span>' + esc(weekLabel(w.monday)) + '</span><span class="desk-detail">' + tally(w.tiles) + "</span></div>" +
          '<div class="desk-hand-row">' + w.tiles.map(handCardHtml).join("") + "</div>";
      }).join("") : "");
    lastSent = sent;
    // Only what is on screen counts as dealt, so opening earlier weeks deals
    // their cards in.
    dealt = {};
    (olderOpen ? now.concat(older) : now).forEach(function (t) { dealt[t.id] = true; });
  }

  // A card leaving the hand: "sent" flies it to the Sent today count,
  // "dropped" lets it fall. Resolves once it is gone, or at once with
  // nothing to animate.
  function play(id, kind) {
    var el = handEl.querySelector('.desk-tile[data-tile="' + CSS.escape(id) + '"]');
    if (!el || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return Promise.resolve();
    var to = document.getElementById("desk-hand-sent");
    if (kind === "sent" && to) {
      var a = el.getBoundingClientRect(), b = to.getBoundingClientRect();
      el.style.setProperty("--fly-x", Math.round(b.left + b.width / 2 - a.left - a.width / 2) + "px");
      el.style.setProperty("--fly-y", Math.round(b.top + b.height / 2 - a.top - a.height / 2) + "px");
    }
    el.classList.add(kind);
    return new Promise(function (res) { setTimeout(res, kind === "sent" ? 450 : 320); });
  }

  // A card's sessions. While the chat setting is off (chat decision 4), each
  // keeps its row from before the chat: its name and state, Answer on
  // claude.ai (Remote Control), Jump, and its last reply. Once it is on, each
  // is one line (chat decision 32): its state, what it waits for, how long
  // ago it last did anything. A chat EmbArch's panel runs gets Open chat — a
  // focus request left in the desk's mailbox for the window whose folder it
  // is, then that folder's link to bring the window up, resuming the chat
  // there if it has ended; any other session gets Jump.
  function chatOn() {
    return !!(view.settings && view.settings.chat_panel);
  }

  function sessionsHtml(c) {
    var on = chatOn();
    // The desk keeps ended panel chats on their card for Open chat; with the
    // setting off there is no Open chat, so they stay out as before.
    var rows = (c.live_sessions || []).filter(function (r) { return on || !(r.client === "embarch-chat" && r.state === "ended"); });
    if (!rows.length) return "";
    return '<div class="desk-sessions">' + rows.map(on ? sessionLine : sessionRow).join("") + "</div>";
  }

  function sessionRow(r) {
    var state = r.status === "waiting" ? "waiting for " + (r.waiting_for || "you") : r.status;
    return '<div class="desk-session ' + esc(r.status) + '">' +
      '<div class="desk-session-head"><span class="desk-dot"></span><b>' + esc(r.name) + "</b> " +
      '<span class="desk-detail">' + esc(state) + "</span>" +
      '<span class="desk-session-acts"><a class="btn btn-tiny" href="' + esc(r.answer_url) + '" target="_blank" rel="noopener" title="Answer it on claude.ai (Remote Control)">Answer</a>' +
      (r.folder_uri ? '<button class="btn btn-tiny" type="button" data-jump-folder="' + esc(r.folder_uri) + '" data-jump-session="' + esc(r.session_uri) + '" title="Open this chat in VS Code">Jump</button>' : r.folder_missing ? folderGone(r) : "") +
      "</span></div>" +
      (r.last_reply ? '<div class="desk-session-reply">' + esc(r.last_reply) + "</div>" : "") +
      "</div>";
  }

  // desk/016: a folder deleted since the session ran comes back with
  // folder_missing and no folder_uri; say so where the button would be.
  function folderGone(r) {
    return '<span class="desk-detail" title="' + esc(r.cwd || "") + ' no longer exists">folder gone</span>';
  }

  function sessionLine(r) {
    var act = "";
    if (r.client === "embarch-chat" && r.cwd && r.folder_uri) {
      act = '<button class="btn btn-tiny" type="button" data-open-chat="' + esc(r.session_id) + '" data-chat-folder="' + esc(r.cwd) +
        '" data-chat-uri="' + esc(r.folder_uri) + '" title="Bring up ' + esc(r.cwd) + (r.state === "ended" ? " and resume this chat" : " with this chat open") +
        '">Open chat</button>';
    } else if (r.folder_uri) {
      act = '<button class="btn btn-tiny" type="button" data-jump-folder="' + esc(r.folder_uri) + '" data-jump-session="' + esc(r.session_uri) +
        '" title="Open ' + esc(r.cwd) + ' in VS Code, then this session">Jump</button>';
    } else if (r.folder_missing) {
      act = folderGone(r);
    }
    return '<div class="desk-session desk-session-line ' + esc(r.state) + '"><span class="desk-dot"></span>' +
      '<span class="desk-session-state">' + esc(r.state) + "</span>" +
      (r.state === "waiting" ? '<span class="desk-session-for">for ' + esc(r.waiting_for || "you") + "</span>" : "") +
      (r.last_ms ? '<span class="desk-detail">' + esc(ago(r.last_ms)) + "</span>" : "") +
      '<span class="desk-session-acts">' + act + "</span></div>";
  }

  // ---------------------------------------------------------------- notes
  //
  // What the chats write about the work (chat decisions 42–46): every memory
  // file a session saved, its versions kept, and every line with its kind,
  // read per card from the desk. A card shows each note's newest state; a
  // click opens the whole list. A card reads its notes again only when its
  // `notes_ms`, when the item's notes last changed, moves (a desk older than
  // that field: its activity), and never while it has none.
  var notes = {};            // item id -> {ms: the card's notes_ms when read, list: newest first}
  var MEMORY_ROWS = 3;       // memory files shown on a card, newest first; the rest are counted
  var notesItem = null;      // the item whose full list is open

  function memoryName(path) {
    return String(path || "").split("/").pop().replace(/\.md$/, "");
  }

  // A memory file opens with frontmatter whose description is the agent's
  // own one-line state; the body follows it.
  function memoryParts(text) {
    var m = /^---\r?\n([\s\S]*?)\r?\n---[^\n]*\n?/.exec(text || "");
    if (!m) return { summary: "", body: String(text || "").trim() };
    var d = /^description:[ \t]*(.*)$/m.exec(m[1]);
    return { summary: d ? yamlScalar(d[1].trim(), m[1].slice(d.index + d[0].length)) : "", body: text.slice(m[0].length).trim() };
  }

  // The one YAML value the card shows, as its writer meant it: quotes off and
  // their escapes undone, and a folded or literal block (`>-`, `|`) read from
  // the indented lines under it.
  function yamlScalar(v, after) {
    if (/^"[\s\S]*"$/.test(v)) {
      return v.slice(1, -1).replace(/\\(.)/g, function (_, ch) { return ch === "n" || ch === "t" ? " " : ch; });
    }
    if (/^'[\s\S]*'$/.test(v)) return v.slice(1, -1).replace(/''/g, "'");
    if (/^[>|][-+0-9]*$/.test(v)) {
      var block = /^(?:\r?\n[ \t]+[^\n]*|\r?\n[ \t]*(?=\r?\n))+/.exec(after);
      return block ? block[0].split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean).join(" ") : "";
    }
    return v;
  }

  function cardNotesHtml(itemId) {
    var list = (notes[itemId] && notes[itemId].list) || [];
    if (!list.length) return "";
    var seen = {}, rows = [], lines = 0, files = 0;
    list.forEach(function (n) {
      if (n.kind === "memory") {
        if (seen[n.source_path]) return;
        seen[n.source_path] = true;
        if (++files > MEMORY_ROWS) return;
        var p = memoryParts(n.text);
        rows.push('<span class="desk-note"><span class="desk-line-src desk-note-file">' + esc(memoryName(n.source_path)) + "</span> " + esc(p.summary || p.body) + "</span>");
      } else if (lines < 3) {
        lines += 1;
        rows.push('<span class="desk-note"><span class="desk-line-src">' + esc(n.kind) + "</span> " + esc(n.text) + "</span>");
      }
    });
    var more = files - MEMORY_ROWS;
    return '<button class="desk-notes" type="button" data-notes="' + esc(itemId) + '" title="Every note, newest first"' +
      ' aria-label="Notes, ' + list.length + ' — open every note">' +
      '<span class="desk-label">Notes · ' + list.length + (more > 0 ? " · " + more + " more file" + (more === 1 ? "" : "s") : "") + "</span>" +
      rows.join("") + "</button>";
  }

  function readNotes(cards) {
    cards.forEach(function (c) {
      var ms = "notes_ms" in c ? c.notes_ms : c.last_activity_ms;
      var had = notes[c.id];
      if (had && had.ms === ms) return;
      if (!ms) { notes[c.id] = { ms: ms, list: [] }; return; }   // no notes yet: nothing to read
      notes[c.id] = { ms: ms, list: had ? had.list : null };
      api("GET", "/items/" + encodeURIComponent(c.id) + "/notes").then(function (r) {
        if (notes[c.id].ms !== ms) return;   // a newer read is on its way
        notes[c.id].list = r.notes || [];
        var slot = cardsEl.querySelector('[data-notes-slot="' + CSS.escape(c.id) + '"]');
        if (slot) slot.innerHTML = cardNotesHtml(c.id);
      }).catch(function () {
        // Read again on the next view, not only when a note moves notes_ms.
        if (notes[c.id].ms === ms) notes[c.id].ms = had ? had.ms : undefined;
      });
    });
  }

  function noteRow(n) {
    var text = n.text;
    var what = esc(n.kind);
    if (n.kind === "memory") {
      var p = memoryParts(n.text);
      text = (p.summary ? p.summary + "\n\n" : "") + p.body;
      what += ' <span class="desk-note-file">' + esc(memoryName(n.source_path)) + "</span>";
    }
    return '<li class="desk-notes-row"><div class="desk-notes-meta"><span class="desk-line-src">' + what + "</span>" +
      '<span class="desk-detail">' + esc(new Date(n.ts_ms).toLocaleString()) + "</span></div>" +
      '<div class="desk-notes-text">' + esc(text) + "</div></li>";
  }

  // The dialog is named by its title (index.html's aria-labelledby), takes
  // focus on Close, and gives it back to the card's notes when it closes.
  function openNotes(itemId) {
    var c = (view.cards || []).filter(function (x) { return x.id === itemId; })[0];
    notesItem = itemId;
    notesEl.hidden = false;
    notesBackdrop.hidden = false;
    notesEl.innerHTML = '<div class="card-title"><span id="desk-notes-title">Notes — ' + esc(c && c.issue ? c.issue.key + " · " : "") + esc(c ? c.title : itemId) + "</span>" +
      '<button class="btn btn-tiny" type="button" id="desk-notes-close">Close</button></div>' +
      '<div id="desk-notes-body"><p class="placeholder-note">reading the notes…</p></div>';
    document.getElementById("desk-notes-close").focus();
    var body = document.getElementById("desk-notes-body");
    api("GET", "/items/" + encodeURIComponent(itemId) + "/notes").then(function (r) {
      if (notesItem !== itemId) return;
      var list = r.notes || [];
      body.innerHTML = list.length ? '<ul class="desk-notes-list">' + list.map(noteRow).join("") + "</ul>"
        : '<p class="placeholder-note">No notes yet. Sessions on this item write them as they work.</p>';
    }).catch(function (e) { if (notesItem === itemId) body.innerHTML = '<p class="placeholder-note">' + esc(e.message) + "</p>"; });
  }

  function closeNotes() {
    var back = notesItem && cardsEl.querySelector('[data-notes="' + CSS.escape(notesItem) + '"]');
    notesItem = null;
    notesEl.hidden = true;
    notesBackdrop.hidden = true;
    if (back) back.focus();
  }

  function cardHtml(c) {
    var issue = c.issue;
    var head = issue
      ? '<a class="desk-key" href="' + esc(issue.url) + '" target="_blank" rel="noopener">' + esc(issue.key) + "</a>" +
        '<span class="chip desk-account" title="Linear connector">' + esc(issue.account) + "</span>"
      : '<span class="desk-key desk-key-none">no issue</span>';
    var status = issue
      ? '<select class="desk-status" data-status="' + esc(c.id) + '" title="Move the issue">' +
        (states[c.id] || [{ id: issue.state_id, name: issue.state_name }]).map(function (s) {
          return '<option value="' + esc(s.id) + '"' + (s.id === issue.state_id ? " selected" : "") + ">" + esc(s.name) + "</option>";
        }).join("") + "</select>"
      : "";
    var s = c.sessions || {};
    var meta = [];
    if (s.total) meta.push(s.total + " session" + (s.total === 1 ? "" : "s") + (s.live ? " (" + s.live + " live)" : ""));
    var bench = benchHtml(c.bench);
    if (bench) meta.push(bench);
    meta.push("active " + ago(c.last_activity_ms));
    // Its time is in the hand above; the card keeps a chip per waiting day.
    var mine = (view.hand || []).filter(function (t) { return t.item_id === c.id; });
    var time = mine.length
      ? '<div class="desk-card-time">' + mine.map(function (t) {
          var where = weekOf(t.date) === weekOf(view.today) ? "In your hand above" : "In your hand's earlier weeks";
          return '<button class="desk-mini" type="button" data-open-tile="' + esc(t.id) + '" title="' + where + ': open it">' +
            esc(dayLabel(t.date)) + " · <b>" + hours(t.hours) + "</b></button>";
        }).join("") + '<span class="desk-detail">in your hand ↑</span></div>'
      : '<div class="desk-tile-empty">' + (c.logged_today
        ? hours(c.logged_today) + " already in Harvest today. New session time is dealt into your hand."
        : "No time yet today. Open it in VS Code and the session\'s time is dealt into your hand.") + "</div>";
    return '<div class="card desk-card' + (c.pinned ? " pinned" : "") + '" data-card="' + esc(c.id) + '">' +
      '<div class="desk-card-head"><div class="desk-card-id">' + head + "</div>" + status + "</div>" +
      '<div class="desk-card-title">' + esc(c.title) + "</div>" +
      prsHtml(c.prs) +
      '<div class="desk-card-meta">' + meta.join(" · ") + "</div>" +
      sessionsHtml(c) +
      '<div class="desk-notes-slot" data-notes-slot="' + esc(c.id) + '">' + cardNotesHtml(c.id) + "</div>" +
      time +
      '<div class="desk-card-actions">' +
      (issue ? '<button class="btn btn-tiny btn-primary" type="button" data-start="' + esc(c.id) + '"' + (startNotes[c.id] && startNotes[c.id].busy ? " disabled" : "") +
        ' title="Worktree on the issue\'s branch, issue to In Progress, VS Code started on it">Start work</button>' : "") +
      '<button class="btn btn-tiny" type="button" data-launch="' + esc(c.id) + '" title="' + esc(c.repo_path || "pick the repo folder first") + '">Open in VS Code</button>' +
      (view.timer && view.timer.item_id === c.id
        ? '<button class="btn btn-tiny desk-timer-on" type="button" data-timer-stop="1">Stop timer</button>'
        : '<button class="btn btn-tiny" type="button" data-timer-start="' + esc(c.id) + '" title="Time away from Claude Code: the bench, a call, a meeting">Start timer</button>') +
      (issue ? "" : '<button class="btn btn-tiny" type="button" data-link="' + esc(c.id) + '">Link issue</button>') +
      '<button class="btn btn-tiny" type="button" data-folder="' + esc(c.id) + '">' + (c.repo_path ? "Repo…" : "Pick repo…") + "</button>" +
      '<button class="btn btn-tiny" type="button" data-pin="' + esc(c.id) + '" data-value="' + (!c.pinned) + '">' + (c.pinned ? "Unpin" : "Pin") + "</button>" +
      '<button class="btn btn-tiny" type="button" data-archive="' + esc(c.id) + '">Archive</button>' +
      "</div>" +
      '<div class="desk-start-slot" data-start-slot="' + esc(c.id) + '">' + startNoteHtml(c.id) + "</div></div>";
  }

  // Sessions still waiting to be told their work item (embarch-desk decision 7).
  function renderWaiting() {
    var w = document.getElementById("desk-waiting");
    if (view.sessions_waiting) {
      w.hidden = false;
      w.textContent = view.sessions_waiting + " session" + (view.sessions_waiting === 1 ? "" : "s") + " waiting for a work item";
    } else {
      w.hidden = true;
    }
  }

  // The panel's form is built once each time the panel opens. A view after
  // that updates only what it owns, in place: the connectors table and the
  // chat setting. A name, a token or an ignore list being typed survives every
  // pushed view and a click on the chat setting, and focus stays where it was.
  var settingsBuilt = false;

  function renderSettings() {
    if (settingsEl.hidden || !view) { settingsBuilt = false; return; }
    if (!settingsBuilt) {
      settingsEl.innerHTML =
        '<div class="card-title">Connectors</div>' +
        '<table class="data-table"><thead><tr><th>Service</th><th>Account</th><th>Status</th><th></th></tr></thead><tbody id="desk-conn-rows"></tbody></table>' +
        '<div class="desk-form">' +
        '<select id="desk-conn-kind" class="desk-input"><option value="linear">Linear</option><option value="harvest">Harvest</option><option value="github">GitHub</option></select>' +
        '<input id="desk-conn-label" class="desk-input" type="text" placeholder="Name, e.g. the workspace" />' +
        '<input id="desk-conn-token" class="desk-input" type="password" placeholder="Token" autocomplete="off" />' +
        '<button class="btn btn-primary" id="desk-conn-add" type="button">Connect</button>' +
        '<button class="btn" id="desk-conn-mcp" type="button">Sign in through Linear MCP</button></div>' +
        '<p class="desk-help" id="desk-conn-signin" hidden></p>' +
        '<p class="desk-help">Linear: Settings → Security &amp; access → Personal API keys, one per workspace. ' +
        "A workspace that gives you no key, as a guest in a client's: type its name and sign in through Linear MCP instead (embarch-desk decision 68). " +
        "Harvest: id.getharvest.com/developers → Create new personal access token. " +
        "GitHub: nothing to do if you are logged in to <span class=\"mono\">gh</span>. " +
        "Tokens stay in <span class=\"mono\">~/.config/embarch-desk/connectors.toml</span>, owner-only.</p>" +
        '<div class="card-title" style="margin-top:18px;">Never tracked</div>' +
        '<p class="desk-help">Sessions under these folders make no time and are never asked for a work item — open-source work, the agent fleet.</p>' +
        '<textarea id="desk-ignore" class="desk-input desk-textarea" rows="3" spellcheck="false">' + esc((view.ignore || []).join("\n")) + "</textarea>" +
        '<div><button class="btn" id="desk-ignore-save" type="button">Save</button></div>' +
        '<div class="card-title" style="margin-top:18px;">Chat</div>' +
        '<label class="desk-check"><input id="desk-chat-panel" type="checkbox" /> Start work opens EmbArch\'s chat</label>' +
        '<p class="desk-help" id="desk-chat-help"></p>';
      settingsBuilt = true;
    }
    document.getElementById("desk-conn-rows").innerHTML = (view.connectors || []).map(function (c) {
      return '<tr><td>' + esc(c.kind) + "</td><td class=\"mono\">" + esc(c.label) + "</td><td>" +
        (c.ok ? '<span class="badge badge-success">ok</span> ' : '<span class="badge badge-danger">failing</span> ') +
        '<span class="desk-detail">' + esc(c.detail) + "</span></td><td>" +
        (c.label === "gh login" ? '<span class="desk-detail">your gh login</span>' :
          '<button class="btn-icon-danger btn" type="button" data-disconnect="' + esc(c.kind) + "/" + esc(c.label) + '">Remove</button>') +
        "</td></tr>";
    }).join("") || '<tr><td colspan="4" class="placeholder-note">No connectors yet.</td></tr>';
    renderChatSetting();
  }

  // The chat setting (chat decision 4), off until EmbArch's chat ships: the
  // box and its help, from the desk's view, on the element already there.
  function renderChatSetting() {
    var box = document.getElementById("desk-chat-panel");
    if (!box || !view) return;
    var chat = view.settings;
    box.checked = !!(chat && chat.chat_panel);
    box.disabled = !chat;
    document.getElementById("desk-chat-help").textContent = chat
      ? "Off: Start work opens Claude Code's panel with the first prompt typed in, and each session keeps Answer and its last reply. " +
        "On: the worktree's window starts an EmbArch chat with it, and each session is one line with Open chat or Jump."
      : "This desk has no chat setting — update embarch-desk.";
  }

  function renderTimer() {
    var t = view.timer;
    if (!t) { timerEl.hidden = true; return; }
    timerEl.hidden = false;
    timerEl.innerHTML = '<span class="desk-timer-dot"></span><span>Timer on <b>' + esc(t.title || t.item_id) + "</b> since " +
      esc(new Date(t.started_ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })) + " · " + hours(t.seconds / 3600) + "</span>" +
      '<button class="btn btn-tiny" type="button" data-timer-stop="1">Stop</button>';
  }

  // What agents asked to write. Nothing here has been sent: Send posts the
  // text as it stands in the box, Discard drops it (decision 15).
  //
  // A github_replies draft (embarch-desk EMB-173) is a batch of replies, one
  // box per review thread. Replies already posted (they carry a url) are shown
  // as links and are not editable; Send posts the rest. A fully sent draft
  // leaves the view, so its card is kept here as "Posted" until dismissed.
  var postedCards = [];   // [{id, repo, pr, urls}]
  function ghRepliesCard(d) {
    var rs = d.gh_replies || [];
    return '<div class="desk-draft" data-draft-id="' + esc(d.id) + '" data-draft-kind="github_replies">' +
      '<div class="desk-draft-head">Replies on <b>' + esc(d.repo) + "#" + esc(d.pr) + '</b> <span class="desk-detail">' +
      esc(new Date(d.created_ms).toLocaleString()) + "</span></div>" +
      rs.map(function (r) {
        var label = "Thread " + esc(r.comment_id);
        if (r.url) {
          return '<div class="desk-gh-reply desk-gh-posted" data-comment-id="' + esc(r.comment_id) + '"><label class="desk-detail">' + label +
            ' — posted: <a href="' + esc(r.url) + '" target="_blank" rel="noopener">' + esc(r.url) + "</a></label>" +
            '<div class="desk-detail">' + esc(r.body) + "</div></div>";
        }
        return '<div class="desk-gh-reply" data-comment-id="' + esc(r.comment_id) + '"><label class="desk-detail">' + label +
          ' — emptying the box drops this thread</label>' +
          '<textarea class="desk-input desk-textarea desk-gh-body" rows="3">' + esc(r.body) + "</textarea></div>";
      }).join("") +
      '<div class="desk-form"><button class="btn btn-primary btn-tiny" type="button" data-draft-send="' + esc(d.id) + '">Send</button>' +
      '<button class="btn btn-tiny" type="button" data-draft-discard="' + esc(d.id) + '">Discard</button></div></div>';
  }
  // The PATCH body for the card as edited: the full list, comment ids as
  // numbers, an already posted reply carried unchanged with its url.
  function ghRepliesPatch(d, box) {
    return { gh_replies: (d.gh_replies || []).map(function (r) {
      if (r.url) return { comment_id: r.comment_id, body: r.body, url: r.url };
      var el = box.querySelector('.desk-gh-reply[data-comment-id="' + CSS.escape(String(r.comment_id)) + '"] .desk-gh-body');
      return { comment_id: r.comment_id, body: el ? el.value : r.body };
    }) };
  }
  function renderDrafts() {
    var drafts = view.drafts || [];
    if (!drafts.length && !postedCards.length) { draftsEl.hidden = true; draftsEl.innerHTML = ""; return; }
    draftsEl.hidden = false;
    draftsEl.innerHTML = '<div class="card-title">Drafts from agents — nothing is sent until you press Send</div>' +
      postedCards.map(function (c) {
        return '<div class="desk-draft desk-draft-posted" data-posted-id="' + esc(c.id) + '"><div class="desk-draft-head">Posted on <b>' +
          esc(c.repo) + "#" + esc(c.pr) + "</b></div>" +
          c.urls.map(function (u) { return '<div><a href="' + esc(u) + '" target="_blank" rel="noopener">' + esc(u) + "</a></div>"; }).join("") +
          '<div class="desk-form"><button class="btn btn-tiny" type="button" data-posted-dismiss="' + esc(c.id) + '">Dismiss</button></div></div>';
      }).join("") +
      drafts.map(function (d) {
        if (d.kind === "github_replies") return ghRepliesCard(d);
        var replies = d.replies || [];
        var what = d.kind === "linear_issue" ? "New Linear issue in <b>" + esc(d.team_key) + "</b>"
          : d.kind === "linear_edit" ? "Change to <b>" + esc(d.issue_key) + "</b>"
          : (d.reply_to ? "Reply in a thread on <b>" : "Comment on <b>") + esc(d.issue_key) + "</b>" +
            (replies.length ? ", then " + replies.length + (replies.length === 1 ? " reply" : " replies") + " under it" : "");
        // An edit's title box and description box both stand for "leave as
        // it is" when empty (embarch-desk decision 75).
        var keep = d.kind === "linear_edit" ? " placeholder=\"empty keeps the current one\"" : "";
        return '<div class="desk-draft" data-draft-id="' + esc(d.id) + '">' +
          '<div class="desk-draft-head">' + what + ' <span class="desk-detail">' + esc(new Date(d.created_ms).toLocaleString()) + "</span></div>" +
          (d.kind === "linear_issue" || d.kind === "linear_edit" ? '<input class="desk-input desk-draft-title" type="text"' + keep + ' value="' + esc(d.title || "") + '" />' : "") +
          '<textarea class="desk-input desk-textarea desk-draft-body" rows="4"' + keep + ">" + esc(d.body) + "</textarea>" +
          replies.map(function (r) { return '<textarea class="desk-input desk-textarea desk-draft-reply" rows="3">' + esc(r) + "</textarea>"; }).join("") +
          '<div class="desk-form"><button class="btn btn-primary btn-tiny" type="button" data-draft-send="' + esc(d.id) + '">Send</button>' +
          '<button class="btn btn-tiny" type="button" data-draft-discard="' + esc(d.id) + '">Discard</button></div></div>';
      }).join("");
  }

  function renderHead() {
    var d = view.open_desk;
    document.getElementById("desk-head-name").textContent = d ? d.name : "no desk";
    document.getElementById("desk-edit").hidden = !d;
    var desks = view.desks || [];
    var keep = newDeskSel.value;
    newDeskSel.hidden = !desks.length;
    newDeskSel.innerHTML = '<option value="">desk for a standalone card…</option>' +
      desks.map(function (k) { return '<option value="' + esc(k.id) + '">' + esc(k.name) + "</option>"; }).join("") +
      '<option value="none">no desk</option>';
    newDeskSel.value = keep || (d ? d.id : "");
  }

  // ---------------------------------------------------------------- desk notes
  //
  // The shown desk's standing notes (embarch-desk decision 74): working
  // agreements for every session in the desk's repos, which the desk puts
  // into each session's context when it starts. Never a tile line, never part
  // of a Harvest note. The user writes them here and an agent through
  // desk_add_desk_note (badged "agent"); only this strip edits or deletes one.
  // The limits come with the view, and count as a session reads the notes:
  // the list it hears is the desk's used_chars against max_chars, and a note
  // is its text with each line break counting 3 against max_note_chars. A
  // note over that is refused here before it is sent, and nothing is cut; the
  // desk still checks it, and refuses one that takes the desk past max_chars
  // in its own words, shown where the note was typed. Every write reads the
  // view again.
  //
  // Every write goes to the desk the strip was drawn for, and only while the
  // view still shows that desk. A pushed view replaces `view` while a box here
  // has focus and leaves the strip as it was (`editing`), so a desk switched
  // elsewhere meanwhile would otherwise get a rule typed for the one on
  // screen (review M2). A write that finds the desk shown moved on draws the
  // tab again and writes nothing, and says so.
  var dnotesEl = document.getElementById("desk-dnotes");
  var dnotesList = document.getElementById("desk-dnotes-list");
  var dnotesNew = document.getElementById("desk-dnotes-new");
  var dnotesAdd = document.getElementById("desk-dnotes-add");
  var dnotesCount = document.getElementById("desk-dnotes-count");
  var dnotesLen = document.getElementById("desk-dnotes-len");
  var dnotesStatus = document.getElementById("desk-dnotes-status");
  var dnotesDesk;            // the desk the strip was last drawn for: every write goes to it
  var dnotesDeskName = "";
  var dnotesShown = null;    // the view's desk_notes the strip was drawn from, which its counts follow
  // The note in the inline editor, kept across pushed views: {desk, id, text,
  // error, gone}. Drawn only while its desk is the one on screen; `gone` once
  // the note has been deleted elsewhere, when the typed text stays with Add
  // again rather than vanishing.
  var dnoteEdit = null;
  var dnoteAdding = false;   // an add is on its way
  var dnotesAddTried = false;   // an Add is what found the desk had changed
  var dnotesMoveWarn = "";   // the desk-change warning on show: typing does not clear it, an Add does
  var DNOTE_GONE = "This note was deleted elsewhere. Add again keeps this text as a new note.";

  // A note's text as the desk keeps it (embarch-desk store.rs,
  // clean_desk_note): one kind of line ending, no trailing blanks, no blank
  // line, trimmed.
  // Rust's char::is_whitespace is the set the desk trims with, not
  // JavaScript's \s: it has U+0085 and not U+FEFF.
  var RUST_SPACE = "\\t\\n\\v\\f\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
  var RUST_TRIM_END = new RegExp("[" + RUST_SPACE + "]+$");
  var RUST_TRIM = new RegExp("^[" + RUST_SPACE + "]+|[" + RUST_SPACE + "]+$", "g");
  var RUST_BLANK = new RegExp("^[" + RUST_SPACE + "]*$");

  // Rust's str::lines splits on \n alone, here after the endings are made one.
  function cleanNote(s) {
    return String(s == null ? "" : s).replace(/\r\n?/g, "\n").split("\n")
      .map(function (l) { return l.replace(RUST_TRIM_END, ""); })
      .filter(function (l) { return !RUST_BLANK.test(l); }).join("\n").replace(RUST_TRIM, "");
  }

  // Its length as the desk counts it against max_note_chars: Unicode scalar
  // values, not UTF-16 units or bytes, and each line break 3, for the indent
  // that keeps the next line inside its item in the list a session hears.
  function noteLen(s) {
    var t = cleanNote(s);
    return Array.from(t).length + 2 * (t.split("\n").length - 1);
  }

  // What a new note takes of the desk's max_chars, as used_chars counts it:
  // its length, the item's "- " and the line break after it. (An agent's mark
  // is the desk's: no note this strip adds carries one, and an edit keeps it.)
  function newNoteCost(s) {
    var len = noteLen(s);
    return len ? len + 3 : 0;
  }

  function thousands(n) {
    return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }

  function tooLong(len, max) {
    return "A desk note holds at most " + thousands(max) + " characters, a line break counting 3; this one has " + thousands(len) + ".";
  }

  function findDeskNote(id) {
    var dn = view && view.desk_notes;
    return (dn && dn.notes || []).filter(function (n) { return n.id === id; })[0] || null;
  }

  function deskNameOf(id) {
    var d = (view.desks || []).filter(function (k) { return k.id === id; })[0] || (view.open_desk && view.open_desk.id === id ? view.open_desk : null);
    return d ? d.name : id;
  }

  function deskNotesPath(id) {
    return "/desks/" + encodeURIComponent(dnotesDesk) + "/notes" + (id ? "/" + encodeURIComponent(id) : "");
  }

  // The editor on screen: the one in dnoteEdit, when its desk is the strip's.
  function shownEdit() {
    return dnoteEdit && dnoteEdit.desk === dnotesDesk ? dnoteEdit : null;
  }

  // True, having drawn the tab again, when the view no longer shows the desk
  // the strip was drawn for. `what` names the write for the flash; the add
  // box says it beside its own text instead (renderDeskNotes).
  function deskMoved(what) {
    var dn = view && view.desk_notes;
    if (dn && dn.desk_id === dnotesDesk) return false;
    var from = dnotesDeskName;
    dnotesAddTried = what === "Add";
    render();
    dnotesAddTried = false;
    if (what && !(what === "Add" && dn)) {
      flash((dn ? "The desk shown changed from " + from + " to " + dnotesDeskName : "The desk " + from + " is no longer shown") +
        " before " + what + ", so nothing was written." + (what === "Save" ? " The edit is kept for when " + from + " is shown again." : ""), 15000);
    }
    return true;
  }

  // The editor's row; its length, its message and whether its button is on
  // are deskNoteCounts' to set, here and as it is typed.
  function editorRow(edit) {
    var act = edit.gone
      ? '<button class="btn btn-tiny btn-primary desk-dnote-go" type="button" data-dnote-readd="1">Add again</button>'
      : '<button class="btn btn-tiny btn-primary desk-dnote-go" type="button" data-dnote-save="' + esc(edit.id) + '">Save</button>';
    return '<li class="desk-dnote editing' + (edit.gone ? " gone" : "") + '" data-dnote="' + esc(edit.id) + '">' +
      '<textarea class="desk-input desk-textarea desk-dnote-edit" rows="2" aria-label="' + (edit.gone ? "The text of a deleted desk note" : "Edit the desk note") + '">' +
      esc(edit.text) + "</textarea>" +
      '<div class="desk-form">' + act + '<button class="btn btn-tiny" type="button" data-dnote-cancel="1">Cancel</button>' +
      '<span class="desk-detail desk-dnote-len"></span><span class="desk-detail desk-dnotes-err" role="status"></span></div></li>';
  }

  function deskNoteRow(n) {
    var edit = shownEdit();
    if (edit && !edit.gone && edit.id === n.id) return editorRow(edit);
    var agent = n.source === "agent"
      ? '<span class="badge badge-neutral desk-dnote-agent" title="Written by an agent' + (n.session_id ? " in session " + esc(n.session_id) : "") + '">agent</span>'
      : "";
    return '<li class="desk-dnote" data-dnote="' + esc(n.id) + '"><span class="desk-dnote-text">' + esc(n.text) + "</span>" + agent +
      '<span class="desk-dnote-acts"><button class="btn btn-tiny" type="button" data-dnote-edit="' + esc(n.id) + '">Edit</button>' +
      '<button class="btn btn-tiny desk-no" type="button" data-dnote-delete="' + esc(n.id) + '">Delete</button></span></li>';
  }

  function renderDeskNotes() {
    var dn = view.desk_notes;
    if (!dn) { dnotesEl.hidden = true; return; }
    if (dn.desk_id !== dnotesDesk) {
      // Another desk. What is in the add box stays, said to have been typed
      // for the one before, so Add is a choice made knowing it; an unsaved
      // edit waits for its own desk to be open again.
      var was = dnotesDeskName;
      dnotesDesk = dn.desk_id;
      dnotesDeskName = deskNameOf(dn.desk_id);
      dnotesMoveWarn = was && noteLen(dnotesNew.value)
        ? "The desk shown changed from " + was + " to " + dnotesDeskName + " while this was typed, " +
          (dnotesAddTried ? "so nothing was added. " : "and nothing has been added. ") + "Add puts it on " + dnotesDeskName + "."
        : "";
      dnotesStatus.textContent = dnotesMoveWarn;
    }
    dnotesShown = dn;
    var list = dn.notes || [];
    var edit = shownEdit();
    if (edit && !edit.gone && !findDeskNote(edit.id)) { edit.gone = true; edit.error = ""; }
    var rows = list.map(deskNoteRow);
    if (edit && edit.gone) rows.push(editorRow(edit));   // where Add again puts it: last
    dnotesEl.hidden = false;
    dnotesList.innerHTML = rows.length ? rows.join("")
      : '<li class="placeholder-note">No desk notes. A rule written here reaches every session in this desk\'s repos when it starts.</li>';
    deskNoteCounts();
  }

  // The running count: the desk's used_chars with the editor's text in place
  // of its note's (or added, for a note deleted elsewhere) and the add box's
  // added, against the desk's limit; and each box's own length against a
  // note's. All of it as the strip was drawn: a view pushed while a box has
  // focus is not on screen yet.
  function deskNoteCounts() {
    var dn = dnotesShown;
    if (!dn) return;
    var max = dn.max_note_chars;
    var typed = noteLen(dnotesNew.value);
    var used = dn.used_chars + newNoteCost(dnotesNew.value);
    var edit = shownEdit();
    var was = edit && !edit.gone && (dn.notes || []).filter(function (n) { return n.id === edit.id; })[0];
    if (was) used += noteLen(edit.text) - noteLen(was.text);
    else if (edit) used += newNoteCost(edit.text);
    dnotesCount.textContent = thousands(used) + " of " + thousands(dn.max_chars);
    dnotesCount.title = "Characters in this desk's notes, counting what is typed; a desk holds " + thousands(dn.max_chars);
    dnotesCount.classList.toggle("over", used > dn.max_chars);
    dnotesLen.textContent = typed ? thousands(typed) + " of " + thousands(max) : "";
    dnotesLen.classList.toggle("over", typed > max);
    dnotesAdd.disabled = dnoteAdding || !typed || typed > max;
    if (typed > max) dnotesStatus.textContent = tooLong(typed, max);
    var row = edit && dnotesList.querySelector("li.editing");
    if (row) {
      var len = noteLen(edit.text);
      var lenEl = row.querySelector(".desk-dnote-len");
      lenEl.textContent = thousands(len) + " of " + thousands(max);
      lenEl.classList.toggle("over", len > max);
      row.querySelector(".desk-dnote-go").disabled = !len || len > max;
      row.querySelector(".desk-dnotes-err").textContent = edit.error || (len > max ? tooLong(len, max) : edit.gone ? DNOTE_GONE : "");
    }
  }

  function addDeskNote() {
    if (!view || deskMoved("Add")) return;
    var max = view.desk_notes.max_note_chars;
    var text = dnotesNew.value;
    var len = noteLen(text);
    if (!len) return;
    if (len > max) { dnotesStatus.textContent = tooLong(len, max); return; }
    dnoteAdding = true;
    dnotesAdd.disabled = true;
    dnotesStatus.textContent = "";
    dnotesMoveWarn = "";
    api("POST", deskNotesPath(), { text: text }).then(function () {
      if (dnotesNew.value === text) dnotesNew.value = "";
      dnoteAdding = false;
      return load();
    }).catch(function (e) {
      dnoteAdding = false;
      dnotesStatus.textContent = e.message;
      deskNoteCounts();
    });
  }

  function openDeskNoteEditor(id) {
    if (deskMoved()) return;
    var n = findDeskNote(id);
    if (!n) { renderDeskNotes(); return; }
    dnoteEdit = { desk: dnotesDesk, id: n.id, text: n.text, error: "", gone: false };
    renderDeskNotes();
    var box = dnotesList.querySelector("li.editing textarea");
    if (box) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
  }

  // Save, or Add again for a note deleted elsewhere: the editor's text as it
  // stands, to the strip's desk.
  function sendDeskNoteEdit(btn) {
    var edit = shownEdit();
    if (!view || !edit || deskMoved(edit.gone ? "Add again" : "Save")) return;
    var len = noteLen(edit.text);
    if (!len || len > view.desk_notes.max_note_chars) return;
    btn.disabled = true;
    var call = edit.gone ? api("POST", deskNotesPath(), { text: edit.text }) : api("PATCH", deskNotesPath(edit.id), { text: edit.text });
    call.then(function () {
      if (dnoteEdit === edit) dnoteEdit = null;
      return load();
    }).catch(function (e) {
      if (dnoteEdit !== edit) return;
      // A 404 on Save is the note deleted elsewhere: its text stays, with
      // Add again; the view is read again so the list shows it gone.
      var gone = !edit.gone && e.status === 404;
      if (gone) { edit.gone = true; edit.error = ""; } else { edit.error = e.message; }
      renderDeskNotes();
      if (gone) load();
    });
  }

  function deleteDeskNote(id) {
    if (!view || deskMoved("Delete")) return;
    var n = findDeskNote(id);
    if (!n) { renderDeskNotes(); return; }
    var head = Array.from(n.text);
    var quote = head.slice(0, 60).join("") + (head.length > 60 ? "…" : "");
    if (!window.confirm("Delete the desk note \"" + quote + "\"? Sessions in this desk's repos stop getting it when they start.")) return;
    api("DELETE", deskNotesPath(id)).then(load).catch(function (e) { flash(e.message); });
  }

  // "Today's work": every work item with time, a line, bench activity or a
  // session that day, grouped by desk, the open one first — links out, what
  // was done, status and sessions. A picked date is fetched; today is pushed.
  var lastDay = null;

  function entryHtml(e) {
    var key = e.account_id + "/" + e.id;
    return '<li class="desk-entry" data-entry="' + esc(key) + '"><span class="desk-entry-hours">' + hours(e.hours) + "</span> " +
      '<span class="desk-detail">' + esc(e.task) + (e.running ? " · running" : "") + "</span> " +
      '<span class="desk-entry-notes">' + esc(e.notes) + "</span> " +
      '<button class="btn btn-tiny" type="button" data-entry-edit="' + esc(key) + '">Edit</button>' +
      '<button class="btn btn-tiny desk-no" type="button" data-entry-delete="' + esc(key) + '">Delete</button></li>';
  }

  function findEntry(key) {
    var out = null;
    ((lastDay && lastDay.groups) || []).forEach(function (g) {
      g.items.forEach(function (r) {
        (r.harvest_entries || []).forEach(function (e) { if (e.account_id + "/" + e.id === key) out = e; });
      });
    });
    return out;
  }

  function renderDay(day) {
    if (!day) return;
    lastDay = day;
    dayTotal.textContent = (day.groups || []).length
      ? "total " + hours(day.total_hours) + " · " + hours(day.logged_hours) + " in Harvest · " + hours(day.unsent_hours) + " unsent"
      : "";
    if (!pickedDay) dayDate.value = view.today;
    var groups = day.groups || [];
    if (!groups.length) {
      dayBody.innerHTML = '<p class="placeholder-note">Nothing recorded on ' + esc(dayLabel(day.date)) + ".</p>";
      return;
    }
    dayBody.innerHTML = groups.map(function (g) {
      return '<div class="desk-day-group"><div class="desk-day-desk">' + esc(g.name) + "</div>" + g.items.map(function (r) {
        var issue = r.issue;
        var title = issue
          ? '<a href="' + esc(issue.url) + '" target="_blank" rel="noopener" title="Open in Linear">' + esc(issue.key) + " · " + esc(r.title) + "</a>"
          : esc(r.title);
        var meta = [];
        if (issue && issue.state_name) meta.push('<span class="badge badge-neutral">' + esc(issue.state_name) + "</span>");
        (r.prs || []).forEach(function (pr) {
          meta.push('<a href="' + esc(pr.url) + '" target="_blank" rel="noopener" title="' + esc(pr.title) + '">' +
            esc(pr.repo.split("/").pop()) + "#" + esc(pr.number) + "</a>");
        });
        if (r.sessions) meta.push(r.sessions + " session" + (r.sessions === 1 ? "" : "s") + (r.live ? " (" + r.live + " live)" : ""));
        if (r.bench) meta.push(r.bench + " bench call" + (r.bench === 1 ? "" : "s") + (r.bench_failed ? ', <span style="color:var(--danger);">' + r.bench_failed + " failed</span>" : ""));
        if (r.logged_hours) meta.push('<span class="badge badge-success">' + hours(r.logged_hours) + " in Harvest</span>");
        if ((r.status === "open" || r.more) && r.hours > 0) meta.push('<span class="badge badge-warning">' + hours(r.hours) + " unsent</span>");
        if (r.status === "discarded") meta.push('<span class="badge badge-neutral">tile discarded</span>');
        if (r.status === "folded") meta.push('<span class="badge badge-neutral">folded into ' + esc(dayLabel(r.folded_into)) + "</span>");
        var lines = (r.lines || []).map(function (l) { return "<li>" + esc(l.text) + "</li>"; }).join("");
        var entries = (r.harvest_entries || []).map(entryHtml).join("");
        var shown = (r.logged_hours || 0) + (r.status === "open" || r.more ? (r.hours || 0) : 0);
        return '<div class="desk-day-row"><div class="desk-day-title">' + title + "</div>" +
          '<div class="desk-day-hours">' + hours(shown) + "</div>" +
          (entries ? '<ul class="desk-entries">' + entries + "</ul>" : "") +
          '<div class="desk-day-meta">' + meta.join(" ") + "</div>" +
          (lines ? '<ul class="desk-day-lines">' + lines + "</ul>" : "") +
          (r.note ? '<div class="desk-day-note">' + esc(r.note) + "</div>" : "") + "</div>";
      }).join("") + "</div>";
    }).join("");
  }

  // After an edit, read the day again from Harvest, and the cards with it.
  function refreshDay() {
    var date = pickedDay || (view && view.today);
    return api("GET", "/day/" + encodeURIComponent(date)).then(function (d) {
      if (!pickedDay && view) view.day = d;
      renderDay(d);
      return load();
    });
  }

  function loadDay(date) {
    pickedDay = date && date !== (view && view.today) ? date : null;
    if (!pickedDay) { renderDay(view && view.day); return; }
    api("GET", "/day/" + encodeURIComponent(pickedDay)).then(renderDay).catch(function (e) { flash(e.message); });
  }

  // ---------------------------------------------------------------- picking up an issue
  //
  // Start work prepares everything — the issue to In Progress, a worktree on
  // its branch, auto mode — and opens VS Code with the first prompt typed in.
  // The owner presses Enter: nothing documented submits a chat from outside.
  // With the chat setting on, the desk leaves the start in its mailbox for
  // the worktree's window instead and answers with no Claude Code prompt
  // link; the window's own chat takes it (chat decisions 11, 33).

  function pickupRow(i) {
    return '<div class="desk-pick"><a class="desk-key" href="' + esc(i.url) + '" target="_blank" rel="noopener">' + esc(i.key) + "</a>" +
      '<span class="desk-pick-title">' + esc(i.title) + "</span>" +
      '<span class="badge badge-neutral">' + esc(i.state || "") + "</span>" +
      '<button class="btn btn-tiny btn-primary" type="button" data-pick-start="' + esc(i.key) + '">Start work</button>' +
      '<button class="btn btn-tiny" type="button" data-pick-add="' + esc(i.key) + '">Add card</button></div>';
  }

  function loadPickup() {
    var q = pickupQ.value.trim();
    pickupBody.innerHTML = '<p class="placeholder-note">reading Linear…</p>';
    var call = q ? api("POST", "/linear/search", { query: q }) : api("GET", "/pickup");
    return call.then(function (r) {
      pickupTitle.textContent = q ? "Search" + (r.scope ? " in " + r.scope : "") : "Pick up — your open issues" + (r.scope ? " in " + r.scope : "") + " with no card on the board";
      var rows = (r.issues || []).filter(function (i) { return i.key; });
      pickupBody.innerHTML = rows.length ? rows.map(pickupRow).join("") : '<p class="placeholder-note">' + (q ? "Nothing matches." : "Every open issue of yours already has a card on the board.") + "</p>";
    }).catch(function (e) { pickupBody.innerHTML = '<p class="placeholder-note">' + esc(e.message) + "</p>"; });
  }

  function followLinks(folderUri, secondUri, delay) {
    window.location.href = folderUri;
    if (secondUri) setTimeout(function () { window.location.href = secondUri; }, delay);
  }

  // Start work's progress and answer also sit on the card whose button was
  // pressed, under that button: the flash is at the top of the tab, out of
  // sight of a card further down, so a failed start looked like nothing had
  // happened. Kept by item id, so the pushed views that rebuild every card
  // keep it too; the button stays disabled while the start is on its way.
  var startNotes = {};

  function startNoteHtml(id) {
    var n = startNotes[id];
    if (!n) return "";
    return '<p class="placeholder-note desk-start-note" role="status"' + (n.failed ? ' style="color:var(--danger);"' : "") + ">" + esc(n.text) + "</p>";
  }

  function setStartNote(id, note, ms) {
    if (note) startNotes[id] = note; else delete startNotes[id];
    Array.prototype.forEach.call(cardsEl.querySelectorAll(".desk-card[data-card]"), function (el) {
      if (el.getAttribute("data-card") !== id) return;
      var slot = el.querySelector("[data-start-slot]");
      if (slot) slot.innerHTML = startNoteHtml(id);
      var b = el.querySelector("[data-start]");
      if (b) b.disabled = !!(note && note.busy);
    });
    if (note && ms) setTimeout(function () { if (startNotes[id] === note) setStartNote(id, null); }, ms);
  }

  function startWork(itemId, btn) {
    if (btn) btn.disabled = true;
    var starting = "Starting work: moving the issue, making the worktree…";
    setStartNote(itemId, { text: starting, busy: true });
    flash(starting);
    return api("POST", "/items/" + encodeURIComponent(itemId) + "/start").then(function (r) {
      var msg = "Worktree " + r.worktree + " on " + r.branch + " (" + r.how + ")" + (r.moved_to ? "; issue moved to " + r.moved_to : "") +
        (r.claude_uri ? ". VS Code opens with the first prompt typed in — press Enter there." : ". VS Code opens the worktree, and its chat starts there.") +
        ((r.warnings || []).length ? " Note: " + r.warnings.join("; ") : "");
      setStartNote(itemId, { text: msg }, 8000);
      flash(msg);
      // The worktree's window first; the Claude panel opens in whichever
      // window has focus, so give the new one time to take it. No prompt
      // link: the folder is all there is to open.
      followLinks(r.folder_uri, r.claude_uri, 5000);
      loadPickup();
      return load();
    }).catch(function (e) {
      var failed = "Start work failed: " + e.message;
      setStartNote(itemId, { text: failed, failed: true }, 30000);
      flash(failed, 30000);
    }).then(function () { if (btn) btn.disabled = false; });
  }

  // ---------------------------------------------------------------- the desk form
  var formData = { projects: null, teams: null, targets: null, repos: null };

  function loadFormData() {
    var jobs = [];
    if (!formData.projects) jobs.push(api("GET", "/linear/projects").then(function (r) { formData.projects = r.projects || []; }).catch(function () { formData.projects = []; }));
    if (!formData.teams) jobs.push(api("GET", "/linear/teams").then(function (r) { formData.teams = r.teams || []; }).catch(function () { formData.teams = []; }));
    if (!formData.targets) jobs.push(api("GET", "/harvest/targets").then(function (r) { formData.targets = r.targets || []; }).catch(function () { formData.targets = []; }));
    if (!formData.repos) jobs.push(api("GET", "/github/repos").then(function (r) { formData.repos = r.repos || []; }).catch(function () { formData.repos = []; }));
    return Promise.all(jobs);
  }

  function linearOptions(cur) {
    // A desk binds one Linear project, or a whole team when the client's work
    // spans several of its projects.
    var opts = ['<option value="">— no Linear —</option>'];
    // Every team, a new client's with no project yet included (embarch-desk
    // decision 34); a project's teams still count if the team list failed.
    var teams = {};
    (formData.teams || []).forEach(function (t) { teams[t.account + "|" + t.id] = { account: t.account, team: t }; });
    (formData.projects || []).forEach(function (p) {
      (p.teams || []).forEach(function (t) {
        var k = p.account + "|" + t.id;
        if (!teams[k]) teams[k] = { account: p.account, team: t };
      });
    });
    var byKey = function (k) { return teams[k].account + "|" + teams[k].team.key; };
    Object.keys(teams).sort(function (a, b) { return byKey(a) < byKey(b) ? -1 : byKey(a) > byKey(b) ? 1 : 0; }).forEach(function (k) {
      var x = teams[k];
      var v = JSON.stringify({ account: x.account, project_id: "", project_name: "", team_id: x.team.id, team_key: x.team.key });
      var sel = cur && !cur.project_id && cur.team_id === x.team.id;
      opts.push('<option value="' + esc(v) + '"' + (sel ? " selected" : "") + ">Whole team " + esc(x.team.key) + " · " + esc(x.team.name) + " (" + esc(x.account) + ")</option>");
    });
    (formData.projects || []).forEach(function (p) {
      var t = (p.teams || [])[0] || {};
      var v = JSON.stringify({ account: p.account, project_id: p.id, project_name: p.name, team_id: t.id || "", team_key: t.key || "" });
      var sel = cur && cur.project_id === p.id;
      opts.push('<option value="' + esc(v) + '"' + (sel ? " selected" : "") + ">" + esc(t.key || "?") + " · " + esc(p.name) + " — " + esc(p.state || "") + " (" + esc(p.account) + ")</option>");
    });
    return opts.join("");
  }

  function harvestOptions(cur) {
    return '<option value="">— no Harvest default —</option>' + (formData.targets || []).map(function (x) {
      var v = JSON.stringify({ account_id: x.account_id, project_id: x.project_id, task_id: x.task_id, label: targetLabel(x) });
      var sel = cur && cur.project_id === x.project_id && cur.task_id === x.task_id;
      return '<option value="' + esc(v) + '"' + (sel ? " selected" : "") + ">" + esc(targetLabel(x)) + "</option>";
    }).join("");
  }

  function openForm(id) {
    var d = id ? (view.desks || []).filter(function (k) { return k.id === id; })[0] : null;
    formEl.hidden = false;
    formBackdrop.hidden = false;
    formEl.innerHTML = '<div class="card-title">' + (d ? "Edit the desk " + esc(d.name) : "New desk") + '</div><p class="placeholder-note">reading Linear, Harvest and GitHub…</p>';
    loadFormData().then(function () {
      formEl.innerHTML =
        '<div class="card-title"><span>' + (d ? "Edit the desk " + esc(d.name) : "New desk — one per project") + '</span>' +
        '<button class="btn btn-tiny" type="button" data-form-close="1">Close</button></div>' +
        '<div class="desk-form-grid">' +
        '<div><div class="desk-label">Name</div><input id="df-name" class="desk-input" type="text" value="' + esc(d ? d.name : "") + '" placeholder="The client or project" /></div>' +
        '<div><div class="desk-label">Linear — one project, or the whole team</div><select id="df-linear" class="desk-input">' + linearOptions(d && d.linear) + "</select></div>" +
        '<div><div class="desk-label">Harvest project and task (Intercreate)</div><select id="df-harvest" class="desk-input">' + harvestOptions(d && d.harvest) + "</select></div>" +
        '<div><div class="desk-label">Firmware repo folder</div><input id="df-repo" class="desk-input mono" type="text" value="' + esc(d ? (d.firmware_repos || [])[0] || "" : (view.open_desk ? "" : "")) + '" placeholder="/home/you/src/client-fw" /></div>' +
        '<div><div class="desk-label">GitHub repos (owner/repo, one per line)</div><textarea id="df-github" class="desk-input desk-textarea" rows="3" list="df-github-list" spellcheck="false">' + esc(d ? (d.github_repos || []).join("\n") : "") + "</textarea>" +
        '<div class="desk-detail">yours, most recently pushed: ' + esc((formData.repos || []).slice(0, 8).join(", ")) + "</div></div>" +
        '<div><div class="desk-label">Saved bench (Topology) — optional</div><input id="df-bench" class="desk-input" type="text" value="' + esc(d && d.bench ? d.bench : "") + '" placeholder="the saved bench\'s name in that repo" /></div>' +
        "</div>" +
        '<div class="desk-dialog-actions"><span class="desk-detail" id="df-status"></span><span style="flex:1"></span>' +
        (d ? '<button class="btn desk-no-big" type="button" data-form-delete="' + esc(d.id) + '">Delete desk</button>' : "") +
        '<button class="btn btn-primary" type="button" data-form-save="' + esc(d ? d.id : "") + '">' + (d ? "Save" : "Create and open") + "</button></div>";
    });
  }

  function closeForm() {
    formEl.hidden = true;
    formBackdrop.hidden = true;
  }

  function saveForm(id) {
    var status = document.getElementById("df-status");
    var parse = function (sel) { var v = document.getElementById(sel).value; return v ? JSON.parse(v) : null; };
    var repo = document.getElementById("df-repo").value.trim();
    var body = {
      id: id || null,
      name: document.getElementById("df-name").value.trim(),
      linear: parse("df-linear"),
      harvest: parse("df-harvest"),
      firmware_repos: repo ? [repo] : [],
      github_repos: document.getElementById("df-github").value.split(/[\n,]/).map(function (x) { return x.trim(); }).filter(Boolean),
      bench: document.getElementById("df-bench").value.trim() || null,
    };
    status.textContent = "saving…";
    api("POST", "/desks", body).then(function (r) {
      closeForm();
      if (!id) {
        // A new desk is shown: that is what making one is for.
        return api("POST", "/open", { desk: r.id }).then(function () {
          document.dispatchEvent(new CustomEvent("embarch:desk-switched"));
        });
      }
    }).then(function () { return load(); }).catch(function (e) { status.textContent = e.message; });
  }

  function renderCards() {
    var cards = view.cards || [];
    cardsEl.innerHTML = cards.length ? cards.map(cardHtml).join("") :
      '<div class="card desk-empty"><div class="card-title">No work items yet</div>' +
      '<p class="placeholder-note">' + (view.open_desk
        ? "Add a card from a Linear issue key above, or start a Claude Code session in this desk's repos and answer which work item it is."
        : "Show a desk with Switch…, or make one with New desk.") + "</p></div>";
    readNotes(cards);
    markLinkedCard();
  }

  // `#desk?item=<work item id>` (embarch-ui decision 58): the chat panel's
  // link to the card a step touched. The card is scrolled to once and marked
  // until the reader clicks or types — marked again after every render in
  // between, because a pushed view rebuilds every card. An id no card here
  // carries (archived, or on another desk) leaves the tab as it is and says
  // so in one line. The id is compared with each card's attribute, never put
  // into a selector or into markup.
  var linkItem = null;
  var linkScrolled = false;

  function markLinkedCard() {
    var found = null;
    Array.prototype.forEach.call(cardsEl.querySelectorAll(".desk-card[data-card]"), function (el) {
      var on = linkItem != null && el.getAttribute("data-card") === linkItem;
      el.classList.toggle("link-focus", on);
      if (on) found = el;
    });
    if (linkItem == null || !view) return;
    if (found) {
      if (!linkScrolled) { linkScrolled = true; found.scrollIntoView({ block: "center" }); }
      routeNote(null);
    } else {
      routeNote("No card for work item " + linkItem + " on this desk: it is archived, or on another desk.");
    }
  }

  function routeNote(text) {
    document.dispatchEvent(new CustomEvent("embarch:route-note", { detail: { text: text } }));
  }

  function render() {
    if (!view) return;
    renderWaiting();
    renderHead();
    renderDeskNotes();
    renderHand();
    if (!pickedDay) renderDay(view.day);
    var openId = view.open_desk ? view.open_desk.id : null;
    if (openId !== pickupDesk) { pickupDesk = openId; loadPickup(); }
    if (openId !== lastOpenId || lastOpenId === undefined) {
      lastOpenId = openId;
      document.dispatchEvent(new CustomEvent("embarch:desk", { detail: { desk: view.open_desk } }));
    }
    renderTimer();
    renderDrafts();
    renderCards();
    renderSettings();
    loadPromptu();
    if (openTileId) renderDialog();
  }

  function load() {
    return api("GET", "/view").then(function (v) {
      view = v;
      if (unreachable) showError(null);
      render();
    }).catch(function (e) {
      showError(e.status === 503 ? e.message : "Could not reach embarch-desk: " + e.message);
      unreachable = true;
    });
  }

  // ---------------------------------------------------------------- Promptu

  // The weekly sheet (embarch-desk decision 65, embarch-promptu contract §10).
  // The bar button shows only while GET /promptu says lines are open; the panel
  // is drawn from GET /promptu/sheet. Marks, the feel line and Apply are the
  // owner's clicks; every call goes through the desk's own routes, and a
  // refusal is shown in the desk's words with the panel left usable.
  var promptuBtn = document.getElementById("desk-promptu");
  var promptuEl = document.getElementById("desk-promptu-panel");
  var promptuSummary = null;   // GET /promptu
  var promptuSheet = null;     // GET /promptu/sheet
  var promptuNotes = {};       // line id -> note text typed, kept across a redraw
  var promptuMsg = "";         // the last refusal, in the desk's words
  var promptuResult = null;    // the last Apply's per-line results
  var promptuBusy = false;
  var promptuLoading = false;

  function promptuOpen() { return !promptuEl.hidden; }

  function loadPromptu() {
    if (promptuLoading) return;
    promptuLoading = true;
    api("GET", "/promptu").then(function (j) { promptuSummary = j; }).catch(function () { promptuSummary = null; })
      .then(function () { promptuLoading = false; renderPromptuBar(); });
  }

  function renderPromptuBar() {
    var open = promptuSummary && Number(promptuSummary.open) > 0 ? Number(promptuSummary.open) : 0;
    if (!open && !promptuOpen()) { promptuBtn.hidden = true; return; }
    promptuBtn.hidden = false;
    var week = (promptuSummary && promptuSummary.week) || (promptuSheet && promptuSheet.week) || "";
    promptuBtn.textContent = "Promptu" + (week ? " · " + week : "") + " · " + open + " waiting";
    promptuBtn.setAttribute("aria-expanded", promptuOpen() ? "true" : "false");
  }

  function promptuCall(method, path, body) {
    promptuMsg = "";
    return api(method, path, body).catch(function (e) { promptuMsg = e.message; throw e; });
  }

  function loadSheet() {
    return promptuCall("GET", "/promptu/sheet").then(function (j) {
      promptuSheet = j.sheet || j;
    }).catch(function () {}).then(renderPromptu);
  }

  function statusNote(v) { return v == null ? '<span class="desk-detail">no data</span>' : esc(v); }

  function cutLine(g, l) { return g.cut || l.verdict === "cut" || l.status === "cut"; }

  function approvable(sheet) {
    var n = 0;
    (sheet.groups || []).forEach(function (g) {
      (g.lines || []).forEach(function (l) {
        if ((l.status === "open" || l.status === "failed") && !cutLine(g, l) && l.kind !== "external" && l.kind !== "no-change") n++;
      });
    });
    return n;
  }

  function renderPromptu() {
    renderPromptuBar();
    if (!promptuOpen()) return;
    var sh = promptuSheet;
    var html = '<div class="card-title"><span>Promptu' + (sh && sh.week ? " · " + esc(sh.week) : "") + '</span>' +
      '<button class="btn btn-tiny" type="button" data-pr-close="1" style="margin-left:auto;">Close</button></div>';
    if (promptuMsg) html += '<p class="pr-err" id="desk-promptu-error" role="alert">' + esc(promptuMsg) + "</p>";
    if (!sh) { promptuEl.innerHTML = html + '<p class="desk-help">No sheet to show.</p>'; return; }
    var nums = sh.numbers || [];
    if (nums.length) {
      html += '<table class="data-table pr-numbers"><thead><tr><th>Check</th><th>Value</th><th>Baseline</th><th>Target</th></tr></thead><tbody>' +
        nums.map(function (n) {
          return "<tr><td>" + esc(n.check) + "</td><td>" + statusNote(n.value) + "</td><td>" + statusNote(n.baseline) + "</td><td>" + statusNote(n.target) + "</td></tr>";
        }).join("") + "</tbody></table>";
    } else {
      html += '<p class="desk-help">The week measured no numbers.</p>';
    }
    (sh.groups || []).forEach(function (g) {
      var lines = g.lines || [];
      html += '<div class="pr-group" data-group="' + esc(g.id) + '"><div class="pr-group-head"><span class="pr-title">' + esc(g.title) +
        '</span><span class="desk-detail">' + lines.length + " line" + (lines.length === 1 ? "" : "s") + (g.cut ? " · cut" : "") + "</span>" +
        '<button class="btn btn-tiny" type="button" data-pr-mark="cut" data-pr-id="' + esc(g.id) + '" title="Cut every line in this group">✕ group</button></div>';
      lines.forEach(function (l) {
        var cut = cutLine(g, l);
        var note = promptuNotes[l.id] != null ? promptuNotes[l.id] : (l.note || "");
        html += '<div class="pr-line' + (cut ? " cut" : "") + '" data-line="' + esc(l.id) + '">' +
          '<button class="btn btn-tiny" type="button" data-pr-mark="approve" data-pr-id="' + esc(l.id) + '" title="Keep this line">✓</button>' +
          '<button class="btn btn-tiny" type="button" data-pr-mark="cut" data-pr-id="' + esc(l.id) + '" title="Cut this line">✕</button>' +
          '<div class="pr-text"><span class="badge badge-neutral">' + esc(l.kind) + "</span> " + esc(l.text) +
          ' <span class="badge badge-neutral pr-status">' + esc(l.status) + "</span>" +
          (l.error ? '<div class="pr-err">' + esc(l.error) + "</div>" : "") + "</div>" +
          '<input class="desk-input pr-note" type="text" data-pr-note="' + esc(l.id) + '" placeholder="Note" value="' + esc(note) + '" />' +
          "</div>";
      });
      html += "</div>";
    });
    html += '<div class="pr-feel"><span class="desk-detail">This week felt</span>' +
      ["better", "same", "worse"].map(function (f) {
        return '<button class="btn btn-tiny' + (sh.feel === f ? " on" : "") + '" type="button" data-pr-feel="' + f + '">' + f + "</button>";
      }).join("") + '<button class="btn btn-primary" type="button" id="desk-promptu-apply" style="margin-left:auto;"' +
      (promptuBusy ? " disabled" : "") + ">Apply ✓ (" + approvable(sh) + ")</button></div>";
    if (promptuResult) {
      html += '<div class="pr-result" id="desk-promptu-result">' + (promptuResult.lines || []).map(function (r) {
        return '<div data-result="' + esc(r.id) + '">' + esc(r.id) + " · " + esc(r.status) +
          (r.error ? ' · <span class="pr-err">' + esc(r.error) + "</span>" : "") + "</div>";
      }).join("") + "</div>";
    }
    promptuEl.innerHTML = html;
  }

  function promptuMark(id, verdict) {
    var body = { verdict: verdict };
    var inp = promptuEl.querySelector('[data-pr-note="' + id + '"]');
    if (inp && inp.value.trim()) body.note = inp.value.trim();
    promptuCall("POST", "/promptu/sheet/" + encodeURIComponent(promptuSheet.week) + "/" + encodeURIComponent(id), body)
      .then(function () { delete promptuNotes[id]; return loadSheet(); })
      .catch(renderPromptu).then(loadPromptu);
  }

  promptuBtn.addEventListener("click", function () {
    if (promptuOpen()) { promptuEl.hidden = true; renderPromptuBar(); return; }
    promptuEl.hidden = false;
    promptuResult = null;
    promptuMsg = "";
    renderPromptu();
    loadSheet();
  });

  promptuEl.addEventListener("input", function (ev) {
    var id = ev.target.getAttribute && ev.target.getAttribute("data-pr-note");
    if (id) promptuNotes[id] = ev.target.value;
  });

  promptuEl.addEventListener("click", function (ev) {
    var t = ev.target.closest("button");
    if (!t || !promptuSheet && !t.hasAttribute("data-pr-close")) return;
    if (t.hasAttribute("data-pr-close")) { promptuEl.hidden = true; renderPromptuBar(); return; }
    if (t.hasAttribute("data-pr-mark")) { promptuMark(t.getAttribute("data-pr-id"), t.getAttribute("data-pr-mark")); return; }
    if (t.hasAttribute("data-pr-feel")) {
      promptuCall("POST", "/promptu/feel/" + encodeURIComponent(promptuSheet.week), { feel: t.getAttribute("data-pr-feel") })
        .then(loadSheet).catch(renderPromptu);
      return;
    }
    if (t.id === "desk-promptu-apply") {
      promptuBusy = true;
      renderPromptu();
      promptuCall("POST", "/promptu/apply/" + encodeURIComponent(promptuSheet.week))
        .then(function (r) { promptuResult = r; return loadSheet(); })
        .catch(function () {}).then(function () { promptuBusy = false; renderPromptu(); loadPromptu(); });
    }
  });

  // ---------------------------------------------------------------- the tile dialog

  function findTile(id) {
    return (view.hand || []).filter(function (t) { return t.id === id; })[0] || null;
  }

  function targetLabel(t) {
    return (t.client_name ? t.client_name + " / " : "") + t.project_name + " / " + t.task_name;
  }

  function renderDialog() {
    var t = findTile(openTileId);
    if (!t) { closeDialog(); return; }
    var h = t.harvest;
    // A later tile of the same item can take this one's time and lines:
    // one Harvest entry, dated that day (embarch-desk decision 58).
    var later = t.more ? null : (view.hand || []).filter(function (x) { return x.item_id === t.item_id && x.date > t.date && !x.more; })
      .sort(function (a, b) { return a.date < b.date ? 1 : -1; })[0];
    var options = '<option value="">— pick, or Polish to have Claude guess —</option>';
    if (targets) {
      options += targets.map(function (x) {
        var v = x.account_id + ":" + x.project_id + ":" + x.task_id;
        var sel = h && h.account_id === x.account_id && h.project_id === x.project_id && h.task_id === x.task_id;
        return '<option value="' + v + '"' + (sel ? " selected" : "") + ">" + esc(targetLabel(x)) + "</option>";
      }).join("");
    } else if (h) {
      options += '<option value="' + h.account_id + ":" + h.project_id + ":" + h.task_id + '" selected>' + esc(h.label) + "</option>";
    }
    var move = moveOpen && !t.more ? moveForm(t) : "";
    dialogEl.innerHTML =
      '<div class="card-title"><span>' + esc(t.key ? t.key + " · " : "") + esc(t.item_title) + " — " + esc(dayLabel(t.date)) + '</span>' +
      '<button class="btn btn-tiny" type="button" id="desk-dialog-close">Close</button></div>' +
      '<div class="desk-dialog-grid">' +
      "<div><div class=\"desk-label\">Lines</div><ul class=\"desk-lines\">" +
      ((t.lines || []).map(function (l) {
        return '<li><span class="desk-line-src">' + esc(l.source) + "</span> " + esc(l.text) + "</li>";
      }).join("") || '<li class="placeholder-note">No lines yet. Commits land here by themselves; sessions add milestones.</li>') +
      '</ul><div class="desk-form"><input id="desk-line" class="desk-input" type="text" placeholder="Add a line yourself" />' +
      '<button class="btn btn-tiny" type="button" id="desk-line-add">Add</button></div></div>' +
      "<div>" +
      (t.more
        ? '<div class="desk-label">Hours to add <span class="desk-detail">(' + hours(t.computed_hours) + " since it was sent; the entry holds " + hours(t.entry_hours) + ")</span></div>"
        : '<div class="desk-label">Hours <span class="desk-detail">(captured ' + hours(t.computed_hours) + ")</span></div>") +
      '<input id="desk-hours" class="desk-input" type="number" min="0" max="24" step="0.25" value="' + esc(t.hours) + '" data-orig="' + esc(t.hours) + '" data-computed="' + esc(t.computed_hours) + '" />' +
      '<button class="btn btn-tiny" type="button" id="desk-hours-computed" title="Stop overriding: the tile goes back to the hours the desk computes">Use computed</button>' +
      (t.more
        ? '<div class="desk-label">Harvest entry</div><div class="desk-detail">' + esc(h ? h.label : "") + "</div>" +
          '<div class="desk-label">Sent note</div><div class="desk-detail">' + esc(t.sent_note || "") + "</div>" +
          '<div class="desk-label">Entry note</div>' +
          '<textarea id="desk-note" class="desk-input desk-textarea" rows="4" placeholder="Polish drafts the whole entry\'s note. Left empty, the sent note stays with the new lines appended">' + esc(t.note || "") + "</textarea>"
        : '<div class="desk-label">Harvest project and task</div>' +
          '<select id="desk-target" class="desk-input">' + options + "</select>" +
          '<div class="desk-label">Note</div>' +
          '<textarea id="desk-note" class="desk-input desk-textarea" rows="4" placeholder="Polish drafts this from the lines">' + esc(t.note || "") + "</textarea>") +
      "</div></div>" + move +
      '<div class="desk-dialog-actions">' +
      '<button class="btn" type="button" id="desk-polish">Polish with Claude</button>' +
      '<span class="desk-detail" id="desk-dialog-status"></span>' +
      '<span style="flex:1"></span>' +
      (t.more || moveOpen ? "" : '<button class="btn" type="button" id="desk-move-open" title="Give part of this tile\'s hours, and lines, to another work item\'s tile on the same day">Move hours…</button>') +
      (later ? '<button class="btn" type="button" id="desk-fold" data-into="' + esc(later.date) + '" title="Its time and lines join ' +
        esc(dayLabel(later.date)) + '\'s tile, sent as one Harvest entry dated that day">Fold into ' + esc(dayLabel(later.date)) + "</button>" : "") +
      '<button class="btn" type="button" id="desk-save">Save</button>' +
      '<button class="btn desk-no-big" type="button" id="desk-discard-big">✕ Discard</button>' +
      '<button class="btn btn-primary" type="button" id="desk-approve-big">' + (t.more ? "✓ Add to the entry" : "✓ Add to Harvest") + "</button>" +
      "</div>";
  }

  // Move hours (embarch-desk decision 92): part of this tile's hours, and the
  // lines picked, go to another item's tile on the same day; both stay open.
  // The target is any card or hand tile's item, or an issue key typed in.
  function moveForm(t) {
    var seen = {};
    var opts = [];
    function add(id, key, title) {
      if (!id || id === t.item_id || seen[id]) return;
      seen[id] = true;
      opts.push('<option value="' + esc(key || id) + '">' + esc(title || "") + "</option>");
    }
    (view.cards || []).forEach(function (c) { add(c.id, c.issue && c.issue.key, c.title); });
    (view.hand || []).forEach(function (x) { add(x.item_id, x.key, x.item_title); });
    var lines = (t.lines || []).map(function (l) {
      return '<li><label><input type="checkbox" class="desk-move-line" value="' + esc(l.id) + '" /> ' + esc(l.text) + "</label></li>";
    }).join("");
    return '<div class="desk-move">' +
      '<div class="desk-label">Move hours to another work item on ' + esc(dayLabel(t.date)) +
      ' <span class="desk-detail">(this tile proposes ' + hours(t.hours) + "; both tiles wait for ✓)</span></div>" +
      '<div class="desk-form">' +
      '<input id="desk-move-to" class="desk-input" type="text" list="desk-move-items" placeholder="Issue key or card" />' +
      '<datalist id="desk-move-items">' + opts.join("") + "</datalist>" +
      '<input id="desk-move-hours" class="desk-input desk-move-hours" type="number" min="0" max="' + esc(t.hours) + '" step="0.25" placeholder="hours" />' +
      '<button class="btn btn-primary btn-tiny" type="button" id="desk-move-go">Move</button>' +
      '<button class="btn btn-tiny" type="button" id="desk-move-cancel">Cancel</button>' +
      "</div>" +
      (lines ? '<div class="desk-label">Lines that go with them</div><ul class="desk-lines">' + lines + "</ul>" : "") +
      "</div>";
  }

  function moveHours(id) {
    var to = document.getElementById("desk-move-to").value.trim();
    var h = document.getElementById("desk-move-hours").value;
    var lines = Array.prototype.map.call(dialogEl.querySelectorAll(".desk-move-line:checked"), function (el) { return el.value; });
    if (!to) { setDialogStatus("Name the work item that takes the hours."); return; }
    // The dialog's own edits are saved first, as Polish and Add line do.
    dialogPatch().then(function () {
      return api("POST", "/tiles/" + encodeURIComponent(id) + "/move", { to_item: to, hours: h === "" ? 0 : Number(h), lines: lines });
    }).then(function () {
      moveOpen = false;
      return load();
    }).then(function () {
      setDialogStatus("Moved " + hours(h === "" ? 0 : Number(h)) + (lines.length ? " and " + lines.length + " line(s)" : "") + " to " + to + ".");
    }).catch(function (e) { setDialogStatus(e.message); });
  }

  function openDialog(id) {
    openTileId = id;
    moveOpen = false;
    dialogEl.hidden = false;
    backdropEl.hidden = false;
    renderDialog();
    if (!targets) {
      api("GET", "/harvest/targets").then(function (r) {
        targets = r.targets || [];
        if (openTileId === id) renderDialog();
      }).catch(function (e) { setDialogStatus(e.message); });
    }
  }

  function closeDialog() {
    openTileId = null;
    dialogEl.hidden = true;
    backdropEl.hidden = true;
  }

  function setDialogStatus(msg) {
    var el = document.getElementById("desk-dialog-status");
    if (el) el.textContent = msg || "";
  }

  function dialogPatch() {
    var body = {};
    var note = document.getElementById("desk-note");
    var hoursEl = document.getElementById("desk-hours");
    var target = document.getElementById("desk-target");
    if (note) body.note = note.value;
    // Hours go only when a person changed them (desk decision 61): the
    // prefill is not a typed value. "Use computed" sends null to clear.
    if (hoursEl) {
      if (hoursEl.dataset.clear === "1") body.hours = null;
      else if (hoursEl.value !== "" && hoursEl.value !== hoursEl.dataset.orig) body.hours = Number(hoursEl.value);
    }
    if (target && target.value) {
      var p = target.value.split(":").map(Number);
      var opt = target.options[target.selectedIndex];
      body.harvest = { account_id: p[0], project_id: p[1], task_id: p[2], label: opt ? opt.textContent : "" };
    }
    return api("PATCH", "/tiles/" + encodeURIComponent(openTileId), body);
  }

  // ---------------------------------------------------------------- actions

  function approve(id, fromDialog) {
    var found = findTile(id);
    if (!found) return;
    // A tile nobody has looked at has no note and no project: open it rather
    // than send a guess the user never saw.
    if (!fromDialog && !(found.harvest && found.note)) { openDialog(id); return; }
    var step = fromDialog ? dialogPatch() : Promise.resolve();
    step.then(function () {
      return api("POST", "/tiles/" + encodeURIComponent(id) + "/approve");
    }).then(function (r) {
      closeDialog();
      flash(r.entry_hours ? "Added " + hours(r.hours) + " to the Harvest entry, now " + hours(r.entry_hours) + "." : "Added to Harvest: " + hours(r.hours) + ".");
      return play(id, "sent").then(load);
    }).catch(function (e) {
      if (fromDialog) setDialogStatus(e.message); else flash(e.message);
    });
  }

  function discard(id) {
    var t = findTile(id);
    var ask = t && t.more ? "Drop the time since this tile was sent? The Harvest entry stays as it is." : "Discard this tile? Its time will not reach Harvest.";
    if (!window.confirm(ask)) return;
    api("POST", "/tiles/" + encodeURIComponent(id) + "/discard").then(function () {
      closeDialog();
      return play(id, "dropped").then(load);
    }).catch(function (e) { flash(e.message); });
  }

  function pickFolder(itemId) {
    var c = (view.cards || []).filter(function (x) { return x.id === itemId; })[0];
    var p = window.prompt("The work item's repo folder on this machine (absolute path):", (c && c.repo_path) || "");
    if (!p) return Promise.reject(new Error("no folder picked"));
    return api("POST", "/items/" + encodeURIComponent(itemId) + "/link", { repo_path: p.trim() });
  }

  function launch(itemId) {
    api("POST", "/items/" + encodeURIComponent(itemId) + "/launch").catch(function (e) {
      if (e.status !== 409) throw e;
      return pickFolder(itemId).then(function () {
        return api("POST", "/items/" + encodeURIComponent(itemId) + "/launch");
      });
    }).then(function (r) {
      // The folder first; the Claude panel opens in whichever window has
      // focus, so give the new window time to take it.
      window.location.href = r.folder_uri;
      setTimeout(function () { window.location.href = r.claude_uri; }, 4000);
      flash("Opening " + r.repo + " — the first Claude Code session there in the next 10 minutes lands on this card.");
      load();
    }).catch(function (e) { if (e.message !== "no folder picked") flash(e.message); });
  }

  // A Linear sign-in through its MCP server (embarch-desk decision 68): the
  // link opens in a new tab, and stays here in case the browser blocked it,
  // until the desk says the browser came back. The desk drops a sign-in after
  // 10 minutes, and its 404 ends the wait.
  function waitForSignIn(state, url, label, button) {
    var line = document.getElementById("desk-conn-signin");
    if (line) {
      line.hidden = false;
      line.innerHTML = 'Waiting for the sign-in: <a href="' + esc(url) + '" target="_blank" rel="noopener">open Linear</a> and pick the workspace for ' + esc(label) + ".";
    }
    function done(msg) {
      var l = document.getElementById("desk-conn-signin");
      if (l) l.hidden = true;
      button.disabled = false;
      flash(msg);
    }
    var stream = new EventSource("/api/desk-signin-events/" + encodeURIComponent(state));
    stream.addEventListener("signin", function (ev) {
      stream.close();
      var r;
      try { r = JSON.parse(ev.data); } catch (e) { done(e.message); return; }
      if (r.status !== "ok") { done("Linear / " + label + " did not connect: " + (r.detail || "?")); return; }
      var input = document.getElementById("desk-conn-label");
      if (input && input.value.trim() === label) input.value = "";
      done("Connected linear / " + label + ": " + (r.detail || "ok"));
      api("POST", "/sync").then(load).catch(function (e) { flash(e.message); });
    });
    stream.addEventListener("signin-error", function (ev) { stream.close(); done(ev.data); });
    stream.onerror = function () { stream.close(); done("The sign-in wait lost its connection to the UI."); };
  }

  panel.addEventListener("click", function (ev) {
    var t = ev.target.closest("button, a");
    if (!t || !panel.contains(t)) return;
    var d = t.dataset;
    if (d.openTile) { openDialog(d.openTile); return; }
    if (d.handOlder) {
      olderOpen = !olderOpen;
      renderHand();
      var back = handEl.querySelector("[data-hand-older]");
      if (back) back.focus();
      return;
    }
    if (d.start) { startWork(d.start, t); return; }
    if (d.pickStart || d.pickAdd) {
      var key = d.pickStart || d.pickAdd;
      t.disabled = true;
      api("POST", "/items", { issue_key: key }).then(function (r) {
        if (d.pickStart) return startWork(r.id, null);
        loadPickup();
        return load();
      }).catch(function (e) { flash(e.message); }).then(function () { t.disabled = false; });
      return;
    }
    if (d.jumpFolder) { followLinks(d.jumpFolder, d.jumpSession, 3000); return; }
    if (d.openChat) {
      api("POST", "/mailbox", { kind: "focus", session_id: d.openChat, folder: d.chatFolder }).then(function () {
        followLinks(d.chatUri);
      }).catch(function (e) { flash(e.message); });
      return;
    }
    if (d.notes) { openNotes(d.notes); return; }
    if (d.dnoteEdit) { openDeskNoteEditor(d.dnoteEdit); return; }
    if (d.dnoteCancel) { dnoteEdit = null; if (!deskMoved()) renderDeskNotes(); return; }
    if (d.dnoteSave || d.dnoteReadd) { sendDeskNoteEdit(t); return; }
    if (d.dnoteDelete) { deleteDeskNote(d.dnoteDelete); return; }
    if (d.timerStart) { api("POST", "/timer/start", { item_id: d.timerStart }).then(load).catch(function (e) { flash(e.message); }); return; }
    if (d.timerStop) { api("POST", "/timer/stop").then(load).catch(function (e) { flash(e.message); }); return; }
    if (d.postedDismiss) {
      postedCards = postedCards.filter(function (c) { return c.id !== d.postedDismiss; });
      renderDrafts();
      return;
    }
    if (d.draftSend || d.draftDiscard) {
      var id = d.draftSend || d.draftDiscard;
      var box = draftsEl.querySelector('[data-draft-id="' + CSS.escape(id) + '"]');
      if (d.draftDiscard) {
        api("POST", "/drafts/" + encodeURIComponent(id) + "/discard").then(load).catch(function (e) { flash(e.message); });
        return;
      }
      var ghDraft = ((view.drafts || []).filter(function (x) { return x.id === id && x.kind === "github_replies"; }))[0];
      if (ghDraft) {
        t.disabled = true;
        api("PATCH", "/drafts/" + encodeURIComponent(id), ghRepliesPatch(ghDraft, box)).then(function () {
          return api("POST", "/drafts/" + encodeURIComponent(id) + "/send");
        }).then(function (r) {
          var urls = r.urls || [];
          postedCards.push({ id: id, repo: ghDraft.repo, pr: ghDraft.pr, urls: urls });
          flash("Posted " + urls.length + (urls.length === 1 ? " reply" : " replies"));
          return load();
        }).catch(function (e) { flash(e.message); t.disabled = false; return load(); });
        return;
      }
      var patch = { body: box.querySelector(".desk-draft-body").value };
      var titleEl = box.querySelector(".desk-draft-title");
      if (titleEl) patch.title = titleEl.value;
      var replyEls = box.querySelectorAll(".desk-draft-reply");
      if (replyEls.length) patch.replies = Array.prototype.map.call(replyEls, function (r) { return r.value; });
      t.disabled = true;
      api("PATCH", "/drafts/" + encodeURIComponent(id), patch).then(function () {
        return api("POST", "/drafts/" + encodeURIComponent(id) + "/send");
      }).then(function (r) { flash("Sent: " + (r.url || "done")); return load(); })
        .catch(function (e) { flash(e.message); t.disabled = false; });
      return;
    }
    if (d.approve) { approve(d.approve, false); return; }
    if (d.discard) { discard(d.discard); return; }
    if (d.launch) { launch(d.launch); return; }
    if (d.folder) { pickFolder(d.folder).then(load).catch(function (e) { if (e.message !== "no folder picked") flash(e.message); }); return; }
    if (d.pin) {
      api("POST", "/items/" + encodeURIComponent(d.pin) + "/pin", { value: d.value === "true" }).then(load).catch(function (e) { flash(e.message); });
      return;
    }
    if (d.archive) {
      if (!window.confirm("Archive this card? It leaves the desk; open tiles on it stay unsent.")) return;
      api("POST", "/items/" + encodeURIComponent(d.archive) + "/archive", { value: true }).then(load).catch(function (e) { flash(e.message); });
      return;
    }
    if (d.link) {
      var key = window.prompt("Linear issue key for this card (e.g. ABC-123):");
      if (!key) return;
      api("POST", "/items/" + encodeURIComponent(d.link) + "/link", { issue_key: key.trim() }).then(load).catch(function (e) { flash(e.message); });
      return;
    }
    if (d.disconnect) {
      var parts = d.disconnect.split("/");
      if (!window.confirm("Remove the " + parts[0] + " connector " + parts.slice(1).join("/") + "?")) return;
      api("DELETE", "/connectors/" + encodeURIComponent(parts[0]) + "/" + encodeURIComponent(parts.slice(1).join("/"))).then(load).catch(function (e) { flash(e.message); });
      return;
    }
    if (d.entryEdit) {
      var e = findEntry(d.entryEdit);
      var li = t.closest(".desk-entry");
      if (!e || !li) return;
      li.innerHTML = '<input class="desk-input desk-entry-h" type="number" min="0" max="24" step="0.05" value="' + esc(e.hours) + '" />' +
        '<textarea class="desk-input desk-textarea desk-entry-n" rows="2">' + esc(e.notes) + "</textarea>" +
        '<button class="btn btn-tiny btn-primary" type="button" data-entry-save="' + esc(d.entryEdit) + '">Save to Harvest</button>' +
        '<button class="btn btn-tiny" type="button" data-entry-cancel="1">Cancel</button>';
      return;
    }
    if (d.entrySave) {
      var row = t.closest(".desk-entry");
      var parts = d.entrySave.split("/");
      t.disabled = true;
      api("PATCH", "/harvest/entry/" + parts[0] + "/" + parts[1], {
        hours: Number(row.querySelector(".desk-entry-h").value),
        notes: row.querySelector(".desk-entry-n").value,
      }).then(function () { return refreshDay(); }).catch(function (err) { flash(err.message); t.disabled = false; });
      return;
    }
    if (d.entryCancel) { renderDay(lastDay); return; }
    if (d.entryDelete) {
      var en = findEntry(d.entryDelete);
      if (!window.confirm("Delete this entry from Harvest" + (en ? " (" + hours(en.hours) + ", " + en.notes.slice(0, 60) + ")" : "") + "?")) return;
      var p2 = d.entryDelete.split("/");
      api("DELETE", "/harvest/entry/" + p2[0] + "/" + p2[1]).then(function () { return refreshDay(); }).catch(function (err) { flash(err.message); });
      return;
    }
    if (d.formClose) { closeForm(); return; }
    if (d.formSave !== undefined) { saveForm(d.formSave); return; }
    if (d.formDelete) {
      // A desk's notes go with it, for good (embarch-desk decision 74), so the
      // question names them: read from the desk, since the view carries only
      // the shown desk's. Unread, the question still says they go.
      var gone = d.formDelete;
      t.disabled = true;
      api("GET", "/desks/" + encodeURIComponent(gone) + "/notes").then(function (r) {
        var n = (r.notes || []).length;
        return n ? " Its " + n + " desk note" + (n === 1 ? " is" : "s are") + " deleted with it, for good." : "";
      }, function () {
        return " Any desk notes it has are deleted with it, for good.";
      }).then(function (notesSay) {
        t.disabled = false;
        if (!window.confirm("Delete this desk? Its work items keep their time and become deskless." + notesSay)) return;
        return api("DELETE", "/desks/" + encodeURIComponent(gone)).then(function () { closeForm(); return load(); });
      }).catch(function (e) { t.disabled = false; flash(e.message); });
      return;
    }
    switch (t.id) {
      case "desk-pickup-refresh":
        loadPickup();
        break;
      case "desk-dnotes-add":
        addDeskNote();
        break;
      case "desk-notes-close":
        closeNotes();
        break;
      case "desk-switch":
        document.getElementById("project-button").click();
        break;
      case "desk-create":
        openForm(null);
        break;
      case "desk-edit":
        if (view.open_desk) openForm(view.open_desk.id);
        break;
      case "desk-settings-toggle":
        settingsEl.hidden = !settingsEl.hidden;
        renderSettings();
        break;
      case "desk-refresh":
        t.disabled = true;
        api("POST", "/sync").then(load).catch(function (e) { flash(e.message); }).then(function () { t.disabled = false; });
        break;
      case "desk-add": {
        var input = document.getElementById("desk-new");
        var v = input.value.trim();
        if (!v) break;
        var body = /^[A-Za-z]{1,10}-\d+$/.test(v) ? { issue_key: v } : { title: v };
        if (!body.issue_key) {
          if ((view.desks || []).length && !newDeskSel.value) { flash("Pick the standalone card's desk first."); break; }
          body.desk = newDeskSel.value || undefined;
        }
        api("POST", "/items", body).then(function () { input.value = ""; return load(); }).catch(function (e) { flash(e.message); });
        break;
      }
      case "desk-conn-add": {
        var kind = document.getElementById("desk-conn-kind").value;
        var label = document.getElementById("desk-conn-label").value.trim();
        var token = document.getElementById("desk-conn-token").value.trim();
        if (!label || !token) { flash("A connector needs a name and a token."); break; }
        t.disabled = true;
        api("POST", "/connectors", { kind: kind, label: label, token: token }).then(function (r) {
          // The form outlives the views now, so a connected token is cleared here.
          document.getElementById("desk-conn-label").value = "";
          document.getElementById("desk-conn-token").value = "";
          flash("Connected " + kind + " / " + label + ": " + (r.detail || "ok"));
          return api("POST", "/sync");
        }).then(load).catch(function (e) { flash(e.message); }).then(function () { t.disabled = false; });
        break;
      }
      case "desk-conn-mcp": {
        var mcpLabel = document.getElementById("desk-conn-label").value.trim();
        if (!mcpLabel) { flash("Type the Linear workspace's name first."); break; }
        t.disabled = true;
        api("POST", "/linear/signin", { label: mcpLabel }).then(function (r) {
          window.open(r.url, "_blank", "noopener");
          waitForSignIn(r.state, r.url, mcpLabel, t);
        }).catch(function (e) { flash(e.message); t.disabled = false; });
        break;
      }
      case "desk-ignore-save": {
        var paths = document.getElementById("desk-ignore").value.split("\n").map(function (s) { return s.trim(); }).filter(Boolean);
        api("PUT", "/ignore", { paths: paths }).then(load).catch(function (e) { flash(e.message); });
        break;
      }
    }
  });

  panel.addEventListener("focusin", function (ev) {
    var sel = ev.target.closest("select[data-status]");
    if (!sel || states[sel.dataset.status]) return;
    var id = sel.dataset.status;
    api("GET", "/items/" + encodeURIComponent(id) + "/states").then(function (r) {
      states[id] = r.states || [];
      var cur = sel.value;
      sel.innerHTML = states[id].map(function (s) {
        return '<option value="' + esc(s.id) + '"' + (s.id === cur ? " selected" : "") + ">" + esc(s.name) + "</option>";
      }).join("");
    }).catch(function (e) { flash(e.message); });
  });

  panel.addEventListener("change", function (ev) {
    if (ev.target.id === "desk-chat-panel") {
      // Saved on the click. The cards are what the setting changes — each
      // session's row follows it — so they render again, and the box shows
      // the desk's answer. The rest of the panel, and focus on the box, stay
      // as they are: a box with focus holds no pushed view back (`editing`).
      var on = ev.target.checked;
      api("PUT", "/settings", { chat_panel: on }).then(function (r) {
        view.settings = r && typeof r.chat_panel === "boolean" ? r : { chat_panel: on };
      }, function (e) { flash(e.message); }).then(function () { renderCards(); renderChatSetting(); });
      return;
    }
    var sel = ev.target.closest("select[data-status]");
    if (!sel) return;
    api("POST", "/items/" + encodeURIComponent(sel.dataset.status) + "/status", { state_id: sel.value })
      .then(load).catch(function (e) { flash(e.message); load(); });
  });

  dialogEl.addEventListener("input", function (ev) {
    if (ev.target.id === "desk-hours") delete ev.target.dataset.clear;
  });

  // A desk note's count runs as it is typed; what a refusal said goes with
  // the text it was about.
  dnotesEl.addEventListener("input", function (ev) {
    if (ev.target === dnotesNew) {
      if (!dnotesMoveWarn || dnotesStatus.textContent !== dnotesMoveWarn) dnotesStatus.textContent = "";
    } else if (dnoteEdit && ev.target.classList.contains("desk-dnote-edit")) {
      dnoteEdit.text = ev.target.value;
      dnoteEdit.error = "";
    }
    deskNoteCounts();
  });

  dialogEl.addEventListener("click", function (ev) {
    var t = ev.target.closest("button");
    if (!t) return;
    var id = openTileId;
    switch (t.id) {
      case "desk-dialog-close": closeDialog(); break;
      case "desk-hours-computed": {
        var he = document.getElementById("desk-hours");
        he.value = he.dataset.computed;
        he.dataset.clear = "1";
        setDialogStatus("Hours will go back to computed on Save.");
        break;
      }
      case "desk-save":
        dialogPatch().then(function () { setDialogStatus("Saved."); return load(); }).catch(function (e) { setDialogStatus(e.message); });
        break;
      case "desk-polish":
        t.disabled = true;
        setDialogStatus("Claude is drafting the note and picking a project…");
        dialogPatch().then(function () {
          return api("POST", "/tiles/" + encodeURIComponent(id) + "/polish");
        }).then(function () { return load(); }).then(function () { setDialogStatus("Drafted — edit it before you send."); })
          .catch(function (e) { setDialogStatus(e.message); }).then(function () { t.disabled = false; });
        break;
      case "desk-line-add": {
        var inp = document.getElementById("desk-line");
        if (!inp.value.trim()) break;
        var text = inp.value.trim();
        dialogPatch().then(function () {
          return api("POST", "/tiles/" + encodeURIComponent(id) + "/line", { text: text });
        }).then(load).catch(function (e) { setDialogStatus(e.message); });
        break;
      }
      case "desk-move-open": moveOpen = true; renderDialog(); break;
      case "desk-move-cancel": moveOpen = false; renderDialog(); break;
      case "desk-move-go": moveHours(id); break;
      case "desk-fold":
        api("POST", "/tiles/" + encodeURIComponent(id) + "/fold", { into: t.dataset.into }).then(function () {
          closeDialog();
          return play(id, "dropped").then(load);
        }).catch(function (e) { setDialogStatus(e.message); });
        break;
      case "desk-approve-big": approve(id, true); break;
      case "desk-discard-big": discard(id); break;
    }
  });

  backdropEl.addEventListener("click", closeDialog);
  notesBackdrop.addEventListener("click", closeNotes);
  formBackdrop.addEventListener("click", closeForm);
  dayDate.addEventListener("change", function () { loadDay(dayDate.value); });
  pickupQ.addEventListener("keydown", function (ev) { if (ev.key === "Enter") loadPickup(); });
  document.addEventListener("embarch:desk-form", function (ev) { openForm(ev.detail ? ev.detail.id : null); });
  document.addEventListener("embarch:route", function (ev) {
    var d = ev.detail || {};
    linkItem = d.tab === "desk" && d.params && d.params.item ? String(d.params.item) : null;
    linkScrolled = false;
    markLinkedCard();
  });
  document.addEventListener("embarch:route-done", function () { linkItem = null; markLinkedCard(); });
  // A switch made from the shell: refresh at once rather than on the next push.
  document.addEventListener("embarch:desk-switched", function () { lastOpenId = undefined; load(); });
  document.addEventListener("keydown", function (ev) {
    if (ev.key !== "Escape") return;
    if (openTileId) closeDialog();
    if (notesItem) closeNotes();
  });

  // Live by SSE, like every other tab (decision 6): the server asks the desk
  // for its view and pushes it. A pushed view never re-renders under an open
  // editor — the dialog, a draft, the connector form and a desk note keep
  // what the user is typing until they finish. In the settings panel and the
  // desk notes only text entry counts: a view keeps what their boxes hold, and
  // focus on the chat setting's box or a note's button must not hold every
  // pushed view back.
  function typing(el) {
    var tag = el && el.tagName;
    if (tag === "TEXTAREA" || tag === "SELECT") return true;
    return tag === "INPUT" && !/^(checkbox|radio|button|submit|reset|image|file|range|color)$/i.test(el.type);
  }

  function editing() {
    var a = document.activeElement;
    return dialogEl.contains(a) || (settingsEl.contains(a) && typing(a)) || (dnotesEl.contains(a) && typing(a)) ||
      draftsEl.contains(a) || promptuEl.contains(a) || formEl.contains(a) || dayBody.contains(a);
  }
  if (window.EventSource) {
    var source = new EventSource("/api/desk-events");
    source.addEventListener("view", function (ev) {
      try { view = JSON.parse(ev.data); } catch (_) { return; }
      if (unreachable) showError(null);
      if (!editing()) render();
    });
    source.addEventListener("view-error", function (ev) { showError(ev.data); unreachable = true; });
  }
  document.querySelectorAll('.nav-item[data-tab="desk"]').forEach(function (el) { el.addEventListener("click", load); });
  load();
})();
