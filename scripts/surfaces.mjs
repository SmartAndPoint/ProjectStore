// projectstore — surfaces.mjs
//
// The STATE of every installed surface, read but never written: what is on
// disk at each path the manifest names, whether it is ours, and if so whether
// it is current. install-harness.mjs turns these states into actions behind
// its gate; doctor turns them into findings. Neither derives a state itself,
// so the two can never disagree about a file — and neither knows a harness
// id: everything here is keyed by the manifest's surfaces.<key>.kind and
// .format.
//
// Direction: installer → surfaces ← doctor, and surfaces → provenance,
// lib.mjs. Doctor imports this module DYNAMICALLY, inside the one check that
// needs it, because hooks/session-start.mjs imports doctor statically and the
// install spec keeps provenance.mjs out of the SessionStart module graph.
//
// Read-only by construction: no write call appears here (the suite greps for
// them). stamp() is a pure render; its text is what install would write and
// its hash is what the state ladder compares.
//
// Normative: the install spec — contract 0 (exclusive vs shared), 3–4 (the
// four states and the ladder, rungs 1′ and 1″ included), 6 (per-entry states
// for shared files: ours-current, ours-stale, ours-newer — 2026-10-14 —, ours-absent,
// unparseable),
// 12 (current, last written by), 14 (host-managed surfaces have no state to
// derive), 16 (a harness is in use when detected or when it has files of
// ours). Pure node, no external deps.

