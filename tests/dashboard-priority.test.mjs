// projectstore — tests/dashboard-priority.test.mjs: the page's priority row
// (PS-DASHBOARD, "The page sets a story's or an epic's priority through the
// core's new priority verb"). Contract 1 of "The page's priority…" (alias
// `dashboard-priority`), with the real core in a test world
// (tests/fixtures/dashboard-world.mjs); the verb itself is in
// tests/priority-verb.test.mjs, and the page's contracts 2 to 8 run in the
// page harness of tests/dashboard-create.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { hermeticGit, makeWorld } from "./fixtures/dashboard-world.mjs";
import { storyText } from "./fixtures/flow.mjs";
import { WRITE_VERBS, VERB_ARGV, checkRequest, positionalsOf, subjectOf } from "../dashboard/lib/write.mjs";
import { parseFrontmatter } from "../scripts/lib.mjs";
import { readState } from "../dashboard/lib/state.mjs";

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
const entry = (verb) => WRITE_VERBS.find((v) => v.verb === verb);
const cliCalls = (w, from, verb) =>
  w.record.slice(from).filter((e) => e.cmd === process.execPath && e.argv[1] === verb);
const file = (id) => `epics/PS-X/stories/${id}.md`;

// [dashboard-priority#1]
test("dashboard priority: the row is labelled Set priority, takes a story or an epic and one of p0 to p3, and gives its subject", () => {
  const e = entry("priority");
  assert.equal(e.label, "Set priority");
  assert.deepEqual(Object.keys(e.fields), ["story", "epic", "priority"]);
  assert.deepEqual(
    e.fields.priority.values.map((v) => [v.value, v.label]),
    [
      ["p0", "p0: drop everything"],
      ["p1", "p1: high"],
      ["p2", "p2: normal"],
      ["p3", "p3: low"],
    ],
  );
  assert.deepEqual(e.one_of, [["story", "epic"]]);
  assert.deepEqual(VERB_ARGV.priority, { word: ["story", "epic"], positionals: ["priority"], options: [] });
  const s = checkRequest({ verb: "priority", fields: { story: "PS-X/story-a", priority: "p1" } });
  assert.equal(s.ok, true, s.error);
  assert.deepEqual(positionalsOf(s), ["story", "PS-X/story-a", "p1"]);
  assert.equal(subjectOf(s), "set the priority of PS-X/story-a to p1");
  const ep = checkRequest({ verb: "priority", fields: { epic: "PS-X", priority: "p3" } });
  assert.deepEqual(positionalsOf(ep), ["epic", "PS-X", "p3"]);
  assert.equal(subjectOf(ep), "set the priority of PS-X to p3");
  // The values the core takes: p and digits.
  for (const v of e.fields.priority.values) assert.match(v.value, /^p\d+$/);
  // New's two rows take the same choice, optional, reaching create as --priority.
  for (const v of ["create-epic", "create-story"]) {
    assert.deepEqual(entry(v).fields.priority, { ...e.fields.priority, optional: true });
    assert.ok(VERB_ARGV[v].options.includes("priority"), v);
  }
});

// [dashboard-priority#1]
test("dashboard priority: both a story and an epic, neither, a priority outside p0 to p3, or a priority on create-initiative are refused before any process (failure)", () => {
  const bad = [
    { story: "PS-X/story-a", epic: "PS-X", priority: "p1" },
    { priority: "p1" },
    { story: "PS-X/story-a", priority: "p4" },
    { story: "PS-X/story-a", priority: "high" },
    { story: "PS-X/story-a" },
  ];
  for (const fields of bad) assert.ok(checkRequest({ verb: "priority", fields }).error, JSON.stringify(fields));
  assert.ok(checkRequest({ verb: "create-initiative", fields: { title: "T", priority: "p1" } }).error);
  assert.ok(checkRequest({ verb: "create-story", fields: { epic: "PS-X", title: "T", priority: "p9" } }).error);
});

