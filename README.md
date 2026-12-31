# p-backlog

[![npm](https://img.shields.io/npm/v/p-backlog)](https://www.npmjs.com/package/p-backlog) [![downloads](https://img.shields.io/npm/dm/p-backlog)](https://www.npmjs.com/package/p-backlog) [![CI](https://github.com/expatriate/p-backlog/actions/workflows/ci.yml/badge.svg)](https://github.com/expatriate/p-backlog/actions/workflows/ci.yml) [![node](https://img.shields.io/node/v/p-backlog)](https://nodejs.org) [![license](https://img.shields.io/npm/l/p-backlog)](LICENSE)

**[Русская версия](README.ru.md)**

p-backlog keeps a local Markdown backlog for Claude Code, Codex, and Cursor. Agents file out-of-scope issues and
review findings with a source location, an explanation of the risk, and a checklist.

- **Recheck tasks as code changes.** A Stop hook brings the relevant code and diff back to the agent. Source links
  follow moved lines and renamed files, and commit evidence records what fixed each task.
- **Triage your backlog.** Search and filter in the CLI or web app, and save views in the web app. Statistics show how
  much work was deferred, where debt is concentrated, and what the checks cost in tokens.
- **Work from Orca.** Open the current repository’s tasks, inspect blockers, and start Codex on a task in its own
  worktree from the [Orca panel](#orca).

Tasks are stored in `~/backlog` by default.

## Screenshots

![Open tasks across three projects with search, tags, statuses and priorities](https://raw.githubusercontent.com/expatriate/p-backlog/main/docs/screenshots/en/tasks.png)

![Board with columns for tasks in the backlog, in progress, blocked and done](https://raw.githubusercontent.com/expatriate/p-backlog/main/docs/screenshots/en/board.png)

![SHOP-26 payment bug with a description, checklist, blocker and related task](https://raw.githubusercontent.com/expatriate/p-backlog/main/docs/screenshots/en/task.png)

<details>
<summary>Statistics for tasks, code, quality and effect</summary>

![Overview with alerts, weekly backlog trends and daily counts of new tasks](https://raw.githubusercontent.com/expatriate/p-backlog/main/docs/screenshots/en/stats.png)

![Frequently changed folders in shop-web and open tasks per thousand lines of code](https://raw.githubusercontent.com/expatriate/p-backlog/main/docs/screenshots/en/code.png)

![Recheck precision by week and by candidate type](https://raw.githubusercontent.com/expatriate/p-backlog/main/docs/screenshots/en/quality.png)

![Lines changed in pull requests and lines deferred to the backlog by week and project](https://raw.githubusercontent.com/expatriate/p-backlog/main/docs/screenshots/en/effect.png)

</details>

## Getting started

1. **Install the CLI** (needs Node.js 22.13 or newer):

   ```bash
   npm i -g p-backlog
   ```

2. **Connect your agent.**

   - **Claude Code — the plugin (recommended).** In Claude Code run:

     ```
     /plugin marketplace add expatriate/p-backlog
     /plugin install p-backlog@p-backlog
     ```

     `p-backlog-ru@p-backlog` installs the Russian skill instead. The plugin brings the skill and the Stop hook
     and updates with `/plugin marketplace update p-backlog`; the CLI itself still comes from npm, and the plugin
     needs p-backlog CLI 0.5.0 or newer.
   - **Without the plugin, and for Codex and Cursor:** `backlog setup` links the skill and adds the Stop hook
     for every agent it finds — see [Other agents](#other-agents).

3. **Language** — defaults to Russian if a backlog already exists, otherwise to the system locale.
   Change it any time:

   ```bash
   backlog config language en   # or ru
   ```

4. **First project and task** — open your coding agent in the repository and ask it to log something to the
   backlog, or create a task yourself:

   ```bash
   backlog new --title "Upload timeout ignores file size" --category bug <<<'Problem description'
   ```

   `backlog new` creates the project for the current repository itself if it doesn't exist yet.

5. **Web app** — `backlog service install` runs it at `http://localhost:4317` and starts it on login; check with:

   ```bash
   backlog service status
   ```

6. **The Stop hook and alerts** — after each of the agent's turns in a repository, the Stop hook checks
   whether the code behind that project's open tasks changed, and if so asks the agent to re-check them.
   It also surfaces alerts — signals about the backlog's health (growing debt, stuck tasks, stale
   low-priority tasks, and so on); `backlog stats` shows the same summary.

## Other agents

`backlog setup` finds the agents installed on this machine and connects each of them; `--agent claude|codex|cursor`
limits it to one:

| Agent | Found by | Skill | Stop hook |
|---|---|---|---|
| Claude Code | always | `~/.claude/skills/backlog` | `~/.claude/settings.json` |
| Codex CLI | `$CODEX_HOME` or `~/.codex` | `~/.agents/skills/backlog` | `<codex home>/hooks.json` |
| Cursor | `~/.cursor` | `~/.agents/skills/backlog` | `~/.cursor/hooks.json` |

The skill is a link to the package's skill in the configured language; `backlog config language` switches it for
every agent where `setup` installed it. Other hooks in those files stay as they are, and running `setup` again adds nothing twice. Codex asks
you to review and approve the new hook once: open `/hooks` in Codex. In Cursor the re-check request arrives as a
follow-up message. Token and cost statistics cover Claude Code and Codex.

Codex and Cursor share one skill link in `~/.agents/skills`, the common skills folder both read; `setup` removes
the older links it made in `~/.codex/skills` and `~/.cursor/skills`. Cursor also reads `~/.claude/skills`, so with
Claude Code connected manually it may list the skill twice.

If the Claude Code plugin is enabled, `setup` leaves Claude Code alone; `backlog setup --remove-manual` removes the
skill links and Stop hooks that `setup` installed earlier (for all agents, or for `--agent`).

## Orca

The npm package includes a panel for Orca 1.4.299 or newer on macOS and Windows. Load it from a terminal after installing p-backlog.

```bash
orca plugin dev load "$(npm root -g)/p-backlog/plugins/orca"
```

Review the requested access and run the approval command printed by Orca. Open a local Git workspace and select
**Беклог** in the right sidebar. Search by ID or title, check priorities and blockers, or start Codex in a new
worktree with instructions to run `backlog take`. **Открыть карточку** opens the task in the local web app.
Set the backlog directory and local web port (default 4317) in the plugin settings.

[Setup and troubleshooting in Russian](plugins/orca/README.md)

Orca builds with [PR #75151](https://github.com/stablyai/orca/pull/75151) can also open the backlog from the left app rail using the same plugin.

A separate [Tasks source preview](plugins/orca/README.md#источник-для-tasks) requires an Orca build with [PR #26282](https://github.com/stablyai/orca/pull/26282).

## Where tasks live

The backlog directory is `~/backlog`, or the path from the `BACKLOG_DIR` variable. Inside it, one
directory per project:

```
~/backlog/spa/project.md   # name, prefix, repos
~/backlog/spa/SPA-12.md    # task: frontmatter + markdown
```

The project for the current directory is resolved by the git root and the `repos` field in `project.md`.
If there's no project yet, `backlog new` creates it.

## Data retention

| File | Stores | Kept for |
| --- | --- | --- |
| Task files | One file per task, closed ones included | 7 days after closing (tasks of an open epic: after the epic closes), then deleted (service: hourly; without the service: once a day, after a CLI command other than the agent hook) |
| `journal.jsonl` | Per-project history of task and check events | Full history for tasks whose file still exists; other events for 13 weeks (compacted once a day, by the service and after CLI commands other than the agent hook) |
| `.runs.jsonl` | CLI run log | 13 weeks |
| `.worktree-history.json` | Project ownership of external worktrees used in cost reports | While usage or runs remain in the reporting window |
| `.usage-cache.json` | Claude Code and Codex usage parsed from transcripts; the only copy after a transcript is deleted | 13 weeks |
| `.code-cache.json` | Cached git history for the Code tab | 90 days |
| Service log | `launchd` stdout/stderr on macOS, `p-backlog.log` in `%LOCALAPPDATA%` on Windows | macOS: trimmed to the last 256 KiB once it exceeds 1 MiB. Windows: over 1 MiB it is moved to `p-backlog.log.old` when the service starts. Linux: `journald` limits it |
| `.swept-at`, `.journal-compacted-at` | Timestamp of the last sweep/compaction | Until the next one |

The retention window isn't configurable.

## CLI commands

| Command | What it does |
|---|---|
| `backlog new --title <t> --category <category> [--type task\|epic] [--priority low\|medium\|high\|critical] [--probability <0..100>] [--tags a,b] [--found incidental\|review\|manual] [--source file:line] [--epic ID] [--blocked-by ID,…] [--related ID,…] [--project id] [--force] [--json]` | Creates a task, the description is read from stdin; a similar open task refuses the command (code 3), `--force` creates it anyway; `--found`: `incidental` — the agent noticed it in passing (only these count in Effect), `review` — a review finding, `manual` — recorded at the user's request (the default) |
| `backlog list [--query q] [--status s,…] [--tag t,…] [--probability <min..max\|none>] [--project id \| --all-projects] [--json]` | Lists tasks, by default the open tasks of the current project. The probability range is inclusive (e.g. `20..80`, `..80` or `20..`). Use `none` for tasks without an estimate |
| `backlog show <ID> [--json]` | The full task: links, blockers, warnings |
| `backlog take <ID> [--force] [--json]` \| `--next [--project id] [--json]` | Takes a task into progress, checking blockers |
| `backlog take --path <file\|directory> [--project id] [--json]` | Takes available queued tasks inside the path |
| `backlog status <ID> <backlog\|in-progress\|blocked\|done\|cancelled>` | Changes the status |
| `backlog priority <ID> <low\|medium\|high\|critical>` | Changes the priority |
| `backlog probability <ID> <0..100\|none>` | Sets the scenario probability as a whole percentage or clears it with `none` |
| `backlog category <ID> <category\|none>` | Changes the category or clears it |
| `backlog epic <ID> [<ID> …] --to <epic ID\|none>` | Moves tasks into an epic or takes them out of it |
| `backlog check [--changed] [--project id \| --all-projects] [--json]` | Fixes dangling links and completed epics, finds tasks that are due for a re-check |
| `backlog close <ID> --as fixed\|obsolete\|duplicate --reason <evidence> [--duplicate-of ID]` | Closes a task with a reason; `fixed` only with a commit hash from the project's repository; on a task closed with `status <ID> done`, `fixed` attaches the commit without reopening the task |
| `backlog verify <ID> [<ID> …] [--source file:line]` | Marks tasks as still relevant and remembers the code snippet |
| `backlog prune [--project id \| --all-projects] [--apply <token>]` | Lists low-priority tasks older than 30 days and prints the command to cancel them. `--all-projects` covers active projects only |
| `backlog stats [--project id \| --all-projects] [--json]` | Statistics summary and alerts |
| `backlog project list \| status <id> active\|inactive \| delete <id> --confirm <id>` | Project activity and deleting a project with its tasks |
| `backlog hook stop [--agent claude\|codex\|cursor]` | The Stop hook of Claude Code, Codex, or Cursor: asks the agent to re-check tasks whose code changed |
| `backlog config language [ru\|en]` | With no value, prints the current backlog language; with a value, changes it |
| `backlog setup [--agent claude\|codex\|cursor] [--service]` | Skill and Stop hook for the agents found — Claude Code, Codex, Cursor (see [Other agents](#other-agents)); `--service` also the autostart service |
| `backlog setup --remove-manual [--agent claude\|codex\|cursor]` | Removes the skill links and Stop hooks that `setup` installed |
| `backlog serve [--port N]` | Runs the web server in the current process, on `PORT` or 4317 by default |
| `backlog service install \| uninstall \| status` | Autostarts the web server at login: launchd on macOS, systemd --user on Linux, a Startup-folder script on Windows; `status` shows whether it is installed and responding |

Exit codes: `0` success, `1` argument or rule error, `2` not found, `3` refused (the task is closed,
blocked, or every matching task is blocked), `4` the command failed (including a task file locked by another process),
`5` `check` found candidates or task problems to work through.

With `--json`, `new`, `show`, and `take` print the same task object (with progress, blockers, and links),
while `list` and `take --path` print an array of such objects.

A project that's no longer maintained is marked inactive: its tasks drop out of the combined "Projects"
scope's list and statistics, but the project's own page works as usual. Checks (`backlog check`), the Stop
hook, and deleting old closed tasks run across all projects, including inactive ones. Deleting a project
removes the `~/backlog/<id>` directory with all its tasks and journal — both in the UI and the CLI it
requires typing the project id to confirm.

## Backlog hygiene

- When the agent finishes a turn in a repository where open tasks reference code that changed, the Stop
  hook asks it to re-check those tasks. On request ("check the backlog"), it goes through the whole
  project.
- Two open tasks are a possible duplicate — the check offers the pair, and `backlog new` refuses a new task
  (code 3) — when their `source` is in the same file and their titles share at least three words (every
  word of a short title), or when the titles are nearly the same, short words included. Shared words
  alone don't count: review-nit groups and tasks from one area of the code share them all the time.
- The agent closes a task that's no longer needed with `backlog close` and evidence; in the UI such tasks
  are visible under the "Closed by agent" link, and can be reopened.
- An epic whose tasks are all closed is closed by the server on its own, at startup and once an hour; such
  epics are also visible under "Closed by agent".
- Any closed task is deleted after 7 days along with its file — the server does this at startup and once
  an hour. The server keeps a task of an open epic around until the epic itself closes, so the epic's progress
  and finished work don't vanish — the countdown then shows "deletion delayed" instead.
  Deleted task numbers are never reused.

## Works well with code-review-graph

[code-review-graph](https://github.com/tirth8205/code-review-graph) builds a local graph of your code (functions,
classes, their lines) in `.code-review-graph/graph.db` at the repository root. p-backlog doesn't need it, but uses
it when it's there — read-only:

- **Re-check by symbol.** A task's `source` (`file:line`) is matched to the function or class that contains it. The
  Stop hook and `backlog check` then flag the task only when that symbol changed, not when any line of the file
  moved — fewer needless re-checks. Without the graph the check falls back to the task's source lines, then to the
  whole file.
- **Duplicates by symbol.** A duplicate pair whose tasks point into the same function is marked as found by
  symbol, so the Quality tab shows how often that signal is right.
- **Graph state in the web UI.** The sidebar warns when a project has no graph, when it's stale, or when it can't be
  read (built by a different version or for a different path), with the command that fixes it.
- **Check precision.** The Quality tab in statistics shows how often each check method (by symbol, by source lines,
  by file) was right.

Setup, once per repository (Python tool; `pipx install code-review-graph` works too):

```bash
uv tool install code-review-graph
code-review-graph build                       # in the repository root
code-review-graph install --platform claude-code  # optional: its MCP server and instructions for Claude Code
```

Keep the graph fresh with `code-review-graph watch`, or run `code-review-graph update` after changes. Tested with
code-review-graph 2.3.

## Web app

```bash
backlog serve             # runs the web server in the current process, on PORT or 4317 by default
backlog serve --port 5000
```

The server listens on `127.0.0.1` only and reflects directory changes immediately: a task created by the
agent shows up in an open tab without a reload.

Tasks show as a list or as a board (the "List / Board" switch next to the search). The board has a column per status
in the filter, plus "done" as a drop target; drag a card to another column — with the mouse, by touch, or from the
keyboard (Space picks it up, left and right arrows choose the column, Space drops it) — to change its status, and Undo
puts it back. Epics stay in the list.

Save a named view to keep its search, filters, sort order, and choice of list or board. Tasks can also have a
probability estimate from 0 to 100%, which you can filter on in the web app and CLI.

To have it start automatically on login instead, install it as a service (macOS, Linux, and Windows are
supported):

```bash
backlog service install     # macOS: launchd, Linux: systemd --user, Windows: script in the Startup folder
backlog service status      # is it installed, is the server responding; exit code 4 if not
backlog service uninstall
```

Logs:

- macOS — `~/Library/Logs/p-backlog.log`
- Linux — `journalctl --user -u p-backlog`
- Windows — `%LOCALAPPDATA%\p-backlog\p-backlog.log`

## Migrating from a clone

If you installed p-backlog by cloning the repository, switch to the package:

```bash
npm i -g p-backlog       # or, from the clone: npm link
backlog setup --service
```

`setup` relinks the skill from the clone to the installed package and doesn't add a second copy of the
Stop hook; with `--service`, `install` overwrites the autostart service in place, so it also replaces a
`local.p-backlog` LaunchAgent set up by hand from the old plist template.

## Updating

```bash
npm update -g p-backlog
backlog service install
```

The running service keeps executing the old `cli.js` until reinstalled — the web assets on disk are
already new, but `backlog service install` is what points the service at the new code. Reinstalling
keeps the port the service was installed on; set `PORT` only to change it.

After upgrading Node itself (for example via Homebrew), run `backlog service install` again too: the
service stores the path to the Node binary it was installed with.

## Uninstalling

```bash
backlog setup --remove-manual
backlog service uninstall
npm uninstall -g p-backlog
```

`backlog setup --remove-manual` removes the skill links and Stop hooks from every agent (a plugin is removed with
`/plugin uninstall`). Run `backlog service uninstall` before removing the package — otherwise launchd's `KeepAlive`
(or systemd's `Restart=on-failure`) keeps relaunching a `cli.js` that no longer exists.

On Windows, the Startup-folder script does not restart a crashed server the way launchd `KeepAlive` or
systemd `Restart=on-failure` do — after a crash, run `backlog service install` again or start it with
`backlog serve`.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to propose changes, [SECURITY.md](SECURITY.md) for reporting
vulnerabilities, and the [Code of Conduct](CODE_OF_CONDUCT.md).

```bash
npm install
npm run build
npm link                # global backlog command
npm run install-skill   # ~/.claude/skills/backlog → skill/backlog and the Stop hook in ~/.claude/settings.json
npm run plugins         # after changing the skill or the version: regenerate plugins/
```

```bash
npm start           # builds and serves on http://localhost:4317
npm run dev         # server and Vite with hot reload
```

```bash
npm test            # unit, server, and UI tests
npm run typecheck
npm run lint

npx playwright install chromium   # once, before the first e2e run
npm run test:e2e                  # Playwright in Chromium: bulk actions, board drag and drop, live updates, CSP, charts, task panel width
npx playwright install webkit     # optional: the same suite in WebKit too
npx playwright test               # Chromium, then WebKit

npm run test:package              # the tarball install path end to end on this OS (slow)
npm run screenshots               # README screenshots on demo data, into docs/screenshots
```

To try a build the way a published package would install, without publishing it:

```bash
npm pack && npm i -g ./p-backlog-0.2.0.tgz
```

Releases are published to npm by the `Release` GitHub Actions workflow through npm Trusted Publishing: bump the
version and the CHANGELOG, run `npm run plugins`, commit, push, then push the tag `v<version>` — the workflow checks that
the tag matches `package.json`, runs the checks and publishes with provenance. No npm token is stored anywhere.
