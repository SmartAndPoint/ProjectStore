# How projectstore works under the hood

The README gives the short version; this is the deep dive for the curious. Nothing
here is required reading to use the plugin.

## The write path: draft → approval → file

Every create command follows the same shape:

1. `scripts/draft.mjs` renders the artifact **in memory** (it never touches the
   disk — no writes, no mkdir; declining leaves the vault byte-for-byte unchanged).
2. The command shows you the target path + full content via `AskUserQuestion`.
3. Only on **Yes** does the file land — and that same Yes covers the folder's
   index. The index row is not appended: the command regenerates the folder's
   managed table through the core (`reconcile --write --only indexes=<folder>`),
   so the row arrives in canonical order, the file is replaced atomically, and
   your own prose around the table is preserved. One consequence worth knowing:
   the regeneration rewrites the whole table, so creating one artifact can also
   repair a stale row for another. It may also drop, for a while, a row another
   session added a moment before; the next regeneration of that folder's index
   restores it.

   A story's Yes also covers its row in the epic's Stories table: after the
   file lands, `status-change.mjs epic-row <story> --add` links it there, by
   the table's own columns (a row that already names the story by its title
   gets the link, else one row is added), re-reading `epic.md` before it
   replaces it. An epic whose stories are a list is left as it is, with the
   note `epic-row-missing`; no table is invented.

**Who holds the pen.** Content and the gate never delegate: the session's main
agent composes the artifact (it holds the conversation the artifact captures)
and answers to you at the approval gate. What *can* delegate is everything after
"yes" — for the long ceremonies (a story close, a multi-target reconcile) the
command hands execution to the `clerk` agent, which copies the approved content
from a scratch file (never re-emitting it through a model — fidelity mechanical,
proven per write by a byte-level diff), runs reconcile and doctor, and returns a one-line report instead
of pages of tool output. The clerk composes nothing, decides nothing, and asks
nothing; the advisors (critic, planner, reviewer, librarian, archaeologist)
stay read-only.

Frontmatter scalars are rendered through a JSON-escaping form (`{{title_json}}`),
so titles containing `"` or `:` cannot corrupt the YAML. Slugs transliterate
Cyrillic (`Кэширование запросов` → `keshirovanie-zaprosov`) and never come out
empty.

## Sessions: how parallel Claude instances coexist

Each Claude Code session registers itself in the vault under its own
`session_id`:

```bash
$ ls <vault>/.projectstore/sessions/
d9149e0d-9169-43ef-b2c6-3e005a00e133.json   # session A — plugin dev
f05e61c5-f809-46e1-aa3e-b7c3366bc723.json   # session B — feature work

$ cat <vault>/.projectstore/sessions/f05e61c5….json
{
  "id":           "f05e61c5-f809-46e1-aa3e-b7c3366bc723",
  "project_root": "/Users/me/projects/myapp",
  "started_at":   "2026-05-19T13:35:36Z",
  "recent_activity": [
    { "path": "epics/WEB-101/epic.md", "tool": "Edit",  "at": "…" },
    { "path": "epics/WEB-101/stories/001-oidc-flow.md", "tool": "Write", "at": "…" }
  ]
}
```

When another session starts, SessionStart sees fresh sibling files (mtime < 30
min) and warns the new agent:

> ⚠️ Multi-session warning — 1 other projectstore session active on this vault.
> Run `/projectstore:search <topic>` before creating new artifacts.

Create commands additionally re-check file existence right before writing, so two
sessions can't silently overwrite each other's new artifact.

**The status line is stricter still**: it renders from a *per-session* pointer
(`<project>/.projectstore/state/sessions/<session_id>.json`, written by the
tool hooks with denormalized titles — after a write, from the file as written —
by `story close` through the core, and refreshed at session start) and performs
**zero cross-session and zero vault reads**. A story that is done, closed or
parked leaves the line: it shows the epic alone, as the band does. 2–6 parallel sessions each see exactly their own epic/story;
a fresh session gets a localized "no epic or story in this session yet" line; a
corrupt pointer shows an error marker, never a false "no work". The renderer also
drops a `.last-render.json` breadcrumb so `doctor` can detect session-id
divergence between the status line process and the hooks.

A session that works the vault through **git worktrees** — a `.worktrees/x/`
folder inside it, or a checkout elsewhere — gets the same pointer: the hooks
recognise any worktree of the vault's repository by reading git's own files, and
the pointer remembers which copy the story lives in, so the band and the status
line read the story there until it is merged and closed on the bound vault.
Edits made through the shell are not seen; a Read of the story sets the pointer.

