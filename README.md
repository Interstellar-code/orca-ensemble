<p align="center"><img src="assets/logo.png" width="128" alt="Conductor logo: an ivory baton and two gold strokes on a dark rounded square"></p>

# Conductor for Orca

![Run report of a real team run: the five members and their agents, the plan and signals, and the live data flow from the lead and members to the brief, task board, plan approval, team board and file claims](assets/images/run-report.png)

---

**Conductor** runs a request with a team of coding agents in [Orca](https://github.com/stablyai/orca). A **lead** agent talks to you; **members** run in their own Orca terminals, each on its own agent CLI and model (Claude, Codex, Gemini, OpenCode, …). The lead works in one of two collaboration modes, or picks one per request:

| Mode | Pattern | How it goes |
| --- | --- | --- |
| **Team** | MA-08, shared board | Intake with you first (the lead restates the request and asks), then a brief and a task plan you confirm. Members share a task board (dependencies, atomic claims, the plugin hands ready tasks to idle members), post on a team board (questions, findings, answers), claim the files they edit, optionally get their plans approved, and review each other's done tasks in a review round. |
| **Delegation** | MA-04, orchestrator–workers | The lead splits the request into self-contained packets, one per role; each member works alone in its own context and reports only to the lead, who sums up. |
| **Auto** | | The lead picks team or delegation per request; the first run fixes the session to that mode. |
| **None** | | No members: the lead works alone. |

Everything the team does is recorded as a **data flow**: who wrote into which part of the mode (the brief, the task board, plan approval, the board, file claims; or the split, the sub-agent contexts, the reports and the summary) and what each part handed to whom. The plugin shows it live.

### Planned: Software Factory (designs)

The next milestone turns Conductor into a software factory: issues and ideas come in, the conductor routes each one through a workstream of team stages, and stops at the gates that need you. These are designs from the design canvas, not shipped features; the [roadmap](docs/designs/project/RoadmapFeatures.dc.html) tracks what is built.

**Factory overview**: intake, the conductor, the teams per workstream, and what waits on you:

![Software factory overview design: GitHub and manual intake, the conductor with its Orca automation, team stages grouped by workstream, and the items waiting on you](assets/images/factory-overview.png)

**Runs**: every team run with its run report, data flow, brief, task board, team board and file claims:

![Software factory Runs tab design: a list of live runs by team and stage, and the selected run's report with its data flow](assets/images/factory-runs.png)

**Workstreams**: each workstream as a flow of team stages, decisions and approval gates:

![Software factory Workstreams tab design: a canvas of team stages joined by yes/no decisions and approval gates](assets/images/factory-workstreams.png)

**Sidebar and panel**: the factory at a glance next to your code, and the Session tab with a brief waiting for your confirmation:

<p><img src="assets/images/sidebar-overview-tab.png" width="320" alt="Sidebar Overview tab design: intake, in-flight, shipped and escalation counts, items waiting on you, live teams by group and recent activity"> <img src="assets/images/panel-session-tab.png" width="320" alt="Panel Session tab design: the lead, the collaboration mode, a brief waiting for confirmation, members and data-flow cards"></p>

More designs (every factory tab, the sidebar tabs, the design system and the roadmap) are in [assets/images](assets/images).

### What you get in Orca

- **Conductor panel** (right sidebar, robot icon): the scoped lists show the focused repository, including all its worktrees. Turn on **All projects** to include every repository. The panel remembers this choice when you reopen it.
  - **Approvals**: review cards oldest first with **All**, **Plans**, **UI** and **Escalations**. Waiting on you counts actionable briefs, plan, release and other gates, escalations, decisions and routes. The **UI** filter is reserved for a later feature. Use the actions on each card: confirm a brief, approve or send back with a note, retry or take over, answer a decision, or pick a route. After **Take over**, use **Open in editor** or **Copy path**. When offered, you can **Undo** until the next block starts. **Coming up** shows later approvals.
  - **Terminal approval requests** appear above the Approvals queue, regardless of project scope, and do not count as waiting cards. Select the **Terminal request** badge from any tab to see what the terminal asks to do, the code and its expiry, or choose **Deny**.
  - **Runs**: use **Start a run** to start a team or adopt an agent already running here. Choose a team file or preset, the mode, and this workspace or a **new worktree**. The pinned lead under **This workspace** shows the brief, mode and members; click a member to show its terminal or open the full run report.
- **Teams**: the project's team files (open one in the team editor), create a team, **plan a team with AI** (an agent reads the project, checks which agent CLIs you have and writes the team file), and the presets (edit one in the team editor, copy one to the project, rename or delete it). The list follows the files: after you save a team in the editor, a renamed team shows here within a few seconds, and the refresh button reads the files again right away. The eight built-in presets (see **Preset teams** below) are in the list from the start.
  - **History**: browse closed runs in 50-row pages, retry failed loads, and open run reports. When more than 80 closed runs exist, older runs move to the archive and show a muted **Archived** tag next to their outcome. Their reports are read-only.
- **Team editor**: `.conductor/teams/*.team.json` files open in a visual editor (Orca's Source view still shows the JSON): mode cards, the lead's agent/model/effort, fixed roles (folders, instructions) and the candidate pool (described by what each is good at and must not do), inline validation, undo/redo, **Save** (⌘S), **Save as preset**, **Start a session**. Edits reach Orca as you type; the file changes when you save it in Orca.
  - **Chat or terminal**: for an agent Orca can open as a chat, each runtime (lead, role, candidate) has an **Opens as** choice: **Chat (GUI)**, Orca's own chat client, or **Terminal (CLI)**. claude, codex, grok, cursor, kimi and copilot default to a chat; pi and opencode default to a terminal, because a pi chat starts and stays idle on Orca 1.4.261; dsh (DeepSeek Harness) also starts in a terminal, and a dsh member with a model is started as its chat, the only place Orca passes dsh a model. Where Orca refuses a chat, the agent starts in a terminal instead and the run says so. A chat has no PATH from the launch hook, so its first message carries the `agent-team` command's full path, and the plugin's messages reach it as Orca mail.
  - **A model Orca won't pass**: when an agent can't take a model at launch (zcode, or dsh in a terminal), the plugin retries where the model works or without it, and the run says that the agent runs its own configured model instead.
  - **Models from Orca**: each model list offers the models Orca's own model picker shows for that agent, the ones of the account or gateway it runs on, with each model's name (for example `group/auto-claude-opus[1m]` · Claude Opus). The effort list follows the chosen model (Codex models that take `ultra` offer it). When Orca has no list for an agent yet, opening the list asks Orca to make one, as its picker does; an agent Orca can't list (not installed or signed in) keeps the plugin's suggestions, and the list says where it came from. Any model id can still be typed.
  - **pi models**: Orca passes pi only a `provider/id` model (`pi --list-models` lists them, with the provider). One provider's model can be written bare (`deepseek-v4.1-flash`) and is completed at start; the editor warns and names the choices otherwise. On an Orca that can't give pi a model at launch (before 1.4.261), a pi member starts in a terminal and the plugin adds pi's own `--model` and `--thinking` to its command line.
- **Run report**: a full-width tab per run: the data-flow diagram, members, a Kanban task board, the brief, plans, a chat-like team board with read progress, file claims; for delegation the split, sub-agent contexts, reports and summary.
- **`@team` in Orca's own new agent**: start any agent in terminal mode with a first prompt such as

  ```
  @team web auto
  Add a dark mode toggle to the settings page
  ```

  and it becomes the lead of the team `web` (a team file or preset name; optional when the project has one team), in the given mode (optional). Turn it off in Settings → Plugins → Conductor.
- **Status bar**: active runs, working members and briefs waiting for you; click to open the latest run report.

#### Sidebar preview with sample data

Build the panel and local harness:

```sh
npm run build
node dev/build-harness.mjs
node dev/build-teams-harness.mjs
```

Open `dev/panel-harness.html?sidebar=runs` in a browser. **Factory runs** and **All runs** show scoped active runs below the pin. **Ended today** counts runs that closed since local midnight, including the pinned run if it closed today, and shows up to 50. **Teams** and **History** are under **More**. **Overview** and **Inbox** are placeholders. To preview Approvals, add `&approvals=worker:factory` for worker fixtures or `&approvals=design:sidebar` for design examples, including a UI-check card. The harness does not take live Orca actions.

### Drive it from other agents (`orca-conductor`)

Any agent or shell on the same host, inside Orca or not, can run tasks through a team with `orca-conductor`. Run **Conductor: Install the orca-conductor command** in Orca's command palette: it writes `~/.local/bin/orca-conductor`. The launcher follows the active Conductor installation after updates.

```sh
orca-conductor projects                                   # Orca's projects, their teams, the presets
orca-conductor presets                                    # the preset teams: lead, roles, candidates, mode
orca-conductor start ~/code/app --team web "Add a dark mode toggle to the settings page" --wait
orca-conductor start ~/code/app --preset "Fast pair" "Fix the flaky login test"
orca-conductor wait <lead>          # until the lead replies, a brief waits for confirmation, or it needs a permission
orca-conductor say <lead> "Keep the toggle in Appearance"     # answer the lead, as the person
orca-conductor confirm <lead>       # confirm a legacy non-factory team-mode brief
orca-conductor approve <plan> [--phase <k>] [--entry <ref>] [--ttl <4h>] [--project <id|path>]
orca-conductor approve --list [--project <id|path>]
orca-conductor revoke <id> [--project <id|path>] | undo <id> [--project <id|path>]
orca-conductor report <lead>        # the run: brief, tasks, what each member did
orca-conductor runs [--scope live|archived|all] [--status active|closed] [--outcome a,b] [--lead <id>] [--project <path>] [--limit n] [--cursor c]
orca-conductor items [--status <status>] [--kind <kind>] [--project <path>] [--limit <n>]
orca-conductor events [--limit <n>] [--item <id>] [--run <id>] [--kind <kind>] [--before <id>]
orca-conductor factory settings | pending [--project <id|path>]
orca-conductor intake add|resume|issues|send|pending|sweep|automations [--project <id|path>]
orca-conductor sessions | status <lead> | mode <lead> <mode> | end <lead>
```

`start` takes `--preset` (a preset team, by name, id or a unique start of its name; it works in any project, even one without a team file), or `--team` (a team file of the project; a preset name also works when no team file has it), plus `--mode` and `--worktree <name>` (a new worktree). Without either it uses the project's only team, else the "Default team for @team" setting; `<lead>` is the id `start` prints, and a prefix is enough. Add `--json` to any command for JSON. Sessions started this way are ordinary sessions: they show in the Conductor panel and the run report. The command needs Orca running on the same host.

`runs` lists every run on this machine, whichever lead started it, live and archived: newest first, one line per run, ending with the `--cursor` to pass for the next page. `--scope` picks live (the default), archived or all; `--status`, `--outcome`, `--lead` and `--project` filter it; `--limit` sets the page size (1 to 200, default 50). An archived run needs no file read: the list comes from the live runs in memory and the archive's index.
`items` lists the factory's work items, newest first: one line with the item's label, status, title, current stage, project and run count; it takes `--status`, `--kind`, `--project <path>` and `--limit <n>`. `events` lists the factory's event log, newest first: one line with the kind, text, detail line, item and run; it takes `--limit`, `--item <id>`, `--run <id>`, `--kind <kind>` and `--before <id>`, and a page with more events ends with a `More: orca-conductor events …` line you can run to get the next page. Neither command writes.

### Approvals queue

The queue lists owner briefs, gates, escalations, decisions and routes, oldest first. Member plans that team leads approve are shown separately; they are not owner actions. The `ui` filter is reserved for a later UI-check feature.

```sh
orca-conductor approvals [--filter all|plans|ui|escalations] [--project <id|path> | --all-projects] [--limit <n>] [--json]
orca-conductor approvals show <card-id> [--project <id|path> | --all-projects] [--json]
orca-conductor approvals approve <card-id> [--revision <r>]
orca-conductor approvals send-back <card-id> --note <text|->
orca-conductor approvals retry|take-over <card-id>
orca-conductor approvals answer <card-id> yes|no
orca-conductor approvals route <card-id> <workstream>[/<block>]
orca-conductor approvals undo
orca-conductor factory summary [--project <id|path> | --all-projects] [--json]
```

`plans` includes briefs, gates, decisions and routes; `escalations` includes escalation cards. Filters change the displayed cards, not the counts. Waiting on you counts cards with an enabled owner action; an Open-only escalation still appears in the visible escalation count. `--limit` accepts 1–200 cards. The queue also shows the last action, coming-up items and member plans. `show` prints a card's revision and available actions; `--json` returns the full view.

For these CLI reads and actions, `--project` selects a project ID or workspace path, and `--all-projects` selects all projects. With neither, the CLI uses the project containing the current directory, or all projects if it cannot resolve one. The panel instead defaults to its focused project and remembers its All projects switch.

Actions require an interactive owner terminal outside an Orca agent session: request the action, inspect the details and one-time code in the Conductor panel, then enter the code at the terminal prompt. Actions accept the same project selectors; card actions also accept `--revision <r>` to require the revision from `show`. A send-back needs a note and is available only when the gate has a changes edge; `--note -` prompts for the note. A stale or unavailable card is refused. Legacy non-factory `confirm <lead>` remains separate.

`approvals undo` applies only to the last eligible gate approval or send-back, until the next block starts; shipping is final. A release approval follows its configured graph: a team-stage target ships immediately when `gates.runReleaseStage` is false and starts that team stage when true; command and End targets follow their graph. Take over stops factory work on the item, returns its worktree path and does not change or delete its files. `factory summary` reports Intake, automation status and last runs, In flight, Shipped this week, Escalations and Waiting on you for the same CLI project scope.

### Intake (manual and GitHub label)

Work enters the factory either as a manual request or as an open GitHub issue carrying the configured factory label. The Inbox UI is not shipped yet (planned for a later milestone); use `orca-conductor` from any shell:

```sh
orca-conductor intake add "<title>" [--details <text|->] [--kind feature|bug|chore] [--goes-to conductor|<workstream>/<block>] [--open-issue] [--project <id|path>]
orca-conductor intake resume <request-id> [--project <id|path>]
orca-conductor intake add|send --outcome <id> [--project <id|path>]
orca-conductor intake issues [--filter not-in|in|all] [--search <title>] [--limit <n>] [--project <id|path>]
orca-conductor intake send <n…> [--project <id|path>]
orca-conductor intake pending [--project <id|path>]
orca-conductor intake sweep [--project <id|path>]
orca-conductor intake automations [--create] [--project <id|path>]
orca-conductor factory pending [--project <id|path>]
```

- **`intake add` / `intake resume`**: queues a manual request and prints its durable request id (`I` + 8 hex characters). `--details -` reads details from stdin; `--kind` defaults to `feature`; `--goes-to` accepts `conductor` or `<workstream>/<block>` (ids, or case-insensitive titles resolved to ids). With `--open-issue`, the request identity and original fields are persisted before creating the GitHub issue with the factory label; if creation is interrupted or fails, `intake resume <request-id>` resumes the same request in the same project without creating a second issue or accepting replacement fields. Use `intake add --outcome <id>` or `intake send --outcome <id>` to look up a durable operation outcome without resubmitting it.
- **`intake issues`**: lists open issues in the project's repository (`not-in-factory`, `next-sweep`, or `in-factory` with item id, status, and stage) with `--filter`, `--search`, and `--limit`. Counts (`notIn`, `in`, `all`) and title search cover every open issue across all pages before applying `--limit`. Read-only.
- **`intake send <n…>`**: adds the factory label to open issues (creating the label if absent, up to 50 issue numbers per call) and reports per-issue results (`labelled`, `already`, `not-open`, `not-found`, or `error`). It never removes labels or edits or closes issues.
- **`intake pending` / `factory pending`**: exhaust GitHub label pagination and report deduplicated pending counts (and Inbox lists for `intake pending`, plus blocked work separately). `factory pending` is the counts-only precheck used by automations. Both are read-only except for a deduplicated `sweep-ran` error event when a precheck fails. They show what is waiting, not what already happened: a request the sweep has already claimed is no longer listed, so neither command can tell you whether an earlier `intake add` or `intake send` committed. Use the `--outcome` lookup with the original operation ID for that.
- **`intake sweep`**: runs one intake sweep for the selected project: it discovers eligible intake, creates the item, routes it (the target stored on the item when it has one, otherwise the rule table) and records the route event. A claim only completes once that route receipt is acknowledged, so a routing failure leaves the work claimed and it is retried instead of lost. The worker runs the same sweep on its own for every project, so this is the manual entry point to the same path. It stays fail-closed: with both intake sources off, or with a routing receipt port that is not wired, the sweep only finishes work that is already committed (evidence-backed audit-only reconciliation) and never creates a new item. It then reports `skipped: "intake-off"` (both sources off) or `skipped: "receipt-unwired"` (sources on, routing not wired) and exits `4`, but only when there is no such audit work either; with committed work to reconcile it exits `0`, and `1` if that reconciliation or the routing failed.

**Exit codes (`orca-conductor`):**

| Code | Meaning |
| --- | --- |
| `0` | Success; for `intake pending` and `factory pending`, actionable work is waiting. |
| `1` | Error (`gh` missing or unauthenticated, no repository, network/rate-limit failure, damaged state, busy lock, invalid input, or partial sweep/send error). |
| `2` | Orca with the Conductor plugin is not running. |
| `3` | The plugin stopped answering during the command. The outcome of an `intake add` or `intake send` is then unknown: the command prints the original `attemptId` or `sendId` and a read-only `--outcome` command to look it up, in the same project and socket. Do not resubmit — a second `add` would create a second issue. |
| `4` | No work or skipped: nothing waiting, valid factory pause, intake off, or another sweep is already running. |

**GitHub CLI (`gh`) requirement.** GitHub intake calls `gh` with argument arrays (never through a shell), locating it via `ORCA_CONDUCTOR_GH`, then `PATH`, then `/opt/homebrew/bin` and `/usr/local/bin`. `gh` must be installed and logged in (`gh auth login`). Missing `gh`, missing authentication, missing repository configuration, network/rate-limit errors, and rejected labels stay distinct failures and are never reported as "no work" (exit 4): `intake issues`, `intake send` and `intake add --open-issue` exit `1` with the cause named, and `intake pending` / `factory pending` exit `1` when a GitHub failure leaves no actionable work of their own. When known actionable local work still waits, the pending commands exit `0` and report the GitHub error alongside it.

**Settings in `.conductor/factory.json`.** Read from the project's root checkout (not a stage worktree):

- `intake.manual.enabled` (default `true`): enable or disable manual intake.
- `intake.github.enabled` (default `true`): enable or disable GitHub label intake. Manual-only projects with no `intake.github.repository` should set this to `false`; otherwise `intake pending` and `factory pending` report a `no-repository` error (exit `1`) when nothing is queued.
- `intake.github.label` (default `"factory"`): label that marks an issue for the factory.
- `intake.github.repository` (default `null`): `owner/repository` for GitHub intake.
- `intake.sweepMinutes` (default `5`, range `1`–`60`): how often the worker sweeps each project on its own, in minutes. The same interval is what the `intake automations` specification asks for.
- `gates.planApproval`, `gates.reworkLimit`, `gates.escalateAfterHours`, `gates.runReleaseStage`: the gate and guardrail settings, listed under [Gates, limits, and pause](#gates-limits-and-pause).

Pause state is stored separately per project in `~/.orca-conductor/factory-state.json`. While paused, `intake pending`, `factory pending`, and `intake sweep` exit `4` ("The factory is paused, so the sweep waits."), while `intake add` and `intake send` still work. Corrupt or unreadable pause or settings state fails closed with exit `1`.

**Automations (`Intake sweep` and `GitHub label trigger`).** Both automations come from one specification produced by `orca-conductor intake automations`:

1. **Worker creation (`orca-conductor intake automations --create`)**: asks the worker to create the automations through Orca when the host supports worker creation.
2. **Owner setup (`orca-conductor intake automations`, read-only)**: checks existing automations and prints S0-verified owner installation commands or exact Orca UI steps (with absolute executable path, project, repository, and cadence) when verified. Where S0 has not verified a working worker or owner installation path, the command explicitly reports setup as **unverified** rather than printing an unverified fallback.

### Gates, limits, and pause

A `gate` block parks an item for you to decide. Its states are:

| State | What it means |
| --- | --- |
| `waiting` | The item is `needs` and waits at that gate. |
| `approved` | You approved it; the item follows the gate's approved edge. |
| `sent-back` | You sent it back along the gate's changes edge. |
| `escalated` | The gate timed out. The item's status is `escalated` (the item view shows `timed-out`), it is still at that gate, and you can still approve or send it back. |
| `skipped` | Plan approval is switched off, so the gate was passed automatically. |

A gate that waits past its `timeoutHours` escalates: it never approves on its own, and no approval is recorded unless you grant one. Escalation never kills the work — the item stays where it is, and the team keeps running.

Approving a **release**-purpose gate ships the item only when its approved target is a team stage and `gates.runReleaseStage` is `false`. Any other approved target follows its own edge: Support's Release gate goes on to `End`, and a custom Release edge to a command runs that command. With `gates.runReleaseStage` set to `true`, the Release team stage runs first. Only the engine emits `shipped`, and only after the work actually shipped.

**Rework limit and Retry.** The rework limit counts the rounds for one workstream and block together: the entering link's `max`, else the block's `reworkMax`, else `gates.reworkLimit` (default `2`). A machine-driven loop that fails past the limit escalates the item instead of looping. **Retry** is the owner's way to run one more round: it adds exactly one extra round (shown as `extra`) on top of the base limit and says which round it starts ("Round 3, one past the limit"). A Retry needs the owner's verified authority and applies to a `rework-limit` or `command-stopped` escalation only; a stale or direct Retry is refused without changing anything.

**Escalate after.** `gates.escalateAfterHours` (default `4`, range `1`–`168`) is how long an item may sit in one stage before the engine tick escalates it once (`stage-time`). The team is not stopped, and the escalation waits for you. The stall watch and its "after 2 nudges" limit belong to a later milestone (F17) and are not part of this build.

**Pause and Resume.** `orca-conductor factory pause [--project <id|path>]` pauses one project; `orca-conductor factory status [--project <id|path>]` shows whether it is running, since when, and how many items are held. While a project is paused, no new stage, command, decision, or intake sweep starts, and running teams finish their current stage. A labelled issue or a manual request that is waiting is not lost: the first sweep after Resume takes it. Resume is the owner's action from the Conductor panel (the CLI's `factory resume` asks for the one-time owner code).

**Gate settings in `.conductor/factory.json`.** Read from the project's root checkout, and a change applies on the next check without a restart:

- `gates.planApproval` (default `true`): when `false`, a gate whose `purpose` is `plan` is skipped automatically and records a `gate-skipped` event naming this setting. A `release` or `review` gate, or a gate with no `purpose`, ignores this switch.
- `gates.reworkLimit` (default `2`, range `1`–`5`): the base rework limit for blocks that set neither a link `max` nor a block `reworkMax`.
- `gates.escalateAfterHours` (default `4`, range `1`–`168`): how long an item may sit in one stage before it is escalated.
- `gates.runReleaseStage` (default `false`): when `false`, an approved release gate whose target is a team stage ships directly instead of running that stage.

Merge and release, and one item per worktree, are always on.

### Routing rules

Routing decides where an item enters the factory. Three paths, in order: a target you picked yourself or that is already stored on the item, then the first matching rule in the rule table, then the configured fallback when no rule matches. The table lives in `routing.rules` in `.conductor/factory.json` and is read from the project's root checkout on every routing call, so an edit applies at once.

**How a rule matches.** A rule pairs a `when` condition with a `goesTo` target. Inside one field the values are alternatives: `labels: ["bug", "crash"]` matches an item carrying either label. Across fields all of them must hold: `labels: ["ui"]` and `kinds: ["bug"]` matches only a bug carrying the `ui` label. Labels match on the whole label, trimmed and case-insensitive, so `Bug ` matches `bug` and `debug` does not. `filesUnder` matches a path the item's text mentions when it sits under that directory, so `src/ui/` matches `src/ui/panel/a.tsx` but not `src/uix/a.ts`.

**First match wins.** Rules are tried in the order they appear in the table, and the first active rule that matches decides. A rule whose workstream has no flow file, or a flow that fails validation, is inactive: it is skipped and never hides a later rule that does match.

**An explicit target wins.** A target you picked yourself is used as given and the table is not consulted. Automatic intake uses the target stored on the item when it has one; `--auto` ignores that stored target and forces the table. Routing records the entry — the workstream and the stage the item enters at — and the workstream engine runs the item from there; routing itself starts nothing.

**The default table.**

| When | Goes to | First stage |
| --- | --- | --- |
| label: bug | Support | Triage |
| label: feature or enhancement | Development | Planning |
| label: documentation | Docs | Write |
| kind: bug | Support | Triage |
| kind: feature | Development | Planning |

A manual request ("Conductor decides") runs the same table: it carries no labels, so the kind rules decide — a feature goes to Planning and a bug to Triage. A chore matches nothing and waits for you.

**The Route decision.** Support's preset flow starts with a decision that asks which kind of bug it is, and that decision is rule-driven: a `ui` label or a file under `src/ui/` means UI, everything else means code. **Yes is code** (the item continues to Triage) and **no is UI** (it goes to UI fix). An item with no signal at all answers yes and goes to Triage instead of waiting for you. A rule route enters Support at its Start block, so the item reaches that decision; a pick of Support › Triage enters at Triage and skips it. The engine evaluates the decision when it runs the item — the "First stage" column in the table above only names the first team stage the flow reaches from the entry, it does not run it. A custom rule table or a changed fallback can change any of these outcomes.

**When nothing matches.** The `route` decision point's fallback (`decisions.route.fallback` in `factory.json`, default `send-to-owner`) decides what happens next: the item stays in the Inbox as **needs** with the reason "No routing rule matched" until you pick a target for it, or it is **escalated** with the same code. An item that cannot be routed at all — no project, an unknown workstream, a flow that fails validation, or a block that is not in the flow — is escalated, with the reason recorded on the item.

**Rules are edited in Settings, not from the shell.** The table is edited in the Conductor panel under Settings → Intake, a screen planned for a later milestone (as the Inbox is): there is no `routing add`, `routing remove` or `routing move` command, and the CLI can only read and test the table. Until that screen ships, edit `routing.rules` in `.conductor/factory.json` directly.

```sh
orca-conductor routing list [--project <id|path> | --all-projects]
orca-conductor routing test [--label <a,b>] [--kind feature|bug|chore] [--files <p,q>] [--project <id|path>]
orca-conductor intake route <id> <workstream>[/<block>] | --auto [--project <id|path>]
```

- **`routing list`**: prints the project's rules with their workstream, first stage and the fallback, and marks a rule whose workstream has no flow as inactive.
- **`routing test`**: evaluates the table against the facts you give and prints the outcome, so you can check a rule before you trust it. Read-only.
- **`intake route`**: routes one item, to the target you name (ids, or case-insensitive titles such as `Support/Triage`) or, with `--auto`, to whatever the table decides. It needs a verified owner: run it in an interactive owner terminal and enter the one-time code shown in the Conductor panel. The generic API and socket refuse routing overrides.

### Import a plan

A team can start from a written plan instead of a lead's own brief. A plan is one Markdown file in the [conductor-plan v1 template](./docs/plans/conductor-plan-template.md). Both import paths validate it the same way, so the same file becomes the same brief and the same task board.

```sh
orca-conductor start ~/code/app --plan docs/plans/dark-mode.md            # a single-phase plan
orca-conductor start ~/code/app --plan docs/plans/dark-mode.md --phase 2  # one phase of a multi-phase plan
```

`start --plan` runs against an existing, named workspace and refuses `--worktree`, `--team` and `--preset`: the plan names its team, and the same bytes are what the run is bound to. A multi-phase plan requires `--phase <k>`; a later phase also requires `--entry <ref>`, a commit already in the workspace's `HEAD` history that proves the earlier phase's tasks are done. The default request is "Run the imported plan."

A lead that has to write the plan itself prints the template and fills it in, then imports the saved file:

```sh
agent-team plan '{"action":"template"}'                       # the template, to write docs/plans/<name>.md
agent-team plan '{"path":"docs/plans/dark-mode.md"}'           # import it into this lead's session
agent-team plan '{"path":"docs/plans/dark-mode.md","phase":2,"entry":"<commit>"}'
```

The import records the brief and the task plan; the lead shows them, the owner confirms, and `agent-team kickoff` starts the run. The lead never retypes an imported plan with `agent-team brief`.

**Phases.** A plan holds one `## Tasks` list, or one `## Phases` list with a team and an `Entry`/`Exit` pair per phase. Each phase is one confirmed run and one team; task numbers are global across the plan, and each phase brings only its own tasks to the board, renumbered from 1 with the global number in each task's detail. Nothing advances to the next phase automatically: its run starts with `--plan`/`plan` and an `--entry` that names the finished work.

**The review gate.** `Review: egm-required` (forced for a multi-phase plan or for any task that touches a shared contract file or a path containing `approval`) imports only with a passing `egm` and `readiness` verdict whose recorded digest is the exact digest of the plan bytes. A verdict for older bytes does not count, and a blocker or major finding must be resolved first.

**Stops and refusals.** A risk at level 5 makes the lead stop before dispatching the affected task and ask the owner for risk-specific approval; kickoff confirmation alone is not that approval. A selected phase that an open question still blocks is refused before anything starts, naming the question; a question about another phase, or an advisory one, does not block. `Status:` in the plan is informational: it is never authorization, and only the owner's confirmation starts the run.

**What a run records.** An imported run keeps where the plan came from (path, digest, phase, source) and a set of planning signals recorded as the run changes: tasks seeded and added, send-backs and their feedback, plan returns, drops, reassigns, role changes, stalls and rounds. The run detail carries both for live and archived runs; a run without them has them as null, which means "not recorded" and never zero.

### Approval records

A plan run can be pre-approved with a signed, single-use approval record instead of confirming in chat. The Conductor panel is the primary route: click **Approve plan** on a pending plan brief to grant a record bound to that exact Orca project, plan path, phase and SHA-256 plan digest.

**Terminal route.** Owners working from an interactive terminal outside an Orca agent session can grant or withdraw records:

```sh
orca-conductor approve docs/plans/dark-mode.md --phase 1 --ttl 4h --project <id|path>
orca-conductor approve --list [--project <id|path>]
orca-conductor undo <id> [--project <id|path>]
orca-conductor revoke <id> [--project <id|path>]
```

Every terminal owner mutation opens a frozen request on the worker and prompts on the TTY for a six-digit one-time code shown only in Conductor's verified panel (valid for 120 seconds, three attempts, held in memory only and never written to disk, logs or events). Redemption sends only the request ID and code; altered payloads are refused. Five wrong codes in a row, across all requests, lock owner requests for 30 seconds (doubling up to 15 minutes) and drop every open request; at most four requests can be open and ten opened per five minutes (`GRANT_RATE_LIMITED`). The code is the owner's proof, so this limit is part of the boundary. Running without a TTY or with any Orca agent environment marker stops with `GRANT_FORBIDDEN`.

**Single use, expiry and fail-closed checks.** A `plan` record is consumed once at kickoff (recorded as `approvalId` on the run) and cannot be replayed. Direct `plan` (and dormant `brief`) grants expire after 24 hours by default (up to 7 days with `--ttl`; gate-issued plan grants receive 7 days). `gate` records have no clock expiry and stay valid only while the named gate visit remains open. Editing the plan by one byte, changing path or phase, revoking, letting it expire, or tampering with a record or store fails closed with a typed error and an `approval-refused` event — never falling back to chat confirmation. `Status: approved` in a plan header is never authorization. Unconsumed grants can be withdrawn with `undo` or `revoke`; consumed grants remain immutable (`APPROVAL_USED`).

**Legacy confirmation vs. verified brief card.** Only legacy non-factory `confirmBrief` and `orca-conductor confirm <lead>` remain unauthenticated for backwards compatibility with existing non-factory sessions. The verified `confirmBriefCard` owner action is separate: it checks the expected brief revision and the non-factory predicate inside the session index's serialized mutation (`Store.updateIndex`), then reports whether the confirmation was saved, notified or started, and does not activate dormant `brief` records. It uses the same verified request-and-code channel; the CLI verb that approves a brief card arrives with the Approvals queue, so today a brief is confirmed from the panel.

**Using a granted approval.** Granting alone starts nothing: the run still begins at kickoff. For an ordinary launch the owner hands the approval ID to the lead, which passes it to `agent-team kickoff` as `approvalId`; the worker then consumes that exact record, binds it to the run and refuses a second use. `orca-conductor approve --list` shows the record IDs of the selected project.

**Storage and residual risk.** Records are stored one per file in `~/.orca-conductor/<namespace>/approvals/<id>.json` (`0700` folder, `0600` files) with an HMAC key in `approvals.key` (`0600`) and a durable terminal transition journal in `approval-transitions/`. Nothing about approvals is written to a project checkout or `.conductor/`. All owner actions live in a panel-only registry outside `createApi`, `ClientDeps` and `agent-team`, requiring Conductor's own panel contribution (`caller.contributionId`). Because agents run on the same host as the same OS user, same-OS-user access to the state directory or key, host compromise, or a process driving the Orca UI as the owner is an accepted residual risk.

### How it works

Orca plugins can't give agents new tools, so Conductor puts `agent-team` on the PATH of agents Orca starts (an `agent.launch.before` hook). The lead runs `agent-team status`, `agent-team delegate '<json>'`, `agent-team brief`, `agent-team kickoff`, `agent-team wait`, …; members run `agent-team read`, `task`, `post`, `claim`, `report`. The worker knows the caller by its Orca terminal (`ORCA_TERMINAL_HANDLE`) or chat session (`ORCA_AGENT_SESSION_ID`). Antigravity and Hermes chats share one tool process, so Conductor starts those agents in a terminal; from such a chat, `agent-team` asks Orca who the caller is (`orca status --json`) and says so when Orca can't tell. On Unix both CLIs connect only to sockets owned by the caller, normally under `~/.orca-conductor` or in a private folder under `/tmp` if the path is too long. On Windows the worker uses a named pipe. `agent-team help [command]` lists the commands and their JSON fields.

- Members start with `orca agent launch` (a chat or a terminal, the role's model and effort) in the lead's checkout; the launch hook ties each launch to its terminal and gives Claude its standing instructions as an appended system prompt (other agents get them in their first message).
- Messages to idle agents are typed with `orca terminal send`, never into an agent mid-turn. Messages to a busy agent arrive in the output of its next `agent-team` command.
- The lead never waits in a command for its members: after handing out work it ends its turn, so its terminal or chat stays free while they work. The plugin messages it when it is needed: every member of a delegation batch has reported, a team round has finished, a plan waits for approval, a member writes to it, or a member waits for you on a permission prompt (it then tells you which one). `agent-team wait` returns at once with what has come in; a notice the lead was too busy for is sent when its turn ends, or by the minute sweep.
- A member whose turn ends while it still holds a team-mode task (it waits for another member, or for a background command) keeps the task, and its last reply goes on the board as an update, not as "done". The plugin reminds it twice; after that the lead hears which task is still held and wakes the member or gives the task to someone else. The review round starts only once every task is done. `agent-team board '{"task":"T1"}'` (members: `agent-team read`) shows one task in full, with its whole result.
- Turn ends come from Orca's agent status and, for Claude, its session transcript (`stop_reason: end_turn`), so an agent's idle status while it starts up is not taken for a finished turn.
- Team mode's intake can't be skipped: `agent-team kickoff` needs your own words confirming the brief, found in the lead's Claude transcript, in its chat (any agent's, read with `orca agent read`) or on its screen after the brief was recorded, or your **Confirm** in the panel. Orca mail never counts as your confirmation.
- State lives under `~/.orca-conductor/`. Versions installed by Orca share a run store, so ordinary Conductor updates preserve existing Conductor runs and their agents can still reach the worker. Development checkouts have separate state. Team files still live in `.conductor/teams/*.team.json`; `.conductor/runs/*.team-run.json` are local report links, not run records.
- **Work items and the event log** live in that same namespace folder, beside the runs and the archive: one file per work item under `items/`, and the factory event log under `events/`, one JSON Lines file per month (`events/<yyyy-mm>.jsonl`). Conductor writes both under a `work.lock` directory in the same namespace, so two installed versions sharing it never write at once; reads never wait for it. The lock assumes Conductor is the only writer in that private folder: it checks that the lock is still its own before removing it, but the check and the removal are separate steps, so a folder moved or replaced by hand between them is not detected, and on a filesystem that reports no file identity (inode 0) the lock is left in place for the manual recovery below. `orca-conductor items` and `orca-conductor events` read them.
- **If a write was interrupted** (the machine lost power or the worker was killed mid-write), `work.lock` can be left behind, and later writes then wait about 80 ms and fail with a message naming that lock. Conductor never removes a stale lock by itself. To clear it: make sure no Conductor worker is running against that namespace, then delete the `work.lock` directory inside it. The namespace folder is `~/.orca-conductor/<folder>`: the one the worker's ready log names after `data `, where `<folder>` is a short hash of the plugin folder's path (`sha256` of it, first 12 hex characters). Every version Orca installs shares it, because the installed versions hash their common parent folder, not each version folder.
- **Run outcomes, end time and archive.** When a run ends, the plugin records `endedAt`, why it ended (`lead-closed`, `replaced` when a new run closes the previous one, or `lead-gone` when the lead's terminal or workspace is gone and members are idle) and a derived outcome (`done`, `partial`, `failed`, or `cancelled`) from the task board. The lead can override the outcome in `agent-team close` by passing `outcome` with a required `note`; the run keeps both the override and the derived outcome. Closed runs past the newest 80 move from `runs/` into `archive/` with an `archive/index.json` index instead of being deleted; archived runs stay read-only on disk and are never deleted by the plugin.

**Native delegation.** When the lead runs `agent-team delegate` or `kickoff`, the plugin has that command run `orca agent launch` in the lead's own shell, so Orca treats the lead as the one delegating: each member shows in the lead's chat as **Handed off to agent**, exactly as when an agent in Orca launches another one itself. In delegation mode each task is also an Orca task assigned to its member (`orchestration task-create` and `dispatch`, without injecting another turn); when the member runs `agent-team report`, the plugin sends Orca's `worker_done` from the member's own shell, so the result shows in the lead's chat as **Update from worker** and Orca settles the task. Team-mode members work many turns (claims, reviews, mentions) and are tracked by the plugin. On an older Orca without `orca orchestration`, the plugin launches and reads members itself.

**Permissions.** A member the plugin starts in a terminal runs with full access (`--dangerously-skip-permissions` for Claude, `--dangerously-bypass-approvals-and-sandbox` for Codex, the same arguments Orca's own Full access uses), so delegated work never waits on a prompt. A chat's permission is Orca's per-agent setting (Settings → Agents), which a launch can't change: set the agents you delegate to as chats to **Full access** there, or choose **Terminal (CLI)** for them in the team.

**Model lists.** Orca gives plugins no method for its model lists, so the worker asks Orca's own CLI: `orca agent models --agent <id>` (Orca 1.4.288+), run like any other Orca command. The plugin reads no file of Orca's and no token. On an older Orca the command does not exist, and the editor quietly falls back to the plugin's suggestions (and to pi or omp's own list).

**Agents.** claude, codex, omp and grok open as chats by default; pi always runs in a terminal (its chat starts and does nothing). omp takes its own `provider/model` ids and roles; the team editor lists their models from Orca, like every agent's. When Orca has no list for omp or pi, it asks the agent itself: `omp models --json` (OMP 19; `omp --list-models` before it) and `pi --list-models`.

### Requirements

- **Orca 1.4.259 or later** (plugin host API 1.9). Older Orca can't load this plugin.
- Node.js on the PATH for the `agent-team` command (Orca's bundled runtime is used as a fallback).
- Agents in **terminal mode**. Orca's Chat UI sessions don't run launch hooks, so `@team` and `agent-team` work only in terminal agents; the panel always starts terminal agents.
- Local workspaces. SSH and remote Orca servers are not supported yet.
- macOS, Linux or Windows. On Windows, set Orca's terminal shell to **Git Bash**: the plugin rewrites an agent's launch command as a POSIX shell command, and `agent-team` is a shell script, so neither runs in PowerShell or cmd yet. An agent that runs its own commands in PowerShell can't use `agent-team` yet either. Agents in WSL workspaces don't get `agent-team`, and the panel doesn't start teams there.

### Install

```sh
orca plugin install https://github.com/Interstellar-code/orca-conductor
```

or Orca → Settings → Plugins → install from the Git URL above. Review and enable it: it asks for workspace, agent, terminal, notification and storage access. `dist/` is committed, so a Git install needs no build.

From a folder (development):

```sh
npm install
npm run build
orca plugin dev load .        # asks you to approve its access once
```

### Team file

```json
{
  "version": 1,
  "name": "web",
  "goal": "Ship features in the web app end to end",
  "mode": "auto",
  "lead": { "agent": "claude", "model": "opus", "effort": "high" },
  "roles": [
    { "name": "frontend", "agent": "claude", "model": "sonnet", "folders": ["web/src"], "instructions": "Builds the React UI." },
    { "name": "backend", "agent": "codex", "model": "gpt-5.5-codex", "folders": ["api"], "instructions": "Owns the HTTP API." }
  ],
  "candidates": [
    { "name": "", "agent": "gemini", "model": "gemini-2.5-flash", "notes": "Good at: quick research, reading large files\nDo not give it: changes to the API" }
  ]
}
```

Roles own stable areas; candidates are a pool the lead assigns work to by their notes (and treats "do not give it" as a hard rule). Either may be empty, not both. `model` and `effort` are optional (the CLI's defaults).

**Tabs of a team run.** A team run opens one agent tab per *role that has work*, with two defaults you can switch off in an optional `sessions` block (an older build ignores the block and opens a tab per role):

```json
"sessions": { "shareTabs": true, "lazyStart": true }
```

- `shareTabs`: fixed roles with the same `agent`, `model`, `effort` and `surface` share one tab, led by the first of them in the file. That member does the tasks of each role and gets each role's notes and folders as standing instructions; a task still shows its own role on the board, and posts to a covered role reach the shared member. Roles that differ in any of the four (for example the same model at `high` and at `medium` effort) keep separate tabs. Give a role `"ownTab": true` to keep it out of any shared tab; do this for a reviewer on the same model as the builders, or it reviews from the builders' own context. Applies to team runs; delegation keeps one member per role. The run records the sharing when it starts, so editing the team file mid-run changes the next run.
- `lazyStart`: kickoff opens only the roles that have a ready task. A role whose tasks all wait for others opens when its first task is ready, so a reviewer or docs role isn't started, and doesn't read the repository, hours before its work exists. A role no task names still opens at kickoff.

Set either to `false` to get the earlier behaviour (a tab per role, every role at kickoff).

### Preset teams

Eight preset teams ship with the plugin, so every project has them without a file of its own:

| Slug | Team | What it is for |
| --- | --- | --- |
| `plan-review` | Plan review team | Draft a plan, review it as a skeptic, and check that every finding is settled. |
| `plan-build` | Plan build team | Build an accepted plan from `docs/plans/`, with a review and a test pass. |
| `qa-live` | Live QA team | Check the change live in Orca and in the dev harnesses, and record the evidence. |
| `release` | Release team | Run the release steps in order and stop on any failure. |
| `bug-triage` | Bug triage team | Find the cause and the size of a bug. It does not fix it. |
| `bug-fix` | Bug fix team | Fix the bug the triage found, with a test that fails before the fix. |
| `ui-polish` | UI polish team | Fix UI bugs and polish against the design canvas. |
| `docs-write` | Docs team | Write or update the docs the request names, matched to the code as it is now. |

They are **seeded once into the plugin's own storage**, not into a checkout, so they are the same in every project. Seeding never overwrites what you did to one: edit a preset, rename it or delete it, and a restart leaves it as you left it. `orca-conductor presets` and the panel's **Teams** and **Start** tabs list them.

**Copy to project** writes `.conductor/teams/<slug>.team.json` (a second copy takes the first free numbered name, such as `bug-fix-2.team.json`). The copy is an ordinary team file: edit it, commit it, and it wins over the preset for that project.

### Project files: `.conductor/`

Conductor keeps a project's own files in `.conductor/`:

| Path | What it holds | Shared |
| --- | --- | --- |
| `.conductor/teams/<name>.team.json` | team definitions | yes, committed |
| `.conductor/factory.json` | factory settings | yes, committed |
| `.conductor/workstreams/<id>.flow.json` | workstream definitions | yes, committed |
| `.conductor/runs/<run>.team-run.json` | local report links | no, ignored |

There is one canonical layout. Conductor reads and writes `.conductor/` only and never falls back to `.agents/`: a checkout is either migrated or not. The new build against an unmigrated checkout finds no teams, and the old build against a migrated checkout finds none either.

Factory settings and workstream definitions are read from the Orca project's root checkout, not from a stage worktree. `factory.json` uses `"version": 1` with optional `intake`, `routing`, `gates`, `decisions`, and `commands` sections. Omitted sections use defaults, and a missing file is not created on read. `paused` is per-project worker state in `~/.orca-conductor/factory-state.json`, not a key in `factory.json`.

| `orca-conductor` command | What it does |
| --- | --- |
| `factory settings` | Show effective settings and whether the factory is Running or Paused. |
| `factory status` | Show whether the project is running or paused, since when, and how many items are held. |
| `factory pause` | Pause the project: no new stage, command, decision, or intake sweep starts, and running teams finish their current stage. |
| `factory pending` | Check actionable intake counts for the project without listing rows (exits `0`, `4`, or `1`). |
| `workstreams list` | List project workstreams with block counts and problem totals. |
| `workstreams check [<id>]` | Show validation problems for one workstream or all workstreams. |
| `workstreams presets` | List Development, Support, and Docs with their required teams and commands. |
| `workstreams install <preset> [--as <id>]` | Copy a preset into the project without overwriting an existing file. |
| `workstreams show [<id>] [--project <id\|path> \| --all-projects] [--json]` | Show stages, live item counts, running items, team usage, and flow problems. |

Each command accepts `--project <id\|path>` to select the Orca project explicitly (`workstreams show` also accepts `--all-projects` and `--json`). The CLI does not edit factory settings or overwrite workstream definitions. Preset commands are not seeded; define the required commands in `factory.json` to clear missing-command problems.

### Workstream engine and commands

Workstream files live in `.conductor/workstreams/<id>.flow.json` in the project's root checkout and are always read from there, never from a stage worktree.

- **Block kinds:** `start` (entry), `team` (runs a team stage in one worktree per item, created on the first stage and reused on later stages), `decision` (routes by rule or Plan check), `gate` (parks for owner approval or skip), `command` (runs a project command in the item's worktree), and `end` (marks the item `shipped`).
- **Exit checks:** when a `team` stage run closes, the engine evaluates `exit.by`: `checks` (lead closed with outcome `done` and every non-dropped task `done`), `lead` (the lead's close outcome), `checks-then-jev` (definite pass progresses, definite fail reworks, unclear uses the `exit` fallback), `command` (runs the named project command), or `pr-checks` (waits on PR checks and polls until pass, fail, or unclear).
- **Decisions and fallbacks:** a `decision` block evaluates its `rule` (or the real plan importer for `plancheck`); an undecided rule or a block without a rule uses `decisions.<point>.fallback` (or the point's default): `send-to-owner` (parks a decision card), `escalate`, or `hold`. `team-lead` applies to Stage exit checks only; a decision block with `by: "lead"` or a `team-lead` fallback resolves to `send-to-owner`.
- **Rework limit:** counters and extra rounds are qualified per `<workstream>/<block>`. The base limit is the entering link's `max`, else the block's `reworkMax`, else `gates.reworkLimit` (default `2`). A machine-driven loop past the limit escalates instead of looping; an owner Retry adds one extra round and one start bypass without raising the base limit. Owner gate `changes` is counted and never blocked. See [Gates, limits, and pause](#gates-limits-and-pause) for the owner's view.
- **Queue, concurrency, and pause:** at most one item is in flight per workstream at a time. Routed items queue by entry-visit time then item ID; waiting cross-workstream handoffs compete by enqueue time when destination capacity frees. While a project is paused, no new stages or commands start; Resume durably reconciles held transitions and time floors before admitting new work.
- **Release gate:** approving the Release gate means the owner merged or released the work themselves. The item ships directly only when the approved target is a team stage and `gates.runReleaseStage` is `false`; otherwise the approved edge is followed (Support's Release gate goes on to `End`, a custom edge to a command runs that command), and with `gates.runReleaseStage` set to `true` the Release team stage runs first. The factory never merges, pushes, or releases. See [Gates, limits, and pause](#gates-limits-and-pause) for the owner's view.
- **Commands:** command blocks and `command` exit checks resolve named command IDs from the project root's `.conductor/factory.json` `commands` (never from a worktree-local file) or run an inline `oneOff` line in the item's worktree in a new Orca terminal.
  - **Modes:** `check` (exit `0` follows `yes`, non-zero follows `no`) and `run` (exit `0` continues).
  - **Failure modes (`run`):** `stop` escalates with `command-stopped` so the owner can Retry; `warn` records `command/warned` and continues.
  - **Time limit:** exceeding `timeoutMinutes` (default `10` for `oneOff`) counts as unclear (`command/timed-out`), invoking the Command check fallback in `check` mode or `onFail` in `run` mode.
- **Archive retention:** Conductor keeps the newest 80 closed runs in memory and archives older ones, except closed runs linked to an open factory item (not `shipped` or `ended`), which stay active until their item finishes.

Example matching `orca-conductor help`:

```sh
orca-conductor workstreams show
orca-conductor workstreams show support --project /path/to/repo --json
orca-conductor workstreams show --all-projects
```

**Cutover (once per checkout, by hand).**

1. Stop using Conductor in that checkout: finish the planners and the file-backed lead sessions, then close the team editor and the Source tabs. An open editor keeps the old path and would save into a folder the new build ignores. Note the closed runs the History tab shows before the move — step 9 compares against that list.
2. Rehearse the move in an isolated checkout first, with the owner's approval. Save the bytes of any temporary local override separately and compare each intended release team definition against its tracked baseline; move only the approved files. Do not promote a local override.
3. Move the team files one by one: `git mv .agents/teams/<name>.team.json .conductor/teams/<name>.team.json`, for each approved team. Preflight first — check that every source exists and that nothing sits at the destination — and only then create the destination folder (`mkdir -p .conductor/teams`) and move. Stop on a missing source or a destination that already exists. Never move the folder wholesale: it may hold team files that are not part of the release.
4. Move the factory settings, if the checkout has one. The file is often untracked (local settings), so a plain copy is enough, but never over an existing file: first check that nothing sits at the destination (`[ ! -e .conductor/factory.json ] && [ ! -L .conductor/factory.json ]` — the `-L` test also catches a dangling symlink, which `-e` alone misses), then create the folder (`mkdir -p .conductor`) and copy without clobbering (`cp -n .agents/factory.json .conductor/factory.json`), compare the two byte for byte (`cmp .agents/factory.json .conductor/factory.json`), and only then remove the original. Stop if the destination exists, the copy differs, or the copy did not happen. Nothing reads the old location after the move, so a checkout with a legacy factory file written before the move migrates by hand the same way.
5. Copy the report links byte for byte, without overwriting an existing one. Inventory them first (`ls .agents/runs/*.team-run.json`), create `.conductor/runs/` (`mkdir -p .conductor/runs`), then copy each link with `cp -n .agents/runs/<run>.team-run.json .conductor/runs/<run>.team-run.json` and compare it against its original (`cmp .agents/runs/<run>.team-run.json .conductor/runs/<run>.team-run.json`); a link that differs is a stop. Check that the destination is free before each copy — `[ ! -e .conductor/runs/<run>.team-run.json ] && [ ! -L .conductor/runs/<run>.team-run.json ]` — and stop if it is taken, since `cp -n` exits non-zero when it skips an existing destination and that exit code alone does not tell you whether the copy happened. A link is `{ "agentTeamRun": "<run id>" }`, and the run itself stays in `~/.orca-conductor/`, so an old link and its new copy open the same stored run. Keep the old links for now; they are removed in step 10.
6. Add `.conductor/.gitignore` holding `runs/` and nothing else, so the links stay local while the teams and the settings stay shared.
7. Keep `.agents/.gitignore` and its `runs/` rule until the last old link is gone.
8. Fix the old path references inside the moved files — a team file's `goal` or `instructions` may name the old folder.
9. Switch that checkout to the compatible build. Then, during the owner's approved live check, reopen each report from both the old link and its new copy: both must show the same stored run, and a report that opens something else is a stop. Check every link on its own — an active run has no History entry yet, because History lists closed runs only, so only a run that was closed before the move has to appear there. For those, compare the History list with the closed-run list you took before the move; a closed run that is missing from History is a stop.
10. Remove an original only with the owner's authorization, and only after the affected tabs have been reopened from the new path. Keep the old links and their `.agents/.gitignore` rule until the last old link is gone; neither may go while the new build is still being checked.
11. Every other checkout in use migrates the same way, by hand, one checkout at a time: rehearse it, move only its approved team definitions, and keep the old copies until its reports reopen and verify.

**Rollback.**

1. Stop using the new build in that checkout.
2. Move the team definitions and the factory file back to `.agents/teams/` and `.agents/factory.json`, one file at a time. Preflight each destination first (`[ ! -e <destination> ] && [ ! -L <destination> ]`, so a dangling symlink counts as taken) and stop if anything is there: the move must not overwrite it, and the rollback stops on that collision. Keep both copies and let the owner decide which one wins. Restore the original path references inside the moved files.
3. Keep or restore `.agents/.gitignore` and the old report links; the copies under `.conductor/runs/` stay until the reports are reopened and verified.
4. Preserve whatever changed in the meantime: a team edited or created after the move goes back to its old place. Do not overwrite it; stop on a conflict instead of picking one.
5. Verify the old layout — the team files under `.agents/teams/`, the settings under `.agents/factory.json` — before restarting the old build.
6. If the move was already committed, the reversal is a separate revert and needs the owner's approval.

### Development

```sh
npm run typecheck && npm test   # unit tests, including a fake Orca that runs both modes end to end
npm run watch                    # rebuild dist/ on change; Orca reloads a development plugin
```

Layout: `src/worker/` (the plugin worker: hooks, the `agent-team` server, runs, the panel API), `src/cli/agent-team.ts` (the command), `src/shared/` (run model, task board, data flow, prompts), `src/ui/` (panel, team editor and run report frames, React), `dev/` (static harnesses for the UI with a fake `window.orca`).

Versions: each release is a git tag `vX.Y.Z`, the version in `orca-plugin.json` and `package.json`. To release, bump both, run `npm run build`, commit, then tag and push the tag.

## License

MIT
