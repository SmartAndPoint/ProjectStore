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
// The source harness's MODEL vocabulary, and the paths its own overlay name
// turns into under the body rewrite — both derived, because both were written
// out and both were wrong. `opus|sonnet|fable` named three of the four aliases
// claude-code declares (haiku was missing), and `harness/codex-code.json`
// named the mangling for one target only: rewriteBody replaces the source's
// first word with the target's id, so the source's overlay path
// `harness/claude-code.json` leaves a rendered tree as `harness/<target>-code.json`
// — one path per emitting harness, not one path.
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
// A hyphen before a name does not hide it: the body rewrite turns the source's
// first word into the target's id, so a versioned id such as claude-opus-…
// leaves a rendered tree as <target>-opus-…, which names no declared id whole
// and is still the source's model. A hyphen AFTER the name hides it only when a
// word follows ("opus-like"), never a version ("opus-4").
const SOURCE_MODEL = new RegExp(`(?<!\\w)(?:${sourceModelNames.map(escapeRe).join("|")})(?!\\w|-[a-z])`, "i");
const SOURCE_OVERLAY_MANGLED = emittingHarnesses().map(
  (target) => `harness/${SOURCE.runtime.overlay.replaceAll(SOURCE.id.split("-")[0], target.id)}.json`,
);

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

function rewriteBody(target, body) {
  const variable = (name) => "${" + name + "}";
  const sourceRoot = variable(SOURCE.runtime.plugin_root_env);
  const sourceProject = SOURCE.runtime.project_dir_env ? variable(SOURCE.runtime.project_dir_env) : null;
  const sourceWord = SOURCE.id.split("-")[0];
  return body
    .replaceAll("$ARGUMENTS_WITHOUT_FIX", "<user-arguments-without-fix>")
    .replaceAll("$ARGUMENTS", "<user-arguments>")
    .replaceAll(sourceRoot, "${PROJECTSTORE_CORE_ROOT}")
    .replaceAll(sourceProject || "<no-project-variable>", "$PWD")
    .replaceAll(`--harness ${SOURCE.id}`, `--harness ${target.id}`)
    .replaceAll(SOURCE.display_name, target.display_name)
    .replaceAll(SOURCE.display_name.split(" ")[0], target.display_name)
    .replaceAll(sourceWord, target.id)
    .replaceAll(SOURCE.surfaces.agents_block.reads_natively, target.surfaces.agents_block.reads_natively)
    .replaceAll(SOURCE.runtime.harness_dir + "/", target.runtime.harness_dir + "/")
    .replace(SOURCE_COMMAND, (_, name) => invocation(target, name, { kind: "commands" }))
    .replace(SOURCE_ROLE, (_, name) => invocation(target, name, { kind: "agents" }))
    .replaceAll("AskUserQuestion", "the harness's user-input mechanism")
    .replaceAll("Read tool", "file-reading tool")
    .replaceAll("Write tool", "file-writing tool")
    .replaceAll("Edit tools", "file-editing tools");
}

function skill(target, name, description, body, { runtime = true } = {}) {
  return `---\nname: ${name}\ndescription: ${yamlString(rewriteBody(target, description))}\n---\n\n${runtime ? runtimePreamble() + "\n" : ""}${rewriteBody(target, body).trim()}\n`;
}

// The rendered skills' namespace: the part of rendered_name before the name.
const namespaceOf = (target) => (target.surfaces?.commands?.rendered_name || "").split("<name>")[0];

// A command or role becomes the skill its manifest names (rendered_name), the
// same name every message calls it by (generation spec, contract 18).
const renderedName = (target, kind, name) => {
  const tpl = target.surfaces?.[kind]?.rendered_name;
  if (!tpl) throw new Error(`${target.id}: surfaces.${kind}.rendered_name is required to render ${kind} as skills`);
  return tpl.split("<name>").join(name);
};

function renderCommand(target, file) {
  const { data, body } = frontmatter(read(file), file);
  const verb = file.split("/").pop().replace(/\.md$/, "");
  const name = renderedName(target, "commands", verb);
  // A verb the manifest overrides describes mechanisms the source workflow
  // assumes and this harness does not have, so its text is the manifest's, not
  // a token rewrite of the source body.
  const override = (target.command_overrides || {})[verb];
  if (override) return [join("skills", name, "SKILL.md"), skill(target, name, override.description, override.body)];
  const hint = data["argument-hint"] ? ` Arguments: ${data["argument-hint"]}.` : "";
  return [
    join("skills", name, "SKILL.md"),
    skill(target, name, `${data.description || `Run the ProjectStore ${verb} workflow.`}${hint}`, body),
  ];
}

function renderPassive(target, file) {
  const { data, body } = frontmatter(read(file), file);
  const dir = file.split("/").at(-2);
  const name = data.name || dir;
  const namespace = namespaceOf(target);
  if (!name.startsWith(namespace)) throw new Error(`${relative(ROOT, file)}: skill name must be ${namespace}*`);
  return [join("skills", name, "SKILL.md"), skill(target, name, data.description || name, body)];
}

