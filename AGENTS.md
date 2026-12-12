# Repository Guidelines

## Project Overview

Conductor is an Orca plugin that lets a lead agent coordinate members running their own agents and models. Team mode uses a user-confirmed brief, shared task board, file claims, and optional plan approval; delegation mode sends work packets to members that report back to the lead. The plugin also provides a live run report and a visual team editor.

## Architecture & Data Flow

- **Orca → worker:** `src/worker/main.ts` composes `OrcaAdapter`, `Store`, and `createApi`, then registers launch/prompt hooks and status listeners. `src/worker/collab.ts` drives sessions, dispatch, and turn handling; `src/worker/orchestra.ts` integrates with Orca's native orchestration. Use the adapter for live host state and operations.
- **CLI → worker:** the launch hook puts `agent-team` on new agents' `PATH`; `orca-conductor` is the external control CLI. Both speak newline-delimited JSON over a local Unix socket or Windows named pipe. Keep socket ownership checks and `src/shared/ipc.ts` compatible with both clients. The `agent-team` protocol can run Orca commands in the caller's shell so native handoffs retain caller identity. Existing Ensemble agent sessions are not retargeted; use a separate Conductor install or checkout and start new sessions.
- **Frames → worker:** the panel, team editor, and run report are sandboxed React frames. `src/ui/orca.ts` calls typed `api.*` handlers via `window.orca`, strips non-JSON values, and subscribes to worker `changed` events. Frames keep drafts and view state; the worker owns persisted sessions and runs.
- **State:** the store persists runs and a session index under `~/.orca-conductor/`. The `conductor` plugin ID has its own Orca settings and presets. Project team definitions are `.conductor/teams/*.team.json`; `.conductor/runs/*.team-run.json` are local report links, not run records. The worker reads `.conductor/factory.json` and `.conductor/workstreams/*.flow.json` from the Orca project's root checkout, never from a stage worktree. Per-project `paused` state lives in `~/.orca-conductor/factory-state.json`, outside the checkout.

## Key Directories

| Path | Start here for |
| --- | --- |
| `src/worker/` | Host integration, persistence, lifecycle hooks, dispatch, and command/API handlers |
| `src/shared/` | Run transitions, team schema, IPC contracts, flow events, and prompts |
| `src/cli/`, `bin/` | CLI protocol clients and shell launchers for the built bundles |
| `src/ui/panel/`, `src/ui/team/`, `src/ui/run/` | Panel, team editing, and run-report views |
| `tests/`, `dev/` | Vitest suites and separate browser harnesses with fake Orca APIs |
| `dist/` | Tracked install artifacts; regenerate from source, never hand-edit |

## Development Commands

| Command | Purpose |
| --- | --- |
| `npm ci` | Install from the npm lockfile |
| `npm run build` | Bundle the worker, CLI clients, and self-contained HTML frames |
| `orca plugin dev load .` | Load this checkout in Orca after building; approve access when prompted |
| `npm run watch` | Rebuild for a development-loaded plugin |
| `npm run typecheck` | Strict TypeScript check (`tsc --noEmit`); no lint script is defined |
| `npm test` | Run Vitest; scope with `npm test -- tests/task-board.test.ts` |
| `npm run test:ui` | Build, build the run-report and panel harnesses, then run the Playwright browser tests in `tests/ui/`; a missing reference fails; refresh with `-- --update-snapshots=changed` after a reviewed UI change |
| `./bin/orca-conductor help` | Inspect the control CLI; requires Orca and the plugin running |

## Code Conventions & Common Patterns

