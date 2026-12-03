// projectstore — tests/dashboard-assign.test.mjs: the page's assign rows
// (PS-DASHBOARD, "The page assigns a story in ToDo through the core's
// assign"). The scenarios are those of "The page's assign rows…" (alias
// `dashboard-assign`): contracts 1, 3, 4 and 8, the commit of contract 9 and
// the server's half of contract 2, with the real core in a test world
// (tests/fixtures/dashboard-world.mjs). The page's half of contract 2 and
// contracts 5 to 7 and 9 to 12 run in the page harness of
// tests/dashboard-create.test.mjs; the scan of contract 3's last sentence is here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hermeticGit, makeWorld, REPO } from "./fixtures/dashboard-world.mjs";
import { storyText } from "./fixtures/flow.mjs";
import { stripComments } from "./fixtures/vocabulary.mjs";
import { WRITE_VERBS, VERB_ARGV, checkRequest, positionalsOf, subjectOf } from "../dashboard/lib/write.mjs";
import { readState } from "../dashboard/lib/state.mjs";
import { wipOf } from "../scripts/assign-rules.mjs";
import { personWip } from "../scripts/next.mjs";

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
const committedFiles = (w, clone, rev = "HEAD") =>
  w.git(clone, "diff-tree", "--no-commit-id", "--name-only", "-r", rev).split("\n").filter(Boolean).sort();
const subjectAt = (w, clone, rev = "HEAD") => w.git(clone, "log", "-1", "--format=%s", rev);
const count = (w, clone) => Number(w.git(clone, "rev-list", "--count", "HEAD"));
const entry = (verb) => WRITE_VERBS.find((v) => v.verb === verb);
const cliCalls = (w, from, verb) =>
  w.record.slice(from).filter((e) => e.cmd === process.execPath && e.argv[1] === verb);
const file = (id) => `epics/PS-X/stories/${id}.md`;
// Stories in each place the core reads, by id: { id: [status, assignee] }.
const storiesOf = (spec) =>
  Object.fromEntries(
    Object.entries(spec).map(([id, [status, assignee]]) => [file(id), storyText({ id, status, assignee })]),
  );
const reason = "r";

// ─── Contract 1: two rows ──────────────────────────────────────────────

// [dashboard-assign#1]
test("dashboard assign: the two rows are labelled, run the core's assign, and give their subjects; assign-clear's fixed --clear is a flag", () => {
  assert.deepEqual(
    ["assign", "assign-clear"].map((v) => entry(v)?.label),
    ["Assign", "Clear assignee"],
  );
  assert.deepEqual(Object.keys(entry("assign").fields), ["story", "to", "reason"]);
  assert.deepEqual(entry("assign").fields.to, { kind: "person", max: 100, label: "To" });
  assert.deepEqual(Object.keys(entry("assign-clear").fields), ["story", "reason"]);
  const named = { verb: "assign", fields: { story: "PS-X/story-a", to: "Bea", reason: "r" } };
  assert.deepEqual(positionalsOf(named), ["PS-X/story-a", "Bea"]);
  assert.equal(subjectOf(named), "assign PS-X/story-a to Bea: r");
  const clear = { verb: "assign-clear", fields: { story: "PS-X/story-a", reason: "r" } };
  assert.deepEqual(positionalsOf(clear), ["PS-X/story-a"]);
  assert.equal(subjectOf(clear), "clear the assignee of PS-X/story-a: r");
  assert.deepEqual(VERB_ARGV["assign-clear"], {
    cli: "assign",
    positionals: ["story"],
    options: ["reason"],
    set: { clear: true },
  });
});

// [dashboard-assign#1]
test("dashboard assign: a `to` on assign-clear, and assign with no `to`, are refused before any process (failure)", () => {
  const extra = checkRequest({ verb: "assign-clear", fields: { story: "PS-X/story-a", to: "Bea", reason: "r" } });
  assert.ok(extra.error, JSON.stringify(extra));
  const none = checkRequest({ verb: "assign", fields: { story: "PS-X/story-a", reason: "r" } });
  assert.ok(none.error, JSON.stringify(none));
  assert.ok(!checkRequest({ verb: "assign-clear", fields: { story: "PS-X/story-a", reason: "r" } }).error);
});

