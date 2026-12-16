# Extending projectstore

## Adding a new artifact kind — the honest checklist

Since v0.14 the kind machinery is layout-driven: `draft.mjs` builds ANY kind
declared in the layout, and doctor's template check follows the layout instead
of a hardcoded list. A new kind needs **six touch points** — note that **all
six live inside the plugin installation**, not in your vault (there is no
vault-side layout or template override). The one exception is the guide
(step 4): a vault may override it, file by file.

1. **Layout folder entry** — `scaffold/layouts/<name>.json` → `folders`:

   ```jsonc
   { "path": "specs", "kind": "spec", "readme": true, "numbered": true, "prefix": "SPEC-", "pad": 3 }
   ```

   Since v0.18 every kind creates **slug-only filenames** (`<slug>.md`;
   stories keep the `story-` marker: `story-<slug>.md`) — identity lives in
   the slug, sequence numbers are no longer allocated (ADR-010), which makes
   concurrent creation collision-free by construction. `numbered` + `prefix`
   + `pad` stay declared for **grandfathered** vaults: the prefix drives
   legacy-number stripping in identity matching and the index label badge
   (`SPEC-002` rows keep their labels; slug rows are labelled by slug).
   `date_prefix: true` gives `YYYY-MM-DD-slug.md`. The epic folder
   additionally accepts `story_prefix` (default `story-`) for its stories'
   kind marker; `story_pad` remains recognized but only describes legacy
   files.

2. **Layout command entry** — the same file's `commands` array. A command
   needs a template only if it maps to a declared folder kind (`story` maps
   through the `epic` folder; `kanban` through the `kanban` block). Folders
   without a command (e.g. `diagrams`) need no template.

3. **Template** — `templates/en/<kind>.md.tmpl` (and `templates/ru/…`).
   Variables filled by `scripts/draft.mjs`: `{{date}}`, `{{author}}`,
   `{{tags}}`, `{{title}}`, `{{slug}}`, `{{id}}` (the exact machine id: the
   slug itself; `story-<slug>` for stories), `{{epic_id}}` (stories). Use
   `{{x_json}}` for any frontmatter scalar — it renders as a valid YAML
   double-quoted string. Frontmatter should carry `id:` and an inline-flow
   `external_refs: {}` (the designed home for Jira/YouTrack-style keys —
   ADR-010); `number:` is optional display metadata, never identity. The
   template's own frontmatter `status:` is what the index row shows at
   creation (derived, never hardcoded), and its `date:` (or `created:`) is
   the index row's date. Carry one of them: with neither, the date cell
   renders empty — consistently, in both the preview and the written row —
   but an empty date sorts first, so the kind's rows pile up at the top of
   its index and stay there.

4. **Guide file** — `scaffold/guides/<kind>.md`, the kind's authoring guide:
   frontmatter `guide_for: <kind>`, `guide_version: 1` and `default_review`
   (bare values, no trailing comments), then `## Lens`, `## Must`,
   `## Common mistakes`, `## Do not write` and `## Length`. Only `## Must` is
   required; its plain bullets are the checklist the critic checks. The kind's
   command reads the guide before the draft, `/projectstore:review` and the
   critic check its `## Must`, and the `projectstore-peer-reviewer` skill reads
   its `default_review`. The headings are English in every vault language; the
   package defaults are English only. Bump `guide_version` whenever you change
   a default's text, then record it:

   ```
   node tests/fixtures/guides.mjs --write
   ```

   A project overrides a guide in its vault, as `<vault>/guides/<kind>.md`,
   which replaces the package file whole. To start from the default:

   ```
   npx projectstore guide eject <kind> --write
   ```

   Doctor reports a vault guide that does not parse (`guide-shape`), names an
   unknown kind (`guide-unknown`), or was made from an older default
   (`guide-stale`).

5. **Command prompt** — `commands/<kind>.md`, a prompt (not code). It renders
   the draft with the line below, previews it, and gates every write behind
   AskUserQuestion:

   ```
   node "${CLAUDE_PLUGIN_ROOT}/scripts/draft.mjs" <kind> "$ARGUMENTS"
   ```

   Copy `commands/research.md` for a plain kind, `commands/adr.md` for one
   that renders the draft's `collision`/`warnings` fields and updates an
   index, `commands/spec.md` for one with status transitions.

