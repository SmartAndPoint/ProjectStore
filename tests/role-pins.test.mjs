// A role's pin (the layout spec, contract 3): the model and effort a harness's
// manifest names for one role, because its role files carry none. Everything
// is read from the manifests: no model name is written here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { layoutPaths, loadHarnesses } from "../scripts/harness.mjs";
import { writeBinding } from "./fixtures/vault.mjs";
import { planChanges, readFacts, settingsOf } from "../scripts/configure.mjs";
import { menuGroups } from "../scripts/configure-menu.mjs";
import { createMenu } from "../scripts/menu.mjs";
import { readOverlayAt, resolveAgentModel, resolveAgentEffort, writeOverlayAt } from "../scripts/lib.mjs";
import { knownModels, rolePin, rolePinsProblem } from "../scripts/models.mjs";
import { planAgentsChange } from "../scripts/agents-change.mjs";
import { run } from "../scripts/cli.mjs";

const tmp = (p) => realpathSync(mkdtempSync(join(tmpdir(), p)));
const all = [...loadHarnesses().values()];
const PINNED = all.filter((m) => m.agent_translation?.role_pins);
const none = { default: null, per_agent: {} };

// What a role runs on, as one value.
const runs = (proj, name, harness, known = null) => {
  const m = resolveAgentModel(proj, name, { harness, known });
  const e = resolveAgentEffort(proj, name, { harness, known });
  return [m.model, m.source, e.effort, e.source];
};
// A known list that holds the given ids, as knownModels answers it.
const list = (...ids) => ({ at: 1, known: new Set(ids) });

test("role pins: every manifest's pins have their shape, and a bad one is named", () => {
  assert.ok(PINNED.length > 0, "no manifest pins a role, so this file would prove nothing");
  for (const m of all) assert.equal(rolePinsProblem(m), null, `${m.id}: ${rolePinsProblem(m)}`);
  const m = PINNED[0];
  const [name, pin] = Object.entries(m.agent_translation.role_pins)[0];
  const bad = (p) =>
    rolePinsProblem({ ...m, agent_translation: { ...m.agent_translation, role_pins: { [name]: { ...pin, ...p } } } });
  assert.match(bad({ model: "" }), /a model and a reason/);
  assert.match(bad({ reason: undefined }), /a model and a reason/);
  assert.match(bad({ model_evidence: "guessed" }), /model_evidence/);
  assert.match(bad({ effort: "turbo" }), /not one of the levels/);
  assert.match(bad({ effort_evidence: undefined }), /effort_evidence/);
  assert.equal(bad({ effort: undefined }), null, "a pin may name a model alone");
});

test("role pins: only a harness whose role files carry no model pins one", () => {
  for (const m of PINNED) assert.equal(m.agent_translation.carries_model, false, m.id);
});

test("role pins: with nothing configured the role runs on its pin, and every other role passes nothing", () => {
  for (const m of PINNED) {
    const proj = tmp("ps-pin-");
    for (const [name, pin] of Object.entries(m.agent_translation.role_pins))
      assert.deepEqual(
        runs(proj, name, m.id),
        [pin.model, "role_pin", pin.effort || null, pin.effort ? "role_pin" : null],
        `${m.id}: ${name}`,
      );
    assert.deepEqual(runs(proj, "planner", m.id), [null, null, null, null], m.id);
  }
});

test("role pins: a default moves neither the pinned model nor its effort; the role's own values do", () => {
  for (const m of PINNED)
    for (const [name, pin] of Object.entries(m.agent_translation.role_pins)) {
      const proj = tmp("ps-pin-");
      writeOverlayAt(proj, m.id, { default: "a-default", per_agent: {} }, { default: "low", per_agent: {} });
      assert.deepEqual(runs(proj, name, m.id), [pin.model, "role_pin", pin.effort, "role_pin"]);
      assert.deepEqual(runs(proj, "planner", m.id), ["a-default", "default", "low", "default"]);
      // Its own effort, on the pinned model.
      writeOverlayAt(proj, m.id, none, { default: null, per_agent: { [name]: "medium" } });
      assert.deepEqual(runs(proj, name, m.id), [pin.model, "role_pin", "medium", "per_agent"]);
      // Its own model is the pin's: the pin's effort still goes with it.
      writeOverlayAt(proj, m.id, { default: null, per_agent: { [name]: pin.model } }, none);
      assert.deepEqual(runs(proj, name, m.id), [pin.model, "per_agent", pin.effort, "role_pin"]);
      // Another model: the pin's effort does not follow it.
      writeOverlayAt(proj, m.id, { default: null, per_agent: { [name]: "its-own" } }, none);
      assert.deepEqual(runs(proj, name, m.id), ["its-own", "per_agent", null, null]);
      writeOverlayAt(
        proj,
        m.id,
        { default: null, per_agent: { [name]: "its-own" } },
        { default: "low", per_agent: {} },
      );
      assert.deepEqual(runs(proj, name, m.id), ["its-own", "per_agent", "low", "default"]);
    }
});

