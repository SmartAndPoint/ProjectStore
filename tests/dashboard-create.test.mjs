// projectstore — tests/dashboard-create.test.mjs: New on the backlog tree
// (PS-DASHBOARD, "New on the backlog tree makes an initiative, an epic or a
// story through the create verb and opens it in the editor"; the spec "The
// page's New: an initiative, an epic or a story made by the create verb from
// the backlog tree, then opened in its editor", alias `dashboard-create`).
//
// Contracts 1 and 2 run the write module over a world of
// tests/fixtures/dashboard-world.mjs (a bare `origin`, a vault cloned from it,
// a project bound to it, HOME and git's configuration inside the world), and
// read the spawn record for "no call" and the argv. Contracts 3 and 5 load the
// page's write.js in a `vm` context with a stub document, and read what it
// draws and what it posts. Since New opens the item panel (the spec
// dashboard-new), the dialog of contract 4 is gone: the rules the panel's Save
// asks of write.js (+ New, the hints, the request, the step after Save) are
// tested here, the panel itself in tests/dashboard-page.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import vm from "node:vm";
import { hermeticGit, makeWorld, REPO } from "./fixtures/dashboard-world.mjs";
import { WRITE_VERBS, checkRequest, positionalsOf, subjectOf } from "../dashboard/lib/write.mjs";
import { loadHarnesses } from "../scripts/harness.mjs";
import { derivedViewPaths, loadLayout, stateDir } from "../scripts/lib.mjs";

hermeticGit();

async function withWorld(opts, fn) {
  const w = await makeWorld(opts);
  try {
    return await fn(w);
  } finally {
    await w.cleanup();
  }
}
async function writable(w, opts) {
  const writer = await w.open(opts);
  const r = await writer.refresh();
  assert.equal(r.body.write.can, true, r.body.write.reason);
  return writer;
}
const cliCalls = (w, from) => w.record.slice(from).filter((e) => e.cmd === process.execPath && e.argv[1] === "create");
const headOf = (w, clone) => w.git(clone, "rev-parse", "HEAD");
const porcelain = (w, clone) => w.git(clone, "status", "--porcelain", "--untracked-files=all");
const batchBranches = (w, clone) => w.git(clone, "for-each-ref", "--format=%(refname:short)", "refs/heads/dashboard/");
const committedFiles = (w, clone, rev = "HEAD") =>
  w.git(clone, "diff-tree", "--no-commit-id", "--name-only", "-r", rev).split("\n").filter(Boolean).sort();
const subjectAt = (w, clone, rev = "HEAD") => w.git(clone, "log", "-1", "--format=%s", rev);
const cloneState = (w, clone) => ({ head: headOf(w, clone), status: porcelain(w, clone) });
// Every file under `dir`, hashed, names in `skip` left out at any depth.
function treeHash(dir, skip = new Set()) {
  const h = createHash("sha256");
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      if (skip.has(name)) continue;
      const p = join(d, name);
      const st = lstatSync(p);
      if (st.isSymbolicLink()) h.update(`${p}\0link\0`);
      else if (st.isDirectory()) walk(p);
      else h.update(`${p}\0`).update(readFileSync(p)).update("\0");
    }
  };
  walk(dir);
  return h.digest("hex");
}
// The paths of derivedViewPaths for the engineering layout, as a set.
const VIEWS = (() => {
  const v = derivedViewPaths(loadLayout("engineering"));
  return new Set([v.board, v.codeMap, v.graph, v.flow, v.specTree, ...v.indexes.map((x) => x.path)].filter(Boolean));
})();
const story = (fields = {}) => ({ verb: "create-story", fields: { epic: "PS-X", title: "Faster login", ...fields } });
const epic = (fields = {}) => ({ verb: "create-epic", fields: { epic: "PS-NEW", title: "Onboarding", ...fields } });
const initiative = (fields = {}) => ({ verb: "create-initiative", fields: { title: "Faster onboarding", ...fields } });

// ─── Contract 1: the three rows of the table ─────────────────────────────

// [dashboard-create#1]
test("dashboard create: the three entries are labelled, run create with the kind's word first, and fill one of its forms", () => {
  const by = Object.fromEntries(WRITE_VERBS.map((v) => [v.verb, v]));
  assert.equal(by["create-initiative"].label, "Create initiative");
  assert.equal(by["create-epic"].label, "Create epic");
  assert.equal(by["create-story"].label, "Create story");
  // [dashboard-new#7] Each create row also takes the editor's text and its pictures.
  assert.deepEqual(Object.keys(by["create-initiative"].fields), ["title", "text", "files"]);
  // [dashboard-priority#1] An epic and a story also take an optional priority.
  assert.deepEqual(Object.keys(by["create-epic"].fields), ["epic", "title", "initiative", "priority", "text", "files"]);
  assert.deepEqual(Object.keys(by["create-story"].fields), ["epic", "title", "priority", "text", "files"]);
  for (const v of ["create-epic", "create-story"]) assert.equal(by[v].fields.priority.optional, true);
  assert.equal(by["create-epic"].fields.initiative.optional, true);
  for (const v of ["create-initiative", "create-epic", "create-story"]) assert.equal(by[v].fields.title.max, 200);
  const ok = (req) => {
    const c = checkRequest(req);
    assert.equal(c.ok, true, c.error);
    return c;
  };
  assert.deepEqual(positionalsOf(ok(story())), ["story", "PS-X", "Faster login"]);
  assert.deepEqual(positionalsOf(ok(epic())), ["epic", "PS-NEW", "Onboarding"]);
  assert.deepEqual(positionalsOf(ok(initiative())), ["initiative", "Faster onboarding"]);
  assert.equal(subjectOf(ok(story())), "create story in PS-X: Faster login");
  assert.equal(subjectOf(ok(epic())), "create epic PS-NEW: Onboarding");
  assert.equal(
    subjectOf(ok(epic({ initiative: "faster-onboarding" }))),
    "create epic PS-NEW in faster-onboarding: Onboarding",
  );
  assert.equal(subjectOf(ok(initiative())), "create initiative Faster onboarding");
});

// [dashboard-create#1]
test("dashboard create: a title that is empty, only spaces, holds a line break or a tab, or is 201 characters, an epic id outside the folder rule, and an initiative on a story are refused before any process", () => {
  const bad = [
    story({ title: "" }),
    story({ title: "   " }),
    story({ title: "a\nb" }),
    story({ title: "a\tb" }),
    story({ title: "x".repeat(201) }),
    initiative({ title: "y".repeat(201) }),
    epic({ epic: "A B" }),
    epic({ epic: ".hidden" }),
    epic({ epic: "../X" }),
    epic({ initiative: "a b" }),
    story({ epic: "" }),
    { verb: "create-story", fields: { epic: "PS-X", title: "T", initiative: "i" } },
    { verb: "create-epic", fields: { title: "T" } },
  ];
  for (const req of bad) assert.equal(checkRequest(req).ok, false, JSON.stringify(req));
  assert.match(checkRequest(story({ title: "x".repeat(201) })).error, /201 characters long; it takes at most 200/);
  assert.match(checkRequest(story({ title: "  " })).error, /^title is empty$/);
  // 200 characters, counted in code points after the trim, pass.
  assert.equal(checkRequest(story({ title: ` ${"ё".repeat(200)} ` })).ok, true);
});

// [dashboard-create#1]
test("dashboard create: a story's preview runs `create --json -- story <EPIC> <title>` and answers its plan, with the clone unchanged; a 400 starts no process", async () => {
  await withWorld({}, async (w) => {
    const writer = await writable(w);
    const clone = writer.paths.clone;
    const before = cloneState(w, clone);
    let from = w.record.length;
    const r = await writer.preview(story());
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.ok, true);
    const { result } = r.body;
    assert.equal(result.kind, "story");
    assert.equal(result.rel, "epics/PS-X/stories/story-faster-login.md");
    assert.equal(result.path, join(w.vault, result.rel), "the path in the bound vault");
    assert.match(String(result.row), /story-faster-login\.md/);
    assert.equal(result.write, false);
    assert.deepEqual(cloneState(w, clone), before, "HEAD and the working tree are unchanged");
    const [call] = cliCalls(w, from);
    assert.ok(call, "create ran");
    assert.deepEqual(call.argv.slice(call.argv.indexOf("--")), ["--", "story", "PS-X", "Faster login"]);
    assert.ok(call.argv.includes("--json"));
    assert.ok(!call.argv.includes("--write"), "a preview plans");
    // A title that starts with - is the title.
    const dash = await writer.preview(story({ title: "-x title" }));
    assert.equal(dash.status, 200, JSON.stringify(dash.body));
    assert.equal(dash.body.result.rel, "epics/PS-X/stories/story-x-title.md");
    // A 400: no process.
    from = w.record.length;
    for (const req of [story({ title: "a\nb" }), epic({ epic: "A B" }), story({ title: "z".repeat(201) })]) {
      const bad = await writer.preview(req);
      assert.equal(bad.status, 400, JSON.stringify(bad.body));
      const act = await writer.action(req);
      assert.equal(act.status, 400, JSON.stringify(act.body));
    }
    assert.deepEqual(cliCalls(w, from), [], "no call");
  });
});

// ─── Contract 2: a create is one commit with the new file ────────────────

// [dashboard-create#2]
test("dashboard create: a story is one commit of the story and its epic.md, with create's subject and the mark, and no derived view", async () => {
  await withWorld({}, async (w) => {
    const writer = await writable(w);
    const clone = writer.paths.clone;
    const r = await writer.action(story());
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.ok, true);
    assert.equal(r.body.result.rel, "epics/PS-X/stories/story-faster-login.md");
    assert.equal(r.body.write.batch.commits, 1);
    assert.deepEqual(committedFiles(w, clone), ["epics/PS-X/epic.md", "epics/PS-X/stories/story-faster-login.md"]);
    assert.equal(subjectAt(w, clone), "create story in PS-X: Faster login");
    const text = w.git(clone, "show", "HEAD:epics/PS-X/stories/story-faster-login.md");
    assert.match(text, /^written_by_verb: "create /m);
    assert.match(w.git(clone, "show", "HEAD:epics/PS-X/epic.md"), /story-faster-login\.md/);
    for (const f of committedFiles(w, clone)) assert.ok(!VIEWS.has(f), `${f} is no derived view`);
    assert.equal(porcelain(w, clone), "", "the clone is clean after the action");
  });
});

// [dashboard-create#2]
test("dashboard create: an initiative, then an epic in it and an epic with none, are one commit each; the epic names its initiative", async () => {
  await withWorld({}, async (w) => {
    const writer = await writable(w);
    const clone = writer.paths.clone;
    const i = await writer.action(initiative());
    assert.equal(i.status, 200, JSON.stringify(i.body));
    assert.equal(i.body.ok, true, i.body.error);
    assert.equal(i.body.result.index, null, "an initiative has no index row");
    assert.deepEqual(committedFiles(w, clone), ["initiatives/faster-onboarding.md"]);
    assert.equal(subjectAt(w, clone), "create initiative Faster onboarding");

    const e = await writer.action(epic({ initiative: "faster-onboarding" }));
    assert.equal(e.status, 200, JSON.stringify(e.body));
    assert.equal(e.body.ok, true, e.body.error);
    assert.deepEqual(committedFiles(w, clone), ["epics/PS-NEW/epic.md"]);
    assert.equal(subjectAt(w, clone), "create epic PS-NEW in faster-onboarding: Onboarding");
    assert.match(w.git(clone, "show", "HEAD:epics/PS-NEW/epic.md"), /^initiative: "?faster-onboarding"?$/m);

    const loose = await writer.action(epic({ epic: "PS-LOOSE", title: "Loose" }));
    assert.equal(loose.body.ok, true, loose.body.error);
    assert.deepEqual(committedFiles(w, clone), ["epics/PS-LOOSE/epic.md"]);
    assert.equal(subjectAt(w, clone), "create epic PS-LOOSE: Loose");
    assert.equal(loose.body.write.batch.commits, 3);
  });
});