6. **Folder strings** — `templates/<lang>/strings.json` → `folders.<kind>`,
   a `name` and a one-line `description`, in **every** bundled language's
   file. `scaffold` (and `init`) render the folder's README and its row in
   the vault's top-level README from them, and refuse a layout whose folder
   kind has no string in the bound language, naming the kind and the
   language; doctor warns about the same gap. Every folder kind needs one,
   with or without a command (`diagram` too). Keep the description to 160
   characters with no `|`: the SessionStart skeleton shows it as the
   folder's Purpose cell. Machine tokens such as `stories/` stay as they are.

If the kind introduces **new section headings or inline keywords** that
deterministic checks must recognize (doctor, reconcile, story-section),
register a form per bundled language (en, ru, es, de, fr, zh) in
`scaffold/headings.json` — matchers accept every registered language, so a
ru-headed file lints in an en-bound vault.

A kind with a command also needs its stage in `STAGE_OF`
(`scripts/tokens.mjs`), or the token report counts its runs as `other`. A
kind whose frontmatter links it to another kind (as an epic's `initiative:`
names an initiative) needs that edge in `scripts/graph.mjs` and its check in
doctor; the `initiative` kind is the worked example (`scripts/initiative.mjs`).

## Adding a new layout

A layout is a JSON file at `scaffold/layouts/<name>.json` declaring folders,
kinds, commands, agents and (optionally) a kanban block — see
`engineering.json` for the full shape. Every command that maps to a folder
kind needs its template per the checklist above.

## Adding a new command

Create `commands/<name>.md` with frontmatter:

```yaml
---
description: One-line summary shown in `/help`.
argument-hint: <expected args>
---
```

Body is a **prompt** for Claude — instructions, not code. To do real work, call
the plugin's scripts via Bash. Always gate writes through `AskUserQuestion`
after showing a preview. Scripts are pure compute (they never write); the
command writes after approval — keep that split.

## Adding a new skill

Skills passively watch the conversation and suggest commands. Create
`skills/<name>/SKILL.md`:

```yaml
---
description: When [trigger condition], suggest [the relevant /projectstore:* command]. Never write to disk directly.
---
```

The `description` field is what Claude uses to decide activation. Be specific
about triggers, and include an Anti-patterns section.

## Adding a new language

Bundled: `en`, `ru`, `es`, `de`, `fr`, `zh`. To add another:

Mirror `templates/en/` to `templates/<lang>/` and translate the bodies.
Frontmatter keys **and their values** stay English (`status: planned` is
machine-read; only prose and table labels get translated). Then register the
language's heading, keyword, index-column and field-label forms in
`scaffold/headings.json` (the field labels are `fields.status`,
`fields.assignee`, `fields.updated` and `fields.story`; the `status_log`,
`stories` and `expected_results` headings are among the headings), and
add the locale to `LOCALES` in `tests/locales.test.mjs` so the suite actually
runs over it. `templates/<lang>/strings.json` localizes the statusline and the
folder names and descriptions `scaffold` writes into the READMEs
(`folders.<kind>`, one per kind the layout declares — touch point 6 above),
and `vault-readme.md.tmpl` is the vault's top-level README. There is no English
fallback for either: a language that lacks one is refused by `scaffold`.

Skipping the registry does not produce one clean error — it degrades *unevenly*,
which is why the spec exists: an unregistered index header raises a doctor
`index-header` warn while reconcile drops the same index silently; an
unregistered `acceptance` heading is silent everywhere; an unregistered
`implementation_plan` is misdiagnosed as "this done story has no Implementation
Plan"; and `heading(id, lang)` falls back to English, so the lifecycle gates
write English headings into an otherwise translated story.

Constraints the deterministic scripts impose on the translation:

- **Every heading must match *some* registered form.** `insertSection` guards on
  `headingLineRe`, which accepts every registered form of every language — so a
  heading in another locale's form is filled, not duplicated. Only a spelling
  registered nowhere makes the gate append a second section beside it.
- **Use the FIRST form of your language** — that is what `story-section` writes
  when it has to insert, so agreeing with it keeps written and rendered
  documents identical. This is a convention; the gate does not enforce it.
- **No form may match two ids.** Keep the `acceptance` ("Acceptance Criteria")
  and `spec_acceptance` ("Acceptance") headings distinct in your language;
  matching is whole-line, so a prefix relationship is fine but equality is not.