### Before a vault commit: whose edits are in a file

Outside the dashboard's page, ProjectStore never commits. (The page commits a
story's move, assignee, handover or reorder, a text saved in its editor, and a new initiative, epic or
story in a clone of the vault of its own, on a branch of its own, and
the change reaches the vault only through a pull request a person merges.) Each
session commits its own vault work, a whole
file at a time, so when two sessions edit one file, the first to commit takes
the other's uncommitted edits too. The pre-commit check says which files those
are before the commit, and the session-start rules, the commit hints of the adr,
review and story commands and the check's own last line tell the agent to stop
on them.

**The record.** In Claude Code each session keeps a record of its own vault
writes, `<project>/.projectstore/state/sessions/<session_id>.writes/`: one
exclusively created file per write, never rewritten, holding the vault copy, the
path, the tool and the content hashes before and after, and each content once,
by hash (a file over 512 KiB, and anything past 64 MiB a session, keeps its
hashes only). The tool hooks write it for `Edit`, `Write`, `MultiEdit` and
`NotebookEdit`: PreToolUse stores the file as it is, keyed by the call's
`tool_use_id`, and PostToolUse appends the event. The plugin's own writers add
to it too (`move`, `handover`, `assign`, `priority`, `groom`, the epic row, `configure`'s vault settings, `guide eject`),
and the story close brackets the clerk's copy, which no hook sees, with
`session snapshot <story> --for <scratch>` before the spawn and
`session record <story> --from <scratch>` after it. Derived views are not
recorded. Nothing is recorded where the host gives the plugin no session id
(Codex, for now). A record is reaped at a session start once idle for 24 hours,
except the starting session's own.

**The check.** The `/projectstore:precommit` command runs the core's
`projectstore session check` for this session. For each file `git status`
lists, it asks whether the file now can be reached from HEAD's content over the
session's before→after pairs, in any order: a line the session edited twice is
its own, a peer's line beside it is not. A file it cannot reach is
`another-writer` when another live session's activity claims it, else
`unattributed`, with the first hunk no recorded write explains. A derived view
(the board, the code map, the graph, a folder index) is `consistent` when every
changed file that feeds it is the session's own. The check runs
`git rev-parse` and `git status` and `git cat-file` only, with optional locks
off so the index is not refreshed, and writes nothing. It is a snapshot: a
write after it is not seen. It exits 0 when every listed file is the session's
own, and its last line then says to commit now, naming the paths; otherwise it
exits 1 and its last line says what to leave out.

## Surviving `/compact`

Continuity across a compaction is delivered by **SessionStart**, not by
PreCompact — and that is a correction, not a design flourish. PreCompact has no
`additionalContext`, so for its early life the hook assembled a rich packet,
printed a red *"Hook JSON output validation failed"*, and reached nobody. Its
`systemMessage` is no channel either: Claude Code discards that field on
PreCompact. What it does with a PreCompact hook is echo the hook's raw stdout in
the `/compact` output.

So the two hooks now split the work by what each can actually do.

PreCompact prints one plain line, for you:

```
⎿ Compacted (ctrl+o to see full summary)
  PreCompact [...pre-compact.mjs] completed successfully: projectstore:
  compacting — vault myapp-vault, in flight: `epics/WEB-101/epic.md`,
  orientation and this session's recent files return at session start
```

On a manual `/compact` the model reads that line too, after the summary. On an
automatic compaction it is shown to no one. (On Codex, where none of this is
measured yet, the hook keeps printing its line as a `{"systemMessage": …}`
object.)

That last clause is conditional on purpose. It appears only when the compaction
is **manual** and `auto_inject` is on — the two things the hook can check at the
moment it speaks. On an automatic compaction the plugin makes no claim that
SessionStart fires at all, and under `auto_inject: false` the claim would be
flatly false, so the line offers `/projectstore:status` instead. The
recent-files half needs one more condition — a nonempty activity log — because
an empty one renders no continuity section at all.

SessionStart then fires with `source: "compact"` and renders a **Where this
session left off** block above the derived-views section: up to five vault files
the previous conversation touched, newest first, plus the newest structured
write as the in-flight artifact. Both hooks resolve that artifact through one
shared function, so the compaction line and the section that follows cannot name
different files seconds apart.

(Fine-grained "where exactly was my cursor" resume is the job of your task list
and `git status`; the vault answers "where were we going".)

## The status line composition trick

`statusLine` in Claude Code is a single slot, not plugin-declarable, and read
once when the session starts. So `/projectstore:statusline on` runs the
install verb, which points the project's `.claude/settings.local.json` at a
launcher it writes (provenance-stamped) at `.projectstore/state/claude-code/statusline.mjs`;
the SessionStart hook keeps an existing entry current across updates and
never creates one. Pointing
it straight at the plugin would pin a versioned cache path
(`…/projectstore/<version>/scripts/statusline.mjs`) and render the version
installed at the *previous* session start — every update arrived a restart late.
The launcher's path never changes, and it resolves the installed plugin from
Claude Code's own registry on each render. The script then **composes** instead of
clobbering: it re-runs whatever base statusLine command you already had (e.g.
oh-my-claudecode's HUD, taken from the project's `.claude/settings.json` if it
has one, else `~/.claude/settings.json`), prints its output
verbatim, and adds one `[PS#version] 📚 …` line above it (`statusline.position`:
`above`/`below`). With no base command it renders a standalone line.

While this session's band above the prompt is drawing, the line gives way to
it: the band keeps a heartbeat file fresh in the session-state directory, and
the renderer leaves its own line out while that file is younger than 30 s —
the base HUD prints as it always does. A band that stops, or never starts
(an older Claude Code, modules switched off), lets the heartbeat go stale, and
the line is back on its own.

The band's head row can end with `WIP 2/3`: how many stories the binding's
`default_author` holds in progress or review across the whole vault, against
their limit from the vault's `flow` policy. The band cannot read the whole
vault on each tick, so the core counts and writes `.projectstore/state/wip.json`
at session start and after `move`, `follow`, `handover` and `session refresh`;
the band reads that file on each tick. A change made by hand shows at the next
of those.

## Doctor and reconcile: the trust layer

The vault's guarantees used to depend on everyone using the gated commands —
but agents (and humans) hand-edit markdown, because it's the path of least
resistance. v0.13 makes that safe instead of forbidden:

- **`doctor`** is a deterministic, no-LLM check engine (`scripts/doctor.mjs`).
  `--install` verifies the wiring (config, vault path, hooks firing, statusline,
  agents block, leftover agent copies, gitignore, marketplace auto-update);
  `--vault` verifies content consistency (status ↔ board ↔ indexes, acceptance
  boxes, dead and ambiguous wiki/relative links — resolved by the same shared
  resolver the link graph uses, so the two can never disagree about a body
  link — `code_refs`,
  code-map, graph and flow page staleness). A cheap
  subset runs at session start and prints one line only when something is wrong.
- **`reconcile`** rebuilds every generated view (kanban, folder indexes,
  code-map, the link graph, the flow page) from the vault — the repair partner. Idempotent: a clean vault
  yields zero changes. The flow page, `flow.md`, shows WIP per person, the
  date each open story entered its status, the epics in progress where no
  story has moved for a while, the weekly throughput, the cycle time and the
  cumulative flow. It is dated by the newest date a story carries, never by
  the clock, so a run on a later day writes the same bytes. Like `graph.md`,
  it is made only on request, with `--only flow`; after that, every
  reconcile keeps it fresh. Since v0.19 reconcile applies the write itself
  (`--write`): each approved target is recomputed from the vault state at
  write time and replaced atomically, so a stale preview is never what lands;
  `--write` is also a sanctioned headless entry point (cron/CI repair job).
- A throttled PostToolUse **nudge** fires when vault files are edited directly:
  "run reconcile afterwards so the derived views stay in sync" (disable with
  `"guard": "off"` in `projectstore.json`).
- A once-per-session **entry reminder** fires on PostToolUse when a session has
  written to three or more distinct *source* files and no story is `in-progress`:
  "open it in the vault before going further". PostToolUse, not PreToolUse, so
  declined edits are not counted as work that happened; `Stop` is the fallback
  carrier for a session that delegates all its writing to subagents and then
  answers without a tool call of its own. Subagent writes count toward the score
  but never receive the reminder — a subagent cannot open a story. A session
  launched with `--agent` carries an agent identity on every call and is
  therefore never reminded either; for those sessions `doctor`'s
  `work-without-story` is the only coverage. The same
  `"guard": "off"` silences it, and silences both nudges together. Firings are
  appended to `.projectstore/state/entry-log.jsonl` (machine-local, since
  `.claude/` is gitignored) so `doctor` can report whether the prompt was ever
  delivered — a mechanism that cannot say whether it worked is indistinguishable
  from one that does not.
- A **session-name offer** fires on PreToolUse once a session's vault work has
  settled on an anchor — see below. Same `"guard": "off"` switch, same log, and
  its records carry `kind: "name-offer"` so `doctor`'s reminder count does not
  quietly absorb them.
- `doctor` carries the after-the-fact half: **work-without-story** warns when the
  project tree is dirty and no story is in progress. It is the only seam that
  sees Bash-mediated writes, which bypass hook path extraction entirely.

- **`follow`** moves a story by its pull request: the one its
  `external_refs.pr` names, or one whose description holds
  `Closes-story: <EPIC>/<story-id>`. It reads the pull requests through `gh`
  (with your own `gh` login; ProjectStore reads no token) and plans each
  change: a merge closes the story through the close gate's own computation,
  stamped at the merge, unless doctor's story checks on the closed text find
  something, and then the story waits in review, awaiting close; a review
  whose pull request was closed, put back to draft or left past
  `flow.age_days.review` goes back to in-progress. Bare, it prints the plan;
  with `--write` it reads the pull requests and the vault again and writes
  each story through the same read-again writer `move` uses. In a vault that
  is a git repository it reads `git worktree list`, `git merge-base` and
  `git cat-file` first, and leaves alone a story a linked worktree's branch
  changed.
- **The merge record** is one line under a done story's Final Summary that
  says where its code landed: `Merged: <url> …`, the line `follow` writes when
  it closes a story at a merge; `Found on <ref> …`; or
  `No merge record: <reason>`, written by a person. When the vault sets
  `merge_record_since` (`configure --set merge_record_since=<YYYY-MM-DD|now|->`),
  doctor warns on each done story closed since that day with no such line, and
  names the line to add by hand. Stories closed before the day are not checked, so
  an older vault stays quiet. The check reads only the vault's files, no git
  and no `gh`, and it never stops a close.
- **`handover`** gives one person's open stories to another:
  `handover --from <name> --to <name> --reason "<why>"`, or one story with
  `--story <EPIC>/<id>`. Open means neither done nor set aside, so planned,
  ToDo, in-progress and review stories move, awaiting close included. Bare,
  it prints the plan, with a warning when the receiver would go over their
  WIP limit; with `--write` it asks once at a terminal and writes each story
  through the same read-again writer `move` uses: the `assignee:`, the
  header's Assignee row and one Status log line,
  `assignee: <from> → <to> — handover: <why> (handover)`. The status and its
  stamp do not change. A `--to` marked left is refused. It runs no git and no
  `gh`, and it has no MCP tool. Doctor's `assignee-left` lists the open work
  of each person `flow.people[<name>].left` marks as left, and it and
  `assignee-idle` end with the `handover` command to run.
- **`assign`** names who holds one story in ToDo:
  `assign <EPIC>/<id> <name> --reason "<why>"`, or empties the assignee of a
  story in the Backlog or ToDo with `--clear`. A story elsewhere is refused:
  one in the Backlog names `move … todo`, a started one names `handover`. A
  name of the form `agent:<name>` is an agent. A name's load is its stories
  in In Progress and Review (awaiting close not counted) plus its stories in
  ToDo; an agent whose load is at its WIP limit is refused, and a person in
  the same case is warned and assigned. It writes the
  `assignee:`, the Assignee row and one line
  `assignee: <from> → <to> — <why> (assign)` through the same read-again
  writer, and moves no status, no stamp, no `updated` and no review mark.
  It is not a reservation: the plan gate still makes the person who starts
  the work its assignee. It has no MCP tool.
- **`priority`** sets one story's or one epic's priority:
  `priority story <EPIC>/<id> <p>` or `priority epic <EPIC-ID> <p>`, `<p>` being
  `p` and digits. It writes the `priority:` line and the Priority row of the
  file's table through the same read-again writer, and moves no date, no
  Status log and no review mark, as `rank` does; it then refreshes the
  derived views, since the board shows the priority. An initiative's priority
  is `initiative <id> --priority`. It has no MCP tool.
- **`groom`** is the weekly grooming pass. Every ToDo story whose age in
  status meets `flow.age_days.todo` goes back to `planned`, with one Status
  log line, `status: todo → planned — groomed: in ToDo for <n> days (groom)`,
  marked `(age read from updated)` or `(age read from created)` when its
  stamp is not trusted. It lists the one-story epics and the active epics
  against `flow.active_epics_max`, and stamps the pass in `flow.groomed_at`,
  also when nothing moved. Bare, it prints the plan; with `--write` it asks
  once at a terminal, writes each story through the read-again writer `move`
  uses, the stamp through the vault-config writer, and refreshes the views
  once. It runs no git and no `gh`, and it has no MCP tool.
  `/projectstore:groom` shows the plan, asks once, runs the write and then
  hands the one-story epics to the librarian, under an `Epic list:` prompt,
  for a merge proposal per epic. Doctor's `grooming-due` says when the next
  pass is due, and `epic-single-story` and `active-epics-over-cap` read
  `flow.active_epics_max`. `epic-idle` reads `flow.age_days.epic_idle`: it
  names an epic in progress where no story has changed status for that many
  days, counted to today. The page counts to its own date, so on a quiet
  vault only doctor sees an epic go quiet.
- **`export`** prints the vault's flow as one JSON envelope: the stories,
  the epics, each `status:` line of their Status logs, and the counts doctor
  and `flow.md` give (WIP per person, the window's weeks and totals, the cycle
  time and the epics without movement), as of the clock or `--as-of`. It
  writes nothing, runs no git, and has no MCP tool.

The division of labor: deterministic checks catch the mechanical 90% for free;
the LLM critic that `/projectstore:review` runs is saved for the judgment calls.

## Naming a session after the work it settled on

A Claude Code session has a name, and it is an **address**: live peers route to
each other by it, which is why names are arbitrated for uniqueness across a
machine. So a session named after its work is addressable by unit of work.

No plugin can set that name. The authoritative value lives in the session
process's memory behind no reachable API — writing the registry file or the
transcript record reaches neither the tab nor the arbitration, and only
desynchronises the three surfaces from each other. What a plugin can do is
compose the right name and **offer** it:

```
projectstore: this session looks like "ps-agents-statusline-v2" — /rename ps-agents-statusline-v2
```

The whole design question is **when to speak**, because an offer is an
interruption. Replaying nine recorded sessions, the obvious rule — offer on every
epic/story change — fires **137 times, 37 in the worst session**. Work moves
between a story, its epic and a sibling many times an hour; that motion is not a
change of subject.

What is stable is the **anchor**: the cluster a session's writes settle on. Seven
of nine sessions had a dominant epic holding 62–100% of their epic writes. So:

- every vault write maps to one anchor key — `epic:<ID>` for anything under an
  epic, or the document itself for an ADR, spec or research note (two of the nine
  sessions touched no epic at all, and an epic-only rule leaves those permanently
  nameless);
- an anchor **settles** at five writes and is offered;
- a challenger takes over — and is offered — only at a **ten-write lead**;
- the name is `<epic-id>-<its most-written story>`, or the document's slug;
  kebab-case, 48 characters, cut on a word boundary.

That is **12 offers across nine sessions, at most two in any one**, and six
sessions naming themselves exactly once. Re-offering is deliberate: in three
sessions the anchor moved, and the shape is a session that decides in a document
and then builds in an epic — a name that does not follow that is a name for the
first hour only.

Only **write-family calls by the main agent** count. A review session that greps
thirty files has not done work worth naming, and a subagent shares the session id
but cannot accept a name. Neither gate is visible in the fixtures — every
recorded session is an authoring session — so both are pinned by their own drives
instead.

If a live peer already holds the name it is offered as `-2`, then `-3`; a third
collision means the name is not discriminating and nothing is said. And a name
you chose yourself is never overwritten — but note that a session usually
*arrives* with a harness-assigned name, so "not the name we offered" is not
enough to infer choice: the plugin treats a name as yours only after it has made
at least one offer of its own.

**The known blind spot**: vault writes made through Bash never reach this seam,
because the input is tool-call path extraction. The consequence that matters is
not a missing name but a **wrong** one — if the bulk of a session's work went
through scripts, the anchor is computed from the visible minority. And the gap is
correlated with plugin-idiomatic behaviour: the more work goes through
`/projectstore:*` and `reconcile`, the less nameable the session becomes.

The rule is a pure fold in `lib.mjs` with no clock and no disk, so the fixture
replay and the live hook run one implementation. Its tallies are files that grow
by one byte — the count is the file size — because the shared session-state file
is an unguarded read-modify-write, and a tally incremented on every vault write
would eventually truncate the ADR-006 statusline pointer out from under an
unrelated feature.

## Initiatives above the epics

An initiative (`initiatives/<slug>.md`) records an outcome that several epics
serve and the decision taken on it. Its `status` holds the decision only:
`proposed`, `accepted`, `rejected` or `deferred`, each decision with a line
`- YYYY-MM-DD <status>: <reason>` in its Outcome section. What it is doing is
never written: `initiativeStage` in `scripts/stages.mjs` reads it from the
stories of the epics that name it (in progress while one is active, done when
all of them are). An epic names its parent in one frontmatter key,
`initiative: "<slug>"`; the initiative's file does not list its epics, so the
two cannot drift. The link graph draws `initiative-contains` from the
initiative to each such epic, and doctor's `initiative-links`,
`initiative-status` and `initiative-decision` checks (`scripts/initiative.mjs`)
report a link that names nothing, a status outside the four, and a decision
without its epic or its Outcome line.

Two CLI verbs write them (`scripts/initiative-verbs.mjs`), while the slash
commands of the same names create. `initiative <id> accepted|rejected|deferred
--reason "<why>"` sets the status and the header's Status row and appends the
dated line to Outcome; `accepted` needs an epic that names the initiative
first. `initiative <id> --title|--owner|--priority` edits those fields, and a
new title keeps the file name. `epic <EPIC-ID> --initiative <id>` sets the
epic's `initiative:` and an Initiative row that links to the file, and
`--initiative ""` removes both. Bare, each prints the plan; with `--write`
it asks at a terminal, writes through the same read-again writer `move` uses,
and refreshes the derived views, as `move` does. They have no MCP tool.

`create initiative|epic|story` writes a new one outside a session
(`scripts/item-verbs.mjs`): the file `draft.mjs` renders for the agent
command of the same kind, with the fields its options name, through
`createFileExclusive`, so an existing file is never replaced. A story's row
goes into its epic's Stories table through the same add as `epic-row --add`,
and the derived views are refreshed. Anyone may run it, an agent too, so the
file carries `written_by_verb: "create <instant>"` beside `review_status:
pending`. The story gates print the marked files (`marked`: the story, its
epic and the epic's initiative on a plan) and the story command reviews each
first; `/projectstore:review` then runs `reviewed <path> --write`, the one
writer that clears the mark. Doctor's `verb-mark` lists each open mark, and
`follow` names a marked story it closes. Neither verb has an MCP tool.

An optional `rank` key orders the open work by hand, apart from priority: the
open stories of one epic, the epics of one initiative, and the epics of no
initiative. One comparator, `siblingOrder` in `scripts/rank.mjs`, sorts a
group: ranked members first by value, then a story's column (Review, In
Progress, ToDo, Backlog), priority and title, then the id. With no `rank` in
the vault that is the backlog tree's old order. The `rank` verb
(`scripts/rank-verb.mjs`) moves an item `--before` or `--after` a sibling, or
`--first` or `--last`, and writes only the `rank:` line of each file whose
value changes, with steps of 1048576 so a move rarely writes more than one
file. It moves no `updated` date, footer or Status log, sets no review mark,
and refreshes no derived view: kanban, the graph, the code map and `next` do
not read `rank`. Each file is judged again on its bytes at the time of the
write, and a failed write puts back the files already written. Doctor's
`rank-tie` (info) names members of one group that share a value. The verb has
no MCP tool.

## The epic ↔ code mapping

Epics and stories carry a `code_refs` frontmatter list — the paths that feature
actually owns in the codebase (`["src/auth/", "adapters/csv/"]`). The
`/projectstore:codemap` command (`codemap set`) and a story's close write
them, each behind its approval: the close adds the files of the story's pull
request (the `close-refs` verb reads them through `gh`; the reviewer's last
`code_refs:` line, then the commits since the story started, are the
fallbacks) and widens its epic's footprint (`status-change.mjs epic-refs`).
The `planner` agent reads them to keep new epics consistent with how old ones
landed, and `code-map.md` is the generated overview. Doctor checks refs status-aware:
`planned` work may point at code that doesn't exist yet; `in-progress`/`done`
refs must resolve.
