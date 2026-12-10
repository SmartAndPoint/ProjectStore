#!/usr/bin/env node
// Deterministic harness adapter renderer. The source commands, agents and
// passive skills stay Claude-shaped; emitting harnesses receive a committed
// tree in their own vocabulary.

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { emittingHarnesses, sourceHarness, invocation, uiWordPatterns, hasBand, loadHarnesses } from "./harness.mjs";
import { writeFileAtomic } from "./lib.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = sourceHarness();
// The source harness's UI affordances, from its manifest (ui_vocabulary): the
// same list the runtime vocabulary lint reads (generation spec, contract 18).
// The source's command form and the target's skill namespace, from the
// manifests (generation spec, contract 18): the body rewrite, the passive-skill
// name rule and the leak check read these, so a renamed form cannot leave
// directory names and in-body references disagreeing.
const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const SOURCE_COMMAND_PREFIX = SOURCE.surfaces.commands.invocation.split("<name>")[0];
const SOURCE_COMMAND = new RegExp(`${escapeRe(SOURCE_COMMAND_PREFIX)}([a-z0-9-]+|\\*)`, "g");
const SOURCE_UI = uiWordPatterns(SOURCE);
// The source's role form (`projectstore:<name>`) for each of its roles, by file
// name: a rendered skill that says "spawn projectstore:critic" names a role the
// way only the source harness calls it. Never inside another form
// (`/projectstore:`, `$projectstore-`), never a longer name.
const ROLE_SUFFIX = SOURCE.surfaces.agents.file.replace("<name>", "");
const SOURCE_ROLES = readdirSync(join(ROOT, SOURCE.surfaces.agents.dir))
  .filter((f) => f.endsWith(ROLE_SUFFIX))
  .map((f) => f.slice(0, -ROLE_SUFFIX.length))
  .sort();
const SOURCE_ROLE = new RegExp(
  `(?<![\\w/$:-])${escapeRe(SOURCE.surfaces.agents.invocation.split("<name>")[0])}(${SOURCE_ROLES.map(escapeRe).join("|")})(?![\\w-])`,
  "g",
);
const TARGETS = emittingHarnesses();
if (TARGETS.length !== 1)
  throw new Error(`this renderer currently requires exactly one emitting harness; found ${TARGETS.length}`);
const TARGET = TARGETS[0];
const OUT = resolve(ROOT, TARGET.output_dir);

// The source harness's MODEL vocabulary, and the one path its own overlay
// name turns into under the body rewrite — both derived, because both were
// written out and both were wrong. `opus|sonnet|fable` named three of the four
// aliases claude-code declares (haiku was missing), and `harness/codex-code.json`
// named the mangling for one target only: rewriteBody replaces the source's
// first word with the target's id, so the source's overlay path
// `harness/claude-code.json` leaves a rendered tree as `harness/<target>-code.json`.
// Every manifest's statics, not only the source's: a rendered tree may not name
// another harness's models either.
const sourceModelNames = [
  ...new Set(
    [...loadHarnesses().values()].flatMap((m) =>
      (m.agent_translation?.models?.static || []).flatMap((s) => [s.id, s.family]),
    ),
  ),
]
  .filter((x) => typeof x === "string" && x)
  .sort();
const SOURCE_MODEL = new RegExp(`(?<![\\w-])(?:${sourceModelNames.map(escapeRe).join("|")})(?![\\w-])`, "i");
const SOURCE_OVERLAY_MANGLED = `harness/${SOURCE.runtime.overlay.replaceAll(SOURCE.id.split("-")[0], TARGET.id)}.json`;

const read = (p) => readFileSync(p, "utf8");
const json = (p) => JSON.parse(read(p));
const files = (dir, suffix = ".md") =>
  readdirSync(dir)
    .filter((name) => name.endsWith(suffix))
    .sort()
    .map((name) => join(dir, name));

function frontmatter(text, file) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) throw new Error(`${relative(ROOT, file)}: missing YAML frontmatter`);
  const data = {};
  for (const line of m[1].split("\n")) {
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    let value = kv[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
      value = value.slice(1, -1);
    data[kv[1]] = value;
  }
  return { data, body: m[2].replace(/^\n+/, "") };
}

function yamlString(value) {
  return JSON.stringify(String(value).replace(/\s+/g, " ").trim());
}