- **The folder-README index header must use the registered column names —
  exactly those four, and no more** — and the separator row under it must stay
  a plain `|---|---|---|---|`. Matching is end-anchored: adding a fifth column
  of your own does not extend the managed table, it stops being one. That is
  deliberate — an unanchored match let the regeneration rewrite your extra
  column away. An unrecognized header is now loud in both directions: doctor
  warns, and a creation into that folder fails its index step on stderr
  (the artifact still lands — see the failure prose in the create commands).
- **Inline grammars carry a keyword and a colon**: the evidence suffix on a
  checked criterion and the `stories:` attribution on a spec acceptance item.
  Both accept the CJK-width colon (`evidenceSuffixRe` / `storiesAttributionRe`
  in `scripts/grammar.mjs`); if your language punctuates differently, widen them there
  rather than working around it in the template.

Where two spellings are realistic (Russian `ё`/`е`, a French typographic vs
ASCII apostrophe), register both: the first is written, all are accepted. No
test can decide "realistic" — have someone who reads the language check it.

Domain terms follow the language's practitioners, not the dictionary. `epic`
and `story` are localized where the field localizes them (`ru` "Эпик", `es`
"Épica") and left in English where teams say the English word (`de`, `fr`,
`zh`). Nothing reads most table labels, so the only cost of getting one wrong
is that the document reads like a translation. These are read: the story
header's **Status** and **Assignee** rows, the epic header's **Status** and
**Updated** rows, the **Priority**, **Owner** and **Initiative** rows the
initiative and epic verbs write, and the Status, Story and Description columns
of an epic's Stories table (creating a story writes its row there by those
three).
Scripts find them through `fields` in the registry, so the
template must spell them in the first registered form;
`tests/locales.test.mjs` checks it for every bundled locale.