// [dashboard-assign#1] [dashboard-assign#8]
test("dashboard assign: assign-clear runs assign with a bare --clear and the story alone; a name -x y reaches it as the second positional after --; each action is one commit of the story", async () => {
  await withWorld({ files: storiesOf({ "story-t": ["todo", ""] }) }, async (w) => {
    const writer = await writable(w);
    const clone = writer.paths.clone;
    let from = w.record.length;
    const cleared = await writer.action({ verb: "assign-clear", fields: { story: "PS-X/story-a", reason } });
    assert.equal(cleared.body.ok, true, cleared.body.error);
    const [call] = cliCalls(w, from, "assign").filter((e) => e.argv.includes("--write"));
    assert.ok(call, "assign ran with --write");
    assert.ok(call.argv.includes("--clear"), "--clear, with no value");
    assert.ok(!call.argv.some((a) => a.startsWith("--clear=")));
    assert.deepEqual(call.argv.slice(call.argv.indexOf("--") + 1), ["PS-X/story-a"]);
    assert.deepEqual(committedFiles(w, clone), [file("story-a")]);
    assert.equal(subjectAt(w, clone), `clear the assignee of PS-X/story-a: ${reason}`);
    assert.match(w.git(clone, "show", `HEAD:${file("story-a")}`), /^assignee: *(""|'')?$/m);

    from = w.record.length;
    await writer.preview({ verb: "assign", fields: { story: "PS-X/story-t", to: "-x y", reason } });
    const [odd] = cliCalls(w, from, "assign");
    assert.deepEqual(odd.argv.slice(odd.argv.indexOf("--") + 1), ["PS-X/story-t", "-x y"]);

    const named = await writer.action({ verb: "assign", fields: { story: "PS-X/story-t", to: "Bea", reason } });
    assert.equal(named.body.ok, true, named.body.error);
    assert.deepEqual(committedFiles(w, clone), [file("story-t")]);
    assert.equal(subjectAt(w, clone), `assign PS-X/story-t to Bea: ${reason}`);
    assert.match(w.git(clone, "show", `HEAD:${file("story-t")}`), /^assignee: "?Bea"?$/m);
  });
});

// ─── Contract 2: where they are offered, the server's half ─────────────

// [dashboard-assign#2]
test("dashboard assign: each story's assign follows the core's place: ToDo both, the Backlog a clear, parked, done, started and an unknown status neither", async () => {
  const spec = {
    "story-t": ["todo", "Ann"],
    "story-ip": ["in-progress", "Ann"],
    "story-pk": ["parked", "Ann"],
    "story-dn": ["done", "Ann"],
    "story-bk": ["blocked", "Ann"],
  };
  await withWorld({ files: storiesOf(spec) }, async (w) => {
    const writer = await writable(w);
    const by = Object.fromEntries(readState(writer.readCtx()).stories.map((s) => [s.ref.split("/")[1], s.assign]));
    assert.deepEqual(by["story-t"], { name: true, clear: true });
    assert.deepEqual(by["story-a"], { name: false, clear: true }, "planned: the Backlog");
    for (const id of ["story-ip", "story-pk", "story-dn", "story-bk"])
      assert.deepEqual(by[id], { name: false, clear: false }, id);
  });
});

// ─── Contract 3: the people ────────────────────────────────────────────