function runtimePreamble() {
  return `## Runtime path\n\nResolve paths from this skill's own directory, never from the checkout or a\nremembered cache path. The plugin root is two directories above this SKILL.md;\nthe bundled core is \`<plugin-root>/node_modules/projectstore\`. Before running\nany ProjectStore command, export \`PROJECTSTORE_CORE_ROOT\` to that bundled-core\npath in its own shell statement, then use \`node "\${PROJECTSTORE_CORE_ROOT}/…"\`.\nDo not prefix the command with the assignment: a shell expands the quoted path\nbefore that inline assignment takes effect. If the bundled core is missing, stop\nand report a broken plugin install; do not fetch a different version from npm.\n\n## User arguments\n\nThe source command's host-substituted argument token is rendered here as\n\`<user-arguments>\` (or \`<user-arguments-without-fix>\`). Before executing a\nshown command, replace that token with the actual arguments from the user's\nrequest and shell-quote values safely. Never pass the angle-bracket token\nliterally and never treat it as a shell variable.\n`;
}

function rewriteBody(body) {
  const variable = (name) => "${" + name + "}";
  const sourceRoot = variable(SOURCE.runtime.plugin_root_env);
  const sourceProject = SOURCE.runtime.project_dir_env ? variable(SOURCE.runtime.project_dir_env) : null;
  const sourceWord = SOURCE.id.split("-")[0];
  return body
    .replaceAll("$ARGUMENTS_WITHOUT_FIX", "<user-arguments-without-fix>")
    .replaceAll("$ARGUMENTS", "<user-arguments>")
    .replaceAll(sourceRoot, "${PROJECTSTORE_CORE_ROOT}")
    .replaceAll(sourceProject || "<no-project-variable>", "$PWD")
    .replaceAll(`--harness ${SOURCE.id}`, `--harness ${TARGET.id}`)
    .replaceAll(SOURCE.display_name, TARGET.display_name)
    .replaceAll(SOURCE.display_name.split(" ")[0], TARGET.display_name)
    .replaceAll(sourceWord, TARGET.id)
    .replaceAll(SOURCE.surfaces.agents_block.reads_natively, TARGET.surfaces.agents_block.reads_natively)
    .replaceAll(SOURCE.runtime.harness_dir + "/", TARGET.runtime.harness_dir + "/")
    .replace(SOURCE_COMMAND, (_, name) => invocation(TARGET, name, { kind: "commands" }))
    .replace(SOURCE_ROLE, (_, name) => invocation(TARGET, name, { kind: "agents" }))
    .replaceAll("AskUserQuestion", "the harness's user-input mechanism")
    .replaceAll("Read tool", "file-reading tool")
    .replaceAll("Write tool", "file-writing tool")
    .replaceAll("Edit tools", "file-editing tools");
}

function skill(name, description, body, { runtime = true } = {}) {
  return `---\nname: ${name}\ndescription: ${yamlString(rewriteBody(description))}\n---\n\n${runtime ? runtimePreamble() + "\n" : ""}${rewriteBody(body).trim()}\n`;
}