The bundled set is currently spelled out by hand in four places (the test's
`LOCALES`, the registry's `_description`, this page, `commands/bind.md`) with
nothing checking that they agree — see the PS-I18N epic's backlog.

## Vault-side policy

`<vault>/.projectstore.json` (vault root — committed with the vault, survives
clones) carries `spec_policy: required|optional`, `lifecycle_gates: on|off`,
`spec_policy_since` and `gates_since` (ISO-8601), and `merge_record_since`.
See ADR-007 and the spec policy ADR in the project vault, and
`commands/doctor.md`, for which checks each key activates.

- `configure` stamps `spec_policy_since` when the policy becomes `required`,
  and `gates_since` when the lifecycle gates turn on. A done story closed
  before the date is legacy. The lifecycle checks read `spec_policy_since`,
  then `gates_since`.
- `merge_record_since` is the day from which doctor asks each done story for
  a merge record: one line under its Final Summary that says where its code
  landed (`Merged: <url> …`, `Found on <ref> …` or
  `No merge record: <reason>`). `configure --set merge_record_since=<value>`
  sets it: a date as `YYYY-MM-DD`, `now` for the current instant, or `-` to
  remove it. A done story closed on or after it (by `closed_at`, else by the
  day it was created) with no such line gets a `merge-record` warning. It is
  no stamp: nothing sets it for you, and the lifecycle checks do not read it.
- A story may declare `no_spec: "<reason>"` at the plan gate instead of a
  covering spec. Under `required`, doctor accepts it. Under any policy it
  checks the declaration:
  - an empty reason, or `no_spec` beside `specs:`, is an issue;
  - three or more source files in the story's `code_refs` is a warn;
  - when opt-outs outnumber covered stories among code stories, that is a
    warn.
- `doctor --vault --policy required[@<date>]` shows what `required` would
  report, without writing anything.
- `flow` holds the team's flow policy: `wip.full` and `wip.part`, a
  `people` map from each assignee's name to `time` (`full` or `part`), an
  optional own `wip`, `git_names` and `left`, ages in days under `age_days`
  (`review`, `in_progress_idle`, `todo`, and `epic_idle`, the days an epic in
  progress may go without a story changing status), and `idle_days`, `window_weeks`, `capacity_weeks` (`[low, high]`),
  `active_epics_max` and `grooming_days`. `groomed_at` is a stamp. No key has
  a default in code, and a value of the wrong type counts as absent. A
  person's WIP limit is their own `wip`, else `wip.<time>`, else none
  (`wipLimitOf` in `scripts/flow-policy.mjs`). `configure --set` writes these
  keys and merges them into the block, keeping the rest. Names are the
  assignee as stories write it, never an email address. A `git_names` entry may
  hold `@`, but `configure --set` refuses one that is, or holds, an email
  address.
- Every change of a story's `status` or `assignee`, at the gates or through
  `move`, stamps `status_changed_at` (for a status) and appends one line to
  the story's `## Status log`:
  `- <ISO> <field>: <from> → <to> — <reason> (<actor>)`, with `none` for an
  empty side. The tokens stay English in every locale. A stamp is trusted
  only when the last `status:` line's time and target match the story;
  otherwise its age in status is read from `updated` (`statusStamp` in
  `scripts/status-log.mjs`), else `created`. Both instants are read through
  `stampMs`, so a stamp with no zone is UTC on every machine.
  `move <story> todo|planned --reason "<why>"` is the one change no gate makes
  for a named story.
  `handover --from <name> --to <name> --reason "<why>"` changes only the
  assignee of a person's open stories (`openStoriesOf` in
  `scripts/flow-counts.mjs`), through `changeAssignee` in
  `scripts/status-change.mjs`, with the actor `handover`. A name holding `@`
  or a control character is refused. `flow.people[<name>].left` marks a
  person as left (`leftDateOf` in `scripts/flow-policy.mjs`): doctor's
  `assignee-left` then lists their open work, and the verb refuses them as
  `--to`. `assign <EPIC>/<story> <name>|--clear --reason "<why>"` writes the
  assignee of one story in ToDo, or clears one in the Backlog or ToDo, through
  the same `changeAssignee` with `touch: false` and the actor `assign`; an
  agent (`isAgentName` in `scripts/flow-policy.mjs`) whose load is at its limit
  is refused (`wipOf` in `scripts/assign-rules.mjs`). `groom` moves every ToDo story past `age_days.todo` (`agedIn` in
  `scripts/flow-counts.mjs`, the set doctor calls `todo-aged`) back to
  `planned` through `changeStatus`, with the actor `groom`, and then stamps
  `flow.groomed_at` through `writeVaultConfig`. A `flow` block that holds only
  that stamp declares no policy (`flowDeclared` in `scripts/flow-policy.mjs`).
  The epic counts (`epicCounts` in `scripts/flow-counts.mjs`, over
  `readFlowEpics` in `scripts/flow-stories.mjs`) give the active epics, open
  by `storyState` and holding an open story, and the one-story epics.
- An initiative's `status` and Outcome, its `title`, `owner` and `priority`,
  and an epic's `initiative:` are written by the `initiative` and `epic` verbs
  (`scripts/initiative-verbs.mjs`). They find the header rows by the registry's
  `fields` (`priority`, `owner`, `initiative`, any bundled language) and add
  an epic's Initiative row with the bound language's first form.
- `create` (`scripts/item-verbs.mjs`) renders through `renderDraft` in
  `scripts/draft.mjs`, so a new kind's template reaches the verb and the agent
  command alike. The mark's key and the one predicate every reader asks,
  `isMarked`, live in `scripts/verb-mark.mjs`; only `item-verbs.mjs` writes
  the key, and only its `reviewed` removes it. With `--from` and `--attach`
  it runs `edit`'s checks of a text and its kept files against the
  template's body, through the same helpers, before it writes anything.
- `edit` (`scripts/item-verbs.mjs`) cuts a file and guards its text through
  `scripts/edit-cut.mjs`, which reads sections with `sectionOf` and checkboxes
  with `checklistItems`, as the gates do; a new section a gate writes needs a
  guard there. The dashboard's page imports the same module, so the page and
  the verb cut and hash a file one way. Its `--attach` keeps the pictures and
  PDFs a text links in the folder the layout names in `attachments.path`;
  `scripts/attachment.mjs`, which imports nothing, types a file by its first
  bytes and names it by its content hash, so the page and the verb agree on
  the name. A layout without the key keeps no attachments, and its links to
  such files stay `out-of-scope` in the graph.