// [dashboard-create#2]
test("dashboard create: an epic id that exists, a story file that exists, a slug that clashes with another number, and an initiative that names none are refused with create's words, the clone as it was and no batch", async () => {
  const numbered =
    '---\ntype: story\nid: "story-006-faster-login"\nepic: "PS-X"\ntitle: "Faster login"\nstatus: planned\n---\n\n# Faster login\n';
  await withWorld({ files: { "epics/PS-X/stories/story-006-faster-login.md": numbered } }, async (w) => {
    const writer = await writable(w);
    const clone = writer.paths.clone;
    const before = cloneState(w, clone);
    const cases = [
      [epic({ epic: "PS-X" }), /PS-X|exists/],
      [story({ title: "A" }), /story-a\.md/],
      [story(), /story-006-faster-login/],
      [epic({ initiative: "no-such-initiative" }), /no-such-initiative|initiative/],
    ];
    for (const [req, said] of cases) {
      const r = await writer.action(req);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.ok, false, JSON.stringify(req));
      assert.match(r.body.error, said);
      assert.ok(!r.body.error.includes(writer.place), "the answer names the project's paths, not the place's");
      assert.deepEqual(cloneState(w, clone), before, `the clone is as it was after ${req.verb}`);
      assert.equal(batchBranches(w, clone), "", "no batch branch");
      assert.equal(r.body.write.batch, null);
    }
  });
});

// [dashboard-create#2]
test("dashboard create: a story in an epic whose story list is no table is one commit of the story alone, with the note epic-row-missing (edge)", async () => {
  const listEpic =
    '---\ntype: epic\nid: "PS-L"\ntitle: "L"\nstatus: planned\n---\n\n# PS-L: L\n\n## Stories\n\n- [a](./stories/story-a.md)\n';
  await withWorld({ files: { "epics/PS-L/epic.md": listEpic } }, async (w) => {
    const writer = await writable(w);
    const clone = writer.paths.clone;
    const r = await writer.action(story({ epic: "PS-L" }));
    assert.equal(r.body.ok, true, r.body.error);
    assert.deepEqual([...r.body.result.notes], ["epic-row-missing"]);
    assert.deepEqual(committedFiles(w, clone), ["epics/PS-L/stories/story-faster-login.md"]);
    assert.equal(w.git(clone, "show", "HEAD:epics/PS-L/epic.md"), listEpic.trimEnd(), "the epic is as it was");
  });
});

// [dashboard-create#1] [dashboard-new#5]
test("dashboard create: a title within 200 characters whose file name passes the core's byte limit is refused by create, ok false, with its words and the clone as it was", async () => {
  await withWorld({}, async (w) => {
    const writer = await writable(w);
    const clone = writer.paths.clone;
    const before = cloneState(w, clone);
    const req = initiative({ title: "漢".repeat(90) });
    assert.equal(checkRequest(req).ok, true, "the page's own check passes it");
    for (const step of ["preview", "action"]) {
      const r = await writer[step](req);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.ok, false);
      assert.match(r.body.error, /file name is \d+ bytes.*shorten the title/);
      assert.deepEqual(cloneState(w, clone), before);
      assert.equal(batchBranches(w, clone), "");
    }
  });
});

// [dashboard-create#2]
test("dashboard create: with every manifest's session id and project variable set, the three creates leave the bound checkout byte-identical and no *.writes folder", async () => {
  await withWorld({}, async (w) => {
    const manifests = [...loadHarnesses().values()];
    const sessionVars = manifests.map((m) => m.runtime?.session_id_env).filter(Boolean);
    const projectVars = manifests.map((m) => m.runtime?.project_dir_env).filter(Boolean);
    const env = { ...w.env, PROJECTSTORE_PROJECT_DIR: w.project };
    for (const k of sessionVars) env[k] = "dash-session-create";
    for (const k of projectVars) env[k] = w.project;
    const writer = await writable(w, { env });
    const bound = treeHash(w.repo);
    for (const req of [initiative(), epic({ initiative: "faster-onboarding" }), story({ epic: "PS-NEW" })]) {
      const r = await writer.action(req);
      assert.equal(r.body.ok, true, `${req.verb}: ${r.body.error}`);
    }
    assert.equal(treeHash(w.repo), bound, "the bound checkout is byte-identical");
    for (const dir of [w.project, writer.paths.binding]) {
      const sessions = stateDir(dir);
      const found = existsSync(sessions) ? readdirSync(sessions).filter((n) => n.endsWith(".writes")) : [];
      assert.deepEqual(found, [], `no record of writes under ${sessions}`);
    }
  });
});

// ─── Contracts 3 to 5: the page, app.js and write.js in one vm ──────────

const PUBLIC = join(REPO, "dashboard", "public");
const src = (name) => readFileSync(join(PUBLIC, name), "utf8");

// A stand-in for the DOM: elements with parents, listeners, classes and the
// few selectors app.js and write.js ask for.
class El {
  constructor(tag) {
    this.tag = tag;
    this.attrs = {};
    this.kids = [];
    this.nodeType = 1;
    this.cls = new Set();
    this.listeners = {};
    this.parent = null;
    this.value = "";
    this.disabled = false;
    this.hidden = false;
    this.classList = {
      add: (...c) => c.forEach((x) => this.cls.add(x)),
      remove: (...c) => c.forEach((x) => this.cls.delete(x)),
      contains: (c) => this.cls.has(c),
      toggle: (c, on) => ((on ?? !this.cls.has(c)) ? this.cls.add(c) : this.cls.delete(c)),
    };
  }
  set className(v) {
    this.cls = new Set(String(v).split(/\s+/).filter(Boolean));
  }
  get className() {
    return [...this.cls].join(" ");
  }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
  }
  getAttribute(k) {
    return this.attrs[k] ?? null;
  }
  removeAttribute(k) {
    delete this.attrs[k];
  }
  addEventListener(t, fn) {
    (this.listeners[t] ||= []).push(fn);
  }
  fire(t, ev = {}) {
    const e = { target: this, key: "", preventDefault() {}, stopPropagation() {}, ...ev };
    return (this.listeners[t] || []).map((fn) => fn(e));
  }
  click() {
    return this.fire("click");
  }
  append(...kids) {
    for (const k of kids) {
      if (k && k.nodeType === 1) k.parent = this;
      this.kids.push(k);
    }
  }
  replaceChildren(...kids) {
    this.kids = [];
    this.append(...kids);
  }
  prepend(...kids) {
    const rest = this.kids;
    this.kids = [];
    this.append(...kids, ...rest);
  }
  remove() {
    if (this.parent) this.parent.kids = this.parent.kids.filter((k) => k !== this);
  }
  focus() {
    doc.activeElement = this;
  }
  get isConnected() {
    return true;
  }
  get offsetParent() {
    return this.hidden ? null : {};
  }
  get tabIndex() {
    return this.attrs.tabindex === undefined ? 0 : Number(this.attrs.tabindex);
  }
  contains(el) {
    return el === this || this.all().includes(el);
  }
  all() {
    return this.kids.filter((k) => k && k.nodeType === 1).flatMap((k) => [k, ...k.all()]);
  }
  text() {
    return this.kids.map((k) => (k && k.nodeType === 3 ? k.data : k && k.nodeType === 1 ? k.text() : "")).join("");
  }
  set textContent(v) {
    this.kids = [{ nodeType: 3, data: String(v) }];
  }
  get textContent() {
    return this.text();
  }
  // `tag`, `.class` or `tag.class`, comma-separated.
  matches(sel) {
    return sel.split(",").some((p) => {
      const m = /^([a-z0-9]*)((?:\.[\w-]+)*)$/.exec(p.trim());
      if (!m) return false;
      return (
        (!m[1] || this.tag === m[1]) &&
        m[2]
          .split(".")
          .filter(Boolean)
          .every((c) => this.cls.has(c))
      );
    });
  }
  closest(sel) {
    for (let e = this; e; e = e.parent) if (e.matches(sel)) return e;
    return null;
  }
  querySelectorAll(sel) {
    return this.all().filter((e) => e.matches(sel));
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }
}
const doc = { activeElement: null };

// A writable page's write.verbs: the server's own table.
const writeOf = (verbs = JSON.parse(JSON.stringify(WRITE_VERBS)), more = {}) => ({
  can: true,
  reason: null,
  verbs,
  default_branch: "main",
  fetched_at: "2026-11-25T08:00:00.000Z",
  batch: null,
  pull_requests: null,
  kept: [],
  ...more,
});
const STATE = (write) => ({
  write,
  me: "Test Person",
  coreVersion: "0.0.0",
  project: { name: "proj" },
  people: [],
  assignees: [],
  initiatives: [
    {
      id: "faster-onboarding",
      title: "Faster onboarding",
      rel: "initiatives/faster-onboarding.md",
      stage: "proposed",
      priority: "p2",
      owner: "",
      counts: { done: 0, active: 0, backlog: 1 },
    },
  ],
  epics: [
    {
      id: "PS-X",
      title: "X",
      rel: "epics/PS-X/epic.md",
      group: "faster-onboarding",
      place: 0,
      status: "planned",
      priority: "p2",
      stories: 1,
      counts: { done: 0, active: 0, backlog: 1 },
    },
    {
      id: "PS-L",
      title: "Loose",
      rel: "epics/PS-L/epic.md",
      group: null,
      place: 0,
      status: "planned",
      priority: "p2",
      stories: 0,
      counts: { done: 0, active: 0, backlog: 0 },
    },
  ],
  stories: [
    {
      ref: "PS-X/story-a",
      epic: "PS-X",
      title: "A",
      rel: "epics/PS-X/stories/story-a.md",
      status: "planned",
      column: "Backlog",
      priority: "p2",
      subtasks: [],
      place: 0,
    },
  ],
});

// The page over `S`: app.js, then write.js, in one context. `answers` gives
// the write routes' answers by path, `state` what /api/state answers next
// (or an Error, for a read that fails).
function page(S, { answers = {}, state = null } = {}) {
  const els = {
    "#write": new El("div"),
    "#modal": new El("div"),
    "#view": new El("section"),
    "#toasts": new El("div"),
  };
  els["#modal"].hidden = true;
  const posts = [];
  const opened = [];
  const toasts = [];
  const newOpened = [];
  const palettes = [];
  const meta = new El("meta");
  meta.setAttribute("content", "the-run-token");
  const document = Object.assign(doc, {
    activeElement: null,
    body: new El("body"),
    createElement: (t) => new El(t),
    createTextNode: (t) => ({ nodeType: 3, data: String(t) }),
    querySelector: (sel) => (sel.startsWith("meta") ? meta : els[sel] || null),
    querySelectorAll: () => [],
    addEventListener() {},
  });
  const ctx = {
    document,
    ico: (name) => {
      const i = new El("i");
      i.className = `ico ${name}`;
      return i;
    },
    render() {},
    fill: (el, ...kids) =>
      el.replaceChildren(
        ...kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false && k !== ""),
      ),
    kv: (...pairs) => {
      const d = new El("div");
      for (const [k, v] of pairs.filter(Boolean))
        d.append(...[k, v].map((x) => (x && x.nodeType === 1 ? x : { nodeType: 3, data: String(x) })));
      return d;
    },
    openDrawer: (kind, id) => opened.push([kind, id]),
    openNew: (kind, preset) => (newOpened.push([kind, JSON.parse(JSON.stringify(preset))]), true),
    openPalette: (level) => palettes.push(level),
    loadArtifacts: async () => {},
    fetchItem() {},
    fetch: async (url, opts = {}) => {
      if (url === "/api/state") {
        if (state instanceof Error) throw state;
        return { status: 200, json: async () => state || ctx.__p.S() };
      }
      const body = JSON.parse(opts.body);
      posts.push({ url, ...body });
      const a = answers[url] || { ok: true, result: null };
      return {
        status: a.status || (a.ok ? 200 : 400),
        json: async () => ({ ...a, write: a.write || ctx.__p.S().write }),
      };
    },
    setTimeout,
    Promise,
    Element: El,
  };
  vm.createContext(ctx);
  vm.runInContext(src("app.js"), ctx, { filename: "app.js" });
  vm.runInContext(
    `${src("write.js")}\nglobalThis.__p = { viewBacklog, ui, S: () => S, setS(v) { S = v; }, toastOf: toast, writeUi };`,
    ctx,
    { filename: "write.js" },
  );
  // The toasts the page shows, as [kind, what, why].
  vm.runInContext("toast = (...a) => globalThis.__toasts.push(a);", Object.assign(ctx, { __toasts: toasts }));
  ctx.__p.setS(S);
  ctx.__p.ui.filter = "";
  ctx.__p.ui.hideDone = false;
  ctx.__p.ui.seenOpen = true;
  const tree = () => ctx.__p.viewBacklog();
  const rows = () =>
    tree()
      .all()
      .filter((e) => e.tag === "tr" && e.attrs["data-key"]);
  const buttons = (root) => root.all().filter((e) => e.tag === "button");
  const words = (root) => buttons(root).map((b) => b.text());
  const dialog = () => els["#modal"];
  return {
    ctx,
    ui: ctx.__p.writeUi,
    p: ctx.__p,
    els,
    posts,
    opened,
    toasts,
    newOpened,
    palettes,
    tree,
    rows,
    buttons,
    words,
    dialog,
  };
}
// A value of the page's realm as plain JSON, for deepStrictEqual.
const plain = (x) => JSON.parse(JSON.stringify(x));
const settleUi = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};