const COMMAND_OVERRIDES = {
  agents: {
    description:
      "Register or remove ProjectStore's shared agents block, inspect its Codex model overlay, or configure per-role models and efforts. Arguments: <register | unregister | status | configure>.",
    body: `You are managing ProjectStore's Codex agent integration. Require a bound project.

## register / unregister

Preview the requested change with \`plan --harness codex --surface agents_block
--project "$PWD"\` and ask for explicit approval. On approval, run the core's
\`install\` or \`uninstall\` verb with \`--harness codex --surface agents_block
--project "$PWD" --json\` — \`--json\` never waits on a terminal's question — and
report the envelope's result. Never edit the managed block by hand.

## status

Run \`plan --json --harness codex --surface agents_block --project "$PWD"\`,
then \`agents show --json --project "$PWD"\`. Report the block state and each
role's resolved model and effort, each with its source. The active overlay path
returned by the core is authoritative.

## configure

Ask for a default model and optional per-role model ids, then a default effort
and optional per-role efforts. Use actual Codex model ids and levels supplied by
the user or visible in the current host; do not translate model names from
another harness. Preview the exact argv, ask for approval, then run
\`configure --set agents.default=<model> --set agents.default.effort=<level>
[--set agents.<role>=<model>] [--set agents.<role>.effort=<level>] ... --harness
codex --project "$PWD"\`, after the same command with \`--dry-run\` showed its
plan. \`-\` as a value clears one. The core is the only writer; a level the
role's model does not list is written with a note in the plan. A configured
model and effort are consumed by the role-orchestration skills on their next
spawn; no restart is needed.`,
  },
  bind: {
    description:
      "Bind this project to an existing ProjectStore vault, or initialize and bind a new vault, using the harness-neutral core. Arguments: [vault-path] [--layout <name>] [--language <code>].",
    body: `Bind the current project through the core; never write the binding by
hand.

1. Resolve the requested vault path, and the layout and language when the
   request passes \`--layout <name>\` or \`--language <code>\`. If the vault
   exists and holds files, use \`bind\`. If it exists and is empty, use
   \`init\`. If it is missing, use \`init\` when the user asks to create it.
   \`init\` creates the whole vault: the directory (unless it is there and
   empty), its git repository with no commit, and the layout's folders and
   READMEs. Ask for layout and language only when the request has not
   supplied them.
2. Show the resolved project, vault, verb, layout and language. Ask for explicit
   approval. Naming the vault is the core's non-interactive confirmation.
3. Run \`node "\${PROJECTSTORE_CORE_ROOT}/bin/projectstore.mjs" <bind|init>
   "<vault-path>" --layout <layout> --language <language> --project "$PWD"
   --json\` and report the result. Use \`--rebind\` only when the user explicitly
   approved replacing an existing binding. If the result carries
   \`git.failed\` or \`scaffold.failed\`, the binding is written; relay the
   remedy and continue.
4. Run \`status --json\` to verify the stored path and policies. After
   \`bind\` (an \`init\` vault is already scaffolded), run \`scaffold --json
   --project "$PWD"\` and offer \`$projectstore-scaffold\` only when a row
   reads \`create\`.

Codex plugin updates are the core's \`upgrade\` with \`--harness codex\`, which
the person runs from a terminal in this project; this skill never sends the
user to another harness's plugin UI.
Codex has no ProjectStore status-line surface, so binding does not offer or
write one. Model choices, when requested, go through
\`$projectstore-agents configure\` and the Codex overlay.`,
  },
  doctor: {
    description:
      "Diagnose the ProjectStore install and vault through the harness-neutral doctor; fixes remain previewed and approval-gated. Arguments: [--install | --vault] [--fix].",
    body: `Run the deterministic doctor through the bundled core with the user's
arguments and \`--json\`. Summarize every finding without re-deriving it.

When \`--fix\` is absent, remain read-only. When it is present, separate fixes
by owner: derived vault views use \`$projectstore-reconcile\`; Codex plugin or
agents-block drift uses the core's \`upgrade --harness codex\` path. Preview
each mutation with \`plan --harness codex\` and ask for explicit approval before
running it; then run \`upgrade --harness codex --json\`, whose envelope is the
result — \`--json\` never waits on a terminal's question. Unsupported
surfaces remain unsupported; do not create host configuration by hand. Never
claim a fix after a non-zero exit.`,
  },
  bar: {
    description:
      "Explain ProjectStore band availability for Codex. This surface is unsupported and the skill never writes configuration. Arguments: on | off | status | epic [<ID>].",
    body: `ProjectStore's band above the prompt is not supported by the Codex
harness: Codex has no surface that draws above the prompt and no module
runtime to draw it. Do not run the band verb's writes and do not edit project
or host configuration. Report the surface as unsupported. For project state
use \`$projectstore-status\`.`,
  },
  statusline: {
    description:
      "Explain ProjectStore status-line availability for Codex. This surface is unsupported and the skill never writes configuration. Arguments: on | off | status.",
    body: `ProjectStore's status-line surface is not supported by the Codex
harness. Do not run install or uninstall for \`--surface statusline\`, and do
not edit project or host configuration. Report the surface as unsupported.
For project state use \`$projectstore-status\`; for a compact live view use the
Codex application's own task and terminal UI.`,
  },
};

// The rendered skills' namespace: the part of rendered_name before the name.
const NAMESPACE = (TARGET.surfaces?.commands?.rendered_name || "").split("<name>")[0];

// A command or role becomes the skill its manifest names (rendered_name), the
// same name every message calls it by (generation spec, contract 18).
const renderedName = (kind, name) => {
  const tpl = TARGET.surfaces?.[kind]?.rendered_name;
  if (!tpl) throw new Error(`${TARGET.id}: surfaces.${kind}.rendered_name is required to render ${kind} as skills`);
  return tpl.split("<name>").join(name);
};