- `rank` is ranked only as a string the frontmatter parser returns that
  matches `^-?[0-9]{1,15}$`; any other value is unranked, never an error.
  `siblingOrder` in `scripts/rank.mjs` is the one comparator of a group: the
  verb, doctor's `rank-tie` and any page that draws the backlog tree sort
  through it, so the verb's renumber gives the order a reader sees. The
  groups (an epic's open stories, an initiative's epics, the epics of no
  initiative) come from the same module; only `scripts/rank-verb.mjs` writes
  the key.
- Doctor's flow checks (`scripts/doctor-flow.mjs`) read the `flow` block. A
  check whose key is absent, or outside its key's set, does not run. They count
  through `scripts/flow-counts.mjs`, which is pure and takes the as-of instant
  as an argument, so a derived view gets the same counts for the same instant.
  Stories come from `scripts/flow-stories.mjs`, the board's reader. Idle work
  and idle people are read from the project's local commits, through one
  `git log` per run (`commitsSince` in `scripts/diff-refs.mjs`), by author and
  committer name only. Every flow finding is a warn or an info, never an
  issue. The group runs in `doctor --vault` and never at session start.
- The flow page, `flow.md` (`scripts/flow-view.mjs`), is a derived view of the
  same counts, given to a layout by its `flow` view block (`"flow": {"file":
  "flow.md"}`). It is dated by the newest stamp a story carries and passes
  that instant to every count, so it reads no clock; `weeklyCounts` and
  `cumulativeFlow` in `scripts/flow-counts.mjs` give its throughput and its
  cumulative flow, `cycleTime` its cycle-time line and `idleEpics` its
  epics without movement. Doctor's `flow-cycle-time` and `epic-idle` call the
  same two functions, so the page and doctor agree at the page's date; a
  source test keeps both callers from counting either themselves. Reconcile makes it only on request (`--only flow`) and
  keeps an existing one fresh; doctor's `flow-view` check, beside the graph's,
  calls it stale exactly when reconcile would rewrite it.
- The `export` verb (`scripts/flow-export.mjs`) prints the same stories and
  counts as one JSON envelope for outside tools, with its own
  `export_version` in the result. It counts nothing itself: every number
  comes from `scripts/flow-counts.mjs` (the weeks it lists from `shownWeeks`,
  shared with the page), and each transition is a `status:` line of a story's
  Status log. It is dated by the clock, or by `--as-of`, like doctor.
  The envelope's `result` holds these keys, in this order:
  - `export_version`: the version of this shape, a whole number;
  - `as_of`: the instant the window and the epics without movement are
    counted at, in UTC;
  - `stories`: one row per story, keyed by its vault-relative `path`;
  - `epics`: one row per epic folder that holds an `epic.md`;
  - `transitions`: each `status:` line of each story's Status log, in the
    log's order;
  - `counts`: WIP per person, the window's weeks, totals and cycle time, and
    the epics without movement;
  - `unread`: the story and epic files that could not be read;
  - `notes`: what the reader should know about the data, each with a count.
  `export_version` goes up when a key is removed or renamed, a value changes
  its meaning, or a count's rule changes. A new key does not raise it, so a
  consumer should ignore keys it does not know.
- An epic becomes done by the epic rule (`applyEpicRule` in
  `scripts/epic-rule.mjs`), which the story command's close runs after the
  epic row: its own status is neither done nor set aside, at least one story
  is done and every other is done or set aside (`NOT_ACTIONABLE` in
  `scripts/stages.mjs`), no open row of its Stories table lacks a story file,
  and every checkbox under its Expected Results is checked. It reads state,
  not events, so the next close finishes an epic a failed write left. It
  never moves an epic back. Doctor's `epic-status` counts a story as open by
  the same test (`storyState`), so a set-aside story never flags a done
  epic. The rule finds the Stories and Expected Results headings and the
  epic's Status, Updated and Story labels through the registry, so a
  translated epic template must spell them in the first registered form.

## Contributing back

PRs welcome at https://github.com/SmartAndPoint/ProjectStore. Prefer one
focused PR per layout / template / skill. Include a sample output in your PR
description.

## Rebasing over the formatting commit

A branch opened before that commit rebases in two steps, so that the lint fixes before it are kept. First onto the commit before it, resolving real conflicts as usual:

```sh
git rebase <the commit before it>
```

Then onto the formatting commit itself, where every conflict is formatting only: take your side, format the file with `npm run format` and `git add` it, then continue.

```sh
git rebase --onto <it> <the commit before it>
```