// [dashboard-priority#1]
test("dashboard priority: an action runs priority story <ref> <p> after -- and is one commit of the story, with its subject; an epic's is one commit of epic.md; create-story with a priority passes --priority", async () => {
  await withWorld(
    { files: { [file("story-t")]: storyText({ id: "story-t", status: "todo", assignee: "" }) } },
    async (w) => {
      const writer = await writable(w);
      const clone = writer.paths.clone;
      let from = w.record.length;
      const a = await writer.action({ verb: "priority", fields: { story: "PS-X/story-t", priority: "p0" } });
      assert.equal(a.body.ok, true, a.body.error);
      const [call] = cliCalls(w, from, "priority").filter((e) => e.argv.includes("--write"));
      assert.ok(call, "priority ran with --write");
      assert.deepEqual(call.argv.slice(call.argv.indexOf("--") + 1), ["story", "PS-X/story-t", "p0"]);
      assert.deepEqual(committedFiles(w, clone), [file("story-t")]);
      assert.equal(subjectAt(w, clone), "set the priority of PS-X/story-t to p0");
      assert.equal(parseFrontmatter(w.git(clone, "show", `HEAD:${file("story-t")}`)).data.priority, "p0");

      const e = await writer.action({ verb: "priority", fields: { epic: "PS-X", priority: "p3" } });
      assert.equal(e.body.ok, true, e.body.error);
      assert.deepEqual(committedFiles(w, clone), ["epics/PS-X/epic.md"]);
      assert.equal(subjectAt(w, clone), "set the priority of PS-X to p3");

      const same = await writer.action({ verb: "priority", fields: { epic: "PS-X", priority: "p3" } });
      assert.equal(same.body.ok, true, same.body.error);
      assert.equal(subjectAt(w, clone), "set the priority of PS-X to p3", "no new commit");

      from = w.record.length;
      const made = await writer.action({
        verb: "create-story",
        fields: { epic: "PS-X", title: "Faster login", priority: "p1" },
      });
      assert.equal(made.body.ok, true, made.body.error);
      const [create] = cliCalls(w, from, "create").filter((x) => x.argv.includes("--write"));
      assert.ok(create.argv.includes("--priority=p1"), create.argv.join(" "));
    },
  );
});

// [dashboard-priority#2]
test("dashboard priority: /api/state reads a story's and an epic's priority trimmed and lowercased, p0 to p3, else p2", async () => {
  const epicQ =
    '---\ntype: epic\nid: "PS-Q"\ntitle: "Q"\nstatus: planned\npriority: p5\ncreated: 2026-11-01\nupdated: 2026-11-01\n---\n\n# PS-Q: Q\n';
  const epicR =
    '---\ntype: epic\nid: "PS-R"\ntitle: "R"\nstatus: planned\npriority: p0\ncreated: 2026-11-01\nupdated: 2026-11-01\n---\n\n# PS-R: R\n';
  const odd = storyText({ id: "story-o", status: "todo", assignee: "" }).replace(/^priority: .*$/m, "priority: p9");
  const caps = storyText({ id: "story-c", status: "todo", assignee: "" }).replace(/^priority: .*$/m, "priority: P1");
  await withWorld(
    {
      files: {
        "epics/PS-Q/epic.md": epicQ,
        "epics/PS-R/epic.md": epicR,
        [file("story-o")]: odd,
        [file("story-c")]: caps,
      },
    },
    async (w) => {
      const writer = await writable(w);
      const S = readState(writer.readCtx());
      assert.equal(S.epics.find((e) => e.id === "PS-Q").priority, "p2");
      assert.equal(S.epics.find((e) => e.id === "PS-R").priority, "p0");
      assert.equal(S.stories.find((x) => x.ref === "PS-X/story-o").priority, "p2");
      assert.equal(S.stories.find((x) => x.ref === "PS-X/story-c").priority, "p1", "read lowercased");
    },
  );
});