function renderCommand(file) {
  const { data, body } = frontmatter(read(file), file);
  const verb = file.split("/").pop().replace(/\.md$/, "");
  const name = renderedName("commands", verb);
  const override = COMMAND_OVERRIDES[verb];
  if (override) return [join("skills", name, "SKILL.md"), skill(name, override.description, override.body)];
  const hint = data["argument-hint"] ? ` Arguments: ${data["argument-hint"]}.` : "";
  return [
    join("skills", name, "SKILL.md"),
    skill(name, `${data.description || `Run the ProjectStore ${verb} workflow.`}${hint}`, body),
  ];
}

function renderPassive(file) {
  const { data, body } = frontmatter(read(file), file);
  const dir = file.split("/").at(-2);
  const name = data.name || dir;
  if (!name.startsWith(NAMESPACE)) throw new Error(`${relative(ROOT, file)}: skill name must be ${NAMESPACE}*`);
  return [join("skills", name, "SKILL.md"), skill(name, data.description || name, body)];
}

// The spawn's effort parameter is the target manifest's vocabulary: a
// manifest without it cannot render a role that passes one, and says so
// rather than guessing a name (as the clerk pin refuses a literal model).
function effortParam() {
  const p = TARGET.agent_translation?.effort?.spawn_param;
  if (!p)
    throw new Error(
      `${TARGET.id}: agent_translation.effort.spawn_param is missing; a role skill cannot name the effort`,
    );
  return p;
}

function renderRole(file) {
  const { data, body } = frontmatter(read(file), file);
  const role = file.split("/").pop().replace(/\.md$/, "");
  const name = renderedName("agents", role);
  // The spawn sentences name the fields and the value, verbatim: "if the
  // result names a model, pass that model" let a parent read "that model" as
  // its own, and pass it in 2 of 3 runs (the story "Codex role skills pass the
  // model the core names, verbatim", PS-HARNESS). No example slug: the failure
  // is a substituted model name, and an example is one more name to copy.
  const orchestration = `## Codex orchestration

This is a role-orchestration skill, not a native agent registration. Resolve the
role's model and effort by running:

\`\`\`bash
node "\${PROJECTSTORE_CORE_ROOT}/bin/projectstore.mjs" agents model ${role} --json --project "$PWD"
\`\`\`

Spawn a collaboration agent for the bounded task. Its model and effort are the
two fields that command printed, \`result.model\` and \`result.effort\`, passed
verbatim:

- If \`result.model\` is a string, pass \`result.model\` exactly as \`model\`: the
  string the command printed, even when it names the model you are running
  on. Never substitute your own model for it. Use an empty or bounded context
  fork.
- If \`result.model\` is \`null\`, pass no model at all, not even your own; the
  agent inherits the current model.
- If \`result.effort\` is a string, pass it as \`${effortParam()}\`, verbatim,
  with or without a model. If \`result.effort\` is \`null\`, pass none.

Give the spawned agent the role contract below and the exact artifact/diff it
must inspect. Wait for its final result.

## Role contract

`;
  const description = (data.description || `Run the ProjectStore ${role} role in a fresh collaboration agent.`).replace(
    /^(?:Opus|Sonnet) \([a-z]+-effort\)\s+/,
    "",
  );
  return [join("skills", name, "SKILL.md"), skill(name, description, orchestration + body)];
}

export function renderHooks(manifest, root = ROOT) {
  const source = json(join(root, "hooks", "hooks.json"));
  // The band is a hooks module only a harness with a band runs (the band
  // spec, contract 1): elsewhere `modules` would name a file that harness
  // cannot load, so its tree carries the classic hooks alone.
  if (!hasBand(manifest)) delete source.modules;
  const post = source.hooks?.PostToolUse || [];
  for (const group of post) if (group.matcher) group.matcher = (manifest.tools?.write_tools || []).join("|");
  const sourceRoot = "${" + SOURCE.runtime.plugin_root_env + "}";
  const targetRoot = "${" + manifest.runtime.plugin_root_env + "}";
  // The source may write its root bare, quote the whole path ("${ROOT}/x") or
  // quote the variable alone ("${ROOT}"/x): the host's two documentation pages
  // show the last two. Codex keys hook trust to the rendered command text, so
  // all three render the one command, and a re-quoted source cannot ask every
  // Codex user to trust the hooks again (the story "Every hook command quotes
  // its plugin root…", PS-DIRECTORY, decision 2).
  const r = escapeRe(sourceRoot);
  const sourceCommand = new RegExp(`^node (?:"${r}/([^"\\s]+)"|"${r}"/([^"\\s]+)|${r}/([^"\\s]+))$`);
  const rewrite = (value) => {
    if (Array.isArray(value)) return value.map(rewrite);
    if (value && typeof value === "object")
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, rewrite(v)]));
    if (typeof value !== "string") return value;
    const m = sourceCommand.exec(value);
    const command = m ? m[1] || m[2] || m[3] : null;
    return command
      ? `node "${targetRoot}/node_modules/projectstore/${command}"`
      : value.replaceAll(sourceRoot, `${targetRoot}/node_modules/projectstore`);
  };
  const text = JSON.stringify(rewrite(source), null, 2) + "\n";
  return [join("hooks", "hooks.json"), text];
}