import { readFileSync, existsSync, realpathSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { loadHarnesses, harnessIds, detectHarnesses, sourceHarness, harnessHome, MANIFEST_DIR } from "./harness.mjs";
import { stamp, deriveState, parseProvenance, sourceHash, STALE, STALE_TEXT, FOREIGN_TEXT } from "./provenance.mjs";
import {
  pluginRoot,
  renderStatusLineLauncher,
  statusLineIsOurWiring,
  isHostInstallRoot,
  desiredStatusLineCommand,
  findAgentsBlock,
  blockReaders,
  withBlockReaders,
  agentsBlockVersion,
  newerBlockWords,
  isNewerBlock,
  agentsBlockTemplatePath,
  renderAgentsBlock,
  loadLayout,
  readConfigAt,
  claudeHome,
  whichOnPath,
  installedPluginEntries,
  projectCopiesByKey,
  pluginEnabled,
  treeDigest,
  packageDigest,
  cmpPrecedence,
  layoutPaths,
  RUNTIME_GITIGNORE_HEADER,
  LAUNCHER_HEADER,
  commandForm,
  registrationProvenance,
  installChannel,
} from "./lib.mjs";
import {
  analysePortableRegistration,
  portableRegistrationPaths,
  portablePayloadRoot,
} from "./portable-registration.mjs";

export const GENERATOR = "scripts/install-harness.mjs";
export const INSTALLED_REMEDY =
  "projectstore doctor reports this file when it is stale; run install again to refresh it.";
// The line every launcher has carried since the template was written; the
// recogniser for a pre-provenance launcher (contract 4, rung 1″). A substring
// of the template's own header, so a reworded comment cannot turn every
// existing install foreign.
export { LAUNCHER_HEADER };

export function readText(p) {
  if (!existsSync(p)) return { present: false, text: null };
  try {
    return { present: true, text: readFileSync(p, "utf8") };
  } catch {
    return { present: true, text: null };
  }
}

export function pluginVersionAt(root, harness) {
  const rel = harness?.version_file || sourceHarness()?.version_file || ".claude-plugin/plugin.json";
  try {
    return String(JSON.parse(readFileSync(join(root, rel), "utf8")).version || "");
  } catch {
    return "";
  }
}

// Is this text a file we wrote — stamped, or a pre-provenance launcher?
export function isOurFile(text) {
  if (typeof text !== "string") return false;
  return Boolean(parseProvenance(text)) || text.includes(LAUNCHER_HEADER);
}

// ─── markdown-block: the ADR-002 block ─────────────────────────────────

// `layout` names the roster the run leaves (a layout name; the binding's when
// null). `readers` is a run's harnesses as [{ display, files }], passed when a
// run names more than one: the migration reason then names the one whose
// files lack the block's file, rather than the harness whose surface `s` is
// (the story "One run plans the agents block once…", rules 1 and 3).
// `writtenFor` is the run's harness ids, which the render records in the
// block's own marker so a later uninstall knows who reads it. Union, never
// replacement: `--harness codex` then `--harness claude-code` records both,
// and a run that names none (doctor, `agents status`) records what is there
// already, so reading the block never makes it stale.
export function analyseBlock(
  projectDir,
  s,
  { root = pluginRoot(), manifestDir = MANIFEST_DIR, layout = null, readers = null, writtenFor = [] } = {},
) {
  const files = s.files || ["AGENTS.md", "CLAUDE.md"];
  const PREFERRED = files[0],
    FALLBACK = files[files.length - 1];
  // LOOK across every file any manifest names; WRITE to one this harness can
  // read. The two are different questions and conflating them is what let the
  // block be created twice: a harness that scanned only its own list could not
  // see the copy another harness had already written, so it created a second.
  // Scanning is free and static — the union is manifest data, not project
  // state — while the write target stays this manifest's own preference.
  const scan = [
    ...files,
    ...[...loadHarnesses(manifestDir).values()]
      .flatMap((m) => m.surfaces?.agents_block?.files || [])
      .filter((f) => !files.includes(f)),
  ];
  const found = scan
    .map((f) => ({ file: f, path: join(projectDir, f), ...readText(join(projectDir, f)) }))
    .map((e) => ({ ...e, block: e.text !== null ? findAgentsBlock(e.text) : null, own: files.includes(e.file) }));
  const withBlock = found.filter((e) => e.block);
  const preferred = found.find((e) => e.file === PREFERRED && e.present) || found.find((e) => e.file === FALLBACK);
  const claude = found.find((e) => e.file === FALLBACK);
  const importLine = `@${PREFERRED}`;
  const a = {
    files: found,
    own: files,
    withBlock,
    preferred,
    claude,
    importLine,
    PREFERRED,
    FALLBACK,
    entryKey: "projectstore:agents",
    version: null,
    desired: null,
    current: null,
    recorded: null,
    state: "ours-absent",
    reason: null,
    refusal: null,
  };

  const unclosed = withBlock.find((e) => e.block.unclosed);
  if (unclosed && unclosed.block.wrapped)
    return {
      ...a,
      state: "unparseable",
      refusal: `${unclosed.file}:${unclosed.block.line}: the projectstore:agents open marker does not close on its own line — the parser reads one line. Put \`-->\` back on the marker's line, then run ${commandForm("agents", { args: "register" })}`,
    };
  if (unclosed)
    return {
      ...a,
      state: "unparseable",
      refusal: `${unclosed.file}: the block opens and never closes — restore the closing marker or remove the block by hand`,
    };
  const twice = withBlock.find((e) => e.block.count > 1);
  if (twice)
    return { ...a, state: "unparseable", refusal: `${twice.file} carries the block more than once — keep exactly one` };

  const tmpl = readText(agentsBlockTemplatePath(root));
  if (!tmpl.present || tmpl.text === null)
    return {
      ...a,
      state: "unparseable",
      refusal: `the block's source is missing from the plugin at ${agentsBlockTemplatePath(root)}`,
    };
  a.version = agentsBlockVersion(tmpl.text);
  const cfg = readConfigAt(projectDir);
  let roster = null;
  const name = layout ?? cfg?.layout;
  if (typeof name === "string") {
    try {
      roster = loadLayout(name, root).agents || null;
    } catch {
      roster = null;
    }
  }
  a.current = withBlock.find((e) => e.file === preferred.file) || withBlock[0] || null;
  a.recorded = blockReaders(a.current?.block?.block ?? null);
  a.desired = withBlockReaders(renderAgentsBlock(tmpl.text, roster), [...(a.recorded || []), ...writtenFor]);
  a.duplicates = withBlock.filter((e) => e !== a.current);
  if (!a.current) return { ...a, state: "ours-absent" };
  // A marker above this copy's template is never rendered down (the install
  // spec, contracts 4 and 6, as amended 2026-10-14). Placement still decides
  // first (rungs B4–B6), and a block that moves, migrates or is deduplicated
  // carries the newest block's own text; one that stays is `ours-newer`
  // (B7), before the render is compared, so its roster is never re-rendered.
  const newest = withBlock.reduce((n, e) => (e.block.v > n.block.v ? e : n), a.current);
  a.newer = isNewerBlock(newest.block.v, a.version) ? newest : null;
  const words = a.newer ? newerBlockWords(a.newer.block.v, a.version) : null;
  const carried = a.newer ? ` with its own text (${words})` : "";
  // A block this harness CANNOT READ moves, and its target is created if it has
  // to be: that is the whole difference between a second harness arriving and a
  // preference. A block it can read moves only when the preferred file already
  // exists — so a Claude-Code-only project keeps its block in CLAUDE.md and
  // never acquires an AGENTS.md it did not ask for, while installing Codex into
  // that same project moves the substance to the file Codex can read and leaves
  // CLAUDE.md importing it.
  if (!a.current.own) {
    const reader = readers?.find((r) => !(r.files || []).includes(a.current.file))?.display;
    return {
      ...a,
      state: "ours-stale",
      reason: `in ${a.current.file}, which ${reader || s.harness_display || "this harness"} does not read; install moves it to ${preferred.file}${carried}`,
    };
  }
  if (a.current.file !== preferred.file && preferred.present)
    return {
      ...a,
      state: "ours-stale",
      reason: `in ${a.current.file}; install migrates it to ${preferred.file}${carried}`,
    };
  if (a.duplicates.length)
    return {
      ...a,
      state: "ours-stale",
      reason:
        a.newer && a.newer !== a.current
          ? `also in ${a.duplicates.map((e) => e.file).join(", ")}; install keeps the one in ${a.current.file}, and ${a.newer.file}'s carries v${a.newer.block.v}, newer than this copy's v${a.version}: its text replaces the block in ${a.current.file}`
          : `also in ${a.duplicates.map((e) => e.file).join(", ")}; install keeps the one in ${a.current.file}${carried}`,
    };
  if (a.newer) return { ...a, state: "ours-newer", reason: `${words}: left as it is` };
  if (a.current.block.v === a.version && a.current.block.block === a.desired) return { ...a, state: "ours-current" };
  // The run adds itself to the record and nothing else differs: the block a
  // project already had is current in every byte but the marker, and saying
  // "content differs from the current source" over it would be true and
  // useless. This is how a block written before the record was invented gets
  // one — once, on the next install.
  const recordOnly =
    a.current.block.v === a.version && a.current.block.block === withBlockReaders(a.desired, a.recorded || []);
  return {
    ...a,
    state: "ours-stale",
    reason:
      a.current.block.v !== a.version
        ? `v${a.current.block.v} → v${a.version}`
        : recordOnly
          ? `unchanged but for the record of who reads it, which this run adds ${writtenFor
              .filter((id) => !(a.recorded || []).includes(id))
              .join(", ")} to`
          : "content differs from the current source",
  };
}

// ─── json-entry: one entry in a JSON file the user co-owns ─────────────

// `renderRoot` (contract 4′, two phases): the root the surface is planned
// AGAINST — the host's install path a registration produces — when it differs
// from the root the templates are read from. Defaults to `root`. `harness` is
// the one the entry is FOR: its launcher lives under its own state directory,
// whichever harness launched this process (the install spec, contract 6, as
// amended 2026-10-14).
export function analyseJsonEntry(
  projectDir,
  s,
  { root = pluginRoot(), home = homedir(), renderRoot = root, harness = null } = {},
) {
  const path = join(projectDir, s.file);
  const pointer = s.marker?.pointer || "statusLine.command";
  const entryKey = pointer.split(".")[0];
  const cur = readText(path);
  const a = {
    path,
    entryKey,
    cur,
    settings: {},
    curEntry: null,
    curCmd: null,
    ours: false,
    desired: null,
    state: "ours-absent",
    reason: null,
  };
  if (cur.present) {
    if (cur.text === null) return { ...a, state: "unparseable", reason: "the file cannot be read" };
    try {
      a.settings = JSON.parse(cur.text);
    } catch {
      return {
        ...a,
        state: "unparseable",
        reason: "the file is not valid JSON — nothing outside a marked entry is touched, so nothing is written",
      };
    }
    if (!a.settings || typeof a.settings !== "object" || Array.isArray(a.settings))
      return { ...a, state: "unparseable", reason: "the file is not a JSON object" };
  }
  a.curEntry = a.settings[entryKey] ?? null;
  a.curCmd = a.curEntry && typeof a.curEntry.command === "string" ? a.curEntry.command : null;
  // "Did we write this?" is asked of the EXISTING entry, written by whatever
  // root was current then: a dev checkout's direct wiring stays ours when the
  // plan now renders against a registration's install path (reviewer, 2026-09-05).
  a.ours =
    statusLineIsOurWiring(a.curCmd, projectDir, home, root) ||
    statusLineIsOurWiring(a.curCmd, projectDir, home, renderRoot);
  a.desired = desiredStatusLineCommand(projectDir, renderRoot, home, harness?.id).command;
  if (!a.curEntry) return { ...a, state: "ours-absent" };
  if (!a.ours) return { ...a, state: "theirs", reason: "a status line we did not write owns the slot" };
  if (a.curCmd === a.desired) return { ...a, state: "ours-current" };
  return { ...a, state: "ours-stale", reason: "the command no longer matches this installation" };
}

// ─── mjs: an exclusive, provenance-stamped file ────────────────────────

export function analyseStampedFile(
  projectDir,
  s,
  { root = pluginRoot(), home = homedir(), harness = null, renderRoot = root } = {},
) {
  const path = join(projectDir, s.file);
  let file = readText(path);
  // The manifest may name where an earlier release wrote this file
  // (legacy_file, the layout ADR): read it when the current path is absent, so
  // the file is classified and, once the new one is written, cleaned up.
  const legacyPath = s.legacy_file ? join(projectDir, s.legacy_file) : null;
  const atLegacy = !file.present && legacyPath && existsSync(legacyPath);
  if (atLegacy) file = readText(legacyPath);
  const a = {
    path,
    file,
    produced: true,
    ours: null,
    refusal: null,
    stamped: null,
    state: "absent",
    reason: null,
    writtenBy: null,
    sameProject: false,
    legacy: false,
    renderRoot,
    legacyPath: atLegacy ? legacyPath : null,
  };
  if (s.condition === "plugin_cache_install" && !isHostInstallRoot(renderRoot, home)) {
    // Not produced for this installation (a dev checkout is wired directly).
    a.produced = false;
    if (!file.present) return { ...a, state: "absent" };
    a.ours = isOurFile(file.text);
    return {
      ...a,
      state: a.ours ? "stale" : "foreign",
      reason: a.ours
        ? "not produced for this installation (a dev checkout is wired directly) — left in place; a prune of a launcher this root did not write needs the root that wrote it, or uninstall"
        : null,
    };
  }
  const src = join(root, s.source);
  const tpl = readText(src);
  if (!tpl.present || tpl.text === null)
    return { ...a, state: "unparseable", refusal: `the source ${s.source} is missing from the plugin at ${root}` };
  const rendered = renderStatusLineLauncher(tpl.text, renderRoot, projectDir, process.env, harness);
  if (rendered === null)
    return { ...a, state: "unparseable", refusal: "the launcher template is not one this installer knows how to fill" };
  const pkg = pluginVersionAt(root, harness) || "0.0.0";
  a.pkg = pkg;
  a.stamped = stamp(rendered, {
    format: s.format,
    src: s.source,
    srcHash: sourceHash(tpl.text),
    pkg,
    project: projectDir,
    harness: harness?.id || sourceHarness()?.id || "harness",
    generator: GENERATOR,
    remedy: INSTALLED_REMEDY,
  });
  let st = deriveState({
    file,
    sourceHash: sourceHash(tpl.text),
    pkg,
    renderNowHash: a.stamped.render,
    project: projectDir,
  });
  // Contract 4, rung 1″: a launcher written before provenance existed carries
  // no line but the template's own header. It is ours, stale, replaceable.
  if (st.state === "foreign" && typeof file.text === "string" && file.text.includes(LAUNCHER_HEADER)) {
    st = { ...st, state: "stale", reason: STALE.PLUGIN };
    a.legacy = true;
  }
  a.installedPkg = st.provenance?.pkg || null;
  return {
    ...a,
    state: st.state,
    reason: st.reason ? STALE_TEXT[st.reason] + (a.legacy ? " (pre-provenance file)" : "") : null,
    writtenBy: st.writtenBy,
    sameProject: st.sameProject,
  };
}

// ─── host-plugin-registration: our marketplace directory + the host's registry ──
//
// Contract 4′ (2026-09-05): a total, ordered function over registry facts —
// our directory under the harness home (owned as a whole, recognised by the
// provenance field in its manifest), the host's marketplace and plugin
// registries, the project's settings, and PATH. Reads only; the host binary is
// located, never run.

function samePath(a, b) {
  const real = (p) => {
    try {
      return realpathSync(p);
    } catch {
      return resolve(p);
    }
  };
  return Boolean(a && b) && real(a) === real(b);
}

function readJson(p) {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

export function registrationPaths(s, { home = homedir(), projectDir = null, harness = null } = {}) {
  const hh = claudeHome(home);
  const dir = join(hh, ...s.dir);
  const reg = s.registry || {};
  const cfgDir = harness?.runtime?.harness_dir || ".claude";
  return {
    dir,
    manifest: join(dir, s.manifest),
    payload: join(dir, s.plugin_subdir),
    installed: join(hh, ...(reg.installed || ["plugins", "installed_plugins.json"])),
    marketplaces: join(hh, ...(reg.marketplaces || ["plugins", "known_marketplaces.json"])),
    cacheDir: join(hh, ...(reg.cache_dir || ["plugins", "cache"])),
    projectSettings: projectDir ? join(projectDir, cfgDir, ...(reg.project_settings || ["settings.json"])) : null,
    userSettings: join(hh, ...(reg.user_settings || ["settings.json"])),
  };
}

// A root inside our npm registration's marketplace directory: the payload a
// host loads in place, <dir>/<plugin_subdir>, which installChannel reads as a
// checkout although npm installed it. Compared as given and as real paths, so
// a symlinked home counts. The converge step's hostCopyRoot asks it, and so does
// the dashboard's page fetch, for which such a copy is one from npm (the
// dashboard spec, contract 4).
export function registrationPayloadRoot(root, { home = homedir() } = {}) {
  return Boolean(registrationAt(root, { home }));
}

const realOrResolved = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

// Every npm registration a manifest declares, with its paths: the surfaces of
// the host-plugin-registration format, the one whose directory a host loads.
function* hostRegistrations(home) {
  for (const m of loadHarnesses().values())
    for (const s of Object.values(m.surfaces || {})) {
      if (s?.kind !== "registration" || s.format !== "host-plugin-registration") continue;
      yield { m, s, paths: registrationPaths(s, { home, harness: m }) };
    }
}

// The registration whose marketplace directory holds `root`, or null.
function registrationAt(root, { home = homedir() } = {}) {
  if (!root) return null;
  const r = realOrResolved(root);
  for (const reg of hostRegistrations(home)) {
    const d = realOrResolved(reg.paths.payload);
    if (r === d || r.startsWith(d + sep)) return reg;
  }
  return null;
}

// A package root's origin from npm's hidden lockfile (the dashboard spec,
// contract 21): only the lockfile of the node_modules folder that directly
// holds the root's real path, under node_modules/<name>. "local" only for a
// `resolved` with a scheme other than http or https (file:, git+ssh:,
// git+https:); a missing or relative `resolved`, a link entry, no entry and a
// lockfile that is missing or unreadable are unknown. A registry copy can carry
// any of those (omit-lockfile-registry-resolved, install-strategy=linked, a
// core bundled in a shell), so only positive evidence counts.
function packageRootOrigin(root) {
  let real;
  try {
    real = realpathSync(root);
  } catch {
    return null;
  }
  const holder = dirname(real);
  if (basename(holder) !== "node_modules") return null;
  const lock = readJson(join(holder, ".package-lock.json"));
  const entry = lock?.packages?.[`node_modules/${basename(real)}`];
  if (!entry || typeof entry !== "object" || entry.link === true) return null;
  const scheme = typeof entry.resolved === "string" ? /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(entry.resolved) : null;
  if (!scheme) return null;
  return /^https?$/i.test(scheme[1]) ? null : "local";
}

// Where a copy of the core came from, as far as positive evidence shows (the
// dashboard spec, contract 21): "local" (a checkout, a tarball packed in one, a
// git source, or a payload setup laid from one of those) or null, unknown.
// Only "local" makes the dashboard refuse to fetch a released page. Read once
// per run by the installer, which writes it into the registration's field
// (the install spec, contract 2), and by the dashboard's copy predicate.
export function payloadOrigin(root, { home = homedir() } = {}) {
  if (!root) return null;
  const at = registrationAt(root, { home });
  if (at) return registrationOrigin(at) === "local" ? "local" : null;
  const channel = installChannel(root, { home });
  if (channel === "synced") return null;
  if (channel === "package") return packageRootOrigin(root);
  if (channel === "registration") {
    // The host's cache copy of the registration: the field speaks for it only
    // when it describes these very bytes.
    for (const reg of hostRegistrations(home)) {
      if (installChannel(root, { home, harness: reg.m }) !== "registration") continue;
      const prov = registrationProvenance(readJson(reg.paths.manifest), reg.s);
      if (!prov || prov.origin !== "local" || prov.pkg !== pluginVersionAt(root, reg.m)) return null;
      let d = null;
      try {
        d = packageDigest(root);
      } catch {}
      return d && prov.digest && d.sha256 === prov.digest.sha256 && d.count === prov.digest.count ? "local" : null;
    }
    return null;
  }
  // A copy under another harness's home (Codex's ~/.codex: its plugin cache,
  // its registration's payload) is unknown: that harness lays its copy from
  // npm through its own shell, and installChannel knows only this host's paths.
  if (underOtherHarnessHome(root, home)) return null;
  // A checkout, the git marketplace's copy, an unpacked tarball: not installed
  // from npm at all.
  return "local";
}

function underOtherHarnessHome(root, home, env = process.env) {
  const r = realOrResolved(root);
  const own = sourceHarness()?.id;
  for (const m of loadHarnesses().values()) {
    if (m.id === own || !m.runtime?.home_default) continue;
    // harnessHome, not `env[home_env]`: the raw variable is the XDG ROOT for a
    // base-directory harness, so every copy under $XDG_CONFIG_HOME — including
    // ones that are not that harness's at all — would read as "under another
    // harness's home" and installChannel would answer null.
    for (const h of [harnessHome(m, { env, home }), join(home, m.runtime.home_default)]) {
      if (!h) continue;
      const d = realOrResolved(h);
      if (r === d || r.startsWith(d + sep)) return true;
    }
  }
  return false;
}

function registrationOrigin({ s, paths }) {
  return registrationProvenance(readJson(paths.manifest), s)?.origin ?? null;
}

export function analyseRegistration(
  projectDir,
  s,
  { root = pluginRoot(), home = homedir(), harness = null, env = process.env } = {},
) {
  const id = `${s.plugin_name}@${s.marketplace_name}`;
  const paths = registrationPaths(s, { home, projectDir, harness });
  const pkg = pluginVersionAt(root, harness) || "0.0.0";
  const a = {
    id,
    paths,
    path: paths.dir,
    entryKey: id,
    pkg,
    bin: whichOnPath(s.cli?.bin || "claude", env),
    produced: !(s.condition === "npm_package_root" && isHostInstallRoot(root, home)),
    dir: { present: existsSync(paths.dir), manifest: null, prov: null, pkg: null, disabled: [], digestOk: null },
    known: null,
    registeredHere: null,
    installed: null,
    installedVersion: null,
    installPath: null,
    enabled: null,
    others: [],
    synced: null,
    directory: null,
    otherProjects: 0,
    writtenBy: null,
    newer: false,
    state: "absent",
    reason: null,
    refusal: null,
  };

  // Machine-global facts: our directory, the host's marketplace registry, every row of ours.
  if (a.dir.present) {
    a.dir.manifest = readJson(paths.manifest);
    const prov = registrationProvenance(a.dir.manifest, s);
    if (prov) {
      a.dir.prov = prov;
      a.dir.pkg = prov.pkg;
      a.dir.disabled = Array.isArray(prov.disabled) ? prov.disabled.filter((x) => typeof x === "string") : [];
      if (typeof prov.project === "string" && !samePath(prov.project, projectDir)) a.writtenBy = prov.project;
      // The payload digest: a copy that did not finish, or a hand edit, is not current.
      if (prov.digest && typeof prov.digest.sha256 === "string") {
        try {
          const d = treeDigest(paths.payload);
          a.dir.digestOk = d.count === prov.digest.count && d.sha256 === prov.digest.sha256;
        } catch {
          a.dir.digestOk = false;
        }
      } else a.dir.digestOk = null; // no digest recorded: nothing to compare
    }
  }
  const known = readJson(paths.marketplaces);
  const mp = known && known[s.marketplace_name];
  a.known = mp ? { path: mp.installLocation || mp.source?.path || null, source: mp.source?.source || null } : null;
  const all = installedPluginEntries(home, projectDir).filter((e) => e.key === id);
  // Per-project facts: the checkout's own settings file and the registry row carrying its path.
  const local = readJson(paths.projectSettings);
  const here =
    local &&
    local[s.registry?.known_pointer || "extraKnownMarketplaces"] &&
    local[s.registry?.known_pointer || "extraKnownMarketplaces"][s.marketplace_name];
  a.registeredHere = here ? { path: here.source?.path || null } : null;
  const enabledHere = (local && local[s.registry?.enabled_pointer || "enabledPlugins"]) || {};
  a.disabledHere = Object.keys(enabledHere).filter((k) => enabledHere[k] === false);
  const mine = all.filter((e) => e.projectPath && samePath(e.projectPath, projectDir));
  a.otherProjects = all.filter((e) => !e.projectPath || !samePath(e.projectPath, projectDir)).length;
  const row = mine.find((e) => e.present) || mine[0] || null;
  a.installed = row ? { path: row.path, version: row.version, present: row.present, scope: row.scope } : null;
  a.installPath = row ? row.path : null;
  a.installedVersion = row ? row.version : null;
  a.enabled = pluginEnabled(id, home, projectDir);
  // Competing registrations of the same plugin, enabled for this project:
  // contract 12's selection, one row per key — the row the host loads here,
  // this checkout's own before a user-scope one. The convergence story's rule
  // 6 reads the same rows (lib's projectCopiesByKey), so the deferral of a
  // newer copy and the stop never disagree about its version.
  // Never a synced copy (Anthropic's directory): Claude Code loads an enabled
  // copy of ours over it, so it neither loads twice nor is ours to turn off.
  const copies = projectCopiesByKey(home, projectDir);
  for (const e of copies) {
    if (e.key !== id && !e.synced) a.others.push({ key: e.key, path: e.path, version: e.version });
  }
  // The synced copy enabled for this project, and — as `directory` — the same
  // copy when it is the one Claude Code loads here: no copy of another origin
  // is enabled for this project, ours included (the install spec, contract
  // 21, rule 1, as amended for PS-DIRECTORY). An npm registration planned
  // over `directory` shadows it; nothing turns it off.
  const synced = copies.find((e) => e.synced);
  a.synced = synced ? { key: synced.key, path: synced.path, version: synced.version, synced: true } : null;
  a.directory = a.synced && !copies.some((e) => !e.synced) ? a.synced : null;
  a.newer = Boolean(a.dir.pkg) && cmpPrecedence(a.dir.pkg, pkg) > 0;
  // Same version, different payload: the directory's recorded digest against
  // this package's — contract 4's rung 3 (source changed) for a directory.
  a.contentDiffers = null;
  if (a.dir.prov && a.dir.pkg === pkg && a.dir.prov.digest && typeof a.dir.prov.digest.sha256 === "string") {
    try {
      const d = packageDigest(root);
      a.contentDiffers = d.sha256 !== a.dir.prov.digest.sha256 || d.count !== a.dir.prov.digest.count;
    } catch {
      a.contentDiffers = null;
    }
  }
  // The version the host would install from the directory as it will stand after this run.
  a.targetPkg = a.newer ? a.dir.pkg : pkg;
  a.predictedInstallPath = join(paths.cacheDir, s.marketplace_name, s.plugin_name, a.targetPkg);
  const nothingOfOursHere = !a.registeredHere && !mine.length;
  const nothingOfOurs = !a.dir.present && !a.known && !all.length && nothingOfOursHere;
  const bin = s.cli?.bin || "claude";

  // The ladder (contract 4′).
  if (!a.bin && nothingOfOurs)
    return {
      ...a,
      state: "unavailable",
      reason: `\`${bin}\` is not on PATH — the registration needs the host's CLI; the other surfaces still install`,
    };
  if (a.dir.present && !a.dir.prov)
    return {
      ...a,
      state: "foreign",
      refusal: `${paths.dir} exists and its ${s.manifest} carries no \`${s.provenance_key}\` field of ours — a directory we did not write sits at our path; move it if it is yours, or delete it to let install take the name`,
    };
  if (a.known && a.known.path && !samePath(a.known.path, paths.dir))
    return {
      ...a,
      state: "foreign",
      refusal: `the host's registry names marketplace \`${s.marketplace_name}\` at ${a.known.path}, not at ${paths.dir} — a registration we did not make holds our name; \`${bin} plugin marketplace remove ${s.marketplace_name}\` lets install take it`,
    };
  if (a.registeredHere && a.registeredHere.path && !samePath(a.registeredHere.path, paths.dir))
    return {
      ...a,
      state: "foreign",
      refusal: `${paths.projectSettings} declares marketplace \`${s.marketplace_name}\` at ${a.registeredHere.path}, not at ${paths.dir} — remove that entry to let install take the name`,
    };
  if (nothingOfOurs) return { ...a, state: "absent" };
  // The directory is shared by every checkout on the machine; a project that never registered is absent, whatever the directory holds.
  if (nothingOfOursHere)
    return {
      ...a,
      state: "absent",
      reason: a.dir.present
        ? `the marketplace directory is present${a.writtenBy ? ` (written from ${a.writtenBy})` : ""}; this checkout is not registered`
        : null,
    };
  if (!a.dir.present) return { ...a, state: "stale", reason: STALE_TEXT[STALE.PLUGIN] + " (the directory is gone)" };
  if (cmpPrecedence(a.dir.pkg, pkg) < 0)
    return {
      ...a,
      state: "stale",
      reason: STALE_TEXT[STALE.PLUGIN] + ` (directory at ${a.dir.pkg}, package at ${pkg})`,
    };
  if (a.dir.digestOk === false)
    return {
      ...a,
      state: "stale",
      reason: "edited by hand or half-written (the payload does not match the digest its manifest carries)",
    };
  if (a.contentDiffers === true)
    return {
      ...a,
      state: "stale",
      reason:
        STALE_TEXT[STALE.PLUGIN] +
        ` (same version ${pkg}, different content — the directory's digest is not this package's)`,
    };
  if (!a.known || !a.registeredHere)
    return {
      ...a,
      state: "stale",
      reason:
        STALE_TEXT[STALE.CONFIG] +
        (a.known ? " (this checkout does not declare the marketplace)" : " (the host does not know the marketplace)"),
    };
  if (!a.installed || !a.installed.present)
    return {
      ...a,
      state: "stale",
      reason:
        "not installed" +
        (a.installed ? " (the host's install path is gone)" : " (registered, not installed for this checkout)"),
    };
  if (a.installedVersion !== a.dir.pkg)
    return {
      ...a,
      state: "stale",
      reason: STALE_TEXT[STALE.PLUGIN] + ` (installed ${a.installedVersion}, directory ${a.dir.pkg})`,
    };
  if (!a.enabled) return { ...a, state: "stale", reason: "disabled for this checkout" };
  return {
    ...a,
    state: "current",
    reason: a.newer
      ? `the directory is at ${a.dir.pkg}, newer than this package (${pkg})${a.writtenBy ? `, written from ${a.writtenBy}` : ""} — not downgraded`
      : null,
  };
}

// The root a registration renders the project's dependent surfaces against,
// read-only (contract 4′, two phases): the host's install path of this
// checkout's row, when that copy is on disk and enabled; else null. One rule
// for plan() (a run that leaves the registration out) and surfaceStates
// (doctor), so the two cannot disagree about which root a launcher is for.
export function registrationRenderRoot(a) {
  return a && a.installed && (a.installed.present ?? true) && a.enabled ? a.installPath : null;
}

// ─── the project-level layout: legacy / new / both (the layout ADR) ─────
//
// Which of the two layouts a project holds, file by file — what the `layout`
// migration item and doctor's layout-legacy read (layout spec, contracts 6–7).
// The legacy runtime directory is ours when its nested .gitignore carries the
// header every release since 0.6 wrote; a directory without it is left alone.
export function analyseLayout(projectDir, { harness = null } = {}) {
  const p = layoutPaths(projectDir, { harnessDir: harness?.runtime?.harness_dir || null });
  const has = (f) => existsSync(f);
  const legacy = {
    dir: p.legacy.dir,
    binding: has(p.legacy.binding),
    runtime: has(p.legacy.runtime),
    state: has(p.legacy.state),
    launcher: has(p.legacy.launcher),
    entryLog: has(p.legacy.entryLog),
    welcomed: has(p.legacy.welcomed),
    sessionId: has(p.legacy.sessionId),
    runtimeOurs: false,
    stateFiles: [],
  };
  if (legacy.runtime) {
    try {
      legacy.runtimeOurs = readFileSync(p.legacy.gitignore, "utf8").includes(RUNTIME_GITIGNORE_HEADER);
    } catch {
      legacy.runtimeOurs = false;
    }
    if (legacy.state) {
      try {
        legacy.stateFiles = readdirSync(p.legacy.state).filter((n) => n !== ".gitignore");
      } catch {}
    }
  }
  const current = { root: has(p.root), binding: has(p.binding) };
  const any = legacy.binding || legacy.runtime || legacy.welcomed || legacy.sessionId;
  // Two bindings whose only difference is the legacy agents block are an
  // interrupted move (the new file written, the old not yet removed): resumable.
  let resumable = false;
  if (legacy.binding && current.binding) {
    try {
      const { agents: _agents, ...oldRest } = JSON.parse(readFileSync(p.legacy.binding, "utf8"));
      const cur = JSON.parse(readFileSync(p.binding, "utf8"));
      resumable = JSON.stringify(oldRest) === JSON.stringify(cur);
    } catch {
      resumable = false;
    }
  }
  return {
    paths: p,
    legacy,
    current,
    resumable,
    twoConfigs: legacy.binding && current.binding,
    pending: any,
    state: !any ? "current" : legacy.binding && current.binding ? "both" : legacy.binding ? "legacy" : "partial",
  };
}

// ─── a harness's state directory: the welcome marker (contract 13) ──────
//
// What a project uninstall may take from .projectstore/state/<id>/: the
// welcome marker, and the directory once it is empty. Without that the
// directory outlives the uninstall and the next bare upgrade selects the
// removed harness again (layout spec contract 5). The marker carries no
// provenance line, so it is recognised three ways at once — the third
// recogniser contract 13 accepts beside the provenance line and rung 1″: its
// path, layoutPaths(p).welcomed(id); the state directory's .gitignore carrying
// RUNTIME_GITIGNORE_HEADER; and its content, one ISO timestamp line, exactly
// as the SessionStart hook writes it. Anything else in the directory — a
// launcher, a file of the user's — is named in `others` and never ours to
// take here: a launcher is its surface item's. Read-only, like everything in
// this module.
const WELCOME_STAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\n?$/;
export function analyseHarnessState(projectDir, id) {
  const p = layoutPaths(projectDir);
  const dir = p.harnessState(id);
  let names;
  try {
    names = readdirSync(dir).sort();
  } catch {
    return { dir, present: false, names: [], headed: false, marker: null, others: [] };
  }
  let headed = false;
  try {
    headed = readFileSync(p.stateGitignore, "utf8").includes(RUNTIME_GITIGNORE_HEADER);
  } catch {}
  const markerPath = p.welcomed(id);
  const markerName = markerPath.slice(dir.length + 1);
  const t = names.includes(markerName) ? readText(markerPath) : { present: false, text: null };
  const marker = headed && t.present && typeof t.text === "string" && WELCOME_STAMP.test(t.text) ? markerPath : null;
  return { dir, present: true, names, headed, marker, others: names.filter((n) => !(marker && n === markerName)) };
}

// ─── every surface, for doctor ─────────────────────────────────────────

export { analysePortableRegistration, portableRegistrationPaths };
const ANALYSERS = {
  "markdown-block": analyseBlock,
  "json-entry": analyseJsonEntry,
  mjs: analyseStampedFile,
  "host-plugin-registration": analyseRegistration,
  "portable-plugin-registration": analysePortableRegistration,
};

// The states of every non-host, supported surface of every harness this
// project uses — detected by directory, or carrying a file of ours (contract
// 16). Host-managed rows have nothing to derive (contract 14).
export function surfaceStates(
  projectDir,
  { home = homedir(), root = pluginRoot(), manifestDir = MANIFEST_DIR, harnesses = null, env = process.env } = {},
) {
  projectDir = resolve(projectDir);
  const detected = detectHarnesses(projectDir, { dir: manifestDir }).map((d) => d.id);
  const out = { projectDir, detected, used: [], installable: harnessIds(manifestDir), states: [] };
  for (const m of loadHarnesses(manifestDir).values()) {
    if (harnesses && !harnesses.includes(m.id)) continue;
    // A registration conditioned on a distribution root has no state to read
    // from a run that has none — the installer defers it before reading any,
    // and so does this (S2, the 2026-10-03 review): reporting it from the
    // core printed "<core> is not a portable plugin root" into every project
    // that merely contained the harness's directory.
    const rows = Object.entries(m.surfaces || {}).filter(
      ([k, s]) =>
        !k.startsWith("_") &&
        s.kind !== "host" &&
        s.supported !== false &&
        ANALYSERS[s.format] &&
        !(s.condition === "distribution_root" && !portablePayloadRoot(s, { root, env })),
    );
    // The render root, as plan() takes it (contract 0 as amended 2026-10-10):
    // an enabled, produced registration's install path. The launcher and the
    // status-line entry are analysed against it — from the marketplace
    // directory the host loads an npm registration from, or from a package
    // root, the running root alone read the launcher as "not produced here".
    // Read once, before the rows (the registration sorts last in the
    // manifest); its own row reuses the result, since the analysis digests
    // the payload.
    const reg = rows.find(([, s]) => s.kind === "registration");
    const regA = reg ? ANALYSERS[reg[1].format](projectDir, reg[1], { root, home, harness: m, env }) : null;
    const renderRoot = (regA && regA.produced !== false && registrationRenderRoot(regA)) || root;
    const states = [];
    for (const [key, s] of rows) {
      const dependent = renderRoot !== root && ["json-entry", "mjs"].includes(s.format);
      const a =
        reg && s === reg[1]
          ? regA
          : ANALYSERS[s.format](projectDir, s, { root, home, harness: m, env, ...(dependent ? { renderRoot } : {}) });
      const entry = s.kind === "shared" ? a.entryKey || s.marker?.pointer || null : null;
      const path =
        a.legacyPath ||
        a.path ||
        (a.current ? a.current.path : a.preferred ? a.preferred.path : join(projectDir, s.file || ""));
      const row = {
        harness: m.id,
        surface: key,
        kind: s.kind,
        path,
        entry,
        state: a.state,
        reason: a.reason || a.refusal || null,
        writtenBy: a.writtenBy || null,
        sameProject: Boolean(a.sameProject),
        produced: a.produced !== false,
        legacy: Boolean(a.legacy),
        installedPkg: a.installedPkg || null,
        present: a.file ? a.file.present : a.current ? true : a.curEntry ? true : false,
      };
      if (s.kind === "registration")
        Object.assign(row, {
          entry: a.id,
          present: Boolean(a.dir?.present || a.ownership || a.known || a.market || a.installed),
          produced: a.produced,
          pkg: a.pkg || a.desiredVersion || null,
          dirPkg: a.dir?.pkg || a.ownership?.version || null,
          installedVersion: a.installedVersion,
          installPath: a.installPath,
          // The plugin's root inside our directory (registrationPaths' payload):
          // what a host that loads the registration in place runs from.
          payload: a.paths?.payload || null,
          enabled: a.enabled,
          others: a.others || [],
          otherProjects: a.otherProjects || 0,
          writtenBy: a.writtenBy || null,
          newer: Boolean(a.newer),
          bin: a.bin,
          // What this registration silenced for the checkout and the checkout
          // still holds off: exactly the set uninstall re-enables (contract 13).
          silenced: (a.dir?.disabled || []).filter((k) => (a.disabledHere || []).includes(k)),
        });
      states.push(row);
    }
    // A registration is the host's to load and never counts as a file of ours
    // (contract 16): it decides nothing about whether the harness is in use.
    const hasOurs = states.some(
      (x) =>
        (x.kind === "exclusive" && ["current", "stale"].includes(x.state)) ||
        (x.kind === "shared" && ["ours-current", "ours-stale", "ours-newer"].includes(x.state)),
    );
    if (detected.includes(m.id) || hasOurs) {
      out.used.push(m.id);
      // The agents block is deliberately shared across harnesses. Its presence
      // must not advertise an unavailable global registration for every other
      // harness on the machine; a registration joins doctor only when that
      // harness is detected in the project or the registration actually exists.
      out.states.push(...states.filter((x) => x.kind !== "registration" || detected.includes(m.id) || x.present));
    }
  }
  return out;
}

export { FOREIGN_TEXT };