test("role pins: a pin the harness's own list lacks is dropped, with its effort; no list keeps it", () => {
  for (const m of PINNED)
    for (const [name, pin] of Object.entries(m.agent_translation.role_pins)) {
      const proj = tmp("ps-pin-");
      assert.deepEqual(runs(proj, name, m.id, list("another")), [null, null, null, null]);
      assert.deepEqual(runs(proj, name, m.id, list("another", pin.model)).slice(0, 2), [pin.model, "role_pin"]);
      assert.equal(rolePin(m, name, { at: null, known: new Set() })?.model, pin.model, "an undated answer is no list");
      writeOverlayAt(proj, m.id, { default: "a-default", per_agent: {} }, none);
      assert.deepEqual(runs(proj, name, m.id, list("another")), ["a-default", "default", null, null]);
    }
});

test("role pins: the verb reads the harness's own list from its home", async () => {
  for (const m of PINNED) {
    const file = (m.agent_translation.models?.catalogs || []).find((c) => c.kind === "file");
    assert.ok(file && m.runtime.home_env, `${m.id}: a pin needs a list to be dropped by`);
    const fields = { ...m.agent_translation.models.fields, ...file.fields };
    const [name, pin] = Object.entries(m.agent_translation.role_pins)[0];
    const ask = async (ids) => {
      const home = tmp("ps-pin-home-");
      if (ids)
        writeFileSync(
          join(home, file.path),
          JSON.stringify({
            [fields.at]: "2026-01-01T00:00:00Z",
            [fields.list]: ids.map((id) => ({ [fields.id]: id })),
          }),
        );
      const env = { ...process.env, [m.runtime.home_env]: home };
      assert.equal(Boolean(knownModels(m, { env, home }).at), Boolean(ids), "the fixture is read as a list");
      let out = "";
      const stdout = { write: (s) => ((out += s), true), isTTY: false };
      const argv = ["agents", "model", name, "--json", "--harness", m.id, "--project", tmp("ps-pin-")];
      assert.equal(await run(argv, { env, stdout, stderr: stdout }), 0, out);
      return JSON.parse(out).result;
    };
    const gone = await ask(["another"]);
    assert.equal(gone.model, null, m.id);
    assert.deepEqual(gone.pin_dropped, { model: pin.model, list_at: "2026-01-01T00:00:00.000Z" }, "a drop is said");
    const r = await ask([pin.model]);
    assert.deepEqual([r.model, r.source, r.effort, r.effort_source], [pin.model, "role_pin", pin.effort, "role_pin"]);
    assert.equal(r.pin_dropped, null);
    assert.equal((await ask(null)).model, pin.model, `${m.id}: no list on the machine`);
  }
});