// The spawn's effort parameter is the target manifest's vocabulary: a
// manifest without it cannot render a role that passes one, and says so
// rather than guessing a name (as the clerk pin refuses a literal model).
function effortParam(target) {
  const p = target.agent_translation?.effort?.spawn_param;
  if (!p)
    throw new Error(
      `${target.id}: agent_translation.effort.spawn_param is missing; a role skill cannot name the effort`,
    );
  return p;
}

function renderRole(target, file) {
  const { data, body } = frontmatter(read(file), file);
  const role = file.split("/").pop().replace(/\.md$/, "");
  const name = renderedName(target, "agents", role);
  // How this harness spawns a bounded child, and how it passes the model and
  // effort the core resolved, is the manifest's prose (agent_translation.
  // orchestration) — the renderer only fills the role and the effort
  // parameter, and refuses a manifest that declares neither.
  const template = target.agent_translation?.orchestration;
  if (typeof template !== "string")
    throw new Error(`${target.id}: agent_translation.orchestration is required to render a role as a skill`);
  const orchestration = template.replaceAll("{role}", role).replaceAll("{effort_param}", effortParam(target));
  // The fallback names no spawn mechanism: "a fresh collaboration agent" was
  // one harness's word for it, in a renderer that carries no harness prose.
  const description = (data.description || `Run the ProjectStore ${role} role in a fresh agent.`).replace(
    /^(?:Opus|Sonnet) \([a-z]+-effort\)\s+/,
    "",
  );
  return [join("skills", name, "SKILL.md"), skill(target, name, description, orchestration + body)];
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
    SOURCE_OVERLAY_MANGLED.some((path) => text.includes(path)) ||
    SOURCE_MODEL.test(text)
  )
    return "source-harness model, environment or UI semantics";
  return null;
}

// One emitting harness's tree, keyed by path relative to its output_dir.
export function renderAdapter(manifest, root = ROOT) {
  if (!manifest.emit || !manifest.output_dir)
    throw new Error(`${manifest.id} must declare an output_dir when emit is true`);
  const outRoot = resolve(root, manifest.output_dir);
  const namespace = namespaceOf(manifest);
  const rows = [
    ...files(join(root, "commands")).map((f) => renderCommand(manifest, f)),
    ...files(join(root, "agents")).map((f) => renderRole(manifest, f)),
    ...readdirSync(join(root, "skills"), { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name.startsWith(namespace))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((e) => renderPassive(manifest, join(root, "skills", e.name, "SKILL.md"))),
    // A harness whose lifecycle surfaces ship as code names no hooks config
    // file (hooks.config_file is a stated null), so there is no tree entry to
    // render for it.
    ...(typeof manifest.hooks?.config_file === "string" ? [renderHooks(manifest, root)] : []),
  ];
  const out = new Map();
  for (const [rel, text] of rows) {
    if (rel.startsWith("..") || resolve(outRoot, rel).slice(0, outRoot.length + 1) !== outRoot + "/")
      throw new Error(`adapter path escapes output root: ${rel}`);
    if (out.has(rel)) throw new Error(`adapter collision: ${rel}`);
    out.set(rel, text);
  }
  for (const [rel, text] of out) {
    const leak = sourceVocabularyLeak(text);
    if (leak) throw new Error(`${rel}: ${leak} leaked into ${manifest.display_name} adapter`);
  }
  return out;
}

// Every emitting harness's tree, in manifest order. A path a caller reports is
// repo-relative (`<output_dir>/<rel>`), so a row names which tree it came from.
function renderAll(root = ROOT) {
  return emittingHarnesses(join(root, "harnesses")).map((manifest) => ({
    manifest,
    wanted: renderAdapter(manifest, root),
  }));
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

export function checkAdapters(root = ROOT) {
  const missing = [];
  const unexpected = [];
  const drift = [];
  let count = 0;
  for (const { manifest, wanted } of renderAll(root)) {
    const actual = currentTree(resolve(root, manifest.output_dir));
    const at = (rel) => join(manifest.output_dir, rel);
    count += wanted.size;
    for (const k of wanted.keys()) if (!actual.has(k)) missing.push(at(k));
    for (const k of actual.keys()) if (!wanted.has(k)) unexpected.push(at(k));
    for (const [k, text] of wanted) if (actual.has(k) && actual.get(k) !== text) drift.push(at(k));
  }
  return { ok: !missing.length && !unexpected.length && !drift.length, count, missing, unexpected, drift };
}

export function writeAdapters(root = ROOT) {
  const trees = renderAll(root);
  let count = 0;
  const output = [];
  for (const { manifest, wanted } of trees) {
    const out = resolve(root, manifest.output_dir);
    rmSync(out, { recursive: true, force: true });
    for (const [rel, text] of wanted) {
      const p = join(out, rel);
      mkdirSync(dirname(p), { recursive: true });
      writeFileAtomic(p, text, { sweep: false });
    }
    count += wanted.size;
    output.push(relative(root, out));
  }
  return { ok: true, count, output };
}

function main(argv) {
  const result = argv.includes("--write") ? writeAdapters() : checkAdapters();
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  return result.ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = main(process.argv.slice(2));
