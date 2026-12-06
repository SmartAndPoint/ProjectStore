// projectstore — the priority verb: a story's or an epic's priority, written
// with no date moved (spec "The priority verb…", alias `priority`,
// contracts 1 to 6; PS-DASHBOARD: "The page sets a
// story's or an epic's priority through the core's new priority verb"). The
// verb runs in process through the bin's run(), on vaults rendered from the
// real templates; a drift is made through the afterCompute seam, as for the
// initiative verbs. Each test names the contract it covers.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync, readdirSync, statSync, rmSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { run, VERBS } from "../scripts/cli.mjs";
import { runPriority } from "../scripts/initiative-verbs.mjs";
import { loadTemplate, renderTemplate, parseFrontmatter, fromTerminalIn } from "../scripts/lib.mjs";
import { packageCommand, sourceHarness } from "../scripts/harness.mjs";
import { readEvents } from "../scripts/write-record.mjs";
import { makeVaultProject } from "./fixtures/vault.mjs";
import { hookEnv } from "./fixtures/hooks.mjs";
import { closure, hookEntries, verbModuleSpecifiers } from "./fixtures/imports.mjs";

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (p) => readFileSync(p, "utf8");
const fm = (p) => parseFrontmatter(read(p)).data;

// A vault with one epic and one story, both from the English templates, dated
// in the past so a moved date would show.
function vault() {
  const { proj, vault } = makeVaultProject();
  const epic = renderTemplate(loadTemplate("en", "epic"), {
    id: "PS-X",
    title: "Onboarding",
    date: "2026-11-01",
    tags: [],
  });
  const epicPath = join(vault, "epics", "PS-X", "epic.md");
  writeFileSync(epicPath, epic);
  const story = renderTemplate(loadTemplate("en", "story"), {
    id: "story-a",
    epic: "PS-X",
    title: "Faster login",
    date: "2026-11-01",
    author: "Ada",
    tags: [],
  });
  mkdirSync(join(vault, "epics", "PS-X", "stories"), { recursive: true });
  const storyPath = join(vault, "epics", "PS-X", "stories", "story-a.md");
  writeFileSync(storyPath, story);
  writeFileSync(join(vault, "kanban.md"), "stub board\n");
  writeFileSync(join(vault, "graph.md"), "stub graph\n");

  return { proj, vault, epicPath, storyPath, cfg: { vault_path: vault, layout: "engineering", language: "en" } };
}

// Every file of the project, path → bytes: what "nothing written" compares.
function snapshot(dir) {
  const out = {};
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else out[relative(dir, p)] = read(p);
    }
  };
  walk(dir);
  return out;
}

const sink = () => {
  const s = { text: "", isTTY: false, write: (c) => ((s.text += c), true) };
  return s;
};
async function cli(proj, args, { ask = null, json = false } = {}) {
  const stdout = sink();
  const stderr = sink();
  const code = await run([...args, ...(json ? ["--json"] : []), "--project", proj], {
    env: { ...process.env, CI: "1" },
    cwd: proj,
    stdout,
    stderr,
    stdin: { isTTY: false },
    ask,
  });
  return { code, out: stdout.text, err: stderr.text, json: json ? JSON.parse(stdout.text) : null };
}

// The lines of `after` that are not in `before`, in order.
const added = (before, after) => {
  const was = new Set(before.split("\n"));
  return after.split("\n").filter((l) => !was.has(l));
};

// ─── Contracts 1 and 2: the forms and the refusals ─────────────────────────────

// [priority#1]
test("priority story <EPIC>/<id> P1 plans p1: the value is read trimmed and lowercased", async () => {
  const f = vault();
  const r = await cli(f.proj, ["priority", "story", "PS-X/story-a", " P1 "], { json: true });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.json.result.changes, [{ field: "priority", from: "p2", to: "p1" }]);
});

// [priority#1]
test("a priority that is not p and digits, a missing or extra positional, and another kind each exit 2 naming the forms, and write nothing (failure)", async () => {
  const f = vault();
  const before = snapshot(f.proj);
  for (const args of [
    ["story", "PS-X/story-a", "high"],
    ["story", "PS-X/story-a", "1"],
    ["story", "PS-X/story-a"],
    ["story", "PS-X/story-a", "p1", "extra"],
    ["task", "PS-X/story-a", "p1"],
    [],
  ]) {
    const r = await cli(f.proj, ["priority", ...args, "--write"]);
    assert.equal(r.code, 2, `${args.join(" ")}: ${r.out}${r.err}`);
    assert.match(r.err, /priority story <EPIC-ID>\/<story-id> <p>/, args.join(" "));
  }
  const i = await cli(f.proj, ["priority", "initiative", "faster-onboarding", "p1", "--write"]);
  assert.equal(i.code, 2);
  assert.match(i.err, /initiative faster-onboarding --priority p1/);
  assert.deepEqual(snapshot(f.proj), before);
});