// [dashboard-assign#3]
test("dashboard assign: people are the policy's in its order, then the other assignees sorted; an agent's kind, short name and load are the core's", async () => {
  const vaultSettings = { flow: { people: { "agent:claude": { wip: 1 }, Zed: { wip: 2 } } } };
  const files = storiesOf({
    "story-ip": ["in-progress", "agent:claude"],
    "story-t": ["todo", "Bea"],
    "story-e": ["todo", "agent:"],
  });
  await withWorld({ vaultSettings, files }, async (w) => {
    const writer = await writable(w);
    const people = readState(writer.readCtx()).people;
    assert.deepEqual(
      people.map((p) => p.name),
      ["agent:claude", "Zed", "Bea", "Other", "agent:"],
    );
    const claude = people[0];
    assert.equal(claude.kind, "agent");
    assert.equal(claude.short, "claude");
    assert.equal(claude.inPolicy, true);
    assert.deepEqual(claude.load, {
      assignee: "agent:claude",
      held: 1,
      queued: 0,
      load: 1,
      limit: 1,
      over: true,
      agent: true,
    });
    const zed = people[1];
    assert.equal(zed.kind, "person");
    assert.deepEqual(zed.load, { assignee: "Zed", held: 0, queued: 0, load: 0, limit: 2, over: false, agent: false });
    const bea = people.find((p) => p.name === "Bea");
    assert.deepEqual(
      [bea.inPolicy, bea.time, bea.left, bea.limit, bea.load, bea.queued],
      [false, null, null, null, null, 1],
    );
    const bare = people.find((p) => p.name === "agent:");
    assert.deepEqual([bare.kind, bare.short], ["person", "agent:"], "agent: with nothing after it is a person");
  });
});

// [dashboard-assign#3]
test("dashboard assign: with no flow policy every assignee is a person outside the policy with no limit and no load (edge)", async () => {
  await withWorld({ files: storiesOf({ "story-t": ["todo", "Bea"] }) }, async (w) => {
    const writer = await writable(w);
    const people = readState(writer.readCtx()).people;
    assert.deepEqual(
      people.map((p) => [p.name, p.inPolicy, p.time, p.left, p.limit, p.load]),
      [
        ["Bea", false, null, null, null, null],
        ["Other", false, null, null, null, null],
      ],
    );
  });
});

// [dashboard-assign#3]
test("dashboard assign: the rules' wipOf counts as next's personWip does, and the rules module imports no file reader, writer or the verb itself", () => {
  const facts = [
    { column: "In Progress", assignee: "agent:a", awaiting: false },
    { column: "Review", assignee: "agent:a", awaiting: true },
    { column: "ToDo", assignee: "agent:a", awaiting: false },
    { column: "Review", assignee: "agent:a", awaiting: false },
  ];
  const cfg = { flow: { people: { "agent:a": { wip: 3 } } } };
  const w = personWip(facts, cfg, "agent:a");
  const mine = wipOf(facts, cfg, "agent:a");
  assert.equal(mine.held, w.held.length);
  assert.equal(mine.limit, w.limit);
  assert.deepEqual(mine, { assignee: "agent:a", held: 2, queued: 1, load: 3, limit: 3, over: true, agent: true });
  assert.equal(wipOf(facts, {}, "agent:a"), null);
  const src = readFileSync(join(REPO, "scripts", "assign-rules.mjs"), "utf8");
  assert.doesNotMatch(src, /node:fs|node:child_process|\.\/(assign|next|status-change|write-record)\.mjs/);
});