- Match nearby TypeScript: two-space indentation, double quotes, semicolons, named exports, and type-only imports where appropriate. Tests use `*.test.ts`; React entry points use `.tsx`.
- Pass host and storage dependencies through `activate`, `createApi`, and hook dependency objects. Keep shared domain transitions independent of Orca calls and validate team files with the Zod schema in `src/shared/team.ts`.
- Update runs through `Store.mutate`: changes serialize per run and generate trace events. Return the original run for a no-op; don't mutate it in place. Keep long-lived work event-driven: the lead yields its turn after dispatch and the worker notifies it when action is needed. A member going idle is not by itself task completion.
- Preserve distinct transport, worker, and host failures. Use explicit error handling at async hook/listener boundaries; don't turn rejected commands into success. Agent-facing prompts live in `src/shared/prompt.ts`, and UI copy in `src/ui/strings.ts`.
- UI work (panel, team editor, run report) follows the design system on the design canvas (https://claude.ai/artifact/9dydTmQvnSth7KsutUMV93; source in `docs/designs/project/`, design system in `DesignSystem.dc.html`): reuse its tokens, type scale and components from `src/ui/styles.css` and `kit.tsx`, and update the canvas when the UI changes.

## Important Files

- `orca-plugin.json` — worker entry point, contributions, capabilities, and minimum Orca version; keep the version aligned with `package.json` when releasing.
- `build.mjs`, `tsconfig.json` — esbuild targets and TypeScript checks. The build inlines CSS and scripts for `panel.tsx`, `team-editor.tsx`, and `run-report.tsx`; Git installs use the tracked `dist/` bundles.
- `src/shared/collab.ts`, `src/shared/flow.ts`, `src/shared/views.ts` — run model and task-board transitions, trace events, and worker-to-UI view contracts. `src/worker/api.ts` projects worker state for clients.
- `README.md` documents the current workflow; `docs/fork-review.md` and `docs/orca-pod-feature-integration.md` contain research and proposals, not supported features. `scripts/brand-icons.py` generates `src/shared/brand-icons.ts`.

## Project folder layout

Conductor keeps a project's own files under `.conductor/`, one canonical layout with no fallback to `.agents/`: `.conductor/teams/<name>.team.json` (team definitions), `.conductor/factory.json` (factory settings), `.conductor/workstreams/<id>.flow.json` (workstream definitions), and `.conductor/runs/<run>.team-run.json` (local report links, ignored by the tracked `.conductor/.gitignore`, which holds `runs/` only). A checkout is either migrated or not: the new build against an unmigrated checkout finds no teams, and the old build against a migrated checkout finds none either. The README's "Project files: `.conductor/`" section has the cutover and rollback order.

## Runtime/Tooling Preferences

- Use Node.js and npm, not Bun. Node 22.12+ on the 22.x line or Node 24 LTS works with the locked test tooling. esbuild targets Node 20 for the worker and Node 18 for the CLI bundles; those output targets are not the development tool requirements. The wrappers prefer Node on `PATH` and fall back to Orca's runtime via `AGENT_TEAM_NODE`.
- Orca 1.4.259+ is required. Target local workspaces; don't assume SSH/remote or WSL support. Windows terminal launchers require Git Bash. Preserve distinct chat and terminal launch paths rather than assuming terminal hooks run in chats.

## Testing & QA

- Add or update behavior assertions beside the matching suite: `tests/task-board.test.ts` for domain transitions, `tests/worker.test.ts` for team/delegation flows with fake Orca, and `tests/socket.test.ts`, `tests/client.test.ts`, or `tests/windows.test.ts` for transport and platform behavior.
- Use fixed inputs for shared logic, inject fake Orca dependencies for worker tests, and clean up temporary storage, sockets, and environment stubs. Run focused tests and `npm run typecheck` for source changes. No coverage threshold is configured.
- For UI changes, build first, then run `node dev/build-harness.mjs` (run report and report column demos), `node dev/build-teams-harness.mjs` (panel and Teams tab), or `node dev/make-team-harness.mjs` (editor) from the repository root and open the generated HTML. Harnesses do not prove live Orca integration; exercise the plugin in Orca for changes to host behavior. Run-report fixtures can include local run data; don't commit generated harness output.
- Run-report UI states have Playwright tests in `tests/ui/*.pw.ts` (Vitest ignores them): each opens a harness state with `openRun` from `tests/ui/harness.ts` on a fixed clock, then checks text, structure (`toMatchAriaSnapshot`), look (`toHaveScreenshot`) and narrow-width overflow. Add a test for every new UI state. References live in `tests/ui/__snapshots__/`; screenshots are macOS-only (`-darwin.png`, skipped on other systems by `expectLook`, while ARIA snapshots run everywhere), so refresh them on the Mac and review every changed PNG before committing it. A new host needs `npx playwright install chromium` once.

## UI testing

- **How the UI gets data.** The panel, team editor and run report are React pages (`dist/*.html`) that Orca loads in plugin frames. They hold no data: every read goes through `window.orca`, an object Orca injects into the frame, whose `api.*` calls Orca relays to the plugin worker (which owns `~/.orca-conductor/`), and whose `changed` events keep views live (`src/ui/orca.ts`). There is no HTTP server, so `dist/run-report.html` opened in a plain browser shows nothing.
- **Harnesses.** A harness is a test page under `dev/` that runs the real built page with a stand-in `window.orca` (`dev/fake-orca.js`, `dev/fake-team-orca.js`) answering from sample data (`dev/make-fixtures.ts` → `dev/fixtures.js`). From the repository root, after `npm run build`, `node dev/build-harness.mjs` builds the run report and report column demos (`dev/run-harness.html`), `node dev/build-teams-harness.mjs` builds the panel and Teams harness (`dev/panel-harness.html`), and `node dev/make-team-harness.mjs` builds the editor harness. Open `file://…/dev/run-harness.html?run=<fixture id>&theme=dark|light` for the report or `file://…/dev/panel-harness.html?sidebar=runs` for the staged sidebar preview. Harness pages are generated and gitignored; they also run in Playwright.
- **Three checks, three different proofs.** (1) Playwright on a harness (`npm run test:ui`) proves what the screen shows and how it behaves for each state, with sample data. (2) Vitest with a fake Orca (`npm test`) proves the worker logic behind it. (3) A live check in Orca (desktop app, or Orca's web interface, not yet verified with Conductor) proves the real worker, real runs and the frame wiring; it stays with the user.
- **Rule for new UI.** Every new screen or state (including the Software Factory board and sidebar tabs) ships with its harness state, the sample data and any new fake `window.orca` calls it needs, and Playwright tests for each state in `tests/ui/*.pw.ts`. Playwright output goes to `tests/ui/.output/` (gitignored); references to `tests/ui/__snapshots__/`.
- **Terms.** The panel's History tab lists all closed runs. A run shows a muted "Archived" tag when its record was moved to the archive folder (`Store.archiveEnded`, once more than 80 closed runs exist). The archive API and folder names are internal storage details and keep their names.
- **Covered so far.** The run report (`tests/ui/run-report.pw.ts`, `openRun`), the panel's History view (`tests/ui/archive.pw.ts`, `openArchive`, scenarios chosen with `?archive=`), the sidebar shell and Runs tab (`tests/ui/shell.pw.ts` and `tests/ui/runs*.pw.ts`), and the Approvals tab (`tests/ui/approvals.pw.ts`, `openSidebar` with `?approvals=worker:<key>` or `?approvals=design:<key>`). Not covered yet: Teams and the team editor; add tests when touching them.

## Origin

- Conductor began as a fork of [DueGin/orca-ensemble](https://github.com/DueGin/orca-ensemble) (MIT; keep its copyright notice in `LICENSE`). It has been independent since 0.8.2: no upstream remote, mirror branch, or inventory tracking. Evaluate useful upstream fixes or features individually and port them here by hand. The former inventory remains in Git history.
- Conductor is tailored to Rohit's workflow: members on a remote Orca host, built-in approval gates, evidence and baseline handling, chained sessions, and features from Orca Pod. Research and candidates are in `docs/fork-review.md` and `docs/orca-pod-feature-integration.md`; treat them as proposals until a plan in `docs/plans/` picks one up.

## Code Navigation (CodeGraph)

- The repo is indexed by CodeGraph (`.codegraph/`, local to each machine and not tracked in git; run `codegraph init` once on a new host). Use `codegraph_explore` (MCP) or `codegraph explore "<symbols or question>"` before grep or file reads to find symbols, callers and call paths.
- Run `codegraph impact <symbol>` before changing shared contracts (`src/shared/ipc.ts`, `src/shared/collab.ts`, `src/shared/team.ts`, `Store`), and `codegraph cycles` before opening a PR.
- CodeGraph can stop at the socket and IPC boundary or string-dispatched handlers; follow up with `rg` and `npm run typecheck` there.

## Branches and pull requests

- Work done directly on `main` (in this checkout, on the `main` branch) is committed and pushed to `origin/main`; it needs no PR.
- Work on any other branch reaches `main` through a PR on this repository (`gh pr create --repo Interstellar-code/orca-conductor`), merged with a merge commit (not squash), so commit hashes cited in plans and release notes stay valid.
- After every PR merge, delete its branch on GitHub and locally (`gh pr merge <n> --repo Interstellar-code/orca-conductor --merge --delete-branch`, or `git push origin --delete <branch>` and `git branch -d <branch>`), then switch to `main` and `git pull --ff-only`.

## Decisions and options

- Whenever you offer options for the user to choose from (architecture, storage, scope, next step), name your recommended option and why in one or two lines, then let the user choose.
- Present the choice with the interactive options picker (`AskUserQuestion`) where the harness has one, with the recommended option first and marked "(Recommended)"; plain chat otherwise.
- This applies inside EGM skills too: it replaces their "do not rank the options or mark a default" rule in this repo.

## Plans and EGM review artifacts

- EGM artifact directory: docs/plans
- Plans live in `docs/plans/<name>.md`. Files that EGM skills (`egm-draft`, `egm-review`, `egm-review-loop`, `egm-resolve`) create for a document go in the same folder as that document, named after it, never in the repo root: `<name>.review.jsonl` (one finding per line, all rounds: round, reviewer, severity, lines, issue, verdict, edit, outcome) and `<name>.review-state.json` (loop setup, rounds, settled findings). Prefer JSON or JSONL over Markdown reports such as `goldfish_review_report.md`. A brief or draft for a document still being written takes the name the document will have.
