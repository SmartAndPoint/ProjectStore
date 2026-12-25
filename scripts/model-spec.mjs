// projectstore — model-spec.mjs: a harness manifest's model and effort blocks,
// read as they are.
//
//   modelSpec(manifest)  → agent_translation.models, or null
//   effortSpec(manifest) → agent_translation.effort, or null
//   rolePin(manifest, name, known) → the model and effort the harness's manifest
//                          pins for one role (agent_translation.role_pins), or null
//   droppedPin(manifest, name, known) → the pin the harness's own list lacks, or null
//   resolveRole(overlay, name, pin) → what one role runs on, from an overlay's
//                          values and that pin
//   rolePinsProblem(manifest) → what is wrong with the pins, or null
//
// Pure readers, split from models.mjs (which re-exports them) so a hook can
// read the manifest without loading the module that reads a live catalog.
// models.mjs starts a harness's catalog command as a subprocess, and reads
// no credential from the environment (the 0.30.7 story, PS-DIRECTORY);
// doctor, which the SessionStart hook imports, needs only effortSpec. The
// portability suite fences every hook's imports off any module with a fetch
// call, and holds models.mjs out of SessionStart's: the story "The MCP
// server's entry reaches no install verb…", PS-DIRECTORY, decision 4.
// This file imports nothing: keep it that way.

export function modelSpec(manifest) {
  const m = manifest?.agent_translation?.models;
  return m && typeof m === "object" ? m : null;
}

export function effortSpec(manifest) {
  const e = manifest?.agent_translation?.effort;
  return e && typeof e === "object" ? e : null;
}

// A role's pin: the model, and the effort that goes with it, a manifest gives
// a role whose surface carries none of its own (the layout spec, contract 3).
// `known` is models.mjs's knownModels answer, or null. The pin holds unless a
// dated list of the harness's own is known and lacks the model: an older
// client, or an account without it, would fail at every spawn.
export function rolePin(manifest, name, known = null) {
  const pins = manifest?.agent_translation?.role_pins;
  const p = pins && Object.hasOwn(pins, name) ? pins[name] : null;
  if (!p || typeof p.model !== "string" || !p.model) return null;
  if (known?.at && !known.known.has(p.model)) return null;
  return { model: p.model, effort: typeof p.effort === "string" && p.effort ? p.effort : null };
}

// A pin the harness's own list drops, for a caller to say so: the model, and the
// date of the list that lacks it. Null where the pin holds or there is none.
export function droppedPin(manifest, name, known = null) {
  const pin = rolePin(manifest, name);
  if (!pin || rolePin(manifest, name, known)) return null;
  return { model: pin.model, list_at: new Date(known.at).toISOString() };
}

// What one role runs on: its own value in the overlay, else its pin, else the
// overlay's default, else null (pass nothing). A default never outranks a pin,
// as it never outranks the clerk's. The pin's effort goes with the pin's model,
// also when the overlay names that same model: a role given another one takes
// the default's effort.
export function resolveRole({ agents, efforts }, name, pin = null) {
  const model = agents.per_agent[name]
    ? { model: agents.per_agent[name], source: "per_agent" }
    : pin
      ? { model: pin.model, source: "role_pin" }
      : agents.default
        ? { model: agents.default, source: "default" }
        : { model: null, source: null };
  const effort = efforts.per_agent[name]
    ? { effort: efforts.per_agent[name], effort_source: "per_agent" }
    : pin?.effort && model.model === pin.model
      ? { effort: pin.effort, effort_source: "role_pin" }
      : efforts.default
        ? { effort: efforts.default, effort_source: "default" }
        : { effort: null, effort_source: null };
  return { ...model, ...effort };
}

// The manifest schema test's check. No block is fine: a harness whose role
// definitions carry a model pins none.
export function rolePinsProblem(manifest) {
  const pins = manifest?.agent_translation?.role_pins;
  if (pins === undefined) return null;
  if (!pins || typeof pins !== "object" || Array.isArray(pins)) return "role_pins is not an object";
  const str = (v) => typeof v === "string" && v.length > 0;
  const EVIDENCE = ["measured", "documented", "chosen"];
  const levels = (effortSpec(manifest)?.levels || []).map((l) => l?.id);
  for (const [name, p] of Object.entries(pins)) {
    if (!p || !str(p.model) || !str(p.reason)) return `${name}: a pin carries a model and a reason`;
    if (!EVIDENCE.includes(p.model_evidence)) return `${name}: model_evidence is ${p.model_evidence}`;
    if (p.effort === undefined) continue;
    if (!levels.includes(p.effort)) return `${name}: effort ${p.effort} is not one of the levels`;
    if (!EVIDENCE.includes(p.effort_evidence)) return `${name}: effort_evidence is ${p.effort_evidence}`;
  }
  return null;
}