// [dashboard-create#3] [dashboard-new#1]
test("dashboard create page: a writable page draws no New in the toolbar, New epic on each initiative row and on No initiative, New story on each epic row, none on a story row, and the palette's lines", () => {
  const w = page(STATE(writeOf()));
  w.p.ui.open = new Set(["i:faster-onboarding", "i:", "e:PS-X", "e:PS-L"]);
  const t = w.tree();
  const bar = t.all().find((e) => e.cls.has("toolbar"));
  assert.deepEqual(
    w.words(bar).filter((x) => /New/.test(x)),
    [],
    "the toolbar has no New of its own: + New stands in the top bar",
  );
  const byKey = Object.fromEntries(w.rows().map((r) => [r.attrs["data-key"], r]));
  const newIn = (key) =>
    w
      .buttons(byKey[key])
      .filter((b) => b.cls.has("row-new"))
      .map((b) => b.text());
  assert.deepEqual(newIn("i:faster-onboarding"), ["+ New epic"]);
  assert.deepEqual(newIn("e:PS-X"), ["+ New story"]);
  assert.deepEqual(newIn("e:PS-L"), ["+ New story"]);
  assert.deepEqual(newIn("i:"), ["+ New epic"], "the No initiative row's New makes an epic with none");
  assert.equal(
    w.buttons(byKey["i:"]).find((b) => b.cls.has("row-new")).attrs["aria-label"],
    "New epic with no initiative",
  );
  assert.equal(
    w.buttons(byKey["e:PS-X"]).find((b) => b.cls.has("row-new")).attrs["aria-label"],
    "New story in PS-X · X",
  );
  assert.deepEqual(newIn("s:PS-X/story-a"), [], "a story row has no New");
  assert.deepEqual(
    [
      ...w.ui
        .rootCommands()
        .filter((c) => c.group === "New")
        .map((c) => c.label),
    ],
    ["New initiative…", "New epic…", "New story…"],
  );
  // The palette's lines for a selected epic and initiative.
  assert.deepEqual([...w.ui.itemCreateCommands("epic", "PS-X").map((c) => c.label)], ["New story in this epic…"]);
  assert.deepEqual(
    [...w.ui.itemCreateCommands("initiative", "faster-onboarding").map((c) => c.label)],
    ["New epic in this initiative…"],
  );
  assert.equal(w.ui.itemCreateCommands("story", "PS-X/story-a").length, 0);
});

// [dashboard-create#3]
test("dashboard create page: a done epic has no New story and a rejected or deferred initiative no New epic, on the row and in the palette (edge)", () => {
  const S = STATE(writeOf());
  S.epics[0].status = "done";
  S.initiatives[0].stage = "rejected";
  const w = page(S);
  w.p.ui.open = new Set(["i:faster-onboarding", "i:"]);
  const byKey = Object.fromEntries(w.rows().map((r) => [r.attrs["data-key"], r]));
  assert.ok(!w.words(byKey["e:PS-X"]).some((x) => /New/.test(x)), "no New story on a done epic");
  assert.ok(!w.words(byKey["i:faster-onboarding"]).some((x) => /New/.test(x)), "no New epic on a rejected initiative");
  assert.equal(w.ui.itemCreateCommands("epic", "PS-X").length, 0);
  assert.equal(w.ui.itemCreateCommands("initiative", "faster-onboarding").length, 0);
  S.initiatives[0].stage = "deferred";
  assert.equal(w.ui.itemCreateCommands("initiative", "faster-onboarding").length, 0);
  S.initiatives[0].stage = "done";
  assert.equal(
    w.ui.itemCreateCommands("initiative", "faster-onboarding").length,
    1,
    "an initiative whose epics are all done takes a new one",
  );
});

// [dashboard-create#3]
test("dashboard create page: a page that cannot write draws no New and the palette offers none; with create-story alone only epic rows have New (edge)", () => {
  const ro = page(STATE({ can: false, reason: "read-only for the test", verbs: [] }));
  ro.p.ui.open = new Set(["i:faster-onboarding", "e:PS-X"]);
  assert.ok(!ro.words(ro.tree()).some((x) => /New/.test(x)), "no New anywhere");
  assert.equal(ro.ui.rootCommands().filter((c) => c.group === "New").length, 0);
  const one = page(STATE(writeOf(JSON.parse(JSON.stringify(WRITE_VERBS.filter((v) => v.verb === "create-story"))))));
  one.p.ui.open = new Set(["i:faster-onboarding", "e:PS-X"]);
  const t = one.tree();
  const bar = t.all().find((e) => e.cls.has("toolbar"));
  assert.ok(!one.words(bar).some((x) => /New/.test(x)), "no New in the toolbar");
  const byKey = Object.fromEntries(one.rows().map((r) => [r.attrs["data-key"], r]));
  assert.ok(!one.words(byKey["i:faster-onboarding"]).some((x) => /New/.test(x)), "no New epic on the initiative row");
  assert.deepEqual(
    one.words(byKey["e:PS-X"]).filter((x) => /New/.test(x)),
    ["+ New story"],
  );
});

// [dashboard-create#3]
// [dashboard-new#1]
test("dashboard create page: a search that narrows the tree keeps New on the rows it shows, and a click on a row's New opens the new state with its epic and not the row's drawer", () => {
  const w = page(STATE(writeOf()));
  w.p.ui.filter = "X";
  const row = w.rows().find((r) => r.attrs["data-key"] === "e:PS-X");
  assert.ok(row, "the epic row is shown under the search");
  const btn = w.buttons(row).find((b) => b.cls.has("row-new"));
  assert.ok(btn, "New story is there under the search");
  // The row's own click, as the browser sends it for a click on the button.
  for (const fn of row.listeners.click || []) fn({ target: btn });
  assert.deepEqual(w.opened, [], "the row's drawer does not open");
  btn.click();
  assert.equal(w.dialog().hidden, true, "no dialog");
  assert.deepEqual(w.newOpened, [["story", { epic: "PS-X" }]], "the item panel's new state, its epic preset");
});

const PLAN = {
  write: false,
  kind: "story",
  path: "/vault/epics/PS-X/stories/story-faster-login.md",
  rel: "epics/PS-X/stories/story-faster-login.md",
  fields: {},
  mark: null,
  index: null,
  row: "| [story-faster-login](./stories/story-faster-login.md) | planned | Faster login |",
  notes: [],
  reconcile: null,
  left: [],
  declined: false,
  error: null,
};
const inputsOf = (w) =>
  w
    .dialog()
    .all()
    .filter((e) => e.tag === "input");
const primaryOf = (w) =>
  w
    .dialog()
    .all()
    .find((e) => e.tag === "button" && e.cls.has("primary"));
const type = (input, text) => {
  input.value = text;
  input.fire("input");
};
const BATCH = {
  branch: "dashboard/p/20261125T080000Z",
  started_at: "2026-11-25T08:00:00Z",
  commits: 1,
  pull_request: null,
};

// [dashboard-new#1]
test("dashboard new page: + New and the key C's level offer an initiative, an epic and a story while the page can write; Story is off with no open epic; a page that cannot write, or lists no create row, has none", () => {
  const w = page(STATE(writeOf()));
  const lvl = w.ui.newLevel();
  assert.equal(lvl.title, "New");
  assert.deepEqual(plain(lvl.items.map((i) => [i.label, i.off])), [
    ["Initiative", false],
    ["Epic", false],
    ["Story", false],
  ]);
  const btn = w.ui.newButton();
  assert.equal(btn.text(), "+ New");
  assert.ok(btn.cls.has("primary"), "a primary button");
  btn.click();
  assert.equal(w.palettes.length, 1, "it opens the palette");
  assert.deepEqual(plain(w.palettes[0].items.map((i) => i.label)), ["Initiative", "Epic", "Story"]);
  lvl.items[2].run();
  lvl.items[1].run();
  assert.deepEqual(w.newOpened, [
    ["story", {}],
    ["epic", {}],
  ]);
  const S = STATE(writeOf());
  for (const e of S.epics) e.status = "done";
  const d = page(S);
  const story = d.ui.newLevel().items.find((i) => i.label === "Story");
  assert.equal(story.off, true);
  assert.equal(story.hint, "make an epic first");
  assert.ok(!d.ui.rootCommands().some((c) => c.label === "New story…"), "no palette line that cannot run");
  const ro = page(STATE({ can: false, reason: "read-only for the test", verbs: [] }));
  assert.equal(ro.ui.newLevel(), null);
  assert.equal(ro.ui.newButton(), null);
  const none = page(STATE(writeOf(plain(WRITE_VERBS.filter((v) => !v.verb.startsWith("create-"))))));
  assert.equal(none.ui.newButton(), null);
});