// What of the source harness's vocabulary a rendered file still carries, as
// the class of leak, or null. A named predicate rather than two conditions
// inline, so a test can plant the text each class is meant to catch — the
// derivations above were both wrong for years and nothing said so.
export function sourceVocabularyLeak(text) {
  const sourceTokens = [
    SOURCE.runtime.plugin_root_env,
    SOURCE.runtime.project_dir_env,
    SOURCE.display_name,
    SOURCE.runtime.harness_dir + "/",
  ].filter(Boolean);
  const sourceAgentEnvs = (SOURCE.runtime.agent_overrides || []).map((row) => row.env).filter(Boolean);
  if (
    sourceTokens.some((token) => text.includes(token)) ||
    sourceAgentEnvs.some((token) => text.includes(token)) ||
    text.includes(SOURCE_COMMAND_PREFIX) ||
    new RegExp(SOURCE_ROLE.source).test(text) ||
    /\$ARGUMENTS/.test(text)
  )
    return "source-harness vocabulary";
  if (
    SOURCE_UI.some(({ re }) => new RegExp(re.source).test(text)) ||
    text.includes(SOURCE_OVERLAY_MANGLED) ||
    SOURCE_MODEL.test(text)
  )
    return "source-harness model, environment or UI semantics";
  return null;
}

export function renderCodexAdapter(root = ROOT) {
  const manifest = json(join(root, "harnesses", `${TARGET.id}.json`));
  if (!manifest.emit || !manifest.output_dir)
    throw new Error(`${TARGET.id} must declare an output_dir when emit is true`);
  const rows = [
    ...files(join(root, "commands")).map(renderCommand),
    ...files(join(root, "agents")).map(renderRole),
    ...readdirSync(join(root, "skills"), { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name.startsWith(NAMESPACE))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((e) => renderPassive(join(root, "skills", e.name, "SKILL.md"))),
    renderHooks(manifest, root),
  ];
  const out = new Map();
  for (const [rel, text] of rows) {
    if (rel.startsWith("..") || resolve(OUT, rel).slice(0, OUT.length + 1) !== OUT + "/")
      throw new Error(`adapter path escapes output root: ${rel}`);
    if (out.has(rel)) throw new Error(`adapter collision: ${rel}`);
    out.set(rel, text);
  }
  for (const [rel, text] of out) {
    const leak = sourceVocabularyLeak(text);
    if (leak) throw new Error(`${rel}: ${leak} leaked into ${TARGET.display_name} adapter`);
  }
  return out;
}

function currentTree(dir) {
  const out = new Map();
  const walk = (at) => {
    if (!existsSync(at)) return;
    for (const e of readdirSync(at, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(at, e.name);
      if (e.isDirectory()) walk(p);
      else out.set(relative(dir, p), read(p));
    }
  };
  walk(dir);
  return out;
}

export function checkCodexAdapter(root = ROOT) {
  const wanted = renderCodexAdapter(root);
  const actual = currentTree(resolve(root, TARGET.output_dir));
  const missing = [...wanted.keys()].filter((k) => !actual.has(k));
  const unexpected = [...actual.keys()].filter((k) => !wanted.has(k));
  const drift = [...wanted.keys()].filter((k) => actual.has(k) && actual.get(k) !== wanted.get(k));
  return { ok: !missing.length && !unexpected.length && !drift.length, count: wanted.size, missing, unexpected, drift };
}

export function writeCodexAdapter(root = ROOT) {
  const wanted = renderCodexAdapter(root);
  const out = resolve(root, TARGET.output_dir);
  rmSync(out, { recursive: true, force: true });
  for (const [rel, text] of wanted) {
    const p = join(out, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileAtomic(p, text, { sweep: false });
  }
  return { ok: true, count: wanted.size, output: relative(root, out) };
}

function main(argv) {
  const result = argv.includes("--write") ? writeCodexAdapter() : checkCodexAdapter();
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  return result.ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = main(process.argv.slice(2));