// [priority#2]
test("a story or an epic that does not exist exits 1 naming it, and writes nothing (failure)", async () => {
  const f = vault();
  const before = snapshot(f.proj);
  const s = await cli(f.proj, ["priority", "story", "PS-X/story-none", "p1", "--write"]);
  assert.equal(s.code, 1, s.out);
  assert.match(s.err, /story-none/);
  const e = await cli(f.proj, ["priority", "epic", "PS-NONE", "p1", "--write"]);
  assert.equal(e.code, 1, e.out);
  assert.match(e.err, /"PS-NONE" names no epic/);
  const dots = await cli(f.proj, ["priority", "epic", "..", "p1", "--write"]);
  assert.equal(dots.code, 1);
  assert.deepEqual(snapshot(f.proj), before);
});

// [priority#6]
test("the row writes, needs a binding, has no MCP tool, and the help lists it", async () => {
  const row = VERBS.find((v) => v.verb === "priority");
  assert.ok(row);
  assert.equal(row.writes, true);
  assert.equal(row.requiresBinding, true);
  assert.deepEqual([...row.mcp], []);
  assert.equal(row.module, "./initiative-verbs.mjs");
  assert.deepEqual([...row.usage], ["story <EPIC-ID>/<story-id> <p>", "epic <EPIC-ID> <p>"]);
  const mcp = read(join(REPO, "scripts", "mcp-server.mjs"));
  assert.doesNotMatch(mcp, /["']priority["']/);
  const out = sink();
  await run(["--help"], { env: { ...process.env, CI: "1" }, stdout: out, stderr: sink(), stdin: { isTTY: false } });
  const advanced = out.text.match(/^ADVANCED\n((?: {2}.*\n)+)/m);
  assert.ok(advanced, out.text);
  assert.match(advanced[1].replace(/\n\s+/g, " "), /\bepic · priority · rank\b/);
});

// ─── Contract 3: bare, the plan ─────────────────────────────────────────

// [priority#3]
test("bare, the plan names the file and p2 → p0, gives the command with --write, and changes no byte", async () => {
  const f = vault();
  const before = snapshot(f.proj);
  const r = await cli(f.proj, ["priority", "story", "PS-X/story-a", "p0"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^priority: epics\/PS-X\/stories\/story-a\.md$/m);
  assert.match(r.out, /^ {2}priority: p2 → p0$/m);
  const cmd = packageCommand([], "priority", { args: "story PS-X/story-a p0 --write" });
  assert.ok(
    r.out.split("\n").some((l) => l.trim() === cmd),
    r.out,
  );
  assert.ok(r.out.includes(fromTerminalIn(f.proj)));
  assert.deepEqual(snapshot(f.proj), before);
});

// [priority#3]
test("under --json the result is {write, path, changes, reconcile, declined, error}; the same value is no change, exit 0, with or without --write (edge)", async () => {
  const f = vault();
  const before = snapshot(f.proj);
  const r = await cli(f.proj, ["priority", "epic", "PS-X", "p1"], { json: true });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(Object.keys(r.json.result).sort(), ["changes", "declined", "error", "path", "reconcile", "write"]);
  assert.deepEqual(r.json.result.changes, [{ field: "priority", from: "p2", to: "p1" }]);
  assert.equal(r.json.result.path, f.epicPath);
  assert.equal(r.json.result.write, false);
  for (const write of [false, true]) {
    const same = await cli(f.proj, ["priority", "epic", "PS-X", "p2", ...(write ? ["--write"] : [])], { json: true });
    assert.equal(same.code, 0, same.err);
    assert.deepEqual(same.json.result.changes, []);
    const text = await cli(f.proj, ["priority", "epic", "PS-X", "p2", ...(write ? ["--write"] : [])]);
    assert.match(text.out, /already reads so; nothing to write/);
  }
  assert.deepEqual(snapshot(f.proj), before);
});

// ─── Contract 4: the write ──────────────────────────────────────────────

// [priority#4]
test("--write changes the priority line and the Priority row only: updated, the footer, the log and the mark stay", async () => {
  const f = vault();
  const marked = read(f.storyPath).replace(
    /^(updated: .*)$/m,
    '$1\nwritten_by_verb: "create 2026-11-01T00:00:00Z"\nreview_status: pending',
  );
  assert.notEqual(marked, read(f.storyPath));
  writeFileSync(f.storyPath, marked);
  const before = read(f.storyPath);
  const r = await cli(f.proj, ["priority", "story", "PS-X/story-a", "p0", "--write"]);
  assert.equal(r.code, 0, r.err);
  const after = read(f.storyPath);
  assert.deepEqual(added(before, after), ["priority: p0", "| **Priority** | p0 |"]);
  assert.equal(before.split("\n").length, after.split("\n").length);
  const [was, now] = [parseFrontmatter(before).data, parseFrontmatter(after).data];
  assert.equal(String(now.updated), String(was.updated));
  assert.match(String(now.updated), /^2026-11-01/);
  assert.equal(now.written_by_verb, was.written_by_verb);
  assert.equal(now.review_status, "pending");
  assert.ok(after.includes("*Last updated: 2026-11-01*"), "the footer's date stays");
});

// [priority#4]
test("an epic whose table has no Priority row gets only its frontmatter line; a file with no priority line gets one (edge)", async () => {
  const f = vault();
  writeFileSync(f.epicPath, read(f.epicPath).replace(/^\| \*\*Priority\*\* \| p2 \|\n/m, ""));
  const before = read(f.epicPath);
  const r = await cli(f.proj, ["priority", "epic", "PS-X", "p3", "--write"]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(added(before, read(f.epicPath)), ["priority: p3"]);
  writeFileSync(f.storyPath, read(f.storyPath).replace(/^priority: p2\n/m, ""));
  const j = await cli(f.proj, ["priority", "story", "PS-X/story-a", "p1", "--write"], { json: true });
  assert.equal(j.code, 0, j.err);
  assert.deepEqual(j.json.result.changes, [{ field: "priority", from: null, to: "p1" }]);
  assert.equal(fm(f.storyPath).priority, "p1");
});

// [priority#4]
test("another writer's edit once between read and write is kept; one before every attempt exits 1 leaving that writer's text (failure)", async () => {
  const f = vault();
  const direct = (afterCompute) =>
    runPriority({
      values: { write: true },
      positionals: ["story", "PS-X/story-a", "p1"],
      cfg: f.cfg,
      project: f.proj,
      env: { ...process.env, CI: "1" },
      confirm: null,
      afterCompute,
    });
  const once = await direct((i) => {
    if (i === 0)
      writeFileSync(f.storyPath, read(f.storyPath).replace("## Description\n", "## Description\n\nedited meanwhile\n"));
  });
  assert.equal(once.code, 0, once.text);
  assert.ok(read(f.storyPath).includes("edited meanwhile"));
  assert.equal(fm(f.storyPath).priority, "p1");
  let last = null;
  const always = await runPriority({
    values: { write: true },
    positionals: ["story", "PS-X/story-a", "p0"],
    cfg: f.cfg,
    project: f.proj,
    env: { ...process.env, CI: "1" },
    confirm: null,
    afterCompute: (i) => {
      last = read(f.storyPath) + `\nedit ${i}\n`;
      writeFileSync(f.storyPath, last);
    },
  });
  assert.equal(always.code, 1, always.text);
  assert.match(always.result.error, /changed before each/);
  assert.equal(read(f.storyPath), last);
});

// [priority#4]
test("at a terminal a --write answered No exits 1 with declined true and writes nothing (edge)", async () => {
  const f = vault();
  const before = snapshot(f.proj);
  const stdout = sink();
  stdout.isTTY = true;
  const code = await run(["priority", "story", "PS-X/story-a", "p1", "--write", "--project", f.proj], {
    env: { ...process.env, CI: "" },
    cwd: f.proj,
    stdout,
    stderr: sink(),
    stdin: { isTTY: true },
    ask: async () => "n",
  });
  assert.equal(code, 1);
  assert.deepEqual(snapshot(f.proj), before);
});

// ─── Contract 5: the derived views ──────────────────────────────────────

// [priority#5]
test("after a write the board shows the new priority, and the result holds the refresh's summary", async () => {
  const f = vault();
  writeFileSync(f.storyPath, read(f.storyPath).replace(/^status: .*$/m, "status: todo"));
  const r = await cli(f.proj, ["priority", "story", "PS-X/story-a", "p0", "--write"], { json: true });
  assert.equal(r.code, 0, r.err);
  assert.ok(r.json.result.reconcile, "the views were refreshed");
  const board = read(join(f.vault, "kanban.md"));
  const line = board.split("\n").find((l) => l.includes("Faster login"));
  assert.ok(line, board);
  assert.match(line, /#p0\b/);
});

// [priority#5]
test("a refresh that fails keeps the file written, exits 1 with left: the derived views, and says to run reconcile (failure)", async () => {
  const f = vault();
  rmSync(join(f.vault, "kanban.md"));
  mkdirSync(join(f.vault, "kanban.md"));
  writeFileSync(join(f.vault, "kanban.md", "blocker"), "x\n");
  const j = await cli(f.proj, ["priority", "story", "PS-X/story-a", "p1", "--write"], { json: true });
  assert.equal(j.code, 1);
  assert.match(j.json.result.error, /^left: the derived views/);
  assert.equal(fm(f.storyPath).priority, "p1");
  const r = await cli(f.proj, ["priority", "story", "PS-X/story-a", "p0", "--write"]);
  assert.equal(r.code, 1);
  const lines = r.err.split("\n");
  const k = lines.indexOf(packageCommand([], "reconcile", { args: "--write" }));
  assert.ok(k > 0, r.err);
  assert.doesNotMatch(r.err, /priority story PS-X\/story-a p0 --write/);
});

// ─── Contract 6: its place among the verbs ───────────────────────────────────

// [priority#6]
test("with --write --json and no terminal it writes without asking", async () => {
  const f = vault();
  let asked = false;
  const r = await cli(f.proj, ["priority", "story", "PS-X/story-a", "p3", "--write"], {
    json: true,
    ask: async () => ((asked = true), "n"),
  });
  assert.equal(r.code, 0, r.err);
  assert.equal(asked, false);
  assert.equal(fm(f.storyPath).priority, "p3");
});

// [priority#2]
test("an epic id ../PS-X and a file with CRLF line ends exit 1 naming it, and no byte changes (failure)", async () => {
  const f = vault();
  const up = await cli(f.proj, ["priority", "epic", "../PS-X", "p1", "--write"]);
  assert.equal(up.code, 1, up.out);
  assert.match(up.err, /"\.\.\/PS-X" names no epic/);
  writeFileSync(f.storyPath, read(f.storyPath).replace(/\n/g, "\r\n"));
  const before = snapshot(f.proj);
  const crlf = await cli(f.proj, ["priority", "story", "PS-X/story-a", "p1", "--write"]);
  assert.equal(crlf.code, 1, crlf.out);
  assert.match(crlf.err, /epics\/PS-X\/stories\/story-a\.md/);
  assert.deepEqual(snapshot(f.proj), before);
});

// [priority#3]
test('a file that says priority: "P2" asked p2 with --write writes nothing and exits 0 (edge)', async () => {
  const f = vault();
  writeFileSync(f.storyPath, read(f.storyPath).replace(/^priority: p2$/m, 'priority: "P2"'));
  const before = snapshot(f.proj);
  const r = await cli(f.proj, ["priority", "story", "PS-X/story-a", "p2", "--write"], { json: true });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.json.result.changes, []);
  assert.deepEqual(snapshot(f.proj), before);
});

// [priority#4] [writerecord#5]
test("a write in a session is one event for the file, with the tool priority, and none for a derived view", async () => {
  const f = vault();
  const sid = "sess-priority-1";
  const env = hookEnv(f.proj, { [sourceHarness().runtime.session_id_env]: sid });
  const stdout = sink();
  const code = await run(["priority", "epic", "PS-X", "p0", "--write", "--project", f.proj], {
    env: { ...env, CI: "1" },
    cwd: f.proj,
    stdout,
    stderr: sink(),
    stdin: { isTTY: false },
  });
  assert.equal(code, 0, stdout.text);
  assert.deepEqual(
    readEvents(f.proj, sid).map((e) => [e.rel, e.tool]),
    [["epics/PS-X/epic.md", "priority"]],
  );
});

// [priority#6]
test("no hook entry and no MCP module reaches the verb's module", () => {
  const rows = (list) => list.map((v) => v.module).filter(Boolean);
  const dispatch = (rel, src) =>
    rel === "scripts/verbs.mjs" ? [] : rel === "scripts/cli.mjs" ? rows(VERBS) : verbModuleSpecifiers(src);
  const server = JSON.parse(read(join(REPO, ".mcp.json"))).mcpServers.projectstore;
  const mcp = server.args[0].replace(/^\$\{[A-Z_]+\}\//, "");
  for (const entry of [...hookEntries(REPO, { placeholder: sourceHarness().hooks.root_placeholder }), mcp])
    assert.ok(!closure(entry, { root: REPO, dispatch }).includes("scripts/initiative-verbs.mjs"), entry);
});
