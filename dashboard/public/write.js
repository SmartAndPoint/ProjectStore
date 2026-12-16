// The page's writes: a story moved with a preview, the batch, Send, Discard
// and the kept branches (the specs "The dashboard's write path…", alias
// `dashboard-writes`, contracts 1, 4, 6, 7 and 8, and "The dashboard's
// delivery…", alias `dashboard-delivery`, contracts 1 to 6).
//
// Only this file speaks to the five write routes, and only by POST with the
// run's token (the meta tag of `/`); a same-origin fetch sends the page's own
// Origin. Every control here is drawn from `write`: none while `write.can` is
// false, and none for a verb that `write.verbs` does not list. The core plans
// each change and makes it: the page shows the plan, and the click on its
// button is the approval; a reorder that writes one file needs no click, its
// drop or key is the approval (the spec dashboard-rank, contract 6). Nothing here is a second gate on the vault: a change
// lands on the person's batch branch in the page's own clone, and reaches the
// vault when the pull request that Send opens is merged.
//
// Everything lives under one name, `writeUi`, because the page's scripts
// share one global scope.

const writeUi = (() => {
  const ROUTES = ["/api/refresh", "/api/preview", "/api/action", "/api/send", "/api/discard"];
  // The statuses each target of `move` comes from (the core's own rule; it
  // refuses the others): where `move` is offered stays the page's own (contract 10).
  const FROM = { todo: ["planned"], planned: ["todo", "to-do"] };
  const COLUMN_TO = { ToDo: "todo", Backlog: "planned" };
  const WORD = { planned: "Backlog", todo: "ToDo", "to-do": "ToDo" };
  let busy = null; // the step that runs now: "refresh", "preview", "action", "send", "discard"
  let note = null; // the last answer worth keeping on screen: { kind: "ok" | "warn" | "error", text }
  let dragging = null; // { ref, to: [targets] } while a card is dragged
  let wanted = null; // the data-focus of a strip button that was disabled when the focus came back

  const w = () => (S && S.write) || null;
  const can = () => !!w()?.can;
  const token = () => document.querySelector('meta[name="projectstore-token"]')?.getAttribute("content") || "";
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const short = (sha) => String(sha || "").slice(0, 7);
  const isUrl = (u) => typeof u === "string" && /^https?:\/\//i.test(u);

  // ── the one way to a write route ──
  // → the answer as the server gave it ({ ok, result?, error?, write }), with
  // `status`; a server that did not answer, or answered no JSON, is an error.
  async function post(route, body) {
    if (!ROUTES.includes(route)) throw new Error(`${route} is not a write route`);
    let r;
    try {
      r = await fetch(route, {
        method: "POST",
        headers: { "content-type": "application/json", "x-projectstore-token": token() },
        body: JSON.stringify(body || {}),
        cache: "no-store",
        credentials: "same-origin",
      });
    } catch (e) {
      return { ok: false, status: 0, error: `the page's server did not answer: ${e?.message || e}` };
    }
    let answer = null;
    try {
      answer = await r.json();
    } catch {
      answer = null;
    }
    if (!answer || typeof answer !== "object") return { ok: false, status: r.status, error: `the page's server answered ${r.status} with no JSON` };
    if (answer.write && typeof answer.write === "object" && S) S.write = answer.write;
    return { ...answer, ok: answer.ok === true, status: r.status, error: answer.error || (answer.ok === true ? null : `the page's server answered ${r.status}`) };
  }

  // After every write answer: draw from its `write` now, then read the board again.
  // The element that held the focus keeps it; one that a redraw replaced is
  // found again by its data-focus, else the strip takes it. `saved`, when
  // given, is the sentence that says what was saved, kept when the read fails.
  // → true when the board was read again.
  async function after(saved = null) {
    const el = document.activeElement;
    const key = el?.getAttribute?.("data-focus") || null;
    let read = true;
    try {
      render();
      await load(); // app.js: /api/state, the artifacts and the open item
    } catch (e) {
      read = false;
      say("warn", `${saved ? `${saved} But the` : "The"} page could not read the backlog again, so what it shows may be out of date. Reload the page.`, String(e?.message || e));
    }
    // Only a focus that a redraw took away moves: none (the page just opened) stays none.
    if (el && el !== document.body && !el.isConnected) refocus(key);
    return read;
  }
  // Focus the element with this data-focus, else the strip, else the view.
  function refocus(key) {
    const found = key ? [...document.querySelectorAll("[data-focus]")].find((x) => x.getAttribute("data-focus") === key && !x.disabled) : null;
    if (found) return found.focus();
    const bar = $("#write");
    if (bar && !bar.hidden) return bar.focus();
    const view = $("#view");
    if (view) {
      if (view.getAttribute("tabindex") === null) view.setAttribute("tabindex", "-1");
      view.focus();
    }
  }
  // A step that runs: one at a time from this page (the server queues them anyway).
  async function running(name, fn) {
    busy = name;
    paint();
    try {
      return await fn();
    } finally {
      busy = null;
      settled();
      paint();
    }
  }
  // A first word that is a name, as gh, git, a path or a branch, keeps its case.
  const NAMES = new Set(["gh", "git", "origin", "main", "move", "handover", "assign", "npm", "node", "projectstore"]);
  const sentence = (t) => {
    const first = t.split(/\s/, 1)[0];
    const plain = /^[a-z][a-z'’-]*[,:;]?$/.test(first) && !NAMES.has(first.replace(/[,:;]$/, ""));
    return plain ? t.charAt(0).toUpperCase() + t.slice(1) : t;
  };
  // `detail`, when given, is the core's or the server's own line: it stands under Details,
  // and the note says in plain words what happened.
  // A `passing` note ("wait, a step runs") goes away by itself when no step runs any more.
  const say = (kind, text, detail = null, passing = false) => {
    // The module's and the core's messages start in lower case; a note is a sentence.
    const t = text ? String(text) : "";
    note = t ? { kind, text: sentence(t), detail: detail ? String(detail) : null, passing } : null;
    paint();
  };
  const settled = () => {
    if (!busy && !ranking && note?.passing) note = null;
  };
  // The views the core could not rebuild after a write it did make (the write
  // path's contract 7): harmless to the change, shown with the core's reason.
  const viewsNote = (a) =>
    a && typeof a.views_left === "string" && a.views_left
      ? `Some overview files of the page's own copy (the board, the folder lists, the maps) were not rebuilt (${a.views_left}). Your change does not need them: the core rebuilds them on its next run.`
      : null;
  // A refusal in the core's whole words: what it left and why, when the
  // message names only what (its `left[].error`).
  const fullError = (a) => {
    const text = String(a?.error || "");
    const left = Array.isArray(a?.result?.left) ? a.result.left : [];
    const why = left.map((l) => (l && typeof l.error === "string" && l.error.trim() ? `${l.what || "a step"}: ${l.error.trim()}` : null)).filter((x) => x && !text.includes(x.split(": ").slice(1).join(": ")));
    return why.length ? `${text} (${why.join("; ")})` : text;
  };

  // ── what may be offered ──
  // A verb's entry the page may run now, or null: `write.can`, and the verb in
  // `write.verbs` with its fields (contract 10 draws the dialog from it).
  function entryOf(verb) {
    const x = w();
    if (!x || !x.can || !Array.isArray(x.verbs)) return null;
    const entry = x.verbs.find((v) => v && v.verb === verb);
    return entry && entry.fields && typeof entry.fields === "object" ? entry : null;
  }
  const valuesOf = (f) => (f && Array.isArray(f.values) ? f.values.map((v) => (v && typeof v === "object" ? v : { value: v, label: v })) : []);
  // `move` with every field the page fills: story, to (its values) and reason.
  function moveFields() {
    const f = entryOf("move")?.fields;
    return f && f.story && f.reason && f.to && Array.isArray(f.to.values) ? f : null;
  }
  // The moves a story can take from the page: [{ to, label }]. Empty while the
  // page cannot write, when `move` or one of its fields is not listed, and for
  // a target whose value `write.verbs` does not list.
  function movesOf(s) {
    const f = moveFields();
    if (!s || !f) return [];
    const status = String(s.status || "").toLowerCase();
    return valuesOf(f.to)
      .filter((v) => (FROM[v.value] || []).includes(status))
      .map((v) => ({ to: v.value, label: v.label || `Move to ${v.value}` }));
  }
  // Whether a story can be handed over from the page: `handover` listed with
  // its fields, an assignee in the state, and a column that is set and is not
  // Done (a story set aside, or done, is one the core always refuses).
  function canHandOver(s) {
    const e = entryOf("handover");
    const f = e && e.fields;
    if (!s || !f || !f.story || !f.from || !f.to || !f.reason) return false;
    // In ToDo, Assign names the holder instead (dashboard-assign, contract 2).
    return Boolean(s.assignee) && Boolean(s.column) && s.column !== "Done" && s.column !== "ToDo";
  }
  // Whether the page offers Assign… and Clear assignee… on a story: the row listed
  // with its fields, and the core's place for the story (its `assign`, from /api/state).
  function canAssign(s) {
    const f = entryOf("assign")?.fields;
    return Boolean(s && f && f.story && f.to && f.to.kind === "person" && f.reason && s.assign && s.assign.name);
  }
  function canClear(s) {
    const f = entryOf("assign-clear")?.fields;
    return Boolean(s && f && f.story && f.reason && !f.to && s.assignee && s.assign && s.assign.clear);
  }

  // ── drag and drop on the boards ──
  // What is dragged: { kind: "story", ref, to } (the moves it has), { kind: "initiative", id }
  // or { kind: "epic", id }. A column that would take it holds `_fits`; any column may hold
  // `_why`, views.js's reason in words why it does not, shown in its `.col-why` during the drag.
  // A drop never writes: it opens the same dialog as the button, with its Preview.
  const clearDrag = () => {
    dragging = null;
    document.body.classList.remove("dragging");
    for (const el of document.querySelectorAll(".drop-no")) el.title = "";
    for (const el of document.querySelectorAll(".drop-ok, .drop-over, .drop-no")) el.classList.remove("drop-ok", "drop-over", "drop-no");
    for (const el of document.querySelectorAll(".col-why")) el.textContent = "";
  };
  // As a drag starts, every column says whether it takes the card, and if not, why.
  // The reasons show under body.dragging, and that class comes a tick after dragstart:
  // shown at once, the reasons in the lanes above a card push it down, and WebKit
  // (Safari) gives up a drag whose card is no longer under the pointer when dragstart
  // returns. The classes and the texts below change no size, so they stay in the handler.
  function startDrag(e, what, label) {
    dragging = what;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", label);
    setTimeout(() => {
      if (dragging === what) document.body.classList.add("dragging");
    }, 0);
    for (const col of document.querySelectorAll(".col")) {
      if (typeof col._fits === "function" && col._fits()) {
        col.classList.add("drop-ok");
        continue;
      }
      const why = typeof col._why === "function" ? col._why(what) : "";
      const box = why ? col.querySelector(".col-why") : null;
      if (!box) continue;
      box.textContent = String(why);
      col.title = String(why); // a folded column is too narrow for the line: it says it on hover
      col.classList.add("drop-no");
    }
  }
  function grab(el, what, label, title) {
    el.draggable = true;
    el.classList.add("can-move");
    if (title) el.title = title;
    el.addEventListener("dragstart", (e) => startDrag(e, what, label));
    el.addEventListener("dragend", clearDrag);
    return el;
  }
  // A column that takes what `fits` says, and on the drop runs `drop` with what was dragged.
  function dropTarget(el, fits, drop) {
    el._fits = fits;
    el.addEventListener("dragover", (e) => {
      if (!fits()) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      el.classList.add("drop-over");
    });
    el.addEventListener("dragleave", (e) => {
      if (!el.contains(e.relatedTarget)) el.classList.remove("drop-over");
    });
    el.addEventListener("drop", (e) => {
      if (!fits()) return;
      e.preventDefault();
      const what = dragging;
      clearDrag();
      drop(what);
    });
    return el;
  }
  // A story's card: draggable when the story has a move to offer, or, in a cell of a lane by
  // assignee, when the page offers it Assign…, Clear assignee… or Hand over… (dashboard-assign,
  // contract 10), or, in a lane by priority, a change of priority (dashboard-priority, contract 6).
  function dragCard(el, s, cell = null) {
    const moves = movesOf(s);
    const holder = !!cell && cell.dim === "assignee" && (canAssign(s) || canClear(s) || canHandOver(s));
    const prio = !!cell && cell.dim === "priority" && canPriority("story", s);
    if (!moves.length && !holder && !prio) return el;
    const where = [moves.length ? `to ${moves.map((m) => WORD[m.to] || m.to).join(" or ")}` : null, holder ? "to another person's lane" : null, prio ? "to another priority's lane" : null].filter(Boolean).join(", or ");
    return grab(el, { kind: "story", ref: s.ref, to: moves.map((m) => m.to) }, s.ref, `Drag ${where}, or open it for the buttons`);
  }
  // A column of the board: a drop target when it is the Backlog or the ToDo
  // column alone and `move` may go there. On a board with lanes, `inLane(ref)`
  // says whether the story is this lane's: a move changes the column only. In a
  // cell of a lane by assignee (`cell`), a story of another lane is a matter of
  // who holds it, and in a lane by priority of its priority: laneDrop says what the
  // drop does, or why the cell takes none.
  function dropColumn(el, c, inLane = null, cell = null) {
    const names = (c.shows || []).filter((n) => COLUMN_TO[n]);
    const to = names.length === 1 && c.shows.length === 1 ? COLUMN_TO[names[0]] : null;
    const f = moveFields();
    const moves = !!to && !!f && valuesOf(f.to).some((v) => v.value === to);
    const lanes = !!cell && (cell.dim === "assignee" || cell.dim === "priority") && !!w()?.can;
    if (!moves && !lanes) return el;
    if (moves) el.dataset.dropTo = to;
    const target = (d) => {
      if (!d || d.kind !== "story") return null;
      const lane = lanes ? laneDrop(story(d.ref), c, cell) : null;
      if (lane) return lane.open || null;
      if (moves && d.to.includes(to) && (!inLane || inLane(d.ref))) return () => openMove(d.ref, to);
      return null;
    };
    return dropTarget(el, () => !!target(dragging), (d) => target(d)?.());
  }
  // An initiative's card: dragged to record a decision, while the page can decide.
  function dragInitiative(el, i) {
    if (!i || !entryOf(ITEM_ROWS.decide)) return el;
    return grab(el, { kind: "initiative", id: i.id }, i.id, "Drag to Accepted or Set aside to decide, or open it for the buttons");
  }
  // A column of the initiatives' board that records a decision: `c.decide` lists
  // the decisions it stands for (Accepted: accepted; Set aside: deferred or rejected).
  // On a board with lanes, `inLane(i)` says whether the initiative is this lane's.
  function dropInitiative(el, c, inLane = null) {
    const decide = entryOf(ITEM_ROWS.decide);
    const listed = decide ? valuesOf(decide.fields.decision).map((v) => v.value) : [];
    const offered = (c.decide || []).filter((v) => listed.includes(v));
    if (!offered.length) return el;
    const fits = () => {
      const i = dragging && dragging.kind === "initiative" ? initiativeOf(dragging.id) : null;
      return !!i && !(c.stages || []).includes(i.stage) && (!inLane || inLane(i));
    };
    return dropTarget(el, fits, (d) => (offered.length === 1 ? openDecide(d.id, offered[0]) : chooseDecision(d.id, offered)));
  }
  // Set aside is one of two decisions: the person picks one, then says why in its dialog.
  const DECISION_MEANS = { accepted: "the work goes ahead", deferred: "not now; it can be taken up later", rejected: "not at all" };
  function chooseDecision(id, offered) {
    const i = initiativeOf(id);
    const values = valuesOf(entryOf(ITEM_ROWS.decide)?.fields.decision);
    const label = (v) => values.find((x) => x.value === v)?.label || v;
    let dlg = null;
    dlg = modal("Set the initiative aside", [
      h("div", { class: "move-what" }, h("b", null, i ? i.title : id)),
      h("div", { class: "faint" }, "Which decision? Then say why in one line."),
      h("div", { class: "row write-acts" }, offered.map((v) => h("button", { class: "btn", type: "button", "data-focus": `aside-${v}`, title: DECISION_MEANS[v] || "", onclick: () => openDecide(id, v) }, `${label(v)}…`))),
      h("div", { class: "faint" }, offered.map((v) => `${label(v)}: ${DECISION_MEANS[v] || v}.`).join(" ")),
      h("div", { class: "row" }, h("button", { class: "btn", type: "button", onclick: () => dlg.close() }, "Cancel")),
    ]);
    return dlg;
  }
  // An epic's card: dragged to another initiative's lane, while the page can set it, or, in a
  // lane by priority, to another priority's lane (dashboard-priority, contract 7).
  function dragEpic(el, e, cell = null) {
    if (e && cell && cell.dim === "priority") {
      if (!canPriority("epic", e)) return el;
      return grab(el, { kind: "epic", id: e.id }, e.id, "Drag it to another priority's lane in its column, or open it for the buttons");
    }
    if (!e || !entryOf(ITEM_ROWS.link)) return el;
    return grab(el, { kind: "epic", id: e.id }, e.id, "With lanes by initiative or by priority, drag it to another lane of its column, or open it for the buttons");
  }
  // A cell of the epics' board with lanes by initiative: an epic dropped there goes
  // under that lane's initiative, or under none; with lanes by priority, it takes the
  // lane's priority at once. `stands(e)` says whether the epic is in this cell's
  // column: a drag never moves an epic to another column.
  function dropEpic(el, cell, stands) {
    if (cell && cell.dim === "priority" && w()?.can) {
      const key = cell.key || "";
      const fits = () => {
        const e = dragging && dragging.kind === "epic" ? epicOf(dragging.id) : null;
        return !!e && e.priority !== key && stands(e) && canPriority("epic", e);
      };
      return dropTarget(el, fits, (d) => setPriority("epic", d.id, key));
    }
    if (!cell || cell.dim !== "initiative" || !entryOf(ITEM_ROWS.link)) return el;
    const to = cell.key || "";
    if (!to && !entryOf(ITEM_ROWS.unlink)) return el;
    const fits = () => {
      const e = dragging && dragging.kind === "epic" ? epicOf(dragging.id) : null;
      return !!e && (e.initiative || "") !== to && stands(e);
    };
    return dropTarget(el, fits, (d) => (to ? openLink(d.id, to) : openUnlink(d.id)));
  }

  // ── reordering the backlog tree (the spec dashboard-rank) ──
  // `rank` is offered by a drop and by keys, never by a button: a drop or a key
  // asks the core for the plan at once; a one-file plan runs at once, a larger
  // one opens a confirmation (contracts 6, 8 and 11). A row moves only inside its group: an epic's open stories, or
  // the epics of one initiative (or of none).
  const STORY_REF = /^[\p{L}\p{N}][\p{L}\p{N}._-]*\/[\p{L}\p{N}][\p{L}\p{N}._-]*$/u;
  const EPIC_REF = /^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u;
  let treeDrag = null; // { item, members, idx, gap, foreign, dropped } while a tree row is dragged
  function canRank() {
    const f = entryOf("rank")?.fields;
    return Boolean(f && f.story && f.epic && f.before && f.after);
  }
  const placed = (x) => x.place !== null && x.place !== undefined;
  const byPlace = (a, b) => a.place - b.place;
  // The members of an item's group, in their order: [{ ref, title }].
  function membersOf(item) {
    if (item.kind === "story") return S.stories.filter((s) => s.epic === item.epic && placed(s)).sort(byPlace).map((s) => ({ ref: s.ref, title: s.title }));
    return S.epics.filter((e) => (e.group ?? "") === item.group && placed(e)).sort(byPlace).map((e) => ({ ref: e.id, title: e.title }));
  }
  const itemOf = (key) => {
    if (typeof key !== "string") return null;
    if (key.startsWith("s:")) {
      const s = S.stories.find((x) => x.ref === key.slice(2));
      return s && placed(s) ? { kind: "story", ref: s.ref, title: s.title, epic: s.epic } : null;
    }
    if (key.startsWith("e:")) {
      const e = S.epics.find((x) => x.id === key.slice(2));
      return e && placed(e) ? { kind: "epic", ref: e.id, title: e.title, group: e.group ?? "" } : null;
    }
    return null;
  };
  const formOk = (item) => (item.kind === "story" ? STORY_REF : EPIC_REF).test(item.ref);
  // Why a row cannot go to another group (contract 7).
  const elsewhere = (item) =>
    item.kind === "story"
      ? `A story moves only among the open stories of its own epic, ${item.epic}.`
      : "An epic moves only among the epics of its initiative. To give it another initiative, open the epic and set its initiative there.";
  const clearLine = () => {
    for (const el of document.querySelectorAll(".drop-line-before, .drop-line-after")) el.classList.remove("drop-line-before", "drop-line-after");
  };
  // The rows of a member's block: its row and the rows drawn under it.
  const blockRows = (item, ref) =>
    [...document.querySelectorAll(item.kind === "story" ? "table.tree tr[data-story]" : "table.tree tr[data-epic]")].filter((r) =>
      item.kind === "story" ? r.dataset.story === ref : r.dataset.epic === ref,
    );
  // The gap a pointer over `tr` at `y` names in the dragged item's group, or
  // null when the row is another group's (contract 6).
  function gapAt(tr, y) {
    const { item, members } = treeDrag;
    if (!tr) return null;
    if (item.kind === "story") {
      if (tr.dataset.epic !== item.epic) return null;
      const ref = tr.dataset.story;
      if (!ref) return 0; // the epic's own row: before its first open story
      const at = members.findIndex((m) => m.ref === ref);
      if (at === -1) {
        const s = S.stories.find((x) => x.ref === ref);
        return s && s.column === "Done" ? 0 : members.length; // done stories stand above, set-aside ones below
      }
      const rows = blockRows(item, ref);
      const top = rows[0].getBoundingClientRect().top;
      const bottom = rows[rows.length - 1].getBoundingClientRect().bottom;
      return y < (top + bottom) / 2 ? at : at + 1;
    }
    if (!tr.dataset.epic || (tr.dataset.group ?? "") !== item.group) return null;
    const at = members.findIndex((m) => m.ref === tr.dataset.epic);
    if (at === -1) return null;
    const rows = blockRows(item, tr.dataset.epic);
    const top = rows[0].getBoundingClientRect().top;
    const bottom = rows[rows.length - 1].getBoundingClientRect().bottom;
    return y < (top + bottom) / 2 ? at : at + 1;
  }
  // The place a gap asks for: { before } or { after }, or null for the item's own place.
  function placeOf(gap) {
    const { members, idx } = treeDrag;
    if (gap === idx || gap === idx + 1) return null;
    return gap < members.length ? { before: members[gap] } : { after: members[members.length - 1] };
  }
  function drawLine(gap) {
    clearLine();
    const { item, members } = treeDrag;
    if (gap < members.length) blockRows(item, members[gap].ref)[0]?.classList.add("drop-line-before");
    else blockRows(item, members[members.length - 1].ref).at(-1)?.classList.add("drop-line-after");
  }
  // The document's two drag listeners, installed with the first draggable row.
  let listening = false;
  function listen() {
    if (listening) return;
    listening = true;
    document.addEventListener("dragover", (e) => {
      if (!treeDrag) return;
      const tr = e.target instanceof Element ? e.target.closest("table.tree tr") : null;
      const gap = gapAt(tr, e.clientY);
      if (gap === null) {
        treeDrag.foreign = Boolean(tr);
        clearLine();
        return; // no drop here: the row goes back
      }
      treeDrag.foreign = false;
      treeDrag.gap = gap;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      if (placeOf(gap)) drawLine(gap);
      else clearLine();
    });
    document.addEventListener("drop", (e) => {
      if (!treeDrag || treeDrag.gap === null || treeDrag.foreign) return;
      e.preventDefault();
      const { item } = treeDrag;
      const place = placeOf(treeDrag.gap);
      treeDrag.dropped = true;
      clearLine();
      // The redraw below takes the grip away, and a browser may send its dragend to no one: end the drag here.
      const ending = treeDrag;
      treeDrag = null;
      document.body.classList.remove("dragging-row");
      if (!place) return void (ending.dropped = true);
      if (busy || ranking) say("warn", busyWords(), null, true);
      else openRank(item, place);
    });
  }
  // A tree row that may be reordered: draggable, with a grip.
  function dragTreeRow(tr, item) {
    if (!canRank() || !formOk(item)) return tr;
    listen();
    tr.classList.add("can-rank");
    // The grip is the handle: the row's text stays selectable, and its buttons stay buttons.
    const grip = h("span", { class: "grip", draggable: "true", title: `Drag to change the order ${item.kind === "story" ? "of this epic's open stories" : "of this initiative's epics"}` }, "⠿");
    tr.querySelector(".t")?.prepend(grip);
    grip.addEventListener("dragstart", (e) => {
      const members = membersOf(item);
      treeDrag = { item, members, idx: members.findIndex((m) => m.ref === item.ref), gap: null, foreign: false, dropped: false };
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", item.ref);
      if (typeof e.dataTransfer.setDragImage === "function") e.dataTransfer.setDragImage(tr, 12, 12);
      document.body.classList.add("dragging-row");
    });
    grip.addEventListener("dragend", () => {
      const d = treeDrag;
      treeDrag = null;
      clearLine();
      document.body.classList.remove("dragging-row");
      if (d && !d.dropped && d.foreign) say("warn", elsewhere(d.item));
    });
    return tr;
  }
  // Alt+ArrowUp (-1) or Alt+ArrowDown (+1) on the selected row (contract 8):
  // true when the key is this row's (the page takes it), whether or not a
  // neighbour is there to pass.
  function rankKey(key, dir) {
    if (!canRank() || (typeof ui.filter === "string" && ui.filter.trim())) return false;
    const item = itemOf(key);
    if (!item || !formOk(item)) return false;
    // Only a row the tree draws with its handle moves by a key.
    const drawn = [...document.querySelectorAll("table.tree tr.can-rank")].some((r) => r.dataset && r.dataset.key === key);
    if (!drawn) return false;
    const members = membersOf(item);
    const at = members.findIndex((m) => m.ref === item.ref);
    const next = members[at + dir];
    // A step that runs, a plan asked and not yet answered included, takes no key.
    if (at === -1 || !next) return true;
    if (busy || ranking) {
      say("warn", busyWords(), null, true);
      return true;
    }
    openRank(item, dir < 0 ? { before: next } : { after: next });
    return true;
  }
  // Why a drop or a key does nothing now: a reorder being saved, or another step of the page.
  const busyWords = () => (ranking ? "The last move is still being saved. Try again in a moment." : `${BUSY[busy] || "Working…"} Try again in a moment.`);
  // A reorder runs from the drop or the key to the read of the state after it;
  // no other drop or key starts meanwhile (the spec dashboard-rank, contract 11).
  let ranking = false;
  // The row at its new place at once: the group's places in the state are
  // redrawn as the drop asks, before any answer. → a function that puts the
  // places back as they were before the drop.
  function showAt(item, place) {
    const sib = (place.before || place.after).ref;
    const list = item.kind === "story" ? S.stories.filter((s) => s.epic === item.epic && placed(s)) : S.epics.filter((e) => (e.group ?? "") === item.group && placed(e));
    const was = list.map((x) => [x, x.place]);
    const back = () => {
      for (const [x, p] of was) x.place = p;
      render();
    };
    const refOf = (x) => (item.kind === "story" ? x.ref : x.id);
    const order = [...list].sort(byPlace).filter((x) => refOf(x) !== item.ref);
    const moved = list.find((x) => refOf(x) === item.ref);
    const at = order.findIndex((x) => refOf(x) === sib);
    if (!moved || at === -1) return back;
    order.splice(place.before ? at : at + 1, 0, moved);
    order.forEach((x, i) => (x.place = i));
    render();
    return back;
  }
  // A step of a reorder that did not save: the places go back first, then the
  // state is read again; the note says it in words, the core's line under Details.
  async function undo(back, text, detail) {
    back();
    say("error", text, detail);
    await after();
  }
  // How many other rows a plan places: its files but the item's own.
  function othersIn(item, changes) {
    const it = item.kind === "story" ? S.stories.find((s) => s.ref === item.ref) : S.epics.find((e) => e.id === item.ref);
    const rel = it && typeof it.rel === "string" ? it.rel : null;
    const own = rel ? changes.some((c) => typeof c.path === "string" && c.path.endsWith(rel)) : true;
    return changes.length - (own ? 1 : 0);
  }
  const othersWord = (item, n) => `${n} other ${item.kind === "story" ? (n === 1 ? "story" : "stories") : n === 1 ? "epic" : "epics"}`;
  // A reorder (contract 6; the write-path spec's contract 10): the row moves at
  // once, the core's plan is asked, and a plan that writes one file is the
  // action at once. Only a plan that also places other rows asks first.
  async function openRank(item, place) {
    const entry = entryOf("rank");
    if (!entry) return say("error", "The page cannot reorder now.");
    const side = place.before ? "before" : "after";
    const sib = place.before || place.after;
    const fields = { [item.kind]: item.ref, [side]: sib.ref };
    const where = `${side === "before" ? "above" : "below"} “${sib.title}”`;
    ranking = true;
    let asked = false; // a confirmation took over, and ends the reorder itself
    try {
      const back = showAt(item, place);
      const a = await running("preview", () => post("/api/preview", { verb: "rank", fields }));
      if (!a.ok) return await undo(back, "The move could not be planned, so the row went back.", a.error);
      const changes = Array.isArray(a.result?.changes) ? a.result.changes : [];
      if (!changes.length) {
        back();
        say("ok", `“${item.title}” is already in that place: nothing changed.`);
        return await after();
      }
      if (changes.length === 1) return await rankNow(item, fields, where, back);
      try {
        const dlg = confirmRank(entry, item, fields, where, changes, back);
        asked = true; // the confirmation stands: it ends the reorder itself
        return dlg;
      } catch (e) {
        return await undo(back, "The move could not be shown, so the row went back.", String(e?.message || e));
      }
    } finally {
      if (!asked) ranking = false;
      settled();
      paint();
    }
  }
  // The action of a reorder, with no dialog.
  async function rankNow(item, fields, where, back) {
    const before = w()?.batch?.commits || 0;
    const r = await running("action", () => post("/api/action", { verb: "rank", fields }));
    if (!r.ok) return undo(back, "The move could not be saved, so the row went back.", r.error);
    const wrote = (w()?.batch?.commits || 0) > before;
    const files = Array.isArray(r.result?.written) ? r.result.written.length : 1;
    say("ok", wrote ? `Moved “${item.title}” ${where}${files > 1 ? `, and set the place of ${othersWord(item, files - 1)}` : ""}.` : `“${item.title}” is already in that place: nothing changed.`);
    await after();
  }
  // A plan that also places other rows: asked first, in words; the files under Details.
  function confirmRank(entry, item, fields, where, changes, back) {
    const label = entry.label || "Reorder";
    const subjects = [entry.subject].flat().filter((s) => typeof s === "string");
    const template = subjects.find((s) => [...s.matchAll(/\{([a-z_]+)\}/g)].every((m) => Object.hasOwn(fields, m[1]))) || "rank {story}";
    const kinds = othersWord(item, othersIn(item, changes));
    const err = h("div", { class: "write-err", role: "alert" });
    const primary = h("button", { class: "btn primary", type: "button" }, label);
    const cancel = h("button", { class: "btn", type: "button" }, "Cancel");
    let ran = false; // the action was sent: its own answer decides what the tree shows
    const plan = h(
      "div",
      { class: "plan-box" },
      h("div", null, `To keep the order you see, this also sets the place of ${kinds} in the same group.`),
      details(
        kv(...changes.map((c) => ["File", h("span", null, h("span", { class: "mono path" }, c.path), ` rank ${c.from ?? "none"} → ${c.to}`)])),
        h("div", { class: "faint rank-count" }, `${plural(changes.length, "file")} to write. Only each file's rank: line changes; no date moves.`),
        h("div", { class: "faint subject mono" }, `Commit: ${fillSubject(template, fields)}`),
      ),
      h("div", { class: "faint" }, landing()),
    );
    let inFlight = false;
    primary.addEventListener("click", async () => {
      if (inFlight || ran) return;
      inFlight = true;
      ran = true;
      primary.disabled = true;
      primary.textContent = "Saving…";
      fill(err, null);
      const before = w()?.batch?.commits || 0;
      const r = await running("action", () => post("/api/action", { verb: "rank", fields }));
      inFlight = false;
      try {
        if (r.ok) {
          dlg.close();
          say("ok", (w()?.batch?.commits || 0) > before ? `Moved “${item.title}” ${where}, and set the place of ${kinds}.` : `“${item.title}” is already in that place: nothing changed.`);
          await after();
        } else {
          // The plan on screen is no longer the one a click would run: no button runs it again.
          primary.remove();
          cancel.textContent = "Close";
          fill(err, h("div", { class: "msg" }, "The move could not be saved, so the row went back."), details(h("div", { class: "faint" }, r.error)));
          back();
          await after();
        }
      } finally {
        ranking = false;
        settled();
        paint();
      }
    });
    cancel.addEventListener("click", () => dlg.close());
    // Cancel, Escape or a click outside before the action: the places go back, then the state is read.
    const dlg = modal(
      `Move ${item.kind === "story" ? "this story" : "this epic"}?`,
      [h("div", { class: "move-what" }, h("b", null, item.title), h("div", { class: "faint" }, `Goes ${where}`)), plan, err, h("div", { class: "btns" }, cancel, primary)],
      {
        first: primary,
        onClose: () => {
          if (ran) return;
          back();
          after().finally(() => {
            ranking = false;
            settled();
            paint();
          });
        },
      },
    );
    return dlg;
  }

  // ── a dialog that keeps the focus, and closes on Escape ──
  function modal(title, kids, { onClose, first } = {}) {
    const m = $("#modal");
    const opener = document.activeElement;
    const back = opener && opener !== document.body ? opener : null;
    const backKey = back?.getAttribute?.("data-focus") || null;
    m.close?.(); // a dialog that stands there is closed first, so its onClose runs
    const box = h("div", { class: "dialog write-dialog", role: "dialog", "aria-modal": "true", "aria-label": title }, h("h2", null, title), kids);
    const close = () => {
      if (m.hidden || !m.contains(box)) return; // closed already, or another dialog stands there now
      m.hidden = true;
      m.replaceChildren();
      m.onclick = null;
      m.close = null;
      onClose?.();
      if (back && back.isConnected && typeof back.focus === "function") back.focus();
      else refocus(backKey); // the opener was redrawn, or was the palette
    };
    const focusables = () => [...box.querySelectorAll("button, input, textarea, select, a[href], [tabindex]")].filter((x) => !x.disabled && x.tabIndex !== -1 && x.offsetParent !== null);
    box.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        return close();
      }
      if (e.key !== "Tab") return;
      const all = focusables();
      if (!all.length) return e.preventDefault();
      const first = all[0];
      const last = all[all.length - 1];
      if (e.shiftKey && (document.activeElement === first || !box.contains(document.activeElement))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    });
    m.replaceChildren(box);
    m.hidden = false;
    m.close = close; // item.js's Escape closes through it, so onClose runs
    m.onclick = (e) => {
      if (e.target === m) close();
    };
    (first || box.querySelector("input, textarea, select") || box.querySelector("button.primary") || box.querySelector("button"))?.focus();
    return { box, close, isOpen: () => !m.hidden && m.contains(box) };
  }

  // ── a verb's dialog, with a preview ──
  // `move`'s plan, as `result` holds it: the fields it names, in words.
  function movePlan(result) {
    if (!result || typeof result !== "object") return h("div", { class: "faint" }, "The core gave no plan.");
    const shown = new Set(["story", "from", "to", "reason", "path", "written", "actor", "already", "error"]);
    const word = (st) => WORD[st] || st;
    const rest = Object.entries(result).filter(([k, v]) => !shown.has(k) && v !== null && typeof v !== "object");
    return h(
      "div",
      { class: "plan" },
      kv(result.from || result.to ? ["Status", `${word(result.from)} → ${word(result.to)}`] : null, result.reason ? ["Reason", result.reason] : null),
      result.already ? h("div", { class: "note" }, "The story is in that status already: nothing will change.") : null,
      details(kv(["Story", h("span", { class: "mono" }, result.story)], result.path ? ["File", h("span", { class: "mono path" }, result.path)] : null, ...rest.map(([k, v]) => [k, String(v)]))),
    );
  }
  // `handover`'s plan: the story, who gives it and who takes it, the
  // receiver's WIP when it would pass the limit, and each of the plan's notes.
  function handoverPlan(result) {
    if (!result || typeof result !== "object") return h("div", { class: "faint" }, "The core gave no plan.");
    const items = Array.isArray(result.items) ? result.items : [];
    const wip = result.wip && typeof result.wip === "object" ? result.wip : null;
    const notes = Array.isArray(result.notes) ? result.notes.filter((n) => n && n.message) : [];
    return h(
      "div",
      { class: "plan" },
      kv(["From → to", `${result.from} → ${result.to}`], result.reason ? ["Reason", result.reason] : null),
      !items.length && !result.error ? h("div", { class: "note" }, `The story is ${result.to}'s already: nothing will change.`) : null,
      wip && wip.over ? h("div", { class: "note warn" }, `${wip.assignee} would hold ${wip.after} stories in progress against a limit of ${wip.limit}.`) : null,
      ...notes.map((n) => h("div", { class: "note" }, String(n.message))),
      details(kv(["Story", h("span", { class: "mono" }, result.story || items[0]?.story || "")], ...items.map((x) => ["File", h("span", { class: "mono path" }, x.path)]))),
    );
  }
  // What the click on the verb's button does, in words.
  function landing() {
    const b = w()?.batch;
    const n = b?.commits || 0;
    return `It is saved as a draft change${n ? `, beside your ${plural(n, "other change")}` : ""}. Nobody else sees it until you publish your changes for review and someone approves them.`;
  }
  // The engineering facts of a dialog or the strip, folded under one toggle.
  const details = (...kids) => h("details", { class: "fold" }, h("summary", null, "Details"), kids);
  // The names a typed person field suggests: the vault's people and assignees,
  // without anyone marked left and without `except` (the person who gives).
  function namesFor(except) {
    const left = new Set((S.people || []).filter((p) => p && p.left).map((p) => p.name));
    const all = new Set([...(S.people || []).map((p) => p && p.name), ...(S.assignees || [])].filter(Boolean));
    return [...all].filter((n) => !left.has(n) && n !== except).sort();
  }
  // An epic's id as the core takes a new one: a letter or a digit, then letters, digits, `.`, `_` or `-`.
  const EPIC_ID = /^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u;
  // A preset epic by its id and title, an initiative by its title.
  function namedItem(kind, id) {
    if (kind === "epic") {
      const e = (S.epics || []).find((x) => x && x.id === id);
      return e && e.title ? `${id} · ${e.title}` : id;
    }
    const i = (S.initiatives || []).find((x) => x && x.id === id);
    return (i && i.title) || id;
  }
  // A template's `{name}`s filled once from `values` (the server does the same).
  // A list of templates: the first whose every `{name}` has a value, as the server picks it.
  const fillSubject = (template, values) => {
    const has = (name) => Object.hasOwn(values, name) && values[name] !== "" && values[name] !== undefined;
    const list = Array.isArray(template) ? template.filter((t) => typeof t === "string") : [String(template || "")];
    const chosen = list.find((t) => [...t.matchAll(/\{([a-z_]+)\}/g)].every((m) => has(m[1]))) || list[list.length - 1] || "";
    return chosen.replace(/\{([a-z_]+)\}/g, (m, name) => (has(name) ? String(values[name]) : m));
  };

  // One verb's dialog, drawn from its entry: the title and the button's word
  // (the entry's label, or the label of the preset choice), each field by its
  // kind, the subject the commit will have, and the core's plan before the
  // click. `opts` holds what stays the verb's own: what the dialog is about,
  // how the plan reads, and the words after the click.
  function openVerb(verb, s, preset, opts) {
    const entry = entryOf(verb);
    if (!entry) return toast("refused", "This change is not offered", `The page cannot run ${verb} now.`);
    const fixed = {}; // name → value shown as text
    const inputs = []; // [{ name, field, input, count }]
    let title = entry.label || verb;
    const rows = [];
    let datalists = 0;
    for (const [name, f] of Object.entries(entry.fields)) {
      if (f.kind === "story") fixed[name] = s.ref;
      else if (f.kind === "person" && f.filled === "assignee") {
        fixed[name] = s.assignee || "";
        rows.push(h("div", { class: "f fixed" }, h("span", null, `${f.label || name} `), h("b", null, fixed[name])));
      } else if (f.kind === "choice") {
        const v = valuesOf(f).find((x) => x.value === preset[name]);
        if (!v) return toast("refused", "This change is not offered", `${name} ${preset[name]} is not among ${verb}'s values.`);
        fixed[name] = v.value;
        title = v.label || title;
      } else if ((f.kind === "epic" || f.kind === "initiative") && preset[name] !== undefined && preset[name] !== null) {
        // Preset by the control that opened the dialog: shown as text, by its title.
        fixed[name] = String(preset[name]);
        rows.push(h("div", { class: "f fixed" }, h("span", null, `${f.label || name} `), h("b", null, namedItem(f.kind, fixed[name]))));
      } else if (f.kind === "initiative" && f.optional) {
        // Not preset and optional: left out of the request.
      } else if (f.kind === "initiative") {
        // An initiative's id, typed, offered from the vault's initiatives (dashboard-initiative, contract 2).
        const label = f.label || name;
        const id = `write-initiatives-${++datalists}`;
        const input = h("input", { type: "text", class: `field-${name} mono`, "aria-label": label, placeholder: "an initiative's id", autocomplete: "off", spellcheck: false, list: id });
        const list = h("datalist", { id }, (S.initiatives || []).map((i) => h("option", { value: i.id, label: i.title })));
        rows.push(h("label", { class: "f" }, h("span", null, `${label} `, h("i", null, "(its id, as the vault names it)")), input, list));
        inputs.push({ name, field: f, input, count: null, max: null });
      } else if (f.kind === "epic") {
        // An epic's id, typed: the shape is checked here and again by the server.
        const label = f.label || name;
        const input = h("input", { type: "text", class: `field-${name} mono`, "aria-label": label, placeholder: "BILLING", autocomplete: "off", spellcheck: false });
        rows.push(h("label", { class: "f" }, h("span", null, `${label} `, h("i", null, "(its folder's name: a letter or a digit, then letters, digits, . _ or -, such as BILLING)")), input));
        inputs.push({ name, field: f, input, count: null, max: null });
      } else if (f.kind === "person" && (opts.fixes || []).includes(name) && preset[name]) {
        // Fixed by the control that opened the dialog (a lane's name, dashboard-assign contract 10):
        // shown as text, with no input, and sent as it is.
        fixed[name] = String(preset[name]);
        const line = opts.lines && opts.lines[name] ? h("div", { class: "faint load-line" }, opts.lines[name](fixed[name]) || "") : null;
        rows.push(h("div", { class: "f fixed" }, h("span", null, `${f.label || name} `), h("b", { title: fixed[name] }, fixed[name])), line);
      } else if (f.kind === "line" || f.kind === "person") {
        const max = Number(f.max) || null;
        const label = f.label || name;
        const attrs = { type: "text", class: name === "reason" ? "reason" : `field-${name}`, "aria-label": label, placeholder: label, autocomplete: "off", spellcheck: f.kind === "line" };
        let list = null;
        if (f.kind === "person") {
          const id = `write-names-${++datalists}`;
          attrs.list = id;
          // The verb may suggest its own names, each with a label (Assign's load).
          const names = opts.names ? opts.names() : namesFor(fixed.from).map((n) => ({ value: n }));
          list = h("datalist", { id }, names.map((n) => h("option", n.label ? { value: n.value, label: n.label } : { value: n.value })));
        }
        // A field the item already holds starts as its value (dashboard-initiative, contract 2).
        if (preset[name] !== undefined && preset[name] !== null) attrs.value = String(preset[name]);
        const input = h("input", attrs);
        const count = max ? h("span", { class: "faint count" }, `0/${max}`) : null;
        const hint = f.kind === "line" ? `(one line${max ? `, at most ${max} characters` : ""}${name === "reason" ? `; it is kept in the ${s ? "story's history" : "file"}` : ""})` : max ? `(one name, at most ${max} characters)` : "(one name)";
        // A line under the input that follows what is typed (Assign's load line).
        const under = opts.lines && opts.lines[name] ? h("div", { class: "faint load-line", "aria-live": "polite" }) : null;
        rows.push(h("label", { class: "f" }, h("span", null, `${label} `, h("i", null, hint)), input, count, list), under);
        inputs.push({ name, field: f, input, count, max, under });
      }
    }
    const subject = h("div", { class: "faint subject mono" });
    const plan = h("div", { class: "plan-box" }, h("div", { class: "faint" }, opts.hint || "Fill in the fields, then Preview to see what will change. Nothing is saved yet."));
    const err = h("div", { class: "write-err", role: "alert" });
    const primary = h("button", { class: "btn primary", type: "button" }, "Preview");
    const cancel = h("button", { class: "btn", type: "button" }, "Cancel");
    let planned = null; // the fields, as JSON, of the plan on screen
    let previewed = null; // the core's plan on screen
    let refusedShown = false; // a refused plan on screen, for fields that have changed since
    let inFlight = false;
    // An optional field goes only when it is not empty and differs from the
    // value it opened with (dashboard-initiative, contract 3): a value the page
    // filled in, such as a default, is never written by being left alone.
    const opened = (x) => (preset[x.name] === undefined || preset[x.name] === null ? "" : String(preset[x.name]).trim());
    const skipped = (x) => x.field.optional && (!x.input.value.trim() || x.input.value.trim() === opened(x));
    const valuesNow = () => {
      const out = { ...fixed };
      for (const x of inputs) if (!skipped(x)) out[x.name] = x.input.value.trim();
      return out;
    };
    const keyNow = () => JSON.stringify(valuesNow());
    const fresh = () => planned !== null && planned === keyNow();
    const valid = () => {
      const optional = inputs.filter((x) => x.field.optional);
      if (optional.length && optional.length === inputs.length && optional.every(skipped)) return "Change at least one field.";
      for (const x of inputs) {
        if (skipped(x)) continue;
        const t = x.input.value.trim();
        const n = [...t].length;
        if (x.field.kind === "epic") {
          if (!t) return "Name the epic's ID, such as BILLING.";
          if (!EPIC_ID.test(t)) return `${t} cannot be an epic's ID: start with a letter or a digit, then use letters, digits, ".", "_" or "-".`;
          continue;
        }
        if (!t) return x.field.kind === "person" ? `Name the person for ${(x.field.label || x.name).toLowerCase()}.` : x.name === "reason" ? "Say in one line why." : `Fill in the ${(x.field.label || x.name).toLowerCase()}.`;
        if (x.max && n > x.max) return x.name === "reason" ? `The reason is ${n} characters long; it takes at most ${x.max}.` : `${x.field.label || x.name} is ${n} characters long; it takes at most ${x.max}.`;
      }
      return null;
    };
    const sync = () => {
      for (const x of inputs) {
        if (x.under) x.under.textContent = opts.lines[x.name](x.input.value.trim()) || "";
        if (!x.count) continue;
        const n = [...x.input.value.trim()].length;
        x.count.textContent = `${n}/${x.max}`;
        x.count.classList.toggle("over", n > x.max);
      }
      subject.textContent = `Commit: ${fillSubject(entry.subject, valuesNow())}`;
      primary.textContent = fresh() ? title : "Preview";
      primary.disabled = inFlight || !!valid();
    };
    // A verb may say a refusal in plain words of its own (`errorView`), else the server's line stands.
    const showError = (text) => fill(err, text ? (opts.errorView && opts.errorView(text)) || h("div", { class: "msg" }, text) : null);
    const firstInput = () => inputs[0]?.input || primary;
    const doPreview = async () => {
      const bad = valid();
      if (bad) return showError(bad);
      inFlight = true;
      showError(null);
      fill(plan, h("div", { class: "faint" }, "Checking what will change…"));
      sync();
      const sent = valuesNow();
      const key = JSON.stringify(sent);
      const a = await running("preview", () => post("/api/preview", { verb, fields: sent }));
      inFlight = false;
      if (a.ok) {
        planned = key;
        previewed = a.result;
        fill(plan, h("div", { class: "plan-h" }, "What will change"), opts.planView(a.result, sent), h("div", { class: "faint" }, landing()));
      } else {
        planned = null;
        // A refused plan stays on screen until a field changes.
        refusedShown = !!(a.result && typeof a.result === "object" && a.result.story);
        fill(plan, refusedShown ? opts.planView(a.result, sent) : null);
        showError(a.error);
      }
      sync();
      if (!dlg.isOpen()) return;
      // The button was disabled while the step ran, so the focus fell out of the dialog.
      if (a.ok) primary.focus();
      else firstInput().focus();
      render(); // the answer's write
    };
    const doAction = async () => {
      // The fields of the plan on screen, as they were previewed.
      const sent = JSON.parse(planned);
      const before = w()?.batch?.commits || 0;
      inFlight = true;
      showError(null);
      sync();
      primary.textContent = opts.busyWord || `${title}…`;
      const a = await running("action", () => post("/api/action", { verb, fields: sent }));
      inFlight = false;
      let wrote = false;
      if (a.ok) {
        dlg.close();
        const b = w()?.batch;
        wrote = (b?.commits || 0) > before;
        // The views' note is part of the line, not folded under Details: it is how a failing view is found.
        say("ok", [wrote ? opts.doneText(sent, a.result, previewed) : `Nothing was written: ${opts.sameText(sent)}`, viewsNote(a)].filter(Boolean).join(" "));
      } else {
        planned = null;
        showError(fullError(a));
        sync();
        if (dlg.isOpen()) firstInput().focus();
        else say("error", `${title}: ${fullError(a)}`);
      }
      const read = await after(a.ok && wrote && opts.savedText ? opts.savedText(sent) : null);
      // What the verb does once its change is read back (a create opens the new item).
      if (a.ok && wrote && read && opts.opened) opts.opened(a.result, sent);
    };
    primary.addEventListener("click", () => {
      if (primary.disabled) return;
      if (fresh()) doAction();
      else doPreview();
    });
    cancel.addEventListener("click", () => dlg.close());
    for (const x of inputs) {
      x.input.addEventListener("input", () => {
        if ((planned !== null && !fresh()) || refusedShown) {
          planned = null;
          refusedShown = false;
          fill(plan, h("div", { class: "faint" }, opts.changed || "A field changed: Preview again to see what will change."));
        }
        showError(null);
        sync();
      });
      // Enter previews; with a fresh plan it moves to the button, whose own click is the approval.
      x.input.addEventListener("keydown", (e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        if (fresh()) primary.focus();
        else if (!primary.disabled) doPreview();
        else showError(valid());
      });
    }
    const dlg = modal(title, [opts.what(title), ...rows, plan, details(subject), err, h("div", { class: "btns" }, cancel, primary)]);
    sync();
    return dlg;
  }

  function openMove(ref, to) {
    const s = story(ref);
    const move = s && movesOf(s).find((m) => m.to === to);
    if (!move) return toast("refused", "This move is not offered", s ? `${s.title} is ${s.status}; the page offers no move to ${to} for it.` : `No story ${ref} on the board.`);
    return openVerb("move", s, { to }, {
      what: () => h("div", { class: "move-what" }, h("b", null, s.title), h("div", { class: "faint" }, `${s.column || s.status} → ${WORD[to] || to}`)),
      hint: "Say why in one line, then Preview to see what will change. Nothing is saved yet.",
      changed: "The reason changed: Preview again to see what will change.",
      planView: movePlan,
      busyWord: "Moving…",
      doneText: () => `${s.title} is in ${WORD[to] || to}.`,
      sameText: () => `${s.title} is ${WORD[to] || to} already.`,
    });
  }
  // `to`, when given (a lane of the board, dashboard-assign contract 10), is fixed: shown as text.
  function openHandover(ref, to = null) {
    const s = story(ref);
    if (!s || !canHandOver(s)) return toast("refused", "This story cannot be handed over here", s ? `${s.title} has ${s.assignee ? `the column ${s.column || "none"}` : "no assignee"}; the page offers Hand over on a story someone holds once it has left ToDo.` : `No story ${ref} on the board.`);
    return openVerb("handover", s, to ? { to } : {}, {
      fixes: to ? ["to"] : [],
      what: () => h("div", { class: "move-what" }, h("b", null, s.title), h("div", { class: "faint" }, `${s.column} · assigned to ${s.assignee}`)),
      hint: to ? "Say why in one line, then Preview to see what will change. Nothing is saved yet." : "Name who takes it and why, then Preview to see what will change. Nothing is saved yet.",
      planView: handoverPlan,
      busyWord: "Handing over…",
      doneText: (f) => `${s.title} is ${f.to}'s now.`,
      sameText: (f) => `${s.title} is ${f.to}'s already.`,
    });
  }

  // ── Who holds a story: Assign… and Clear assignee… (the spec dashboard-assign) ──
  const personOf = (name) => (S.people || []).find((p) => p && p.name === name) || null;
  const shortName = (name) => personOf(name)?.short || name;
  // What the load is counted as of (contract 6): the batch's start while one is open, else the last fetch.
  function countedAt() {
    const x = w();
    const at = x?.batch?.started_at || x?.fetched_at;
    return at ? ` Counted as of ${new Date(at).toLocaleString()}${x?.batch?.started_at ? ", when your changes started" : ""}.` : "";
  }
  // The names Assign suggests (contract 5): the typed-person names without the story's own
  // assignee, each with its load against its limit when the core counts one.
  function assignNames(s) {
    return namesFor(s.assignee).map((n) => {
      const l = personOf(n)?.load;
      return l ? { value: n, label: `${n} · ${l.load} of ${l.limit}` } : { value: n };
    });
  }
  // The line under the name (contract 6), for the story `s` and the name typed.
  function loadLine(s, name) {
    if (!name) return "";
    if (s.assignee === name) return `${name} holds this story already.`;
    const p = personOf(name);
    if (!p) return `${name} is new to the vault: no story names them and the flow policy does not list them, so no load is counted.`;
    const l = p.load;
    if (!l) return `${name} has no WIP limit.`;
    const load = `${name} holds ${l.load} of ${l.limit}: ${l.held} started and ${l.queued} in ToDo.`;
    const unread = Number(S.unread) || 0;
    let tail = "";
    if (p.kind === "agent" && l.over) tail = " An agent at its limit gets no more work: ProjectStore refuses it.";
    else if (p.kind === "agent" && unread > 0) tail = ` ${plural(unread, "story file")} could not be read, so the count can be short: ProjectStore refuses an agent with a limit on a short count.`;
    else if (l.over) tail = " That is at or over the limit: ProjectStore warns and assigns it all the same.";
    return `${load}${tail}${countedAt()}`;
  }
  // `assign`'s plan (contract 7): the holder before and after, the reason, the load and its
  // warning for a person, and each of the plan's notes in the core's words.
  function assignPlan(result) {
    if (!result || typeof result !== "object") return h("div", { class: "faint" }, "The core gave no plan.");
    const who = (v) => (v ? String(v) : "nobody");
    const wip = result.wip && typeof result.wip === "object" ? result.wip : null;
    const notes = Array.isArray(result.notes) ? result.notes.filter((n) => n && n.message) : [];
    return h(
      "div",
      { class: "plan" },
      kv(["Holder", `${who(result.from)} → ${result.clear ? "nobody" : who(result.to)}`], result.reason ? ["Reason", result.reason] : null, wip ? ["Load", `${wip.assignee} holds ${wip.load} of ${wip.limit} (${wip.held} started, ${wip.queued} in ToDo)`] : null),
      result.line === null && result.error === null ? h("div", { class: "note" }, result.clear ? "No one holds the story: nothing will change." : `The story is ${who(result.to)}'s already: nothing will change.`) : null,
      wip && wip.over && !wip.agent ? h("div", { class: "note warn" }, `${wip.assignee} is at or over their WIP limit of ${wip.limit}. The change still goes.`) : null,
      ...notes.map((n) => h("div", { class: "note" }, String(n.message))),
      details(kv(["Story", h("span", { class: "mono" }, result.story || "")], result.line ? ["Status log", h("span", { class: "mono" }, result.line)] : null)),
    );
  }
  // After the commit (contract 9): when the holder changed between Preview and the click, say whose it was.
  const holderNote = (result, previewed) => {
    const was = (v) => (v ? String(v) : "nobody");
    if (!result || !previewed || (result.from || "") === (previewed.from || "")) return "";
    return ` It was ${was(result.from)}'s when the change was written, not ${was(previewed.from)}'s.`;
  };
  // `to`, when given (a lane of the board, contract 10), is fixed: shown as text with its load line.
  function openAssign(ref, to = null) {
    const s = story(ref);
    if (!s || !canAssign(s)) return toast("refused", "This story cannot be assigned here", s ? assignWhy(s) : `No story ${ref} on the board.`);
    return openVerb("assign", s, to ? { to } : {}, {
      fixes: to ? ["to"] : [],
      names: () => assignNames(s),
      lines: { to: (name) => loadLine(s, name) },
      what: () => h("div", { class: "move-what" }, h("b", null, s.title), h("div", { class: "faint" }, `${s.column} · ${s.assignee ? `assigned to ${s.assignee}` : "no one holds it"}`)),
      hint: to ? "Say why in one line, then Preview to see what will change. Nothing is saved yet." : "Name who holds it and why, then Preview to see what will change. Nothing is saved yet.",
      planView: assignPlan,
      busyWord: "Assigning…",
      doneText: (f, result, previewed) => `${s.title} is ${f.to}'s now.${holderNote(result, previewed)}`,
      sameText: (f) => `${s.title} is ${f.to}'s already.`,
    });
  }
  function openClear(ref) {
    const s = story(ref);
    if (!s || !canClear(s)) return toast("refused", "This story's assignee cannot be cleared here", s ? (s.assignee ? `${s.title} is in ${s.column || s.status}; the assignee is cleared only in the Backlog or ToDo.` : `No one holds ${s.title}.`) : `No story ${ref} on the board.`);
    return openVerb("assign-clear", s, {}, {
      what: () => h("div", { class: "move-what" }, h("b", null, s.title), h("div", { class: "faint" }, `${s.column} · assigned to ${s.assignee} → nobody`)),
      hint: "Say why in one line, then Preview to see what will change. Nothing is saved yet.",
      planView: assignPlan,
      busyWord: "Clearing…",
      doneText: (f, result, previewed) => `No one holds ${s.title} now.${holderNote(result, previewed)}`,
      sameText: () => `No one holds ${s.title} already.`,
    });
  }
  // Why the page offers no Assign… on a story, and what fits instead (contract 11).
  function assignWhy(s) {
    if (!s) return "Select or open a story first: J and K move the selection.";
    if (!entryOf("assign")) return "The page cannot assign now: nothing changes from it.";
    // In the Backlog by its status (the core clears there): its holder is named in ToDo.
    if (s.column === "Backlog" && s.assign && s.assign.clear) return "It is in the Backlog: a holder is named in ToDo. Move it there first (T).";
    if (canHandOver(s)) return s.column === "In Progress" || s.column === "Review" ? "Its work has started: give it to another person with Hand over." : "Give it to another person with Hand over, in its panel.";
    if ((s.column === "In Progress" || s.column === "Review") && !s.assignee) return "Its work has started and no one holds it, so there is no one to give it from.";
    return `It is ${s.status}: a story done, set aside or with a status no column names takes no holder.`;
  }
  // The key A (contract 11): Assign… on the current story, else one line why.
  function assignKey(s) {
    if (s && canAssign(s)) return openAssign(s.ref);
    return toast("info", assignWhy(s));
  }

  // ── A story's or an epic's priority (the spec dashboard-priority) ──
  const OPEN_COLUMNS = ["Backlog", "ToDo", "In Progress", "Review"];
  const EPIC_CLOSED = ["done", "closed", "superseded", "deferred", "parked"];
  // The priorities the row offers, [{ value, label }]; none while the page cannot set one (contract 2).
  function priorityValues() {
    const f = entryOf("priority")?.fields;
    return f && f.story && f.epic && f.priority && f.priority.kind === "choice" ? valuesOf(f.priority) : [];
  }
  // Whether the page offers the change on an item: an open story, an epic neither done nor set aside (contract 2).
  function canPriority(kind, it) {
    if (!it || !priorityValues().length) return false;
    if (kind === "story") return OPEN_COLUMNS.includes(it.column);
    if (kind === "epic") return !EPIC_CLOSED.includes(it.status);
    return false;
  }
  const itemRef = (kind, it) => (kind === "story" ? it.ref : it.id);
  const itemNow = (kind, ref) => (kind === "story" ? story(ref) : epicOf(ref));
  // A priority runs from the choice to the read of the state after it; no other choice starts meanwhile.
  let prioritizing = false;
  // A choice is the action, at once: no dialog, no plan, no click (contract 4).
  async function setPriority(kind, ref, p) {
    const it = itemNow(kind, ref);
    if (!it || !canPriority(kind, it)) return say("error", "The page cannot set this priority now.");
    // A choice while a write runs sends nothing; the select shows the state's priority again.
    if (prioritizing || busy || ranking) return (render(), say("warn", prioritizing ? "The last change is still being saved. Try again in a moment." : busyWords()));
    if (it.priority === p) return say("ok", `“${it.title}” is already ${p}: nothing changed.`);
    prioritizing = true;
    try {
      const before = w()?.batch?.commits || 0;
      const a = await running("action", () => post("/api/action", { verb: "priority", fields: { [kind]: ref, priority: p } }));
      if (!a.ok) {
        say("error", `The priority of “${it.title}” was not changed.`, fullError(a));
        return await after();
      }
      const wrote = (w()?.batch?.commits || 0) > before;
      say("ok", [wrote ? `Priority of “${it.title}” set to ${p}.` : `“${it.title}” already had priority ${p}: nothing was written.`, viewsNote(a)].filter(Boolean).join(" "));
      await after();
    } finally {
      prioritizing = false;
      settled();
      paint();
    }
  }
  // The Priority row of the item's panel: a select where the change is offered, else null (contract 3).
  function prioritySelect(kind, it) {
    if (!canPriority(kind, it)) return null;
    const vals = priorityValues();
    const list = vals.some((v) => v.value === it.priority) ? vals : [{ value: it.priority, label: it.priority }, ...vals];
    return h(
      "select",
      {
        class: "prio-pick",
        "data-focus": `priority-${kind}`,
        "aria-label": `The ${kind}'s priority`,
        disabled: !!busy,
        onchange: (e) => setPriority(kind, itemRef(kind, it), e.target.value),
        // A typed letter would pick the next value that starts with it (every label starts with p):
        // the select takes none, and P opens the palette's level as anywhere else (contract 5).
        onkeydown: (e) => {
          if (!/^\p{L}$/u.test(e.key) || e.metaKey || e.ctrlKey || e.altKey) return;
          e.preventDefault();
          if (e.key.toLowerCase() === "p") priorityKey({ kind, it });
        },
      },
      list.map((v) => h("option", { value: v.value, selected: v.value === it.priority }, v.label)),
    );
  }
  // The palette's level: the four priorities, the item's own marked (contract 3).
  const priorityLevel = (kind, it) => priorityValues().map((v) => ({ label: v.label, run: () => setPriority(kind, itemRef(kind, it), v.value), mark: v.value === it.priority }));
  const priorityCommands = (kind, it) =>
    canPriority(kind, it) ? [{ label: "Set priority…", run: null, kw: "priority p0 p1 p2 p3 urgent important write", children: () => priorityLevel(kind, it) }] : [];
  // Why the page offers no change of priority on the current item (contract 5).
  function priorityWhy(kind, it) {
    if (!it) return "Select or open a story or an epic first: J and K move the selection.";
    if (kind === "initiative") return "An initiative's priority is changed in its fields: Edit fields… in its panel.";
    if (kind !== "story" && kind !== "epic") return "Only a story or an epic has a priority to set here.";
    if (!w()?.can) return "The page cannot write now: nothing changes from it.";
    if (!priorityValues().length) return "This page offers no change of priority.";
    if (kind === "epic") return it.status === "done" || it.status === "closed" ? "A done epic keeps its priority." : "An epic set aside keeps its priority.";
    return it.column === "Done" ? "A done story keeps its priority." : "A story set aside keeps its priority.";
  }
  // The key P (contract 5): the palette at the priority level, else one line why.
  function priorityKey(c) {
    const kind = c?.kind;
    const it = c?.it || null;
    if (it && canPriority(kind, it)) return openPalette({ title: `Priority: ${String(it.title).slice(0, 40)}`, items: priorityLevel(kind, it) });
    return toast("info", priorityWhy(kind, it));
  }
  // On the board of stories with lanes by priority, what a drop of story `s` in this lane's
  // cell of column `c` does, { open } or { why }; null in its own lane (contract 6).
  function priorityDrop(s, c, cell) {
    const key = cell.key || "";
    if (s.priority === key) return null;
    if (!(c.shows || []).includes(s.column)) return { why: "One change at a time: move the story within its own lane, or give it another priority within its column." };
    if (!canPriority("story", s)) return { why: priorityWhy("story", s) };
    return { open: () => setPriority("story", s.ref, key) };
  }
  // On the board of epics with lanes by priority: the line a cell gives during the drag of epic
  // `e`, "" when it takes it or is its own lane (contract 7). The column was checked before.
  const epicPriorityWhy = (e, cell) => (!e || e.priority === (cell.key || "") || canPriority("epic", e) ? "" : priorityWhy("epic", e));
  // New's Priority row (contract 8): a select that starts at the template's priority, where
  // the kind's create row takes one; `f.priority` holds a choice that differs from the template's.
  function newPriority(kind, f, start, made, changed) {
    const fd = createEntry(kind)?.fields?.priority;
    if (!fd || fd.kind !== "choice" || kind === "initiative") return null;
    const vals = valuesOf(fd);
    const now = f.priority || start;
    const list = vals.some((v) => v.value === start) ? vals : [{ value: start, label: start }, ...vals];
    return h(
      "select",
      { class: "new-in prio-pick", "data-focus": "new-priority", "aria-label": `The new ${kind}'s priority`, disabled: made, onchange: (e) => ((f.priority = e.target.value === start ? undefined : e.target.value), changed()) },
      list.map((v) => h("option", { value: v.value, selected: v.value === now }, v.label)),
    );
  }

  // ── the person lanes (contract 10) and the cells that take no card (contract 12) ──
  // On the board of stories with lanes by assignee, what a drop of story `s` in this lane's cell
  // of column `c` opens, { open }, or why it takes no card, { why }; null when the cell is the
  // story's own lane, or the board has no lanes by assignee: a move within the lane, as before.
  function laneDrop(s, c, cell) {
    if (s && cell && cell.dim === "priority") return priorityDrop(s, c, cell);
    if (!s || !cell || cell.dim !== "assignee") return null;
    const key = cell.key || "";
    if ((s.assignee || "") === key) return null;
    if (!(c.shows || []).includes(s.column)) return { why: "One change at a time: move the story within its own lane, or give it to another person within its column." };
    if (key) {
      const p = personOf(key);
      if (p && p.left) return { why: `${shortName(key)} has left: no story is given to them.` };
      if (canAssign(s)) return { open: () => openAssign(s.ref, key) };
      if (s.column === "Backlog") return s.assignee ? { why: "In the Backlog a holder is not changed by a drag: hand it over from the story's panel." } : { why: "A story in the Backlog gets its holder in ToDo: move it there first." };
      if (canHandOver(s)) return { open: () => openHandover(s.ref, key) };
      if (!s.assignee && (s.column === "In Progress" || s.column === "Review")) return { why: "No one holds this story, so there is no one to give it from." };
      return { why: entryOf("assign") ? "The page offers no change of holder for this story." : "The page cannot change who holds a story now." };
    }
    if (canClear(s)) return { open: () => openClear(s.ref) };
    if (s.column === "In Progress" || s.column === "Review") return { why: "Started work keeps a holder: give it to another person instead." };
    if (s.assignee && s.assign && !s.assign.clear && s.column === "Backlog") return { why: "Its assignee is cleared only in the Backlog or ToDo, and its status names neither." };
    return { why: "The page cannot clear who holds this story now." };
  }
  // The line a cell gives during a drag (contract 12): "" when it takes the card, null when the
  // lane is no matter of who holds the story.
  function laneWhy(s, c, cell) {
    const r = laneDrop(s, c, cell);
    return r ? r.why || "" : null;
  }

  // ── An initiative's decision and fields, an epic's initiative (the spec dashboard-initiative) ──
  const FIELD_WORDS = { status: "Decision", outcome: "Outcome", title: "Title", owner: "Owner", priority: "Priority", initiative: "Initiative" };
  // The core's plan as its changes, each field from → to; none is nothing to write (contract 3).
  function changesPlan(result) {
    const changes = result && typeof result === "object" && Array.isArray(result.changes) ? result.changes.filter((c) => c && typeof c === "object") : [];
    if (!changes.length) return h("div", { class: "faint" }, "Nothing changes: the file already says this.");
    const side = (v) => (v === null || v === undefined || v === "" ? "none" : String(v));
    return h("div", { class: "plan" }, kv(...changes.map((c) => [FIELD_WORDS[c.field] || String(c.field), c.field === "outcome" ? side(c.to) : `${side(c.from)} → ${side(c.to)}`])));
  }
  const initiativeOf = (id) => (S.initiatives || []).find((i) => i && i.id === id) || null;
  const epicOf = (id) => (S.epics || []).find((e) => e && e.id === id) || null;
  const itemWhat = (title, line) => () => h("div", { class: "move-what" }, h("b", null, title), line ? h("div", { class: "faint" }, line) : null);
  const ITEM_ROWS = {
    decide: "initiative-decide",
    fields: "initiative-fields",
    link: "epic-initiative",
    unlink: "epic-unlink",
  };
  function openDecide(id, decision) {
    const i = initiativeOf(id);
    if (!i || !entryOf(ITEM_ROWS.decide)) return toast("refused", "This change is not offered", `The page cannot decide the initiative ${id} now.`);
    return openVerb(ITEM_ROWS.decide, null, { initiative: id, decision }, {
      what: itemWhat(i.title, `now ${i.status || "with no decision"}`),
      hint: "Say why in one line, then Preview to see what will change. Nothing is saved yet.",
      planView: (result) => changesPlan(result),
      doneText: () => `${i.title} is decided.`,
      sameText: () => `${i.title} already says this.`,
    });
  }
  function openFields(id) {
    const i = initiativeOf(id);
    if (!i || !entryOf(ITEM_ROWS.fields)) return toast("refused", "This change is not offered", `The page cannot edit the initiative ${id} now.`);
    const owner = i.owner && i.owner !== "unknown" ? i.owner : "";
    return openVerb(ITEM_ROWS.fields, null, { initiative: id, title: i.title || "", owner, priority: i.priority || "" }, {
      what: itemWhat(i.title, "its title, owner and priority"),
      hint: "Change what you need, then Preview: only the fields that differ are written. Nothing is saved yet.",
      planView: (result) => changesPlan(result),
      doneText: () => `${i.title}'s fields are saved.`,
      sameText: () => `${i.title} already says this.`,
    });
  }
  // `to`, when given, is the initiative already chosen (a drop on its lane): shown as text.
  function openLink(epicId, to = null) {
    const e = epicOf(epicId);
    if (!e || !entryOf(ITEM_ROWS.link)) return toast("refused", "This change is not offered", `The page cannot set the initiative of ${epicId} now.`);
    return openVerb(ITEM_ROWS.link, null, to ? { epic: epicId, initiative: to } : { epic: epicId }, {
      what: itemWhat(`${e.id} · ${e.title}`, e.initiative ? `now under ${namedItem("initiative", e.initiative)}` : "now under no initiative"),
      hint: to ? "Preview to see what will change. Nothing is saved yet." : "Name the initiative, then Preview to see what will change. Nothing is saved yet.",
      planView: (result) => changesPlan(result),
      doneText: (f) => `${e.id} is under ${namedItem("initiative", f.initiative)} now.`,
      sameText: () => `${e.id} is under that initiative already.`,
    });
  }
  function openUnlink(epicId) {
    const e = epicOf(epicId);
    if (!e || !e.initiative || !entryOf(ITEM_ROWS.unlink)) return toast("refused", "This change is not offered", `${epicId} has no initiative to take it out of.`);
    return openVerb(ITEM_ROWS.unlink, null, { epic: epicId }, {
      what: itemWhat(`${e.id} · ${e.title}`, `now under ${namedItem("initiative", e.initiative)}`),
      hint: "Preview to see what will change. Nothing is saved yet.",
      planView: (result) => changesPlan(result),
      doneText: () => `${e.id} is under no initiative now.`,
      sameText: () => `${e.id} is under no initiative already.`,
    });
  }
  // The actions an initiative or an epic offers (contract 2): [{ label, run, kw, focus }].
  function itemActions(kind, id) {
    const out = [];
    if (kind === "initiative" && initiativeOf(id)) {
      const decide = entryOf(ITEM_ROWS.decide);
      if (decide) for (const v of valuesOf(decide.fields.decision)) out.push({ label: `${v.label}…`, run: () => openDecide(id, v.value), kw: `decide decision ${v.value} initiative write`, focus: `decide-${v.value}` });
      if (entryOf(ITEM_ROWS.fields)) out.push({ label: "Edit fields…", run: () => openFields(id), kw: "title owner priority initiative write", focus: "fields" });
    }
    if (kind === "epic" && epicOf(id)) {
      const e = epicOf(id);
      if (entryOf(ITEM_ROWS.link)) out.push({ label: e.initiative ? "Change initiative…" : "Set initiative…", run: () => openLink(id), kw: "initiative epic link write", focus: "link" });
      if (e.initiative && entryOf(ITEM_ROWS.unlink)) out.push({ label: "No initiative…", run: () => openUnlink(id), kw: "initiative epic unlink clear write", focus: "unlink" });
    }
    return out;
  }
  function itemButtons(kind, id) {
    const acts = itemActions(kind, id);
    // New in it, in the panel (dashboard-new, contract 1): a story in an epic, an epic in an initiative.
    const m = makesIn(kind, id);
    if (m) acts.push({ label: `New ${m.make}…`, run: () => openCreate(m.make, m.preset), focus: `new-${m.make}` });
    if (!acts.length) return null;
    return h("div", { class: "row write-acts" }, acts.map((a) => h("button", { class: "btn", type: "button", "data-focus": a.focus, disabled: !!busy, onclick: a.run }, a.label)));
  }
  const itemCommands = (kind, id) => [...itemActions(kind, id).map(({ label, run, kw }) => ({ label, run, kw })), ...(kind === "epic" ? priorityCommands("epic", epicOf(id)) : [])];

  // ── New: an initiative, an epic or a story (the specs dashboard-create and dashboard-new) ──
  const CREATES = { initiative: "create-initiative", epic: "create-epic", story: "create-story" };
  // A note of `create`'s answer, a code, in plain words.
  const NOTE_WORDS = {
    "epic-row-missing": "The epic's story list is not a table, so the story is not added to it.",
    "epic-row-unlinkable": "The story cannot be linked from the epic's story list, so it is not added to it.",
  };
  // A refusal of `create` in plain words, its own line under Details (dashboard-new, contract 5).
  function createRefusal(kind, error) {
    const said = String(error || "");
    // create's own phrases (scripts/item-verbs.mjs, refusal), never the path, which holds the title's slug.
    const plain = / exists; a create never overwrites|is the same artifact as /.test(said)
      ? `There is ${kind === "story" ? "a" : "an"} ${kind} of this name already. Choose another ${kind === "epic" ? "ID" : "title"}.`
      : /file name is \d+ bytes/i.test(said)
        ? "The title is too long for a file name. Shorten it."
        : / names no epic in /.test(said)
          ? "That epic is not in the vault. Pick an epic from the list."
          : null;
    return plain ? [h("div", { class: "msg" }, plain), details(h("div", { class: "faint mono" }, said))] : null;
  }
  // ── New in the item panel (the spec dashboard-new): the rules item.js's new state asks ──
  const createEntry = (kind) => (CREATES[kind] ? entryOf(CREATES[kind]) : null);
  const openEpics = () => (S.epics || []).filter((e) => e && e.status !== "done");
  // Why Save is off for these inputs, in plain words, or null (contract 4).
  function newHint(kind, f) {
    const title = String(f.title || "").trim();
    if (!title) return `Give the ${kind} a title.`;
    if ([...title].length > 200) return `The title is ${[...title].length} characters long; it takes at most 200.`;
    if (kind === "epic") {
      const id = String(f.id || "").trim();
      if (!id) return "Give the epic an ID, such as PS-CORE.";
      if (!EPIC_ID.test(id)) return `${id} cannot be an epic's ID: start with a letter or a digit, then use letters, digits, ".", "_" or "-".`;
    }
    if (kind === "story") {
      const id = String(f.epic || "").trim();
      if (!id) return "Pick the epic the story goes in.";
      const e = (S.epics || []).find((x) => x && x.id === id);
      if (!e) return `There is no epic ${id}. Pick one from the list.`;
      if (e.status === "done") return `${id} is done. Pick an epic that is not done.`;
    }
    return null;
  }
  // The create row's fields for the inputs, the editor's text and its pictures; an epic's own ID is the row's `epic`.
  function newFields(kind, f, text, files) {
    const out = { title: String(f.title || "").trim(), text };
    if (kind === "epic") {
      out.epic = String(f.id || "").trim();
      if (f.initiative) out.initiative = f.initiative;
    }
    if (kind === "story") out.epic = String(f.epic || "").trim();
    // A priority chosen in New's panel, when it differs from the template's (dashboard-priority, contract 8).
    if ((kind === "epic" || kind === "story") && f.priority) out.priority = f.priority;
    if (files.length) out.files = files;
    return out;
  }
  // Save on a new item (contract 4): one action of the kind's create row; `wrote` when the batch gained a commit.
  async function saveNew(kind, fields) {
    const before = w()?.batch?.commits || 0;
    const a = await running("action", () => post("/api/action", { verb: CREATES[kind], fields }));
    if (a.ok) a.wrote = (w()?.batch?.commits || 0) > before;
    // A refusal in the core's whole words: what it left and why (the write path's contract 7).
    else a.error = fullError(a);
    return a;
  }
  // After a Save that made the item: the line, the backlog read again, then the made item opened (contract 4).
  async function finishNew(kind, a, sent) {
    const notes = (Array.isArray(a.result?.notes) ? a.result.notes : []).map((n) => NOTE_WORDS[n] || n);
    const rel = a.result?.rel || "the vault";
    say("ok", [`The ${kind} ${sent.title} is made.`, ...notes, viewsNote(a)].filter(Boolean).join(" "));
    const read = await after(`The ${kind} ${sent.title} is saved as a draft change, in ${rel}; the page cannot open it yet.`);
    if (read) openMade(kind, a.result, sent);
  }
  // + New and the key C (contract 1): the palette's New level, while the page can write and lists a create row.
  function newLevel() {
    const x = w();
    if (!x || !x.can) return null;
    const items = [];
    for (const k of ["initiative", "epic", "story"]) {
      if (!createEntry(k)) continue;
      const off = k === "story" && !openEpics().length;
      items.push({ label: `${k.charAt(0).toUpperCase()}${k.slice(1)}`, icon: k, off, hint: off ? "make an epic first" : null, run: () => openCreate(k, {}), kw: `create add new ${k} write` });
    }
    return items.length ? { title: "New", items } : null;
  }
  function newButton() {
    if (!newLevel()) return null;
    return h("button", { class: "btn primary new-btn", type: "button", "data-focus": "new", title: "Add an initiative, an epic or a story (C)", onclick: () => openPalette(newLevel()) }, "+ New");
  }
  // The item of the state whose file is `rel`, as [kind, id], or null.
  function itemAt(rel) {
    const s = (S.stories || []).find((x) => x && x.rel === rel);
    if (s) return ["story", s.ref];
    const e = (S.epics || []).find((x) => x && x.rel === rel);
    if (e) return ["epic", e.id];
    const i = (S.initiatives || []).find((x) => x && x.rel === rel);
    return i ? ["initiative", i.id] : null;
  }
  // Open the made item (contract 5): the rows above it unfolded in the tree
  // (a story's epic and that epic's initiative, an epic's initiative), then its drawer.
  function openMade(kind, result, sent) {
    const rel = result && typeof result === "object" ? result.rel : null;
    const found = rel ? itemAt(rel) : null;
    if (!found) return say("ok", `${sent.title} is made, in ${rel || "the vault"}, but the page cannot find it in the backlog yet. Reload the page to see it.`);
    const epicId = kind === "story" ? sent.epic : kind === "epic" ? found[1] : null;
    const group = epicId ? ((S.epics || []).find((e) => e && e.id === epicId)?.group ?? null) : null;
    const keys = [kind === "story" ? `e:${epicId}` : null, epicId ? `i:${group ?? ""}` : null].filter(Boolean);
    if (typeof unfold === "function") for (const k of keys) unfold(k); // app.js
    render();
    if (typeof openDrawer === "function") openDrawer(found[0], found[1]); // item.js
  }
  // Every New opens the item panel in its new state (item.js, openNew): the same panel and Save as an edit.
  function openCreate(kind, preset = {}) {
    if (!createEntry(kind)) return toast("refused", "This change is not offered", `The page cannot make a new ${kind} now.`);
    if (kind === "story" && !preset.epic && !openEpics().length) return toast("refused", "No epic to put it in", "Make an epic first, then add stories to it.");
    return openNew(kind, preset); // item.js
  }
  // What a row's New makes (contract 3), or null: an epic in an initiative that
  // is not rejected or deferred, or with none (id ""); a story in an epic that is not done.
  function makesIn(kind, id) {
    if (kind === "initiative") {
      const i = id ? (S.initiatives || []).find((x) => x && x.id === id) : null;
      if (id && (!i || i.stage === "rejected" || i.stage === "deferred")) return null;
      return entryOf(CREATES.epic) ? { make: "epic", preset: id ? { initiative: id } : {}, where: id ? namedItem("initiative", id) : null } : null;
    }
    if (kind === "epic") {
      const e = (S.epics || []).find((x) => x && x.id === id);
      if (!e || e.status === "done") return null;
      return entryOf(CREATES.story) ? { make: "story", preset: { epic: id }, where: namedItem("epic", id) } : null;
    }
    return null;
  }
  // New's controls (contract 3), each only while the page can write and
  // write.verbs lists its entry. On a row: New epic in an initiative (or in
  // No initiative), New story in an epic.
  function newOnRow(kind, id) {
    const m = makesIn(kind, id);
    if (!m) return null;
    const name = m.where ? `New ${m.make} in ${m.where}` : `New ${m.make} with no initiative`;
    return h("button", { class: "btn ghost row-new", type: "button", "data-focus": `new-${m.make}-${id}`, disabled: !!busy, "aria-label": name, title: name, onclick: () => openCreate(m.make, m.preset) }, `+ New ${m.make}`);
  }
  // The palette's line for the selected or open epic or initiative (keys.js).
  function itemCreateCommands(kind, id) {
    const m = makesIn(kind, id);
    return m ? [{ label: `New ${m.make} in this ${kind}…`, run: () => openCreate(m.make, m.preset), kw: `create add new ${m.make} write` }] : [];
  }

  // ── Publish (Send) and Discard ──
  // A person sees "changes" and "a review request"; the branch, the commits and
  // the pull request's number stay under Details.
  const PR_WORD = { OPEN: "Waiting for review", MERGED: "Merged", CLOSED: "Review closed" };
  const prWords = (pr) => (pr ? `pull request #${pr.number ?? "?"} (${String(pr.state || "").toLowerCase() || "state unknown"})` : null);
  const changeWord = (n) => `${n} ${n === 1 ? "change" : "changes"}`;
  // gh that cannot be asked, in one sentence that says what to do; the raw reason under Details.
  // What to do when gh cannot be asked, by its reason: what the page knows, and nothing more.
  const ghAdvice = (reason) => {
    const r = String(reason || "");
    if (/not installed|not on PATH/i.test(r)) return "To let the page do it, install GitHub's command-line tool gh and sign in with gh auth login.";
    if (/known GitHub host/i.test(r)) return "The vault's repository does not seem to be on GitHub, so the page cannot open review requests there: open them on your code host.";
    if (/not logged in|auth login/i.test(r)) return "To let the page do it, sign in with gh auth login in a terminal.";
    return "This may pass: try again later.";
  };
  const ghLine = (reason) => h("div", { class: "note warn gh-line" }, `The page cannot ask GitHub about review requests, so it cannot open or follow one by itself. ${ghAdvice(reason)}`);
  function carryWords(c) {
    if (!c) return "";
    const parts = [];
    if (c.carried?.length) parts.push(`${changeWord(c.carried.length)} made after the last publish ${c.carried.length === 1 ? "was" : "were"} kept for your next review (moved from ${c.from} into ${c.branch})`);
    if (c.skipped?.length) parts.push(`${changeWord(c.skipped.length)} ${c.skipped.length === 1 ? "is" : "are"} in the backlog already`);
    if (c.stopped_at) parts.push(`one change could not be kept, "${c.stopped_at.subject}" (${short(c.stopped_at.sha)}), because ${c.stopped_at.reason}; it and the changes after it stay aside on ${c.from}`);
    return parts.length ? ` ${parts.join("; ")}.` : "";
  }
  function sendWords(a) {
    if (!a.ok) return a.error;
    const r = a.result || {};
    if (!r.sent) return `Nothing was published.${carryWords(r.carry)}`;
    const pr = r.pull_request;
    const where = pr ? ` Review request: ${prWords(pr)}${isUrl(pr.url) ? `, ${pr.url}` : ""}.` : r.gh ? " The page could not open the review request, because GitHub cannot be asked: open the pull request by hand on your code host." : "";
    return `Published ${changeWord(Number(r.commits) || 0)} for review.${where}${carryWords(r.carry)}`;
  }
  const waitBusy = () => toast("refused", "Please wait", `${BUSY[busy] || "Working…"} Try again when it has ended.`);
  function confirmSend() {
    const b = w()?.batch;
    if (!b || !can()) return;
    if (busy) return waitBusy();
    const x = w();
    const pr = b.pull_request;
    const open = pr && pr.state === "OPEN";
    const text = open
      ? `Your ${changeWord(b.commits)} ${b.commits === 1 ? "joins" : "join"} your open review request. Nothing changes in the backlog until someone approves it.`
      : x.pull_requests
        ? `Your ${changeWord(b.commits)} ${b.commits === 1 ? "uploads" : "upload"} for review, but the page cannot open the review request itself: open the pull request by hand on your code host. Nothing changes in the backlog until someone approves it.`
        : `Your ${changeWord(b.commits)} ${b.commits === 1 ? "goes" : "go"} to the team as one review request (a pull request on GitHub). Nothing changes in the backlog until someone approves it.`;
    const how = open
      ? `Push branch ${b.branch} with ${plural(b.commits, "commit")} to origin. Its ${prWords(pr)} gets them.`
      : x.pull_requests
        ? `Push branch ${b.branch} with ${plural(b.commits, "commit")} to origin. gh cannot be asked now, so no pull request is opened.`
        : `Push branch ${b.branch} with ${plural(b.commits, "commit")} to origin and open a pull request into ${x.default_branch || "the default branch"}.`;
    const go = h("button", { class: "btn primary", type: "button" }, "Publish");
    const dlg = modal("Publish for review", [h("div", null, text), x.pull_requests ? ghLine(x.pull_requests) : null, details(h("div", { class: "faint" }, how), x.pull_requests ? h("div", { class: "faint" }, `Why GitHub cannot be asked: ${x.pull_requests}`) : null), h("div", { class: "btns" }, h("button", { class: "btn", type: "button", onclick: () => dlg.close() }, "Cancel"), go)]);
    go.addEventListener("click", async () => {
      dlg.close();
      const a = await running("send", () => post("/api/send"));
      say(a.ok ? "ok" : a.status >= 500 || a.status === 0 ? "error" : "warn", sendWords(a));
      await after();
    });
  }
  // The note after Discard, by how the batch ended (the delivery spec, contract 4).
  function discardWords(r) {
    const ended = r?.ended;
    if (ended === "merged")
      return `${r.pull_request ? "Your review request was merged already: your changes" : "Your changes"} are in the backlog.${r.kept?.stopped_at ? " One change made after you published could not be kept: it is kept aside on this computer." : ""}${r.batch ? " Changes made after you published are a new draft; Discard again to drop them." : ""}`;
    if (ended === "closed") return "Your changes were discarded and their review request is closed. They are kept aside on this computer.";
    if (r?.pull_request?.state === "MERGED") return "Your review request was merged already. The changes made after you published could not be carried yet, so they are kept aside on this computer.";
    if (!r?.pull_request && !w()?.pull_requests) return "Your changes were discarded and kept aside on this computer.";
    return "Your changes were discarded on this computer and kept aside. A review request for them, if one is open, stays open on your code host: close it there.";
  }
  function confirmDiscard() {
    const b = w()?.batch;
    if (!b || !can()) return;
    if (busy) return waitBusy();
    const pr = b.pull_request;
    const open = pr && pr.state === "OPEN";
    const gone = `Your ${changeWord(b.commits)} ${b.commits === 1 ? "leaves" : "leave"} this page`;
    const text = w()?.pull_requests
      ? `${gone}. GitHub cannot be asked, so a review request for them, if one is open, stays open: close it on your code host.`
      : open
        ? `${gone}, and the review request is closed.`
        : `${gone}.`;
    const how = open
      ? `End the batch on ${b.branch}: its ${prWords(pr)} is closed on the code host.`
      : !pr && !w()?.pull_requests
        ? `End the batch on ${b.branch} on this machine. No pull request was opened for it.`
        : `End the batch on ${b.branch} on this machine. A pull request for it, if one is open, stays open.`;
    const go = h("button", { class: "btn primary danger", type: "button" }, "Discard");
    const cancel = h("button", { class: "btn", type: "button", onclick: () => dlg.close() }, "Cancel");
    // The focus starts on Cancel: Enter on a dialog just opened ends nothing.
    const dlg = modal(
      "Discard your changes",
      [
        h("div", null, text),
        h("div", { class: "faint" }, "Nothing is deleted: the changes are kept aside on this computer (and on your code host, if you published them), and the page lists them under Kept aside."),
        details(h("div", { class: "faint" }, how)),
        h("div", { class: "btns" }, cancel, go),
      ],
      { first: cancel },
    );
    go.addEventListener("click", async () => {
      dlg.close();
      const a = await running("discard", () => post("/api/discard"));
      say(a.ok ? "ok" : a.status >= 500 || a.status === 0 ? "error" : "warn", a.ok ? discardWords(a.result) : a.error, a.ok ? sentence(String(a.result?.message || "The batch ended.")) : null);
      await after();
    });
  }

  // The refresh: when the page opens, and when asked from the palette.
  // The refresh answers no words of its own: a batch it ended is told from
  // `write` before and after (a merge carries, a closed pull request keeps).
  async function refresh() {
    const was = w()?.batch?.branch || null;
    const a = await running("refresh", () => post("/api/refresh"));
    const x = w();
    const now = x?.batch?.branch || null;
    const kept = (x?.kept || []).find((k) => k.branch === was);
    if (!a.ok && a.error) say("warn", `The page could not get the latest backlog: ${a.error}`);
    // The page can no longer write: the batch is not read, and its branch keeps its commits.
    else if (was && !x?.can) say("warn", `The page cannot save changes now: ${x?.reason || "the server does not say why"}. Your unpublished changes stay on this computer.`, `They are on the branch ${was} in the page's clone.`);
    // A kept branch with a stop was merged and its carry stopped (only a merge carries); one without was closed.
    else if (was && now !== was && kept && kept.stopped_at)
      say("warn", `Your review request was merged, but one change made after you published could not be kept, "${kept.stopped_at.subject}": ${kept.stopped_at.reason}. It and the changes after it are kept aside on this computer.`, `The batch ${was} is kept, stopped at ${short(kept.stopped_at.sha)}${now ? `; the new one is ${now}` : ""}.`);
    else if (was && now !== was && kept) say("warn", `Your review request was closed without being merged. Your changes are kept aside on this computer${now ? "; new changes start a fresh draft" : ""}.`, `The batch ${was} is kept.`);
    else if (was && now !== was) say("ok", `Your changes were merged into the backlog.${now ? " Changes made after you published are kept for your next review." : ""}`, `The batch ${was} was merged${now ? `; the new one is ${now}` : ""}.`);
    await after();
  }

  // ── what the page shows ──
  const BUSY = { refresh: "Getting the latest backlog…", preview: "Checking what will change…", action: "Saving…", send: "Publishing…", discard: "Discarding…" };
  function prLink(pr) {
    if (!pr) return null;
    const state = String(pr.state || "").toUpperCase();
    const label = PR_WORD[state] || `Review: ${String(pr.state || "state unknown").toLowerCase()}`;
    const cls = `chip pr ${state.toLowerCase()}`;
    const tip = `Pull request #${pr.number ?? "?"} on the code host`;
    return isUrl(pr.url) ? h("a", { class: cls, href: pr.url, target: "_blank", rel: "noopener noreferrer", title: tip }, label, " ↗") : h("span", { class: cls, title: tip }, label);
  }
  function keptList(kept) {
    if (!Array.isArray(kept) || !kept.length) return null;
    return h(
      "details",
      { class: "kept", open: kept.some((k) => k.stopped_at || k.commits === null) },
      h("summary", null, `Kept aside (${kept.length})`, h("span", { class: "faint" }, " · changes that were discarded or not merged, kept on this computer")),
      h(
        "ul",
        null,
        kept.map((k) =>
          h(
            "li",
            null,
            k.commits === null || k.commits === undefined ? h("span", { class: "chip flag", title: k.reason || "" }, "count unknown") : h("span", null, `${changeWord(k.commits)} not in the backlog`),
            " ",
            h("span", { class: "mono faint" }, k.branch),
            k.commits === null && k.reason ? h("div", { class: "faint" }, `git could not count them: ${k.reason}`) : null,
            k.stopped_at ? h("div", { class: "stopped" }, `Stopped at ${short(k.stopped_at.sha)} "${k.stopped_at.subject}": ${k.stopped_at.reason}.`) : null,
          ),
        ),
      ),
      h("div", { class: "faint" }, "The page does not publish or delete them. The dashboard's README says how to do either by hand."),
    );
  }
  // The strip above the view: your changes, their review request, Publish and
  // Discard, the changes kept aside, the last answer and what runs now.
  function paint() {
    const bar = $("#write");
    if (!bar) return;
    const x = w();
    if (!x) return void ((bar.hidden = true), bar.replaceChildren());
    const b = x.can ? x.batch : null;
    const off = !!busy;
    const open = b?.pull_request?.state === "OPEN";
    const kids = [
      b &&
        h(
          "div",
          { class: "batch", role: "group", "aria-label": "Your changes" },
          // With gh out of reach the page cannot tell a published batch from one that is not: it says only what it knows.
          h(
            "span",
            { class: "batch-h", title: x.pull_requests && !b.pull_request ? "GitHub cannot be asked, so the page cannot tell whether these changes were published." : "" },
            ico("branch"),
            !b.commits ? "No changes yet" : open ? `${changeWord(b.commits)} · review request open` : b.pull_request ? `${changeWord(b.commits)} · ${(PR_WORD[String(b.pull_request.state || "").toUpperCase()] || "review request state unknown").toLowerCase()}` : x.pull_requests && !b.pull_request ? `${changeWord(b.commits)} not in the backlog yet` : `${changeWord(b.commits)} not published yet`,
          ),
          prLink(b.pull_request),
          h("span", { class: "grow" }),
          h(
            "button",
            { class: "btn primary", type: "button", "data-focus": "send", disabled: off || !b.commits, onclick: confirmSend, title: !b.commits ? "There is no change to publish" : open ? "Add the changes made since the last publish to your open review request" : "Send your changes to the team as one review request" },
            open ? "Publish again…" : "Publish for review…",
          ),
          h("button", { class: "btn", type: "button", "data-focus": "discard", disabled: off, onclick: confirmDiscard, title: "Drop your changes from this page; nothing is deleted" }, "Discard changes…"),
          details(
            h(
              "div",
              { class: "faint" },
              h("span", { class: "mono", title: `started ${b.started_at || "?"}` }, b.branch),
              ` · ${plural(b.commits, "commit")} not in ${x.default_branch || "the default branch"}`,
              b.started_at ? ` · started ${new Date(b.started_at).toLocaleString()}` : "",
              b.pull_request ? ` · PR #${b.pull_request.number ?? "?"} · ${String(b.pull_request.state || "").toLowerCase()}` : x.pull_requests ? " · pull request: gh cannot be asked" : " · no pull request yet",
            ),
          ),
        ),
      keptList(x.kept),
      busy ? h("div", { class: "faint busy", role: "status" }, BUSY[busy] || "Working…") : null,
      note ? h("div", { class: `write-note ${note.kind}`, role: note.kind === "error" ? "alert" : "status" }, h("span", { class: "msg" }, note.text, note.detail ? details(h("div", { class: "faint" }, note.detail)) : null), h("button", { class: "btn ghost", type: "button", "data-focus": "note-close", "aria-label": "close this message", onclick: () => say(null, null) }, "✕")) : null,
    ].filter(Boolean);
    // A button of the strip that held the focus is replaced here: its new one takes it.
    // One that was disabled then (a step running) takes it back when the strip has it.
    const held = bar.contains(document.activeElement) ? document.activeElement : null;
    const key = held && held !== bar ? held.getAttribute?.("data-focus") || null : null;
    bar.hidden = !kids.length;
    fill(bar, kids);
    if (held && held !== bar && !bar.contains(held)) {
      wanted = key;
      refocus(key);
    }
    if (document.activeElement === bar && wanted) {
      const el = [...bar.querySelectorAll("button")].find((x) => x.getAttribute("data-focus") === wanted && !x.disabled);
      if (el) {
        wanted = null;
        el.focus();
      }
    }
  }

  // The foot of the menu: whether this page saves changes, and, when it does not, why (one quiet line).
  function footLine() {
    const x = w();
    const name = S.project.name;
    if (!x || !x.can)
      return h(
        "div",
        { class: "write-reason", style: "margin-top:10px" },
        h("div", null, h("b", null, "Changes are off here: "), x?.reason || "this server does not say whether the page can save changes."),
        h("div", null, `The backlog of ${name}, as it is on disk. Nothing on this page changes it. Version ${S.coreVersion}.`),
      );
    const at = x.fetched_at ? ` Fetched ${new Date(x.fetched_at).toLocaleString()}.` : "";
    return h(
      "div",
      { style: "margin-top:10px" },
      h("div", null, "What you change here stays a draft until you publish it for review and someone approves it."),
      details(h("div", { class: "faint" }, `The backlog of ${name}. A change from this page is one commit on your batch branch, in the page's own clone; it reaches ${x.default_branch || "the default branch"} when its pull request is merged.${at} Version ${S.coreVersion}.`)),
    );
  }

  // The story's side panel: its moves, as buttons (the keyboard's way to the
  // drag), and Hand over when the story can be handed over.
  // The holder's actions a story has (dashboard-assign, contract 2): Assign…, Clear assignee…, Hand over….
  function holderActs(s) {
    const out = [];
    if (canAssign(s)) out.push({ focus: "assign", label: `${entryOf("assign").label || "Assign"}…`, run: () => openAssign(s.ref), kw: "assign assignee holder person agent todo write" });
    if (canClear(s)) out.push({ focus: "assign-clear", label: `${entryOf("assign-clear").label || "Clear assignee"}…`, run: () => openClear(s.ref), kw: "clear unassign assignee holder nobody write" });
    if (canHandOver(s)) out.push({ focus: "handover", label: `${entryOf("handover").label || "Hand over"}…`, run: () => openHandover(s.ref), kw: "handover assignee give person write" });
    return out;
  }
  function storyButtons(s) {
    const moves = movesOf(s);
    const acts = holderActs(s);
    if (!moves.length && !acts.length) return null;
    return h(
      "div",
      { class: "row write-acts" },
      moves.map((m) => h("button", { class: "btn", type: "button", "data-focus": `move-${m.to}`, disabled: !!busy, onclick: () => openMove(s.ref, m.to) }, `${m.label}…`)),
      acts.map((a) => h("button", { class: "btn", type: "button", "data-focus": a.focus, disabled: !!busy, onclick: a.run }, a.label)),
    );
  }
  // The palette's commands: a story's moves and its holder's actions, and the batch's Send and Discard.
  function storyCommands(s) {
    const out = movesOf(s).map((m) => ({ label: `${m.label}…`, run: () => openMove(s.ref, m.to), kw: "move status todo backlog planned write" }));
    for (const a of holderActs(s)) out.push({ label: a.label, run: a.run, kw: a.kw });
    out.push(...priorityCommands("story", s));
    return out;
  }
  function rootCommands() {
    const x = w();
    if (!x || !x.can) return [];
    const out = [];
    if (x.batch && x.batch.commits) out.push({ label: "Publish my changes for review…", run: confirmSend, group: "My changes", kw: "send push pull request batch" });
    if (x.batch) out.push({ label: "Discard my changes…", run: confirmDiscard, group: "My changes", kw: "end close batch" });
    out.push({ label: "Get the latest backlog", run: refresh, group: "My changes", kw: "refresh fetch pull request state code host" });
    for (const it of newLevel()?.items || []) if (!it.off) out.push({ label: `New ${it.label.toLowerCase()}…`, run: it.run, group: "New", kw: it.kw });
    return out;
  }

  // When the page opens: the refresh, once, then the page from its answer.
  function boot() {
    refresh();
  }

  // The editor's save (dashboard-editor, contract 9): the core's edit verb as edit-doc, through the one POST.
  const saveDoc = (fields) => post("/api/action", { verb: "edit-doc", fields });
  return { post, saveDoc, viewsNote, movesOf, canHandOver, canAssign, canClear, namesFor, assignNames, loadLine, assignPlan, openAssign, openClear, assignWhy, assignKey, laneDrop, laneWhy, canPriority, setPriority, prioritySelect, priorityCommands, priorityWhy, priorityKey, epicPriorityWhy, newPriority, dragCard, dropColumn, dragInitiative, dropInitiative, dragEpic, dropEpic, openMove, openHandover, openVerb, openCreate, openDecide, openFields, openLink, openUnlink, itemButtons, itemCommands, newOnRow, itemCreateCommands, createEntry, createRefusal, newHint, newFields, saveNew, finishNew, newLevel, newButton, canRank, dragTreeRow, rankKey, openRank, confirmSend, confirmDiscard, refresh, paint, footLine, storyButtons, storyCommands, rootCommands, boot, sendWords, carryWords, ROUTES };
})();