// [dashboard-new#1]
test("dashboard new page: an epic's panel offers New story… and an initiative's New epic…, each opening the new state with its preset; the keys list names C, and C opens the New level", () => {
  const w = page(STATE(writeOf()));
  const epicActs = w.buttons(w.ui.itemButtons("epic", "PS-X"));
  const ns = epicActs.find((b) => b.text() === "New story…");
  assert.ok(ns, w.words(w.ui.itemButtons("epic", "PS-X")).join(", "));
  ns.click();
  const ne = w.buttons(w.ui.itemButtons("initiative", "faster-onboarding")).find((b) => b.text() === "New epic…");
  ne.click();
  assert.deepEqual(w.newOpened, [
    ["story", { epic: "PS-X" }],
    ["epic", { initiative: "faster-onboarding" }],
  ]);
  const keys = src("keys.js");
  assert.match(keys, /\["C", "New: add an initiative, an epic or a story"\]/);
  assert.match(
    keys,
    /else if \(k === "c" \|\| k === "C"\) \{[\s\S]{0,200}const lvl = writeUi\.newLevel\(\);\s*if \(lvl\) \(done\(\), openPalette\(lvl\)\);/,
  );
  assert.match(src("views.js"), /writeUi\.newButton\(\)/, "the top bar of every view draws + New");
  assert.doesNotMatch(src("app.js"), /newInToolbar/);
});

// [dashboard-new#4]
test("dashboard new page: Save is off with a hint for an empty or long title, an epic ID missing or outside the rule, and a story's epic missing, unknown or done; the request names the inputs, the text and the pictures", () => {
  const w = page(STATE(writeOf()));
  const hint = (kind, f) => w.ui.newHint(kind, { title: "", id: "", epic: "", initiative: "", ...f });
  assert.match(hint("story", {}), /Give the story a title\./);
  assert.match(hint("initiative", { title: "x".repeat(201) }), /201 characters long; it takes at most 200/);
  assert.equal(hint("initiative", { title: " T " }), null);
  assert.match(hint("epic", { title: "T" }), /Give the epic an ID/);
  assert.match(hint("epic", { title: "T", id: "A B" }), /A B cannot be an epic's ID/);
  assert.equal(hint("epic", { title: "T", id: "PS-NEW" }), null);
  assert.match(hint("story", { title: "T" }), /Pick the epic the story goes in\./);
  assert.match(hint("story", { title: "T", epic: "PS-NO" }), /There is no epic PS-NO\./);
  assert.equal(hint("story", { title: "T", epic: "PS-X" }), null);
  const S = STATE(writeOf());
  S.epics[0].status = "done";
  assert.match(page(S).ui.newHint("story", { title: "T", epic: "PS-X" }), /PS-X is done\./);
  const files = [{ name: "0123456789abcdef.png", data: "AAAA" }];
  const cases = [
    [
      "epic",
      { title: " On ", id: "PS-NEW", initiative: "faster-onboarding" },
      [],
      { title: "On", text: "## Description\n", epic: "PS-NEW", initiative: "faster-onboarding" },
    ],
    [
      "epic",
      { title: "On", id: "PS-NEW", initiative: "" },
      [],
      { title: "On", text: "## Description\n", epic: "PS-NEW" },
    ],
    ["story", { title: "T", epic: "PS-X" }, files, { title: "T", text: "## Description\n", epic: "PS-X", files }],
    ["initiative", { title: "I", epic: "PS-X" }, [], { title: "I", text: "## Description\n" }],
  ];
  for (const [kind, f, given, want] of cases) {
    const fields = plain(w.ui.newFields(kind, f, "## Description\n", given));
    assert.deepEqual(fields, want, kind);
    const c = checkRequest({ verb: `create-${kind}`, fields });
    assert.equal(c.ok, true, c.error);
  }
});

// [dashboard-new#5]
test("dashboard new page: a refusal is said in New's plain words with create's own under Details; a path that holds 'exists' is no taken name; a refusal keeps the reasons the core left; a story with no open epic opens nothing", async () => {
  const w = page(STATE(writeOf()));
  const words = (kind, e) => {
    const r = w.ui.createRefusal(kind, e);
    return r ? r.map((x) => x.text()).join(" | ") : null;
  };
  assert.match(
    words("epic", "epics/PS-X/epic.md exists; a create never overwrites, and the agent command asks there"),
    /There is an epic of this name already\. Choose another ID\. \| .*a create never overwrites/,
  );
  assert.match(
    words("story", "the file name is 273 bytes; it may be 239 (255 less 16 for the temporary name): shorten the title"),
    /The title is too long for a file name\. Shorten it\./,
  );
  assert.match(
    words("story", '"PS-NO" names no epic in epics: there is no epics/PS-NO/epic.md'),
    /That epic is not in the vault\./,
  );
  assert.equal(
    words("story", "epics/PS-X/stories/story-collision-course-exists-now.md could not be written: EACCES"),
    null,
    "create's own words stand",
  );
  const left = { ...PLAN, left: [{ what: "the Stories row", error: "the epic file changed meanwhile", finish: "x" }] };
  const r = page(STATE(writeOf()), {
    answers: { "/api/action": { ok: false, result: left, error: "left: the Stories row", write: writeOf() } },
  });
  const a = await r.ui.saveNew("story", { epic: "PS-X", title: "Faster login", text: "## Description\n" });
  assert.equal(a.ok, false);
  assert.match(a.error, /left: the Stories row \(the Stories row: the epic file changed meanwhile\)/);
  const S = STATE(writeOf());
  for (const e of S.epics) e.status = "done";
  const d = page(S);
  d.ui.openCreate("story", {});
  assert.deepEqual(d.newOpened, []);
  assert.match(d.toasts.at(-1)[2], /Make an epic first/);
});

// [dashboard-create#5] [dashboard-new#4]
test("dashboard new page: after Save the page reads the state again, unfolds the story's epic, opens the story's drawer and says the note in plain words", async () => {
  const after = STATE(writeOf(undefined, { batch: BATCH }));
  after.stories.push({
    ref: "PS-X/story-faster-login",
    epic: "PS-X",
    title: "Faster login",
    rel: PLAN.rel,
    status: "planned",
    column: "Backlog",
    priority: "p2",
    subtasks: [],
    place: null,
  });
  const w = page(STATE(writeOf()), {
    answers: {
      "/api/action": { ok: true, result: { ...PLAN, write: true, notes: ["epic-row-missing"] }, write: after.write },
    },
    state: after,
  });
  w.p.ui.open = new Set();
  const sent = { epic: "PS-X", title: "Faster login", text: "## Description\n\nWhy.\n" };
  const a = await w.ui.saveNew("story", sent);
  assert.deepEqual(w.posts.at(-1), { url: "/api/action", verb: "create-story", fields: sent });
  assert.equal(a.ok, true);
  assert.equal(a.wrote, true);
  await w.ui.finishNew("story", a, sent);
  assert.ok(w.p.ui.open.has("e:PS-X"), "the epic is unfolded");
  assert.ok(w.p.ui.open.has("i:faster-onboarding"), "and the epic's initiative");
  assert.deepEqual(w.opened, [["story", "PS-X/story-faster-login"]]);
  assert.match(w.els["#write"].text(), /The story Faster login is made\. The epic's story list is not a table/);
  assert.ok(
    w.rows().find((r) => r.attrs["data-key"] === "s:PS-X/story-faster-login"),
    "the tree shows the story under its epic",
  );
});

// [dashboard-create#5] [dashboard-new#4]
test("dashboard new page: an epic made in an initiative unfolds it; a state with no item at the answer's rel opens nothing and names the file; a failed read says the item is saved, names its file and opens nothing", async () => {
  const epicPlan = { ...PLAN, kind: "epic", rel: "epics/PS-NEW/epic.md", row: null };
  const sent = { epic: "PS-NEW", title: "On", initiative: "faster-onboarding", text: "## Goal\n" };
  const run = async (state) => {
    const w = page(STATE(writeOf()), {
      answers: { "/api/action": { ok: true, result: epicPlan, write: writeOf(undefined, { batch: BATCH }) } },
      state,
    });
    w.p.ui.open = new Set();
    const a = await w.ui.saveNew("epic", sent);
    await w.ui.finishNew("epic", a, sent);
    return w;
  };
  const found = STATE(writeOf(undefined, { batch: BATCH }));
  found.epics.push({
    id: "PS-NEW",
    title: "On",
    rel: "epics/PS-NEW/epic.md",
    group: "faster-onboarding",
    place: null,
    status: "planned",
    priority: "p2",
    stories: 0,
    counts: { done: 0, active: 0, backlog: 0 },
  });
  const a = await run(found);
  assert.ok(a.p.ui.open.has("i:faster-onboarding"), "the initiative is unfolded");
  assert.deepEqual(a.opened, [["epic", "PS-NEW"]]);
  const b = await run(STATE(writeOf(undefined, { batch: BATCH })));
  assert.deepEqual(b.opened, [], "nothing to open");
  assert.match(b.els["#write"].text(), /epics\/PS-NEW\/epic\.md/);
  const c = await run(new Error("the state could not be read"));
  assert.deepEqual(c.opened, [], "no drawer after a failed read");
  assert.match(
    c.els["#write"].text(),
    /The epic On is saved as a draft change, in epics\/PS-NEW\/epic\.md; the page cannot open it yet\. But the page could not read the backlog again/,
  );
});

// [dashboard-create#5] [dashboard-new#4]
test("dashboard new page: an epic with no initiative unfolds No initiative, and the drawer opens whatever view the page shows (edge)", async () => {
  const plan = { ...PLAN, kind: "epic", rel: "epics/PS-NEW/epic.md", row: null };
  const found = STATE(writeOf(undefined, { batch: BATCH }));
  found.epics.push({
    id: "PS-NEW",
    title: "On",
    rel: "epics/PS-NEW/epic.md",
    group: null,
    place: null,
    status: "planned",
    priority: "p2",
    stories: 0,
    counts: { done: 0, active: 0, backlog: 0 },
  });
  const w = page(STATE(writeOf()), {
    answers: { "/api/action": { ok: true, result: plan, write: found.write } },
    state: found,
  });
  w.p.ui.open = new Set();
  w.p.ui.view = "board";
  const sent = { epic: "PS-NEW", title: "On", text: "## Goal\n" };
  await w.ui.finishNew("epic", await w.ui.saveNew("epic", sent), sent);
  assert.ok(w.p.ui.open.has("i:"), "No initiative is unfolded");
  assert.deepEqual(w.opened, [["epic", "PS-NEW"]], "the drawer opens on the board too");
});

// ─── The page's initiative and epic rows (the spec dashboard-initiative, contract 2) ───
// They run in this file's page harness, beside New.

const linked = () => {
  const S = STATE(writeOf());
  S.epics[0].initiative = "faster-onboarding";
  S.initiatives[0].status = "proposed";
  return S;
};

// [dashboard-initiative#2]
test("dashboard initiative page: an initiative's panel offers Accept, Reject, Defer and Edit fields; an epic offers Set initiative, or Change and No initiative once it has one; the palette has the same lines; a page that cannot write offers none", () => {
  const w = page(linked());
  const words = (root) => (root ? w.words(root) : []);
  // [dashboard-new#1] Each panel also offers New in it.
  assert.deepEqual(words(w.ui.itemButtons("initiative", "faster-onboarding")), [
    "Accept…",
    "Reject…",
    "Defer…",
    "Edit fields…",
    "New epic…",
  ]);
  assert.deepEqual(words(w.ui.itemButtons("epic", "PS-L")), ["Set initiative…", "New story…"]);
  assert.deepEqual(words(w.ui.itemButtons("epic", "PS-X")), ["Change initiative…", "No initiative…", "New story…"]);
  assert.deepEqual(
    [...w.ui.itemCommands("initiative", "faster-onboarding").map((c) => c.label)],
    ["Accept…", "Reject…", "Defer…", "Edit fields…"],
  );
  assert.deepEqual(
    [...w.ui.itemCommands("epic", "PS-X").map((c) => c.label)],
    // [dashboard-priority#3] An open epic's palette also sets its priority.
    ["Change initiative…", "No initiative…", "Set priority…"],
  );
  const ro = page(STATE(writeOf(undefined, { can: false, reason: "read-only for the test" })));
  assert.equal(ro.ui.itemButtons("initiative", "faster-onboarding"), null);
  assert.equal(ro.ui.itemButtons("epic", "PS-X"), null);
  assert.deepEqual([...ro.ui.itemCommands("epic", "PS-X")], []);
});

// [dashboard-initiative#2] [dashboard-initiative#3]
test("dashboard initiative page: Edit fields starts from the item's values, offers no Preview until a field changes, and sends only the changed field (edge)", async () => {
  const w = page(linked(), {
    answers: { "/api/preview": { ok: true, result: { changes: [{ field: "priority", from: "p2", to: "p1" }] } } },
  });
  w.ui.openFields("faster-onboarding");
  const inputs = inputsOf(w);
  assert.deepEqual(
    inputs.map((i) => i.value),
    ["Faster onboarding", "", "p2"],
  );
  assert.equal(primaryOf(w).disabled, true, "nothing changed: no preview");
  type(inputs[2], "p1");
  assert.equal(primaryOf(w).disabled, false);
  primaryOf(w).click();
  await settleUi();
  assert.deepEqual(w.posts.at(-1), {
    url: "/api/preview",
    verb: "initiative-fields",
    fields: { initiative: "faster-onboarding", priority: "p1" },
  });
  assert.match(w.dialog().text(), /Priority\s*p2 → p1/);
});

// [dashboard-initiative#2] [dashboard-initiative#3]
test("dashboard initiative page: Reject opens the decide dialog titled by its label with the decision fixed, and its preview sends the initiative, the decision and the reason", async () => {
  const w = page(linked(), {
    answers: {
      "/api/preview": { ok: true, result: { changes: [{ field: "status", from: "proposed", to: "rejected" }] } },
    },
  });
  w.ui.openDecide("faster-onboarding", "rejected");
  const inputs = inputsOf(w);
  assert.equal(inputs.length, 1, "one input, the reason");
  type(inputs[0], "not now");
  assert.match(w.dialog().text(), /Commit: decide faster-onboarding: rejected: not now/);
  primaryOf(w).click();
  await settleUi();
  assert.deepEqual(w.posts.at(-1), {
    url: "/api/preview",
    verb: "initiative-decide",
    fields: { initiative: "faster-onboarding", decision: "rejected", reason: "not now" },
  });
  assert.equal(primaryOf(w).text(), "Reject");
});

// [dashboard-initiative#2]
test("dashboard initiative page: Set initiative takes a typed id offered from the vault's initiatives; No initiative sends the epic alone", async () => {
  const w = page(linked(), { answers: { "/api/preview": { ok: true, result: { changes: [] } } } });
  w.ui.openLink("PS-L");
  const lists = w
    .dialog()
    .all()
    .filter((e) => e.tag === "option");
  assert.deepEqual(
    lists.map((o) => o.value),
    ["faster-onboarding"],
  );
  type(inputsOf(w)[0], "faster-onboarding");
  primaryOf(w).click();
  await settleUi();
  assert.deepEqual(w.posts.at(-1), {
    url: "/api/preview",
    verb: "epic-initiative",
    fields: { epic: "PS-L", initiative: "faster-onboarding" },
  });
  assert.match(w.dialog().text(), /Nothing changes/);
  const u = page(linked(), {
    answers: {
      "/api/preview": { ok: true, result: { changes: [{ field: "initiative", from: "faster-onboarding", to: null }] } },
    },
  });
  u.ui.openUnlink("PS-X");
  primaryOf(u).click();
  await settleUi();
  assert.deepEqual(u.posts.at(-1), { url: "/api/preview", verb: "epic-unlink", fields: { epic: "PS-X" } });
});

// ─── A drag on the boards (contract 2 as amended 2026-12-03) ───
// A board's column as views.js draws it: a `col` with its `.col-why` box, and
// the reason it gives for a card it does not take.
const boardCol = (why = null) => {
  const el = new El("div");
  el.className = "col";
  const box = new El("div");
  box.className = "col-why";
  el.append(box);
  if (why) el._why = () => why;
  return el;
};
// The page's document searches `root` for the board's columns while a card is dragged.
const onBoard = (w, ...els) => {
  const root = new El("main");
  root.append(...els);
  w.ctx.document.querySelectorAll = (sel) => root.querySelectorAll(sel);
  return root;
};
const dragStart = (card) => card.fire("dragstart", { dataTransfer: { setData() {} } });
const dialogTitle = (w) =>
  w
    .dialog()
    .all()
    .find((e) => e.attrs.role === "dialog")
    ?.getAttribute("aria-label");

// [dashboard-initiative#2]
test("dashboard initiative page: an initiative dragged to Accepted opens Accept; to Set aside it asks Defer or Reject, then opens that one; Proposed takes no drop and says why", () => {
  const w = page(linked());
  const accepted = w.ui.dropInitiative(boardCol(), { name: "Accepted", stages: ["accepted"], decide: ["accepted"] });
  const aside = w.ui.dropInitiative(boardCol(), {
    name: "Set aside",
    stages: ["rejected", "deferred"],
    decide: ["deferred", "rejected"],
  });
  const proposed = w.ui.dropInitiative(boardCol("A decision is not taken back to proposed."), {
    name: "Proposed",
    stages: ["proposed"],
  });
  const card = w.ui.dragInitiative(new El("div"), w.p.S().initiatives[0]);
  onBoard(w, accepted, aside, proposed, card);
  assert.equal(card.draggable, true);
  dragStart(card);
  assert.ok(accepted.cls.has("drop-ok") && aside.cls.has("drop-ok"), "both decisions take it");
  assert.ok(!proposed.cls.has("drop-ok") && proposed.cls.has("drop-no"), "its own column does not");
  assert.equal(proposed.querySelector(".col-why").text(), "A decision is not taken back to proposed.");
  let stopped = false;
  accepted.fire("drop", { preventDefault: () => (stopped = true) });
  assert.ok(stopped, "Accepted takes the drop");
  assert.equal(dialogTitle(w), "Accept", "the decide dialog, its decision fixed");
  assert.equal(primaryOf(w).text(), "Preview", "nothing is written by the drop itself");
  assert.deepEqual(w.posts, [], "the drop sends nothing");
  assert.ok(
    !proposed.cls.has("drop-no") && proposed.querySelector(".col-why").text() === "",
    "the reason goes with the drag",
  );
  dragStart(card);
  aside.fire("drop", { preventDefault() {} });
  assert.equal(dialogTitle(w), "Set the initiative aside");
  assert.deepEqual(w.words(w.dialog()), ["Defer…", "Reject…", "Cancel"]);
  w.buttons(w.dialog())
    .find((b) => b.text() === "Reject…")
    .click();
  assert.equal(dialogTitle(w), "Reject");
});

// [dashboard-initiative#2]
test("dashboard initiative page: a column of the initiative's own stage or of another lane takes no drop, and a page that cannot write drags no initiative (edge)", () => {
  const w = page(linked());
  const S = w.p.S();
  S.initiatives[0].stage = "accepted";
  const accepted = w.ui.dropInitiative(boardCol(), { name: "Accepted", stages: ["accepted"], decide: ["accepted"] });
  const otherLane = w.ui.dropInitiative(
    boardCol(),
    { name: "Set aside", stages: ["rejected", "deferred"], decide: ["deferred", "rejected"] },
    () => false,
  );
  const card = w.ui.dragInitiative(new El("div"), S.initiatives[0]);
  onBoard(w, accepted, otherLane, card);
  dragStart(card);
  assert.ok(!accepted.cls.has("drop-ok"), "it is accepted already");
  assert.ok(!otherLane.cls.has("drop-ok"), "a drag does not change its owner or priority");
  let stopped = false;
  otherLane.fire("drop", { preventDefault: () => (stopped = true) });
  assert.ok(!stopped && w.dialog().hidden, "the drop is ignored");
  const ro = page(STATE(writeOf(undefined, { can: false, reason: "read-only for the test" })));
  const roCard = ro.ui.dragInitiative(new El("div"), ro.p.S().initiatives[0]);
  assert.notEqual(roCard.draggable, true);
  assert.equal(roCard.listeners.dragstart, undefined);
  const roEpic = ro.ui.dragEpic(new El("div"), ro.p.S().epics[0]);
  assert.notEqual(roEpic.draggable, true, "nor an epic");
  assert.equal(roEpic.listeners.dragstart, undefined);
});

// [dashboard-initiative#2]
test("dashboard initiative page: with lanes by initiative, an epic dropped in another initiative's lane of its column opens Set initiative with that initiative given; in the No initiative lane, No initiative", async () => {
  const w = page(linked(), { answers: { "/api/preview": { ok: true, result: { changes: [] } } } });
  const S = w.p.S();
  S.initiatives.push({ ...S.initiatives[0], id: "other", title: "Other" });
  const stands = () => true;
  const own = w.ui.dropEpic(boardCol(), { dim: "initiative", key: "faster-onboarding" }, stands);
  const other = w.ui.dropEpic(boardCol(), { dim: "initiative", key: "other" }, stands);
  const none = w.ui.dropEpic(boardCol(), { dim: "initiative", key: "" }, stands);
  const elsewhere = w.ui.dropEpic(boardCol(), { dim: "initiative", key: "other" }, () => false);
  // [dashboard-priority#7] A lane by priority takes an epic of another priority; its own lane takes none.
  const byPriority = w.ui.dropEpic(
    boardCol("A drag puts an epic under another initiative only."),
    { dim: "priority", key: S.epics[0].priority },
    stands,
  );
  const card = w.ui.dragEpic(new El("div"), S.epics[0]);
  onBoard(w, own, other, none, elsewhere, byPriority, card);
  dragStart(card);
  assert.deepEqual(
    [own, other, none, elsewhere, byPriority].map((c) => c.cls.has("drop-ok")),
    [false, true, true, false, false],
    "another initiative's lane and No initiative, in its own column only",
  );
  assert.equal(byPriority.querySelector(".col-why").text(), "A drag puts an epic under another initiative only.");
  other.fire("drop", { preventDefault() {} });
  assert.equal(dialogTitle(w), "Set initiative");
  assert.equal(inputsOf(w).length, 0, "the initiative is given by the lane, not typed");
  assert.match(w.dialog().text(), /Initiative\s*Other/);
  primaryOf(w).click();
  await settleUi();
  assert.deepEqual(w.posts.at(-1), {
    url: "/api/preview",
    verb: "epic-initiative",
    fields: { epic: "PS-X", initiative: "other" },
  });
  dragStart(card);
  none.fire("drop", { preventDefault() {} });
  assert.equal(dialogTitle(w), "No initiative");
});

// [dashboard-writes#7] [dashboard-new#4]
test("dashboard views left: a new item the core made while the views were left says, with the core's reason, that the views were not rebuilt", async () => {
  const after = STATE(writeOf(undefined, { batch: BATCH }));
  after.stories.push({
    ref: "PS-X/story-faster-login",
    epic: "PS-X",
    title: "Faster login",
    rel: PLAN.rel,
    status: "planned",
    column: "Backlog",
    priority: "p2",
    subtasks: [],
    place: null,
  });
  const w = page(STATE(writeOf()), {
    answers: {
      "/api/action": {
        ok: true,
        result: { ...PLAN, write: true },
        views_left: "kanban.md: EISDIR: illegal operation on a directory",
        write: after.write,
      },
    },
    state: after,
  });
  const sent = { epic: "PS-X", title: "Faster login", text: "## Description\n" };
  const a = await w.ui.saveNew("story", sent);
  await w.ui.finishNew("story", a, sent);
  assert.match(w.els["#write"].text(), /were not rebuilt \(kanban\.md: EISDIR/);
  assert.match(w.els["#write"].text(), /Your change does not need them/);
  assert.deepEqual(w.opened, [["story", "PS-X/story-faster-login"]]);
});

// ─── The page's assign rows (dashboard-assign): the page's half of contract 2, 5 to 7, 9 to 12 ───

const sto = (id, status, column, assignee, name, clear) => ({
  ref: `PS-X/${id}`,
  epic: "PS-X",
  title: id,
  rel: `epics/PS-X/stories/${id}.md`,
  status,
  column,
  priority: "p2",
  subtasks: [],
  place: 0,
  assignee,
  assign: { name, clear },
});
const load = (assignee, held, queued, limit, agent = false) => ({
  assignee,
  held,
  queued,
  load: held + queued,
  limit,
  over: held + queued >= limit,
  agent,
});
const person = (name, more = {}) => ({
  name,
  kind: name.startsWith("agent:") ? "agent" : "person",
  short: name.startsWith("agent:") ? name.slice(6) : name,
  left: null,
  limit: null,
  held: 0,
  awaiting: 0,
  queued: 0,
  load: null,
  ...more,
});
// A state with people of each kind and stories in each place the core reads.
function holders(write = writeOf()) {
  const S = STATE(write);
  S.people = [
    person("Ann", { load: load("Ann", 1, 0, 2) }),
    person("Bea"),
    person("Cid", { left: "2026-11-01" }),
    person("Dee", { load: load("Dee", 2, 0, 2) }),
    person("agent:claude", { load: load("agent:claude", 1, 0, 1, true) }),
    person("agent:bot", { load: load("agent:bot", 0, 0, 2, true) }),
  ];
  S.unread = 0;
  S.stories = [
    sto("t-free", "todo", "ToDo", "", true, true),
    sto("t-ann", "todo", "ToDo", "Ann", true, true),
    sto("t-bea", "todo", "ToDo", "Bea", true, true),
    sto("b-ann", "planned", "Backlog", "Ann", false, true),
    sto("b-free", "planned", "Backlog", "", false, true),
    sto("ip-ann", "in-progress", "In Progress", "Ann", false, false),
    sto("ip-free", "in-progress", "In Progress", "", false, false),
    sto("dn", "done", "Done", "Ann", false, false),
  ];
  return S;
}
const st = (w, id) => w.p.S().stories.find((s) => s.ref === `PS-X/${id}`);
// A cell of a lane by assignee, wired as views.js wires it: its reason from laneWhy.
function laneCell(w, name, key) {
  const c = { name, shows: [name] };
  const cell = { dim: "assignee", key };
  const el = boardCol();
  el.dataset = {};
  el._why = (d) =>
    w.ui.laneWhy(
      w.p.S().stories.find((s) => s.ref === d.ref),
      c,
      cell,
    ) ?? "";
  const inLane = (ref) => (w.p.S().stories.find((s) => s.ref === ref)?.assignee || "") === key;
  return w.ui.dropColumn(el, c, inLane, cell);
}
const laneCard = (w, s) => w.ui.dragCard(new El("div"), s, { dim: "assignee", key: s.assignee || "" });

// [dashboard-assign#2]
test("dashboard assign page: Assign on a ToDo story, Clear assignee on a held Backlog or ToDo story, Hand over on a held story out of ToDo, the palette's same lines; none on a page that cannot write", () => {
  const w = page(holders());
  const words = (id) =>
    w.ui
      .storyButtons(st(w, id))
      ?.all()
      .filter((e) => e.tag === "button")
      .map((b) => b.text()) ?? [];
  assert.deepEqual(words("t-free"), ["Back to Backlog…", "Assign…"]);
  assert.deepEqual(words("t-ann"), ["Back to Backlog…", "Assign…", "Clear assignee…"]);
  assert.deepEqual(words("b-ann"), ["Move to ToDo…", "Clear assignee…", "Hand over…"]);
  assert.deepEqual(words("ip-ann"), ["Hand over…"]);
  assert.deepEqual(words("dn"), []);
  assert.deepEqual(
    plain(w.ui.storyCommands(st(w, "t-ann"))).map((c) => c.label),
    ["Back to Backlog…", "Assign…", "Clear assignee…", "Set priority…"],
  );
  const ro = page(holders(writeOf(undefined, { can: false, reason: "read-only for the test" })));
  for (const id of ["t-free", "t-ann", "b-ann"]) {
    assert.equal(ro.ui.canAssign(st(ro, id)), false, id);
    assert.equal(ro.ui.canClear(st(ro, id)), false, id);
  }
});

// [dashboard-assign#5]
test("dashboard assign page: Assign suggests the names with their load, without the story's holder or anyone left; Hand over suggests names alone", () => {
  const w = page(holders());
  w.ui.openAssign("PS-X/t-bea");
  assert.equal(dialogTitle(w), "Assign");
  const options = w
    .dialog()
    .all()
    .filter((e) => e.tag === "option");
  assert.deepEqual(
    options.map((o) => [o.value ?? o.attrs.value, o.attrs.label ?? o.label ?? null]),
    [
      ["Ann", "Ann · 1 of 2"],
      ["Dee", "Dee · 2 of 2"],
      ["agent:bot", "agent:bot · 0 of 2"],
      ["agent:claude", "agent:claude · 1 of 1"],
    ],
  );
  const h = page(holders());
  h.ui.openHandover("PS-X/ip-ann");
  const names = h
    .dialog()
    .all()
    .filter((e) => e.tag === "option");
  assert.ok(names.length > 0);
  assert.ok(
    names.every((o) => o.attrs.label === undefined),
    "names alone",
  );
});

// [dashboard-assign#6]
test("dashboard assign page: the line under the name says the load, the core's refusal of an agent at its limit or on a short count, the warning for a person, no limit, a new name, and the time it is counted as of", () => {
  const w = page(holders());
  const s = st(w, "t-ann");
  const line = (n) => w.ui.loadLine(s, n);
  assert.match(
    line("agent:claude"),
    /agent:claude holds 1 of 1: 1 started and 0 in ToDo\. An agent at its limit gets no more work: ProjectStore refuses it\. Counted as of /,
  );
  assert.doesNotMatch(line("agent:bot"), /refuses/);
  w.p.S().unread = 1;
  assert.match(
    line("agent:bot"),
    /could not be read, so the count can be short: ProjectStore refuses an agent with a limit on a short count\. Counted as of/,
  );
  assert.match(line("Dee"), /Dee holds 2 of 2.*ProjectStore warns and assigns it all the same/);
  assert.equal(line("Bea"), "Bea has no WIP limit.");
  assert.match(line("Zoe"), /^Zoe is new to the vault/);
  assert.doesNotMatch(line("Zoe"), /holds \d/);
  assert.equal(line("Ann"), "Ann holds this story already.");
  // In the dialog the line follows what is typed.
  w.ui.openAssign("PS-X/t-ann");
  const [to] = inputsOf(w);
  type(to, "Bea");
  assert.match(w.dialog().text(), /Bea has no WIP limit\./);
});

// [dashboard-assign#7]
test("dashboard assign page: Preview shows the holder before and after, the load with the warning for a person, the core's notes, and nothing to change for the same holder", () => {
  const w = page(holders());
  const base = { story: "PS-X/t-free", from: "", reason: "r", clear: false, unread: 0, notes: [], error: null };
  const over = w.ui.assignPlan({ ...base, to: "Dee", line: "x", wip: load("Dee", 2, 0, 2) }).text();
  assert.match(over, /nobody → Dee/);
  assert.match(over, /Dee holds 2 of 2/);
  assert.match(over, /Dee is at or over their WIP limit of 2\. The change still goes\./);
  const unseen = w.ui
    .assignPlan({
      ...base,
      to: "Zoe",
      line: "x",
      wip: null,
      notes: [
        {
          id: "person-unseen",
          message: "Zoe: no story names them as assignee and flow.people does not list them; check the spelling.",
        },
      ],
    })
    .text();
  assert.match(unseen, /check the spelling/);
  const same = w.ui.assignPlan({ ...base, from: "Ann", to: "Ann", line: null, wip: null }).text();
  assert.match(same, /nothing will change/);
  const cleared = w.ui.assignPlan({ ...base, from: "Ann", to: null, clear: true, line: "x", wip: null }).text();
  assert.match(cleared, /Ann → nobody/);
});

// [dashboard-assign#8]
test("dashboard assign page: a refusal shows the core's words and plan, and a changed name takes the refused plan off the screen (edge)", async () => {
  const refused = {
    story: "PS-X/t-free",
    from: "",
    to: "agent:claude",
    reason: "r",
    clear: false,
    line: null,
    wip: load("agent:claude", 1, 0, 1, true),
    unread: 0,
    notes: [],
    error:
      "agent:claude holds 1 (1 in In Progress and Review, 0 in ToDo) and its WIP limit is 1: an agent is given no work past its limit",
  };
  const w = page(holders(), {
    answers: { "/api/preview": { ok: false, status: 200, result: refused, error: refused.error } },
  });
  w.ui.openAssign("PS-X/t-free");
  const [to, reason] = inputsOf(w);
  type(to, "agent:claude");
  type(reason, "r");
  primaryOf(w).click();
  await settleUi();
  assert.match(w.dialog().text(), /an agent is given no work past its limit/);
  assert.match(w.dialog().text(), /nobody → agent:claude/);
  type(to, "Bea");
  assert.doesNotMatch(w.dialog().text(), /nobody → agent:claude/, "the refused plan goes when the name changes");
  assert.equal(primaryOf(w).text(), "Preview");
});

// [dashboard-assign#9]
test("dashboard assign page: when the holder changed between Preview and the click, the page says whose the story was (edge)", async () => {
  const plan = {
    story: "PS-X/t-ann",
    from: "Ann",
    to: "Bea",
    reason: "r",
    clear: false,
    line: "x",
    wip: null,
    unread: 0,
    notes: [],
    error: null,
  };
  const after = writeOf(undefined, {
    batch: { branch: "dashboard/p/x", started_at: "2026-11-25T08:00:00.000Z", commits: 1, pull_request: null },
  });
  const w = page(holders(), {
    answers: {
      "/api/preview": { ok: true, result: plan },
      "/api/action": { ok: true, result: { ...plan, from: "Cid", write: true }, write: after },
    },
  });
  w.ui.openAssign("PS-X/t-ann");
  const [to, reason] = inputsOf(w);
  type(to, "Bea");
  type(reason, "r");
  primaryOf(w).click();
  await settleUi();
  primaryOf(w).click();
  await settleUi();
  assert.match(w.els["#write"].text(), /T-ann is Bea's now\. It was Cid's when the change was written, not Ann's\./);
});

// [dashboard-assign#10]
test("dashboard assign page: in a lane by assignee a ToDo story dropped in another person's lane opens Assign with that person fixed, Unassigned opens Clear assignee, a started story in another lane opens Hand over; nothing is posted by the drop", async () => {
  const w = page(holders(), {
    answers: {
      "/api/preview": {
        ok: true,
        result: {
          story: "PS-X/t-free",
          from: "",
          to: "Bea",
          reason: "r",
          clear: false,
          line: "x",
          wip: null,
          notes: [],
          error: null,
        },
      },
    },
  });
  const bea = laneCell(w, "ToDo", "Bea");
  const card = laneCard(w, st(w, "t-free"));
  onBoard(w, bea, card);
  assert.equal(card.draggable, true);
  dragStart(card);
  assert.ok(bea.cls.has("drop-ok"), "another person's ToDo cell takes it");
  bea.fire("drop", { preventDefault() {} });
  assert.equal(dialogTitle(w), "Assign");
  assert.deepEqual(w.posts, [], "the drop sends nothing");
  const inputs = inputsOf(w);
  assert.equal(inputs.length, 1, "the name is the lane's, not typed: only the reason is");
  assert.match(w.dialog().text(), /To\s*Bea/);
  assert.match(w.dialog().text(), /Bea has no WIP limit\./, "the load line under the fixed name");
  type(inputs[0], "r");
  primaryOf(w).click();
  await settleUi();
  assert.deepEqual(plain(w.posts[0].fields), { story: "PS-X/t-free", to: "Bea", reason: "r" });

  const c = page(holders());
  const none = laneCell(c, "ToDo", "");
  const cardAnn = laneCard(c, st(c, "t-ann"));
  onBoard(c, none, cardAnn);
  dragStart(cardAnn);
  none.fire("drop", { preventDefault() {} });
  assert.equal(dialogTitle(c), "Clear assignee");

  const h = page(holders());
  const beaIp = laneCell(h, "In Progress", "Bea");
  const ipCard = laneCard(h, st(h, "ip-ann"));
  onBoard(h, beaIp, ipCard);
  assert.equal(ipCard.draggable, true, "a held started story is draggable in a lane by assignee");
  dragStart(ipCard);
  beaIp.fire("drop", { preventDefault() {} });
  assert.equal(dialogTitle(h), "Hand over");
  assert.equal(inputsOf(h).length, 1, "only the reason");
  assert.match(h.dialog().text(), /From\s*Ann/);
  assert.match(h.dialog().text(), /To\s*Bea/);
});

// [dashboard-assign#10]
test("dashboard assign page: a page that cannot write, or one whose verbs have no handover, makes no started card draggable; on a board without lanes by assignee it is not either (failure)", () => {
  const ro = page(holders(writeOf(undefined, { can: false, reason: "read-only for the test" })));
  assert.notEqual(laneCard(ro, st(ro, "ip-ann")).draggable, true);
  const noHand = page(holders(writeOf(JSON.parse(JSON.stringify(WRITE_VERBS)).filter((v) => v.verb !== "handover"))));
  assert.notEqual(laneCard(noHand, st(noHand, "ip-ann")).draggable, true);
  const w = page(holders());
  assert.notEqual(w.ui.dragCard(new El("div"), st(w, "ip-ann"), { dim: "epic", key: "PS-X" }).draggable, true);
});

// [dashboard-assign#12]
test("dashboard assign page: a cell that takes no card says why, the first reason that applies: hand over from the panel, ToDo first, started work keeps a holder, the person has left, one change at a time", () => {
  const w = page(holders());
  const cases = [
    ["b-ann", "Backlog", "Bea", /hand it over from the story's panel/],
    ["b-free", "Backlog", "Bea", /move it there first/],
    ["ip-ann", "In Progress", "", /Started work keeps a holder/],
    ["t-free", "ToDo", "Cid", /Cid has left/],
    ["t-free", "Backlog", "Bea", /One change at a time/],
  ];
  for (const [id, col, key, why] of cases) {
    const cell = laneCell(w, col, key);
    const card = laneCard(w, st(w, id));
    onBoard(w, cell, card);
    dragStart(card);
    assert.ok(!cell.cls.has("drop-ok"), `${id} in ${key || "Unassigned"}'s ${col}`);
    assert.match(cell.querySelector(".col-why").text(), why, `${id} in ${key || "Unassigned"}'s ${col}`);
    let stopped = false;
    cell.fire("drop", { preventDefault: () => (stopped = true) });
    assert.ok(!stopped && w.dialog().hidden, "the drop is ignored");
    card.fire("dragend");
  }
});

// [dashboard-assign#11]
test("dashboard assign page: A opens Assign on a ToDo story; on a Backlog story it names T, on a held started story Hand over; on a done story, a page that cannot write or no story it says why and opens nothing", () => {
  const w = page(holders());
  w.ui.assignKey(st(w, "t-free"));
  assert.equal(dialogTitle(w), "Assign");
  const k = page(holders());
  for (const [s, why] of [
    [st(k, "b-free"), /Move it there first \(T\)/],
    [st(k, "ip-ann"), /Hand over/],
    [st(k, "dn"), /takes no holder/],
    [null, /Select or open a story first/],
  ]) {
    k.ui.assignKey(s);
    assert.ok(k.dialog().hidden, "nothing opens");
    assert.match(String(k.toasts.at(-1)[1]), why);
  }
  const ro = page(holders(writeOf(undefined, { can: false, reason: "read-only for the test" })));
  ro.ui.assignKey(st(ro, "t-free"));
  assert.ok(ro.dialog().hidden);
  assert.match(String(ro.toasts.at(-1)[1]), /cannot assign now/);
});

// [dashboard-assign#11]
test("dashboard assign page: A on a started story no one holds says there is no one to give it from; on a page whose verbs have no assign, that it cannot assign now (edge)", () => {
  const w = page(holders());
  w.ui.assignKey(st(w, "ip-free"));
  assert.ok(w.dialog().hidden);
  assert.match(String(w.toasts.at(-1)[1]), /no one to give it from/);
  const noAssign = page(holders(writeOf(JSON.parse(JSON.stringify(WRITE_VERBS)).filter((v) => v.verb !== "assign"))));
  noAssign.ui.assignKey(st(noAssign, "t-free"));
  assert.ok(noAssign.dialog().hidden);
  assert.match(String(noAssign.toasts.at(-1)[1]), /cannot assign now/);
});

// [dashboard-assign#6]
test("dashboard assign page: with a batch open, the load line is counted as of the batch's start", () => {
  const started = "2026-11-25T09:30:00.000Z";
  const w = page(
    holders(
      writeOf(undefined, { batch: { branch: "dashboard/p/x", started_at: started, commits: 1, pull_request: null } }),
    ),
  );
  const line = w.ui.loadLine(st(w, "t-free"), "Ann");
  assert.ok(line.includes(new Date(started).toLocaleString()), line);
  assert.match(line, /when your changes started/);
  const v = page(holders());
  assert.doesNotMatch(v.ui.loadLine(st(v, "t-free"), "Ann"), /when your changes started/);
});

// [dashboard-assign#10] [dashboard-assign#12]
test("dashboard assign page: a ToDo story held by Ann dropped in Bea's lane opens Assign with Bea; a held story whose status no column names takes no Unassigned cell and says why (edge)", () => {
  const w = page(holders());
  const bea = laneCell(w, "ToDo", "Bea");
  const card = laneCard(w, st(w, "t-ann"));
  onBoard(w, bea, card);
  dragStart(card);
  bea.fire("drop", { preventDefault() {} });
  assert.equal(dialogTitle(w), "Assign");
  assert.match(w.dialog().text(), /assigned to Ann/);
  assert.match(w.dialog().text(), /To\s*Bea/);
  const u = page(holders());
  u.p.S().stories.push(sto("bk-ann", "blocked", "Backlog", "Ann", false, false));
  const none = laneCell(u, "Backlog", "");
  const odd = laneCard(u, st(u, "bk-ann"));
  assert.equal(odd.draggable, true, "Hand over is offered on it, so it is draggable");
  onBoard(u, none, odd);
  dragStart(odd);
  assert.ok(!none.cls.has("drop-ok"));
  assert.match(none.querySelector(".col-why").text(), /cleared only in the Backlog or ToDo/);
});

// ─── The page's priority (dashboard-priority): contracts 2 to 8 ───

// A state with a story in each column, a done epic beside the open ones, and the priority row.
function prios(write = writeOf()) {
  const S = holders(write);
  S.epics.push({
    id: "PS-D",
    title: "Done one",
    rel: "epics/PS-D/epic.md",
    group: null,
    place: 1,
    status: "done",
    priority: "p1",
    stories: 0,
    counts: { done: 1, active: 0, backlog: 0 },
  });
  S.stories.push(sto("aside", "superseded", null, "", false, false));
  return S;
}
const selectOf = (el) => (el && el.tag === "select" ? el : null);
const optionsOf = (sel) => sel.all().filter((e) => e.tag === "option");
const choose = (sel, value) => ((sel.value = value), sel.fire("change", { target: { value } }));
// A cell of a lane by priority, wired as views.js wires it.
function prioCell(w, name, key) {
  const c = { name, shows: [name] };
  const cell = { dim: "priority", key };
  const el = boardCol();
  el.dataset = {};
  el._why = (d) =>
    w.ui.laneWhy(
      w.p.S().stories.find((s) => s.ref === d.ref),
      c,
      cell,
    ) ?? "";
  const inLane = (ref) => w.p.S().stories.find((s) => s.ref === ref)?.priority === key;
  return w.ui.dropColumn(el, c, inLane, cell);
}
const prioCard = (w, s) => w.ui.dragCard(new El("div"), s, { dim: "priority", key: s.priority });
const ACTED = { ok: true, result: { changes: [{ field: "priority", from: "p2", to: "p0" }] }, write: null };
// An action answer that adds one commit to the batch, as the server's write does.
const committed = (w) => ({ ...ACTED, write: { ...w.p.S().write, batch: { branch: "dashboard/t/1", commits: 1 } } });

// [dashboard-priority#2] [dashboard-priority#3]
test("dashboard priority page: an open story's and a not-done epic's panel row is a select of p0 to p3 with its own selected, and the palette has Set priority… with the four, its own marked", () => {
  const w = page(prios());
  for (const id of ["b-free", "t-ann", "ip-ann"]) {
    const sel = selectOf(w.ui.prioritySelect("story", st(w, id)));
    assert.ok(sel, id);
    assert.deepEqual(
      optionsOf(sel).map((o) => o.value),
      ["p0", "p1", "p2", "p3"],
    );
    assert.deepEqual(
      optionsOf(sel).map((o) => o.text()),
      ["p0: drop everything", "p1: high", "p2: normal", "p3: low"],
    );
    assert.deepEqual(
      optionsOf(sel)
        .filter((o) => o.selected)
        .map((o) => o.value),
      ["p2"],
    );
  }
  const ep = w.p.S().epics.find((e) => e.id === "PS-X");
  assert.ok(selectOf(w.ui.prioritySelect("epic", ep)));
  const cmd = plain(w.ui.storyCommands(st(w, "b-free"))).find((c) => c.label === "Set priority…");
  assert.ok(cmd);
  const level = w.ui
    .storyCommands(st(w, "b-free"))
    .find((c) => c.label === "Set priority…")
    .children();
  assert.deepEqual(
    plain(level).map((c) => [c.label, c.mark]),
    [
      ["p0: drop everything", false],
      ["p1: high", false],
      ["p2: normal", true],
      ["p3: low", false],
    ],
  );
  assert.ok(w.ui.itemCommands("epic", "PS-X").some((c) => c.label === "Set priority…"));
});

// [dashboard-priority#2] [dashboard-priority#3]
test("dashboard priority page: a done or set-aside story, a done epic, an initiative and a page that cannot write get no select and no palette line (edge)", () => {
  const w = page(prios());
  for (const id of ["dn", "aside"]) {
    assert.equal(w.ui.prioritySelect("story", st(w, id)), null, id);
    assert.ok(!w.ui.storyCommands(st(w, id)).some((c) => c.label === "Set priority…"), id);
  }
  const done = w.p.S().epics.find((e) => e.id === "PS-D");
  assert.equal(w.ui.prioritySelect("epic", done), null);
  assert.ok(!w.ui.itemCommands("epic", "PS-D").some((c) => c.label === "Set priority…"));
  assert.ok(!w.ui.itemCommands("initiative", "faster-onboarding").some((c) => c.label === "Set priority…"));
  const ro = page(prios(writeOf(undefined, { can: false, reason: "read-only for the test" })));
  assert.equal(ro.ui.prioritySelect("story", st(ro, "t-ann")), null);
  const none = page(prios(writeOf(JSON.parse(JSON.stringify(WRITE_VERBS)).filter((v) => v.verb !== "priority"))));
  assert.equal(none.ui.prioritySelect("story", st(none, "t-ann")), null);
  assert.equal(none.ui.canPriority("story", st(none, "t-ann")), false);
});

// [dashboard-priority#4]
test("dashboard priority page: a choice in the select sends one action at once, with no preview, and says what it set", async () => {
  const w = page(prios(), { answers: {} });
  w.ctx.__p.S().write.batch = null;
  const sel = selectOf(w.ui.prioritySelect("story", st(w, "t-ann")));
  // The answer's write carries the batch with one commit more.
  w.ctx.fetch = (
    (orig) =>
    async (url, opts = {}) => {
      if (url === "/api/action") {
        w.posts.push({ url, ...JSON.parse(opts.body) });
        return { status: 200, json: async () => committed(w) };
      }
      return orig(url, opts);
    }
  )(w.ctx.fetch);
  choose(sel, "p0");
  await settleUi();
  assert.deepEqual(plain(w.posts.map((p) => p.url)), ["/api/action"], "no preview is asked");
  assert.deepEqual(plain(w.posts[0]), {
    url: "/api/action",
    verb: "priority",
    fields: { story: "PS-X/t-ann", priority: "p0" },
  });
  assert.deepEqual(plain(w.posts[0]), {
    url: "/api/action",
    verb: "priority",
    fields: { story: "PS-X/t-ann", priority: "p0" },
  });
  assert.match(w.els["#write"].text(), /Priority of “t-ann” set to p0\./);
});

// [dashboard-priority#4]
test("dashboard priority page: the select drawn while the state is read again after a pick is enabled", async () => {
  const w = page(prios(), { answers: { "/api/action": ACTED } });
  const seen = [];
  w.ctx.render = () => seen.push(w.ui.prioritySelect("story", st(w, "t-ann"))?.disabled);
  choose(selectOf(w.ui.prioritySelect("story", st(w, "t-ann"))), "p0");
  await settleUi();
  assert.ok(seen.length > 0, "the page drew again after the answer");
  assert.equal(seen.at(-1), false);
});

// [dashboard-priority#4]
test("dashboard priority page: the same priority sends nothing; a refusal says the core's words, and the select shows the state's priority again (failure)", async () => {
  const w = page(prios(), {
    answers: {
      "/api/action": {
        ok: false,
        status: 200,
        error: "story-changed-meanwhile: epics/PS-X/stories/t-ann.md changed before each of 5 attempts",
      },
    },
  });
  const sel = selectOf(w.ui.prioritySelect("story", st(w, "t-ann")));
  choose(sel, "p2");
  await settleUi();
  assert.deepEqual(w.posts, [], "the same value is no action");
  choose(sel, "p1");
  await settleUi();
  assert.equal(w.posts.length, 1);
  const text = w.els["#write"].text();
  assert.match(text, /The priority of “t-ann” was not changed\./);
  assert.match(text, /changed before each of 5 attempts/);
  const again = selectOf(w.ui.prioritySelect("story", st(w, "t-ann")));
  assert.deepEqual(
    optionsOf(again)
      .filter((o) => o.selected)
      .map((o) => o.value),
    ["p2"],
  );
});

// [dashboard-priority#4]
test("dashboard priority page: an action that made no commit says the item already had it, and the palette's line sends the same action", async () => {
  const w = page(prios(), { answers: { "/api/action": ACTED } });
  const level = w.ui
    .storyCommands(st(w, "ip-ann"))
    .find((c) => c.label === "Set priority…")
    .children();
  level.find((c) => c.label.startsWith("p3")).run();
  await settleUi();
  assert.deepEqual(plain(w.posts[0]), {
    url: "/api/action",
    verb: "priority",
    fields: { story: "PS-X/ip-ann", priority: "p3" },
  });
  assert.match(w.els["#write"].text(), /already had priority p3: nothing was written/);
  const e = w.ui
    .itemCommands("epic", "PS-X")
    .find((c) => c.label === "Set priority…")
    .children();
  e.find((c) => c.label.startsWith("p1")).run();
  await settleUi();
  assert.deepEqual(plain(w.posts[1].fields), { epic: "PS-X", priority: "p1" });
});

// [dashboard-priority#5]
test("dashboard priority page: P opens the palette at the priority level on an open story or an epic; elsewhere it says why in one line", () => {
  const w = page(prios());
  w.ui.priorityKey({ kind: "story", id: "PS-X/t-ann", it: st(w, "t-ann") });
  assert.equal(w.palettes.length, 1);
  assert.match(w.palettes[0].title, /^Priority: t-ann/);
  assert.deepEqual(
    plain(w.palettes[0].items).map((c) => c.mark),
    [false, false, true, false],
  );
  w.ui.priorityKey({ kind: "epic", id: "PS-X", it: w.p.S().epics[0] });
  assert.equal(w.palettes.length, 2);
  const cases = [
    [null, /Select or open a story or an epic first/],
    [{ kind: "story", it: st(w, "dn") }, /A done story keeps its priority/],
    [{ kind: "story", it: st(w, "aside") }, /set aside keeps its priority/],
    [{ kind: "epic", it: w.p.S().epics.find((e) => e.id === "PS-D") }, /A done epic keeps its priority/],
    [{ kind: "initiative", it: w.p.S().initiatives[0] }, /initiative's priority is changed in its fields/],
  ];
  for (const [c, re] of cases) {
    const n = w.toasts.length;
    w.ui.priorityKey(c);
    assert.equal(w.palettes.length, 2, String(re));
    assert.match(String(w.toasts.slice(n).flat().join(" ")), re);
  }
  const ro = page(prios(writeOf(undefined, { can: false, reason: "read-only for the test" })));
  ro.ui.priorityKey({ kind: "story", it: st(ro, "t-ann") });
  assert.match(String(ro.toasts.flat().join(" ")), /cannot write now/);
  assert.match(src("keys.js"), /\["P", "Set the current story's or epic's priority"\]/);
  assert.match(src("keys.js"), /k === "p"\) \(done\(\), writeUi\.priorityKey\(currentItem\(\)\)\)/);
});

// [dashboard-priority#6]
test("dashboard priority page: in a lane by priority, a card dropped in another lane's cell of its own column sets that priority at once; another lane and another column takes none and says one change at a time", async () => {
  const w = page(prios(), { answers: { "/api/action": ACTED } });
  const p0 = prioCell(w, "ToDo", "p0");
  const p0back = prioCell(w, "Backlog", "p0");
  const card = prioCard(w, st(w, "t-free"));
  onBoard(w, p0, p0back, card);
  assert.equal(card.draggable, true);
  dragStart(card);
  assert.ok(p0.cls.has("drop-ok"), "the p0 lane's ToDo cell takes it");
  assert.ok(!p0back.cls.has("drop-ok"));
  assert.match(
    p0back.querySelector(".col-why").text(),
    /One change at a time: move the story within its own lane, or give it another priority within its column\./,
  );
  p0.fire("drop", { preventDefault() {} });
  await settleUi();
  assert.deepEqual(plain(w.posts[0]), {
    url: "/api/action",
    verb: "priority",
    fields: { story: "PS-X/t-free", priority: "p0" },
  });
  assert.equal(dialogTitle(w), undefined, "no dialog");
  const done = prioCell(w, "Done", "p0");
  onBoard(w, done);
  assert.match(
    String(w.ui.laneWhy(st(w, "dn"), { name: "Done", shows: ["Done"] }, { dim: "priority", key: "p0" })),
    /A done story keeps its priority/,
  );
  assert.equal(
    w.ui.laneWhy(st(w, "t-free"), { name: "ToDo", shows: ["ToDo"] }, { dim: "priority", key: "p2" }),
    null,
    "its own lane is no matter of priority",
  );
});

// [dashboard-priority#7]
test("dashboard priority page: on the epics' board with lanes by priority an open epic is draggable and a cell of another lane in its column sets the epic's priority; a done epic is not, and the line says why (edge)", async () => {
  const w = page(prios(), { answers: { "/api/action": ACTED } });
  const S = w.p.S();
  const ep = S.epics.find((e) => e.id === "PS-X");
  const cell = { dim: "priority", key: "p3" };
  const card = w.ui.dragEpic(new El("div"), ep, { dim: "priority", key: "p2" });
  assert.equal(card.draggable, true);
  const col = boardCol();
  w.ui.dropEpic(col, cell, () => true);
  onBoard(w, col, card);
  dragStart(card);
  assert.ok(col.cls.has("drop-ok"));
  col.fire("drop", { preventDefault() {} });
  await settleUi();
  assert.deepEqual(plain(w.posts[0]), {
    url: "/api/action",
    verb: "priority",
    fields: { epic: "PS-X", priority: "p3" },
  });
  const done = S.epics.find((e) => e.id === "PS-D");
  assert.notEqual(w.ui.dragEpic(new El("div"), done, { dim: "priority", key: "p1" }).draggable, true);
  assert.match(w.ui.epicPriorityWhy(done, cell), /A done epic keeps its priority/);
  assert.equal(w.ui.epicPriorityWhy(ep, cell), "");
  assert.doesNotMatch(src("views.js"), /A drag does not change a story's priority/);
});

// [dashboard-priority#8]
test("dashboard priority page: New's Priority for an epic or a story is a select at the template's priority; a choice that differs is sent, the template's own is not; an initiative's stays text", () => {
  const w = page(prios());
  for (const kind of ["epic", "story"]) {
    const f = { title: "T", id: "PS-N", epic: "PS-X" };
    let changes = 0;
    const sel = selectOf(w.ui.newPriority(kind, f, "p2", false, () => changes++));
    assert.ok(sel, kind);
    assert.deepEqual(
      optionsOf(sel)
        .filter((o) => o.selected)
        .map((o) => o.value),
      ["p2"],
    );
    assert.equal(w.ui.newFields(kind, f, "body", []).priority, undefined, `${kind}: the template's own is not sent`);
    choose(sel, "p1");
    assert.equal(changes, 1);
    assert.equal(w.ui.newFields(kind, f, "body", []).priority, "p1");
    choose(sel, "p2");
    assert.equal(w.ui.newFields(kind, f, "body", []).priority, undefined);
  }
  assert.equal(
    w.ui.newPriority("initiative", { title: "T" }, "p2", false, () => {}),
    null,
  );
  const old = page(
    prios(
      writeOf(
        JSON.parse(JSON.stringify(WRITE_VERBS)).map((v) =>
          v.verb === "create-story"
            ? { ...v, fields: Object.fromEntries(Object.entries(v.fields).filter(([k]) => k !== "priority")) }
            : v,
        ),
      ),
    ),
  );
  assert.equal(
    old.ui.newPriority("story", { title: "T", epic: "PS-X" }, "p2", false, () => {}),
    null,
    "a server whose row takes no priority",
  );
  assert.match(
    src("item.js"),
    /writeUi\.newPriority\(kind, f, tf\.priority, st\.made, changed\) \|\| chipP\(tf\.priority\)/,
  );
});

// [dashboard-priority#2]
test("dashboard priority page: an epic set aside (deferred, superseded or parked) gets no select, and P says it keeps its priority (edge)", () => {
  for (const status of ["deferred", "superseded", "parked", "closed"]) {
    const w = page(prios());
    const e = w.p.S().epics.find((x) => x.id === "PS-X");
    e.status = status;
    assert.equal(w.ui.prioritySelect("epic", e), null, status);
    w.ui.priorityKey({ kind: "epic", it: e });
    assert.equal(w.palettes.length, 0, status);
    assert.match(
      String(w.toasts.flat().join(" ")),
      status === "closed" ? /A done epic keeps its priority/ : /An epic set aside keeps its priority/,
      status,
    );
  }
});

// [dashboard-priority#4]
test("dashboard priority page: a second choice before the first's answer sends nothing and says the last change is still being saved (edge)", async () => {
  const w = page(prios(), { answers: { "/api/action": ACTED } });
  const sel = selectOf(w.ui.prioritySelect("story", st(w, "t-ann")));
  choose(sel, "p0");
  const other = selectOf(w.ui.prioritySelect("story", st(w, "b-free")));
  choose(other, "p1");
  assert.match(w.els["#write"].text(), /The last change is still being saved\. Try again in a moment\./);
  await settleUi();
  assert.equal(w.posts.length, 1, "only the first choice is sent");
  assert.deepEqual(plain(w.posts[0].fields), { story: "PS-X/t-ann", priority: "p0" });
  // The second item's select shows the state's priority, not the refused pick.
  const again = selectOf(w.ui.prioritySelect("story", st(w, "b-free")));
  assert.deepEqual(
    optionsOf(again)
      .filter((o) => o.selected)
      .map((o) => o.value),
    ["p2"],
  );
});

// [dashboard-priority#4]
test("dashboard priority page: a choice while another step of the page runs names that step (edge)", async () => {
  let release;
  const w = page(prios());
  const gate = new Promise((r) => (release = r));
  w.ctx.fetch = (
    (orig) =>
    async (url, opts = {}) =>
      url === "/api/refresh" ? (await gate, orig(url, opts)) : orig(url, opts)
  )(w.ctx.fetch);
  const run = w.ui.refresh();
  await settleUi();
  choose(selectOf(w.ui.prioritySelect("story", st(w, "t-ann"))), "p0");
  assert.match(w.els["#write"].text(), /Getting the latest backlog… Try again in a moment\./);
  assert.ok(!w.posts.some((p) => p.url === "/api/action"));
  release();
  await run;
});

// [dashboard-priority#5]
test("dashboard priority page: P on the panel's focused select opens the palette and picks nothing; another letter picks nothing either (edge)", async () => {
  const w = page(prios());
  const sel = selectOf(w.ui.prioritySelect("story", st(w, "t-ann")));
  let stopped = 0;
  sel.fire("keydown", { key: "p", preventDefault: () => stopped++ });
  sel.fire("keydown", { key: "x", preventDefault: () => stopped++ });
  sel.fire("keydown", { key: "ArrowDown", preventDefault: () => stopped++ });
  sel.fire("keydown", { key: " ", preventDefault: () => stopped++ });
  sel.fire("keydown", { key: "1", preventDefault: () => stopped++ });
  await settleUi();
  assert.equal(stopped, 2, "the two letters are taken; the arrow, Space and a digit are not");
  assert.equal(w.palettes.length, 1);
  assert.match(w.palettes[0].title, /^Priority: t-ann/);
  assert.deepEqual(w.posts, []);
});

// [dashboard-priority#6]
test("dashboard priority page: in a lane by priority an In Progress or Review story is draggable, and a Done one is not (edge)", () => {
  const w = page(prios());
  assert.equal(prioCard(w, st(w, "ip-ann")).draggable, true);
  assert.notEqual(prioCard(w, st(w, "dn")).draggable, true);
  const ro = page(prios(writeOf(undefined, { can: false, reason: "read-only for the test" })));
  assert.notEqual(prioCard(ro, st(ro, "ip-ann")).draggable, true);
});

// [dashboard-priority#7]
test("dashboard priority page: the epics' board says what a drag does in words that name both kinds of lanes", () => {
  const v = src("views.js");
  assert.match(v, /With lanes by initiative or by priority, drag it to another lane of its column\./);
  assert.match(
    v,
    /A drag puts an epic under another initiative or gives it another priority: show lanes by initiative or by priority for that\./,
  );
  assert.match(v, /An epic stands in the column its stories put it in\. A drag does not move it there\./);
  assert.match(v, /if \(cell\?\.dim === "priority"\) return writeUi\.epicPriorityWhy\(e, cell\);/);
});

// [dashboard-priority#8]
test("dashboard priority page: a priority chosen in New is kept with the unsaved inputs and counts as unsaved", () => {
  const i = src("item.js");
  assert.match(i, /\.\.\.\(\/\^p\[0-3\]\$\/\.test\(str\(was\.priority\)\) \? \{ priority: was\.priority \} : \{\}\)/);
  assert.match(i, /\|\| !!fresh\.fields\.priority\);/);
});
