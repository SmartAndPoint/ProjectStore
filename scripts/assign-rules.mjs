// projectstore — assign-rules.mjs: where the `assign` verb writes, and the load
// it counts a name with.
//
// The places `assign` allows (`placeOf`, `placeRefusal`) and the load it holds
// an agent to (`wipOf`), as pure functions of a story's status, the stories'
// facts and the vault config. It reads and writes no file, so the verb
// (assign.mjs) and the dashboard's bridge both import it, as rank.mjs stands
// beside the rank verb, and it reaches no writer.
//
// Spec: "The assign verb: who holds a story in ToDo, an agent within its WIP
// limit, and an assignee cleared before work starts" (alias `assign`),
// contracts 2 and 4; "The page's assign rows…" (alias `dashboard-assign`),
// contracts 2 and 3.

import { STATUS_COLUMNS, storyState } from "./stages.mjs";
import { wipByPerson } from "./flow-counts.mjs";
import { isAgentName, wipLimitOf } from "./flow-policy.mjs";

// Where a story stands for this verb (contract 2): "done" or "set-aside" by
// storyState first, then its board column by the status table's own keys,
// else "unknown" (an empty status, a typo), which no column names.
export function placeOf(status) {
  const state = storyState(status);
  if (state !== "open") return state;
  const s = String(status ?? "")
    .trim()
    .toLowerCase();
  return Object.hasOwn(STATUS_COLUMNS, s) ? STATUS_COLUMNS[s] : "unknown";
}

// Contract 2: the refusal for a story in `place`, or null. `ref` names it.
export function placeRefusal({ ref, place, status, clear }) {
  const shown = status ? String(status) : "no status";
  if (place === "done" || place === "set-aside")
    return `${ref} is ${shown}, ${place === "done" ? "closed" : "set aside"}: assign writes only a story in the Backlog or ToDo`;
  if (place === "In Progress" || place === "Review")
    return `${ref} is ${shown}, work that has started: give it to another person with handover`;
  if (place === "unknown")
    return `${ref} has ${status ? `the status ${shown}` : "no status"}, which no board column names: assign writes only a story in the Backlog or ToDo`;
  if (!clear && place === "Backlog")
    return `${ref} is ${shown}, in the Backlog: assign names a holder only in ToDo; put it there first with move ${ref} todo`;
  return null;
}

// Contract 4: the load a name carries against its limit, its stories in In
// Progress and Review as `next` counts them (awaiting close not counted) and
// its stories in ToDo. Returns null with no limit, or {assignee, held,
// queued, load, limit, over, agent}; an agent over is refused, a person warned.
// The started work is the core's wipByPerson and the limit its wipLimitOf,
// the two parts of next.mjs's personWip, so this module reaches no file.
export function wipOf(facts, vaultCfg, name) {
  const limit = wipLimitOf(vaultCfg, name);
  if (limit === null) return null;
  const held = (wipByPerson(facts).get(name) || { held: [] }).held.length;
  const queued = facts.filter((f) => f.column === "ToDo" && f.assignee === name).length;
  const load = held + queued;
  return { assignee: name, held, queued, load, limit, over: load >= limit, agent: isAgentName(name) };
}