// [dashboard-assign#3]
test("dashboard assign: no file of the page but the built editor holds agent: in a literal, outside comments", () => {
  const files = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(m?js)$/.test(name) && name !== "editor.bundle.js") files.push(p);
    }
  };
  walk(join(REPO, "dashboard", "lib"));
  walk(join(REPO, "dashboard", "public"));
  files.push(join(REPO, "dashboard", "server.mjs"));
  const literal = /(["'`])[^"'`\n]*agent:[^"'`\n]*\1|\/[^/\n]*agent:[^/\n]*\//;
  for (const f of files) assert.doesNotMatch(stripComments(readFileSync(f, "utf8")), literal, f);
  // The scan catches a planted case.
  assert.match(stripComments('const x = name.replace(/^agent:/, "");'), literal);
});

// ─── Contract 4: the count is the clone's ──────────────────────────────

// [dashboard-assign#4] [dashboard-assign#8]
test("dashboard assign: a story the agent started in the bound vault and not on origin is not counted; a ToDo story assigned in this batch is, and the next is refused with the counts, no commit", async () => {
  const vaultSettings = { flow: { people: { "agent:claude": { wip: 1 } } } };
  const files = storiesOf({ "story-t": ["todo", ""], "story-u": ["todo", ""] });
  await withWorld({ vaultSettings, files }, async (w) => {
    const writer = await writable(w);
    const clone = writer.paths.clone;
    // Started in the bound vault, committed, never pushed.
    writeFileSync(
      join(w.vault, file("story-s")),
      storyText({ id: "story-s", status: "in-progress", assignee: "agent:claude" }),
    );
    w.git(w.repo, "add", "-A");
    w.git(w.repo, "-c", "user.name=x", "-c", "user.email=x", "commit", "-q", "-m", "started here");
    const first = await writer.action({
      verb: "assign",
      fields: { story: "PS-X/story-t", to: "agent:claude", reason },
    });
    assert.equal(first.body.ok, true, first.body.error);
    const before = count(w, clone);
    const second = await writer.action({
      verb: "assign",
      fields: { story: "PS-X/story-u", to: "agent:claude", reason },
    });
    assert.equal(second.status, 200);
    assert.equal(second.body.ok, false);
    assert.match(
      second.body.error,
      /agent:claude holds 1 \(0 in In Progress and Review, 1 in ToDo\) and its WIP limit is 1/,
    );
    assert.equal(count(w, clone), before, "no commit");
  });
});

// ─── Contract 8: the refusals ──────────────────────────────────────────

// [dashboard-assign#8]
test("dashboard assign: a name marked left is the core's refusal, 200 with ok false; an email-shaped name is its usage error, 400; neither commits (failure)", async () => {
  const vaultSettings = { flow: { people: { Gil: { left: "2026-11-01" } } } };
  await withWorld({ vaultSettings, files: storiesOf({ "story-t": ["todo", ""] }) }, async (w) => {
    const writer = await writable(w);
    const clone = writer.paths.clone;
    const before = count(w, clone);
    const left = await writer.action({ verb: "assign", fields: { story: "PS-X/story-t", to: "Gil", reason } });
    assert.equal(left.status, 200);
    assert.equal(left.body.ok, false);
    assert.match(left.body.error, /Gil is marked left/);
    const mail = await writer.action({ verb: "assign", fields: { story: "PS-X/story-t", to: "a@b.c", reason } });
    assert.equal(mail.status, 400, JSON.stringify(mail.body));
    assert.equal(count(w, clone), before);
  });
});

// ─── Contract 9: a holder that changed before the click ────────────────

// [dashboard-assign#9]
test("dashboard assign: Preview showed Ann → Bea, the story went to Cid in the clone, and the click writes Cid → Bea with from Cid in the answer (edge)", async () => {
  await withWorld({ files: storiesOf({ "story-t": ["todo", "Ann"] }) }, async (w) => {
    const writer = await writable(w);
    const clone = writer.paths.clone;
    const fields = { story: "PS-X/story-t", to: "Bea", reason };
    const preview = await writer.preview({ verb: "assign", fields });
    assert.equal(preview.body.ok, true, preview.body.error);
    assert.equal(preview.body.result.from, "Ann");
    const other = await writer.action({ verb: "assign", fields: { ...fields, to: "Cid" } });
    assert.equal(other.body.ok, true, other.body.error);
    const click = await writer.action({ verb: "assign", fields });
    assert.equal(click.body.ok, true, click.body.error);
    assert.equal(click.body.result.from, "Cid");
    assert.match(w.git(clone, "show", `HEAD:${file("story-t")}`), /Cid → Bea/);
  });
});