test("[configure#8] role pins: a run that sets a default, or clears the role's own model, says where the role runs, and writes nothing for it", () => {
  for (const m of PINNED) {
    const [name, pin] = Object.entries(m.agent_translation.role_pins)[0];
    const proj = tmp("ps-pin-");
    const plan = (o) => planAgentsChange({ before: readOverlayAt(proj, m.id), harness: m.id, defaultModel: "d", ...o });
    const a = plan({});
    const on = (o) => ({
      model: pin.model,
      effort: pin.effort,
      on: { model: false, effort: false, back: false, ...o },
    });
    assert.deepEqual(a.heldPins, { [name]: on({ model: true }) });
    assert.ok(
      a.preview.some((l) => l.includes(`${name}: runs on ${pin.model} at ${pin.effort}, its pin`)),
      a.preview.join("\n"),
    );
    assert.equal(a.next.per_agent[name], undefined, "the pin lives in the manifest, not in the project's file");
    assert.deepEqual(plan({ agents: [`${name}=its-own`] }).heldPins, {}, "a named model leaves no pin to hold");
    assert.deepEqual(plan({ known: list("another") }).heldPins, {}, "a dropped pin holds nothing");
    assert.deepEqual(plan({ roster: ["planner"] }).heldPins, {}, "nor does a role the layout lacks");
    // A default effort alone, and the three runs that clear the role's own model.
    const e = plan({ defaultModel: undefined, defaultEffort: "low" });
    assert.deepEqual(e.heldPins, { [name]: on({ effort: true }) });
    writeOverlayAt(proj, m.id, { default: "d", per_agent: { [name]: "d" } }, none);
    for (const o of [
      { defaultModel: undefined, agents: [`${name}=`] },
      { defaultModel: undefined, reset: true },
      { reset: true },
    ]) {
      const back = plan(o);
      assert.equal(back.heldPins[name]?.on.back, true, JSON.stringify(o));
      assert.ok(back.preview.some((l) => l.includes(`${name}: runs on ${pin.model}`)));
    }
  }
});

test("[configure#3] role pins: configure's view and its menu name the pin, and the way back to it", () => {
  const root = dirname(dirname(fileURLToPath(import.meta.url)));
  for (const m of PINNED) {
    const [name, pin] = Object.entries(m.agent_translation.role_pins)[0];
    const proj = tmp("ps-pin-");
    const home = tmp("ps-pin-home-");
    mkdirSync(layoutPaths(proj).harnessState(m.id), { recursive: true });
    writeBinding(proj, { vault_path: tmp("ps-pin-vault-"), layout: "engineering" });
    writeOverlayAt(proj, m.id, { default: "a-default", per_agent: {} }, none);
    const env = { [m.runtime.home_env]: tmp("ps-pin-empty-") };
    const f = readFacts(proj, { root, home, env });
    const settings = settingsOf(f);
    const row = (key) => settings.find((s) => s.harness === m.id && s.key === key);
    assert.deepEqual([row(`agents.${name}`).value, row(`agents.${name}`).source], [pin.model, "role_pin"]);
    assert.deepEqual(
      [row(`agents.${name}.effort`).value, row(`agents.${name}.effort`).source],
      [pin.effort, "role_pin"],
    );

    let menu = null;
    const groups = menuGroups(f, settings, { [m.id]: { known: knownModels(m, { env, home }) } }, { menu: () => menu });
    menu = createMenu({ groups });
    const items = groups.flatMap((g) => g.items).filter((i) => i.id.startsWith(`${m.id}:`));
    const model = items.find((i) => i.key === `agents.${name}`);
    const effort = items.find((i) => i.key === `agents.${name}.effort`);
    assert.equal(model.display(null), `${pin.model} (pinned)`);
    assert.equal(effort.display(null), `${pin.effort} (pinned)`);
    assert.equal(model.options().at(-1).label, "use its pin");
    assert.equal(effort.options().at(-1).label, "use its pin");
    menu.set(model, "its-own");
    assert.notEqual(effort.display(null), `${pin.effort} (pinned)`, "the pin's effort leaves with its model");
    assert.equal(items.find((i) => i.key === "agents.planner").display(null), "a-default (default)");

    // The plan of a new default says that the role stays.
    const changes = [
      { writer: "overlay", harness: m.id, field: "model", name: "default", key: "agents.default", value: "d" },
    ];
    const plan = planChanges(f, changes, { env, home, root });
    const note = plan.items?.find((i) => i.key === "agents.default")?.note || "";
    assert.ok(note.includes(`${name} stays on ${pin.model}`), JSON.stringify(plan));
    const one = (c) =>
      planChanges(f, [{ writer: "overlay", harness: m.id, ...c }], { env, home, root }).items.find(
        (i) => i.key === c.key,
      ).note || "";
    const effortNote = one({ field: "effort", name: "default", key: "agents.default.effort", value: "low" });
    assert.ok(effortNote.includes(`${name} stays at ${pin.effort}`), effortNote);
    writeOverlayAt(proj, m.id, { default: "a-default", per_agent: { [name]: "its-own" } }, none);
    const back = one({ field: "model", name, key: `agents.${name}`, value: null });
    assert.ok(back.includes(`back to its pin: ${pin.model} at ${pin.effort}`), back);
  }
});
