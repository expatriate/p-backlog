# Changelog

## Unreleased

## 0.14.31

- Add a backlog page to the left app rail in Orca builds with [PR #75151](https://github.com/stablyai/orca/pull/75151). The right sidebar panel stays available.

## 0.14.30

- Keep edits made while a task is saving. Warn if the checklist context changed before a queued update.
- Keep usage from deleted sessions during a cache rebuild. Store worktree ownership separately so clearing the cache preserves project attribution.
- Show consistent reporting periods across statistics views and count only visible cards on the board.
- Avoid duplicate projects reached through symlinks and distinguish files with the same path in different repositories.
- Review the list from `backlog prune`. To cancel those tasks as obsolete, run the printed `backlog prune --apply <token>` command. If the list changes, preview it again.
- Verification records the commit and branch of the checkout you reviewed. If a worktree is behind, checking from the main branch still reports changes you could not see there.

## 0.14.29

- Count shared Codex history once for copied forks. Late command results use the model and Stop hook state of the original turn.
- Expand tasks in the Orca panel with the keyboard. Retry failed loads or clear an empty search from the panel.
- Ignore empty checklist entries when calculating progress.
- Deliver live updates even while other projects keep changing.
- Report all file lock release failures while preserving the original write error.

## 0.14.28

- Configure the backlog directory and local web port in Orca. Approve access to the panel’s own settings when upgrading.
- The Orca panel can now run the npm-installed CLI on Windows.
- Codex now starts the Stop script from the plugin manifest, including when its path contains spaces.
- Dragging a card scrolls the board horizontally only near the edge. On narrow screens the board reserves space as soon as the undo notice appears.

## 0.14.27

- Orca Tasks reuses unchanged task files for search and details and shares concurrent reads of the same backlog.
- The Orca panel refreshes when local tasks change and keeps your search and selection.
- The Orca panel reopens an existing worktree after a rename or a failed agent launch. Approve the new workspace and storage permissions when upgrading the panel.
- Added a separate p-backlog Tasks source preview for Orca builds with [PR #26282](https://github.com/stablyai/orca/pull/26282). The existing panel still works independently.
- Updated Hono and removed unused statistics and Git checks.

## 0.14.26

- Statistics tabs start fetching the selected report while the interface loads. Quick returns reuse the project list while its graph checks are current.
- Code and Effect share a background Git cache write when the main branch changes.
- Editing a task skips file checks in unchanged projects.
- After an idle period, code graph checks yield to other requests and reuse SQLite lookups.

## 0.14.25

- A late live connection no longer downloads up-to-date tasks, projects or server memory history a second time.
- Statistics and alerts refresh at midnight in the server’s time zone and catch up when you return after sleep.
- Editing another project no longer reloads the current project’s overview and alerts. Reports that depend on the whole backlog still refresh.
- Code and Effect open faster after a date change by reusing the Git snapshot when branches stay unchanged.

## 0.14.24

- Opening a statistics page no longer loads the same report twice when the live connection starts late. Edits made before it connects still appear automatically.

## 0.14.23

- After a task edit, the server refreshes statistics without rereading the contents of unchanged task files.
- Direct links to statistics start loading the selected report earlier and skip downloading the task list until you open it.

## 0.14.22

- Effect excludes artificial changes at shallow Git history boundaries and refreshes the chart when more history becomes available.
- Effect no longer waits for Code to count file lines after a branch change.

## 0.14.21

- Effect refreshes faster after a pause. It skips repeated Git searches for missing commits until the repository changes or the cache expires.

## 0.14.20

- Code and Effect open faster under CPU load. Repeated requests reuse Git results while branch references are unchanged in standard repositories.

## 0.14.19

- Effect refreshes faster after a pause or a task edit. It skips unchanged repository data and calculates each category estimate once per report.

## 0.14.18

- The service prepares statistics in the background after startup. Effect now checks multiple squash merges in one history scan.
- Effect counts changed lines in batches and reuses saved counts when the main branch changes.

## 0.14.17

- Statistics open faster under load on macOS. The sidebar no longer fetches the full task list, and the published web client avoids duplicate report requests.
- Code and Effect share Git reads. Effect refreshes merge dates after the main branch is rolled back.
- Switching projects in Cost reuses directory ownership lookups and skips Git for directories outside repositories.

## 0.14.16

- Web statistics load faster on large backlogs. The Code tab can show results while Git is still counting changed lines for the Effect tab.
- Statistics now reflect changes made while a report is loading for the first time.

## 0.14.15

- Collapse web navigation into a compact bar with quick access to tasks, statistics, and projects. Scrollbars appear during scrolling, hover, or keyboard focus when content overflows.

## 0.14.14

- The npm package includes an Orca panel for browsing tasks in the active repository, opening web task cards, and launching Codex in a separate worktree.

## 0.14.13

- The task table fits a 320 px viewport while keeping status labels visible.

## 0.14.12

- Statistics tabs use a consistent chart height, with wider charts for the main trends and compact charts alongside related details. Dense tables are easier to read on narrow screens.
- `backlog verify` follows Git file renames when it can match the original lines. When it cannot, `backlog check` still shows the new path.

## 0.14.11

- Update React Router and build dependencies to address npm audit findings.
- Stabilize the WebKit board scroll test and the concurrent Stop-hook test used by release CI.

## 0.14.10

- Save named task views with their search, filters, sort order, and list or board layout.
- Duplicate detection and code-graph statistics distinguish source files across repositories in the same project.
- Repeated checks and Stop hooks reuse Git patch comparisons when the comparison inputs are unchanged.

## 0.14.9

- Search, tags, and filters share a compact toolbar. Remove filters individually and find tags in a searchable list.

## 0.14.8

- Statistics charts no longer cause a second vertical scrollbar on wide screens.

## 0.14.7

- Costs count each backlog command once in mixed Codex Desktop tool calls and attribute it to the command's project.

## 0.14.6

- Tasks can carry an optional probability from 0 to 100%. Filter by a range or find tasks without an estimate in the web app and CLI.

## 0.14.5

- Concurrent rechecks record one candidate and count it once in Quality.

## 0.14.4

- Positive costs below one cent are shown as less than one cent.

## 0.14.3

- Costs include backlog-related Codex usage and estimate its cost at standard OpenAI API prices.
- Quality shows candidate outcomes by model for new Stop hook events that include a model.

## 0.14.2

More reliable backlog checks and task history, plus a Russian plugin card in Codex.

- Codex shows the Russian plugin as `p-backlog`, with a Russian description, an icon, and a screenshot of the task list.
- `backlog check` lists late commits for tasks whose source anchor changed, handles more rewritten branch histories,
  and reports when Git history could not be read. Files kept only in dropped branches or a stash no longer count as
  present on another branch.
- Tasks record full Git commit IDs. Journal compaction preserves the last verification with a commit, and the checker
  can use the current branch's reflog when Git has pruned the original commit.
- Journal events retain millisecond timestamps, so reversing the order of writes within a second no longer changes
  the previous status of an automatically closed epic. If an operation and lock release both fail, the operation's
  error is preserved.
- The CLI handles a closed stderr pipe, and `project delete` counts unreadable task files that it removes.
- Cost reports keep older runs with the original repository when another worktree takes over the same path.
  The Effect report distinguishes projects without repositories from projects without code changes.
- Long project names truncate in the sidebar so task counts and remove buttons remain visible.
- Nested lists and other Markdown blocks stay outside the parent checklist label, so screen readers announce the
  parent item on its own.

## 0.14.1

Rewritten branches keep their candidates, removed lanes keep their costs, and CI no longer depends on Ubuntu mirrors.

- `backlog check`: a mark commit that was the tip of the current branch counts as the current line once that branch
  was rewritten, whatever the rewrite did to its content: `pull --rebase` (including from a URL) or `rebase` with a
  resolved conflict in any file, `commit --amend` followed by a rebase, `rebase --autosquash` and
  `rebase --update-refs` for the branches of a stack. An edit to the task's lines is a candidate again instead of
  silently disappearing. A rebased lane checked from `master` and a branch reset back past the mark still count as
  another branch. A git failure while reading the branch's reflog leaves the task unchecked.
- Costs: runs and tokens of a git worktree that lived outside the repository directory stay with the repository's
  project after `git worktree remove`. While such a worktree exists, the service remembers its root and main
  repository from the working directories of transcripts and CLI runs; a live repository at the path still wins.
  Worktrees removed before this version are not recovered.
- CI: the Linux end-to-end job no longer installs fonts through apt, so an outage of the Ubuntu mirrors no longer
  fails CI and blocks a release.

## 0.14.0

Projects with several repositories, a single "state at the task's mark" for `backlog check`, and fixes from the full
review.

### `backlog check` and git

- In a project with several `repos`, each task is judged in its own repository. The repository is chosen by the
  commit the task was created or verified on, then by where the file exists, where the anchor matches and where the
  path was ever committed. `source-missing` is reported only when the file is gone from every repository, `close`
  finds the fixing commit in any of them, and `new` / `verify --source` check the file in the repository you run them
  from. When the choice is ambiguous, nothing is written: no first anchor, no moved source, no verify commit.
- `backlog verify` records the `HEAD` commit in the journal's `verified` event (new optional field `commit`). A
  verified task now has one base for every worktree: a worktree that was behind and then fast-forwarded no longer
  shows an edit the verifier had already seen. Older events without the field fall back to the reflog as before.
- The state of the code at a task's mark is computed in one place (commit of the mark, then the reflog, then the
  date), and candidates, line tracing, the symbol filter, the diff excerpt, known and late commits all use it.
- A task whose mark commit was rewritten by `pull --rebase`, `commit --amend` or a squash merge is judged as being on
  the current line when its content reached `HEAD`, so an edit the rebase brought in makes it a candidate again. An
  unmerged branch, a rebased lane checked from `master` and a detached worktree stay "another branch": no candidate
  and no first anchor taken from that branch's text.
- A git failure in `merge-base --is-ancestor`, `log --first-parent` or `cat-file` leaves the task unchecked instead of
  being read as "not an ancestor" or "no late commits". A branch with no common history with `HEAD` is "another
  branch" in a full clone and unknown in a shallow one; in a shallow clone a task whose mark commit is missing waits
  for its first anchor.
- A verified task awaits a merge from its verify commit, so a task created on a branch and verified on `master` no
  longer hangs as "awaiting merge".
- "File gone" is detected on a branch that merged `master` (path history is read with `--full-history`).
- `check` and the Stop hook run from a git hook in a linked worktree now look at the project's repository: git is
  started without `GIT_DIR`, `GIT_INDEX_FILE` and the other variables a hook inherits.

### Tasks and storage

- A project directory behind a symlink is loaded, and `new` no longer creates a duplicate project with the same
  prefix; `project delete` removes only the link. A broken link or a task file that is a link is a parse error.
- `project delete` and `project status` (and the project API) match the exact directory ID: an ID in a different case
  on macOS and Windows no longer deletes or changes another project.
- Writes under a lock share one helper: a failure to release the lock or sync the directory after a write is a
  warning, not a "not written" error, including for the runs log.

### Costs and Effect

- Prices for current models from Anthropic's price list: Fable/Mythos 5.2, Sonnet 5.5, Haiku 5.5, Opus 4.5, Sonnet
  4.5, and fast mode of Fable/Mythos 5.2 and Opus 4.8. Haiku 5.5 is billed at two rates: a request longer than 100,000
  tokens including cache is billed entirely at the higher one.
- Costs keep runs and tokens from directories that no longer exist: a deleted `cwd` is matched to the project through
  its nearest existing parent and that parent's git repository. A relative path in `repos` no longer covers the
  directory the server was started from.
- Cost history survives a change of the usage cache format, a downgrade of the package and a damaged cache entry:
  buckets of transcripts Claude Code has already deleted are carried over, and the cache is now written durably,
  since it is the only copy of them.
- Effect names the reason the noise share is empty (no commits, no extracted tasks, open tasks not estimated) instead
  of always saying "no commits after adoption".

### Web app

- An unknown address shows "Page not found" inside the app instead of the crash screen. Links in a task description:
  app paths go through the router, `http(s)` opens in a new tab, anchors and `mailto` work as is, anything else is
  plain text.
- A checklist with blank lines between items shows one checkbox per item.
- Text typed into the description while it is being saved is no longer lost.
- Tapping the dimmed backdrop saves a pending edit of the title, tags or epic, like the close button and Esc, instead
  of asking whether to leave without saving.
- The delete-project dialog counts task files whose frontmatter can't be parsed, which are deleted with the project.

### CLI and service

- `backlog … | head` no longer crashes with `write EPIPE`; the run is still logged.
- `setup` carries on when writing one agent's config fails, names that agent and exits with a failure code.
- Windows: the server with a PID of 65536 or more is stopped on service reinstall and uninstall.

### Security and release

- `zod`, `hono` and `@hono/node-server` are updated to patched versions; CI runs `npm audit --omit=dev` as a separate
  job.
- The release workflow grants `id-token: write` only to the publish job, which publishes the tarball built and tested
  by a separate verify job with `--ignore-scripts`; release actions are pinned by SHA.

## 0.13.1

Follow-up fixes from the full review and a second pass over `backlog check`.

### Tasks and storage

- A write that reached the disk is no longer reported as failed. When syncing the directory, removing the temporary
  file or releasing the lock fails after a task, `project.md`, the journal or a settings file was written, the command
  warns and carries on; repeating `new` after such a warning no longer creates a duplicate.
- Tasks of a project whose `project.md` is broken are called "not loaded" instead of deleted or not found — in the
  CLI, the web app and the API — and references to them are reported as `reference-unparsed`. A broken `project.md`
  that covers a directory more precisely than its parent project stops `new`, `list`, `take`, the Stop hook and Costs
  instead of handing the directory to the parent.
- A task of an epic whose file can't be parsed can still be edited and is not deleted while the epic is unreadable;
  `check` reports `epic-unparsed`.
- Cleanup no longer holds the locks of the tasks it deletes while it waits for the journal.
- Windows: releasing a lock retries while another process holds the file, an abandoned lock is taken over within the
  usual limit, and a lock that can't be removed no longer turns a finished write into an `EBUSY` error.

### `backlog check` and git

- An edit that arrives by fast-forward (`git pull`, `merge --ff-only`) with a commit date earlier than the task's
  mark now makes a task without an anchor a candidate. Commits are counted from the checkout the task was written
  against — its creation commit, or `HEAD` from the reflog — when the file differs from it. The symbol filter and the
  diff excerpt use the same base, so such an edit keeps the candidate, shows its diff and doesn't rewrite the anchor.
- The Stop hook names a task again in the same session after it was verified and its lines changed again, and also
  when its lines change again without a verify. Shifted lines and edits further away don't repeat it, and sessions in
  different checkouts don't wake each other with their verifies.
- A copy of the task's commit next to someone else's edit is recognised, a line of a task without an anchor is traced
  from the task's creation commit, and a file removed from the index but still on disk counts as "changes unknown".
- In a directory git doesn't trust, `check`, `verify` and `new --source` give the ready-to-run
  `git config … safe.directory` command for the repository root (`trustCommand` in `check --json`). When git can't
  tell whether the clone is complete, an unmerged branch is reported as unknown instead of "not awaiting merge".

### CLI

- `backlog --help=x`, `--h` and `-hx` print help instead of an error.
- `take --path` from a nested git repository or a linked worktree counts the path from the project's repository.

### Web app

- Requests to the API have a time limit — 60 s to read, 120 s to write: a server that accepted a request and went
  silent ends with "didn't answer in time" instead of loading forever. A save's limit is counted from the moment it
  is queued, and a timed-out write says the change may have been written.
- An ID typed into the links field but not added counts as an unsaved edit: closing the card asks instead of dropping
  it.
- "Saved" reflects the card's own saves, so a later successful save doesn't hide an earlier failure, and a draft field
  recognises its last save after an x → y → x edit.
- The settings and projects error screens stay while a retry is running, "Retrying…" shows only after the button is
  pressed, and focus isn't lost after a successful retry.
- The delete-project dialog no longer picks up the project row's bold text and hover, and typing in the card no
  longer forces a layout on every keystroke.

### Statistics

- The "Created" summary by weeks says "since the week of <date>" and doesn't invent an average for a project started
  in the current period.
- Costs: a directory of an inactive project nested in another project's repository is no longer counted for that
  project.

## 0.13.0

Fixes from a full review of the code base.

### Tasks and storage

- An epic with open tasks can no longer be closed by hand, from the CLI or the web app; closing tasks in bulk closes the
  epic together with its tasks. Closed tasks of an open epic are kept until the epic closes, so its progress doesn't
  drop; `close`, `show`, `--json` and the web app say "deleted after the epic closes" instead of a wrong date.
- A task file or `project.md` that isn't UTF-8 is no longer damaged by a write: it is reported as "not UTF-8" and the
  write is refused.
- A broken `project.md` is named with its reason instead of "project not found" or "No projects", and `new` no longer
  creates a duplicate project next to it.
- The journal waits for its lock instead of appending without it, and a busy journal no longer holds the task file's
  lock. Writes are synced to disk, including the directory after a rename and appended journal lines; a task number is
  never handed out twice, even after a task file is deleted or the journal is compacted. `~\` in `BACKLOG_DIR` points
  to the home directory.

### `backlog check` and git

- A git failure, an unreadable branch or a shallow clone no longer turns into a false answer. `check` reports
  `merge-state-unknown` and `project-branches-unreadable` instead of "awaiting merge", "nothing changed" or "file
  missing", and `verify --source` and `new --source` warn that the path wasn't checked.
- `verify --source` refuses a path that `check` would report as missing, and `new` warns about it; a folder or a file
  from another branch is accepted.
- Diffs no longer depend on the user's `diff.context` and paths are passed to git literally, so `src/[id].ts` is not
  mixed up with `src/i.ts`. A new untracked file counts as "changes unknown", not "no changes".
- `source-moved` names the renamed code file. Without git history, an anchored task whose file came back is checked
  and its episode closed.
- The Stop hook remembers only the tasks named in its reason; the rest are named on the next turn.

### CLI

- `-h`/`--help` shows help only when it is an option of the command: `new --title -h` is refused with a hint instead
  of printing help with exit code 0. A value starting with `-` suggests `--option=value`, and a repeated option is
  refused.
- `status`, `priority`, `category` and `project status` with the current value say "already …" and write nothing.
  `service status` exits with code 4 when the service isn't installed or doesn't answer.
- Running `service install` again keeps the installed service's port; an explicit `PORT` changes it.

### Web app

- The web app no longer freezes offline: requests always go to the local server, only server errors are retried, and
  "not found" shows at once.
- The task card doesn't close while a field is still saving. A failed save keeps the card open with the error; if the
  server doesn't answer for 5 seconds, closing asks whether to leave and warns that the change is lost if the write
  fails. A draft field that failed to save twice in a row sends the edit on retry instead of reporting a false
  conflict.
- Board: the move note no longer covers the bottom cards, also on narrow screens; a move error goes away with its
  note; Undo restores the confirmed status and doesn't clear another move's note; the opened card scrolls into view.
- Card alerts are grouped in one sticky block, and "Saved" stays visible next to them.
- Bulk-action errors are no longer read twice by screen readers, chart steps taken with the arrow keys are announced,
  and the confirmation dialog's description is read out.

### Statistics

- A task that was reopened and closed again counts as closed once, everywhere.
- The average number of new tasks counts from the project's first task, so quiet weeks are included; the summary says
  "since <date>" when the backlog is younger than the window.
- Costs: days without tokens no longer turn an unknown price into $0, the "at API prices" card and its tooltip agree
  when a price is unknown, and models without a price are marked.
- The memory panel keeps its error across background polls, and "Retrying…" shows only after the button is pressed.

## 0.12.2

- The board fits the window: each column scrolls on its own, so column headings stay in view and the horizontal
  scrollbar is at the bottom of the screen. The note after a move is a neutral panel over the bottom of the board, like
  the list's bulk-action panel: it no longer pushes the columns down, and focusing Undo doesn't scroll the page.
- Dropping a card on "done" while closed tasks are hidden by the filter now shows the note with Undo too; before, the
  card vanished silently, and closing the last open task replaced the board with "No open tasks".
- The board shows the keyboard hint (Space picks up a card) on screen, epic and blocked labels on a card show their
  tooltips again, and a move note now always goes away after 15 seconds once focus is elsewhere.
- Error messages in the web app tell what to do next: a server error adds "Retry; if it keeps failing, restart the
  backlog server", and "the server is not responding" now suggests `backlog serve` or `backlog service install` instead
  of `npm start` in the repository and a macOS-only `launchctl` command.
- Hover highlights apply only on devices that can hover, so they no longer stick after a tap on a phone or tablet.

## 0.12.1

- The "List / Board" switch moved from the filter chips to the page heading and became a segmented control with icons,
  so it no longer looks like one more filter. After a card is dropped in another column the screen reader hears one
  message — the new status with Undo — instead of two.

## 0.12.0

- The web app shows tasks as a board too: the "List / Board" switch next to the search, a column per status in the
  filter plus "done" as a drop target, and cards dragged between columns with the mouse, by touch or from the keyboard
  change the task's status, with Undo. The view is kept in the address (`?view=board`), so filters, projects and the
  task card work the same as in the list.

## 0.11.0

- `backlog check` and the Stop hook no longer ask to re-check a task whose own lines are intact. Before, lines inserted
  right next to the task's line, an edit of a neighbouring line or more uncommitted edits in the same file after the
  task was filed counted as "the code changed", and the agent spent a turn only to move the task to its new line; now
  the task moves there silently. Anchors written by earlier versions get the hash of the task's own lines on the next
  check while their lines are still in place.
- The Stop hook no longer stops the session for a task whose `source` has no line number when its file changes:
  such reminders never led to a fix. `backlog check` still lists them.
- The skill now has the agent re-check only the tasks the Stop hook names, and in Claude Code hand that re-check to a
  subagent. A hook turn in a long session cost about 4 million tokens, almost all of it the session's context re-read
  on every request; one turn grew to 16 requests by working through every other candidate too.
- `backlog take --next` first hands out a task of the project that is already in progress and has not changed for over a
  day, with a note to finish it, before any new task. Before, a task taken and abandoned by an earlier session stayed in
  progress for weeks while `--next` kept taking new ones.
- New alert "Checklist done but the task is not closed" for a task in progress for over a day with every checklist item
  checked; it shows in the statistics and once a day in the Stop hook.

## 0.10.2

- `backlog serve`: a project created in the first moments after the server starts now updates live in an open web UI
  right away. Before, edits to its tasks reached the web only after something else changed in the backlog folder.
- Fix effectiveness statistics: a fix now gets the date it landed in the main branch also when the branch had more
  commits after the fix or was merged through an intermediate branch. Before, such a fix had no landing date.
- In Safari and Firefox, Cancel in the delete-project and bulk-close confirmation dialogs opened with the mouse returns
  focus to the button that opened the dialog instead of the start of the page. The language button pressed from the
  keyboard no longer loses focus while the language changes.
- Memory on the Usage tab is labeled in MiB (`МиБ`), the unit it is measured in; before, the label said MB.
- If the language setting file becomes unreadable while the service runs, this is written to the service log once
  instead of passing silently.
- `backlog check`, `new`, `take` and the Stop hook no longer fail with a generic error when the current folder's git
  data is unreadable, warn about an unreadable project repository once per command instead of twice, and run git for
  the current folder once.
- `backlog hook stop` with an extra argument is no longer counted as a Stop hook run in the statistics.
- Two projects for different repositories with the same folder name created at the same moment no longer fail with
  EEXIST; each gets its own project.
- `backlog check` reads diffs correctly when git is configured with `diff.suppressBlankEmpty=true`; before, blank
  context lines were dropped and task lines could be tracked to the wrong place.
- The "file is locked" message prints the seconds like other numbers (no-break space, localized digits).

## 0.10.1

- Two agents creating the first task in a new repository at the same time now both get the same project. Before, one
  of them could rarely create a second project for the same repository (for example `spa-2` with prefix `SPA2`), and
  the tasks were split between the two.
- The test suite can no longer reach a running `backlog serve` on the default port 4317: tests and the Node processes
  they start refuse to listen on or connect to it, and the Windows service tests write only to temporary folders, never
  to the real Startup folder.

## 0.10.0

- In Safari and Firefox, after a bulk action done with the mouse, focus now moves to Undo, and after the epic filter
  disappears it moves to the next toolbar control, as it already did in Chrome and with the keyboard. Before, the click
  left focus on the page content.
- Statistics charts now look the same: every chart has horizontal grid lines (the Debt, Usage and Check precision
  charts with two value axes had only the top and bottom border), the hover cursor of the period charts is one framed
  band in theme colors under the hovered period (before, the Debt, Created, Check precision and Usage charts drew
  recharts' fixed light-gray line, and the Effectiveness chart a band without a frame), and the "decided" axis of the
  Check precision chart is shortened like the other count axes (`1.2K` and `1,2 тыс.`, not `1200`).
- `backlog serve --port ""` now fails with "--port: expected a number from 1 to 65535" and exit code 1, like any
  other invalid port, instead of silently starting on the default port 4317. An empty `PORT` environment variable still
  means "not set".
- A Stop hook command with options before the event (`backlog hook --agent codex stop`) is now recorded in the run log
  and statistics as a Stop hook run; before, it counted as an ordinary `hook` command.
- Ages and times to close in days (median, 90th percentile, a stuck task) are now printed in Russian with the thousands
  separator, like every other count (`1 234 дн.`, not `1234 дн.`), and so are the weeks of the debt forecast in both
  languages (`1 500 нед.`, `1,500 wk.`). In English, the forecast ("about 1,500 wk.", "0.8 tasks a week") now keeps
  the number and its unit together with a no-break space, as the other counts do.
- `backlog check` no longer leaves a task created on a branch "awaiting merge" forever when that branch was merged by
  squash or rebase while the local branch still exists; in 0.9.0 the wait ended only once the task's creation commit
  itself was in the current branch. The branch now counts as merged once the current branch's history has, for every
  file the branch changed, the branch's version of the file, or a copy of the branch's whole change to it in one commit
  (squash), or a copy of each of the branch's commits to it (rebase); edits elsewhere in the same file do not matter,
  and later edits do not undo it. A task whose creation commit is gone from the repository no longer waits either.
- `backlog check` makes fewer needless re-check requests for a task without an anchor. In 0.9.0 only a merge commit
  that brought nothing beyond the task's creation commit was ignored; now commits that only repeat what the creation
  commit already had are ignored too: the squash commit of the task's branch, copies of each of the branch's commits
  to the file (a rebase, or cherry-picks into the main branch or into another branch merged later), a commit that
  brings the file to its version at the task's creation, and a merge commit that brings only such commits. This works
  for a task created on a detached HEAD as well. Of the copies of an edit only the earliest counts: a later repeat of
  it, edits made after the task was created and later edits of the file still make the task a candidate, even when
  they repeat a branch edit that was undone before the task was created. A commit that brings the file back to its
  version at the task's creation is ignored wherever it is.
- `backlog check` recognizes such a copy by `git patch-id` together with the exact text of the changed lines, so an
  edit that differs only in whitespace (indentation in Python, for example) is not a copy, and the copy has to sit at
  the same place in the file: the same edit made to another, identical part of the file does not count, while lines
  added or removed elsewhere in the file in the meantime do not matter. A change whose surrounding lines (3 on each
  side) were edited in the meantime, or that was resolved by hand in a conflict, is not recognized, and its task is
  treated as in 0.9.0. An edit of a binary file counts as a copy only with the same contents before and after it, on
  git older than 2.39 too.
- A repository without commits yet is checked as having an empty history instead of reporting it unreadable, and a
  failure to run git is reported as unreadable history rather than "not a git repository".
- A task's `source` written with Windows backslashes (`src\lib\a.ts:12`) or with `.`, `..` or a doubled `/` inside the
  path (`src/./a.ts`, `src/x/../a.ts`, `src//a.ts`) now means the file git knows (`src/lib/a.ts`, `src/a.ts`)
  everywhere. 0.9.0 only dropped a leading `./` and trailing slashes, so such a source did not match the paths git
  reports: the task got no "code changed" re-check in `backlog check` when its file changed, its function was not
  found in the code graph, statistics put it in a folder of its own (`src/.`, `src/x/..`) outside hot spots, churn and
  debt density, and `backlog take --path` missed it or, for `src/../lib/a.ts`, took it for `src`. Leading `..` segments
  are kept (`src/../../shared/a.ts` is `../shared/a.ts`), and so are drive (`C:/`) and network (`\\server\share`)
  roots; a source ending in `.` or `..` names a folder in statistics (`src/shared/.` is `src/shared`, `src/shared/..`
  is `src`). `backlog take --path .` run outside the project's repository now takes all open tasks of the project that
  have a source, as `--path ./` already did.
- When looking for duplicates, `backlog check` and `backlog new` now treat these spellings of one file's path
  (`src/./queue.ts`, `src\queue.ts`, `src/x/../queue.ts`, `.//src/queue.ts` next to `src/queue.ts`) as the same place.
  Such a duplicate in one function was missed or found only through the code graph: its candidate episode closed when
  the graph was missing and opened again once it came back, so statistics counted that duplicate signal twice.
- A task file created in the first moments after `backlog serve` starts (for example by an agent while the service is
  starting) now reaches an open web interface without waiting for another edit. The file watcher could miss files that
  appeared before it finished its initial scan; now the server reloads the backlog once when the watcher is ready.
- The web API now rejects a request body larger than 1 MiB with `413` and "Request body is larger than 1 MiB" instead of
  reading it whole; a task description edited in the web UI is far below that. A closing reason made of a very long
  run of spaces or line breaks (about 100,000 characters, from `backlog close --reason` or the batch close in the web
  UI) no longer keeps the process busy for seconds: it is normalized in linear time, with the same result as before.
- When the backlog directory cannot be written to (no permission, read-only file system, full disk) and `.settings.json`
  does not exist yet, every command and `backlog serve` now say so once on stderr: "Could not save the language to
  .../.settings.json: EACCES ...". Before, the failed write was swallowed without a trace and the language was silently
  detected afresh on each run, so it could flip with the shell's locale. The command or the server still runs.
  `backlog serve` also reports an unparsable `.settings.json` once, not twice as before.
- Clean-up of old closed tasks after a command no longer stalls it for 5 seconds per busy task file: when several of
  those files are locked by another process (a parallel command, an editor), the whole set now waits for the locks
  once, up to 5 seconds in total, instead of 5 seconds for each locked file. Files that are free are still locked and
  processed.
- `backlog check` no longer reports a project repository that belongs to another user (git's "dubious ownership") as
  "not a git repository", which sent people to edit `repos` in `project.md`. It now reports `project-repo-unsafe` and
  names the fix, `git config --global --add safe.directory <path>`. git's error is recognized by the untranslated
  `safe.directory` hint in it, not by its wording, which differs between git versions and languages.
- An installed service file that `backlog service status` or `backlog stats` cannot read is named in a warning, and
  they use `PORT`. An agent directory that `backlog setup` or `backlog config` cannot read (for example, `CODEX_HOME`
  without permission) is named in a warning and that agent is skipped, while the other agents are set up as usual;
  before, it was reported as "not found". The same goes for a Claude Code settings file that cannot be read: before,
  `backlog setup` stopped there without setting up Cursor or Codex, and `backlog config language` saved the language
  but did not relink any skill. Now Claude Code is named in a warning (`backlog setup` skips it and still exits with
  code 4), and the other agents are set up or relinked as usual. `backlog config language` still repoints an existing
  Claude Code skill link to the new language (it cannot tell whether a plugin provides the skill, so it never creates
  a link there); without such a link it says the link was left unchanged and asks to re-run the command once the file
  is readable. A skill link, or a legacy skill link of Cursor or Codex, that `backlog setup --remove-manual` cannot
  remove is named in a warning, the agent's hook is still removed, and the command exits with code 4.
- The statistics of a project whose directory is named `all` are no longer shown as the statistics of all projects (or
  the other way round) after switching between the two in the web UI.
- The card of a closed task whose file lacks the closing date or the reason (or has a blank one) now says "Closed,
  date not recorded" / "reason not recorded" instead of leaving a blank after "Closed" or a dangling dash.
- The chart scale (week / day) picked on the statistics page now applies to other open tabs at once. With browser
  storage blocked, "new" badges also work for tasks created while the tab is open.
- The confirm button of the delete-project and close-tasks dialogs stays reachable with Tab while it is not yet
  available, like the other unavailable buttons; it is still announced as unavailable.
- A tag with a comma inside, written by hand in a task file (`tags: ["ui, web"]`), is now read as separate tags (`ui`,
  `web`), the way `backlog new --tags` and the web form already split it, and the next save of the task writes them
  back to the file as separate tags. Before, such a tag showed up as one chip, and clicking it in the web list (or
  following it from the statistics) showed no tasks.
- On the statistics page of a project whose id has spaces or non-Latin letters, the tab being loaded is now highlighted
  and the page is marked busy, as for other projects.
- `backlog serve` (the background service included) is no longer recorded as a command run: stopping or restarting the
  service no longer adds a `serve` row with an uptime of hours to the Commands table on the cost tab, or counts it in
  "other commands". `serve` records already in `.runs.jsonl` are ignored by the report too.
- An invalid `PORT` (not a number from 1 to 65535) is no longer silently replaced with 4317 when no service is
  installed: `backlog stats` warns about it and prints the summary without the web link, and `backlog service status`
  rejects it with exit code 1, as `serve` and `service install` already did.
- A command that waits 5 seconds for a busy `journal.jsonl` appends its events without the lock; when that happens
  while compaction is rewriting the journal, compaction now carries such lines over into the compacted file, including
  a line that was still being written when compaction read the file. If the journal was replaced by a different file
  in the meantime, compaction leaves it as is.
- A task source or project repository path that cannot be read (no permission, a name too long, a symlink loop) is
  reported and skipped instead of being treated as missing: `backlog check` and the Stop hook print a warning with the
  path and the error and leave the tasks with that source out of this run (no `source-missing` or `source-changed`
  for them, other tasks are checked as usual); `new --source` and `verify` warn and save the task without a new anchor;
  `close` warns and skips that repository. A repository path in a `project.md`, or the current directory itself, that
  cannot be read is named in a warning when the CLI or the Stop hook looks up the project of the current directory. A
  source that is a directory, does not exist or runs through a file (`src/a.ts/b.ts`) is still treated as having no
  file to read.

## 0.9.0

- `backlog close <ID> --as fixed --reason "Fixed in <sha>: …"` on a task closed with `status <ID> done` now attaches the
  fix commit without reopening it (exit 0 instead of 3; status and closing date stay). Statistics then count that
  closing as fixed, so Effect sees the commit. `status <ID> done` suggests this command, and returning a fixed task to
  work prints its earlier commits so the next `--reason` starts with them (statistics count the first commit).
- The skill asks the agent to close a task only after tests, checks and review, right after committing, with the hash
  from `git commit`; `status done` is for changes that the user will commit later or that have no commit.
- Re-checks are quieter. "Code changed" for anchored tasks is raised only when the task's own lines (±2) changed
  after the state the task was last verified in; switching to a branch without that state no longer raises it.
  "File missing" is raised only when the file was deleted or renamed on the current branch, is deleted in the working
  tree, or is unknown to git — a file that lives on another branch no longer counts. A renamed file whose task lines
  are intact moves the task's `source` by itself (`source-moved`). Replayed on a real backlog, re-check candidates
  went from 112 to 76 (precision 17 % → 23 %) without losing any task that a re-check led to close.
- `backlog new` and `backlog check` treat two open tasks as a possible duplicate only when their `source` is in the
  same file and their titles share several words, or when the titles are nearly the same (version numbers and dates
  are compared whole). Shared words alone — review-nit groups, one area of the code — and the same line or function
  with unrelated titles no longer count. On a real backlog, check offered 6 pairs instead of 159 and `new` refused 5
  times instead of 73, still catching the known duplicates it caught before.
- The web list "Closed by the agent" and its chip count no longer include tasks a person closed in the web UI (the bulk
  "Close as obsolete" action and epics that closed after it); tasks closed through the CLI stay there. `GET /api/tasks`
  gains a `closedInWeb` field. An unreadable project journal no longer breaks the board — the server warns instead.
- `backlog new` keeps `manual` as the default for `--found`, and `--help` says so; the skill tells the agent to always
  pass `--found` (without it the task does not count in Effect). The skill's exit-code table for `take` explains that
  code 1 also means a write conflict or a validation error.
- `backlog prune --all-projects` considers only active projects, like `list` and `stats`.
- `backlog setup` recognizes the earlier PowerShell form of the Claude Stop hook and replaces it instead of adding a
  second hook; `setup --remove-manual` removes it too. Codex and Cursor Windows hooks are recognized whatever the CLI
  bundle file is named.
- CLI commands that reopen an epic that had closed by itself (including `backlog new --epic`) say so on stderr, and
  `new --json` shows the epic's current status.
- `backlog new` in a new repository no longer reuses a prefix declared in another project's `project.md` whose header is
  broken.
- Hotspots, churn × debt and debt density put tasks with a source like `./src/…` into `src` and files in the repository
  root into `.`; a source pointing at a folder with a trailing slash counts in that folder again.
- The Code tab counts files such as `X.test.tsx.snap` as tests, as its explanation says; the code cache version is
  bumped, so the git history is read once more after updating.
- Effect shows "≈" only for numbers that include an estimate of pending tasks — the same rule for tiles, the summary,
  the chart tooltip and the projects table. The accuracy chart shows a point at 0 %. Chart tooltips and the weekly
  trend group digits like the tables. English durations of 1000 days and more group digits too.
- "Created today / closed today" count from local midnight to now, like the daily rows.
- A duplicate candidate of a task from an unmerged branch is recorded in the journal exactly as it is shown, so check
  accuracy no longer loses it; the "unknown journal lines" warning also counts candidate events with renamed values.
- The language switch in the web UI unlocks as soon as the setting is saved instead of after every query refetches.
- A failed task or project write in the web UI resets the server caches, so the UI never shows a half-written state.
- `.hook-turns.json` and `.candidates-shown.json` store local times with an offset, like the other files.
- Releases are published from a tag only after CI is green for that commit and `test:package` passes, with a pinned npm
  version.

## 0.8.1

- Effect counts every task recorded as `incidental` again, including tasks recorded by earlier versions, where
  `incidental` was the default. Without such tasks the tab explains why there is nothing to measure, and the share of
  unrelated edits shows "—" instead of 0 %.

## 0.8.0

- The task list no longer says "No tasks yet" while the project list is loading or after it failed to load: it shows
  loading, or the error with Retry — in the list and in the sidebar.
- A task file locked by another process no longer aborts the whole closed-task sweep or `backlog check`: the task is
  skipped as busy and the rest continue. CLI commands that change a task report the lock and exit with code 4.
- A bulk action continues when one task fails to write: that task is reported as failed (new skip reason `failed` in
  `POST /api/tasks/batch`), the others are changed and can be undone.
- `backlog check` reports failed anchor updates as `fix-failed` problems (exit code 5) and warns when a project journal
  cannot be read instead of silently ignoring branch origins.
- `backlog take --next` exits with code 2 ("nothing to take") instead of 3 when the only tasks left are already in
  progress.
- Effect also counts fixes closed 12–13 weeks ago, as the 13-week retention window always intended; numbers may shift
  slightly.
- The service's report cache drops expired reports, so its memory no longer grows with every day of uptime; the code
  cache keeps a hash of what it wrote instead of a full copy.
- The code-graph state on the Quality tab refreshes as fast as in the project list; a failed task edit no longer drops
  cached statistics; an epic reopened by the service no longer triggers a second full reload in open tabs.
- Two agent hooks finishing at the same time no longer lose each other's "signal shown" marks.
- New task numbers ignore directories and files without `.md` named like a task ID.
- A repository in a directory whose name starts with `..` (for example `~/..cfg/repo`) is recognized as inside the home
  directory.
- An unreadable `project.md` is reported as an error instead of "project not found".
- `backlog stats` on Linux no longer runs `systemctl` just to print the web address.
- Tables on the Quality tab group digits like the rest of the statistics; the memory chart caption says "over 1 hour".
- The web build fails if a Node-only module ends up in the browser bundle.

## 0.7.0

- Project journals are compacted once a day, by the service and after CLI commands other than the agent hook. Removed:
  events of tasks whose file no longer exists and whose last event is older than 13 weeks; check events (`candidate`,
  `candidate-gone`, `candidate-filtered`, `verified`) older than 13 weeks; unreadable journal lines written before the
  first event of the last 13 weeks. Kept: the whole history of tasks whose file exists, the event that opened a
  still-open check episode and the earliest event. Statistics reports stay the same after compaction; only the
  journal's own line counters (task count, unreadable and unknown lines) change.
- Effect splits a commit shared by several fixes, and takes the samples for the pending estimate, only from fixes
  closed within the last 13 weeks, so compaction cannot change them. Numbers on the Effect tab may shift slightly after
  updating.
- The graph filter records a filtered candidate once per check episode instead of on every check. "Filtered out" in
  the Code graph panel of the Quality tab now counts episodes; repeats recorded before the update stay in the count until they age out of
  the 12-week window.
- The usage cache drops usage older than 13 weeks; "By model" now covers the last 30 days. The Cost tab says since
  which date usage data exists when it starts inside the 12-week window.
- The CLI run log is kept for 13 weeks (was 12), and the agent hook trims it too, so without the service it no longer
  grows with every agent turn.
- On macOS the service log is trimmed to its last 256 KB once it exceeds 1 MB. On Windows a log over 1 MB is moved to
  `p-backlog.log.old` when the service starts (at sign-in or `backlog service install`).
- Without the service, closed tasks older than 7 days are deleted after a CLI command other than the agent hook, at
  most once a day, and the command warns about tasks it could not update and files that keep epics open. The service
  marks its own hourly sweep, so while it runs the CLI does not repeat the sweep. The service's cleanup steps (closed
  tasks, journal compaction, run log, service log) no longer stop each other when one fails.
- Every statistics panel shows its period with dates; the Effect tab says "over 12 weeks (since adoption, if later)".
  The "90 days" code churn caption spans exactly 90 calendar days. The Effect chart's bars are labelled "on topic in
  pull requests": pull request lines without the fixes of backlog tasks; "in pull requests" everywhere else means all
  lines of the commits.
- Effect counts only tasks the agent explicitly recorded with `--found incidental`. Review and audit findings, tasks
  recorded at the user's request and every task recorded before this version (earlier versions wrote `incidental` by
  default, so those cannot be told apart) are no longer counted as a gain; they stay on the Quality tab under Origin.
  `backlog new` now defaults to `--found manual`, and the skill tells the agent to pass `--found incidental` for
  problems it noticed itself. Effect numbers drop after updating until new tasks are recorded this way.
- After updating, reinstall the service (`backlog service install`) so the running server serves the new API.

## 0.6.0

- Statistics on the server read only what was appended to project journals and the CLI run log, keep parsed task
  histories between requests, and rescan git only for new commits (a new day no longer rescans the 90-day window, and
  if reading the main branch's log fails, the repository is shown as unavailable for that refresh instead of silently
  showing no changes); a change in one project no longer drops the cached reports of the others.
- The Code tab's commit counts now also include commits of merged branches that git history simplification used to
  skip (a merge tree-same with a parent: a change and its revert, `merge -s ours`, a change already cherry-picked) —
  on ordinary histories nothing changes.
- The code cache file format changed, so the first run after this update rescans git once.
- An event appended to a project journal or the CLI run log no longer merges with the last line when that line lacks
  a trailing newline (a hand edit, an interrupted write): both events stay readable.

## 0.5.1

- Every statistics chart (debt, created, check precision, effect, usage) has its own "week / day" toggle: 12 weeks or
  30 days; the choice is remembered per chart. Cost history is now kept for 12 weeks, so weekly usage fills in as data
  accumulates (Claude Code deletes transcripts after 30 days by default).
- Codex and Cursor share one skill link in `~/.agents/skills` (Cursor reads it too); `setup` removes the older
  `~/.cursor/skills` / `~/.codex/skills` links it made, and `setup --remove-manual --agent cursor` keeps the shared
  link while Codex still uses it. Before, Cursor listed the skill up to three times.
- On Windows, writing a task file waits up to about 5 seconds (was about 1.3) for another process such as an
  antivirus or indexer to release it.

## 0.5.0

Claude Code plugin and other agents:

- The repository is a Claude Code plugin marketplace: `/plugin marketplace add expatriate/p-backlog`, then
  `/plugin install p-backlog@p-backlog` (English skill) or `p-backlog-ru@p-backlog` (Russian). The plugin brings the
  skill and the Stop hook; the CLI still comes from npm, and the plugin needs p-backlog CLI 0.5.0 or newer (older CLIs
  reject `hook stop --agent`).
- `backlog setup` connects Codex CLI and Cursor too: it finds them by `$CODEX_HOME`/`~/.codex` and `~/.cursor`, links
  the skill and adds the Stop hook to their `hooks.json`; `--agent claude|codex|cursor` limits it to one agent. Codex
  runs the new hook only after you approve it once in `/hooks`; `setup` reminds you.
- `backlog hook stop --agent codex|cursor` reads their Stop events; Cursor gets the re-check request as a follow-up
  message.
- With the plugin enabled, `setup` leaves Claude Code alone; `backlog setup --remove-manual` removes the skill links
  and Stop hooks installed earlier; it cannot be combined with `--service`. Two Stop hooks in one turn (plugin and
  manual) answer once.
- `backlog config language` switches the skill for every agent where `setup` installed it and, with the plugin, tells
  which plugin to install.
- Cost statistics note that Codex and Cursor usage is not counted.

## 0.4.0

Bulk triage in the web UI:

- Select tasks with checkboxes (row checkboxes, "select all visible", Shift+click or Shift+Space for a range, Space on a
  row's link) and act on all of them at once: close as obsolete with a shared reason, change priority, or move to an epic /
  out of an epic. Alt+A (⌥A on macOS) jumps to the actions.
- After an action a notice shows the result ("Closed 11 of 12", skipped tasks as links with the reason) and an **Undo**
  button that restores status, priority and epic for tasks nobody changed since. An undone close does not count in the
  statistics.
- The server applies a batch task by task under the same file locks and version checks as single edits
  (`POST /api/tasks/batch`); a task locked by another process or changed on disk is skipped, the rest are applied.
  Selections over 500 tasks are sent in parts.

Other changes:

- An epic closed automatically because all its tasks were done reopens when one of its tasks is open again (edit, undo,
  a new task in it, `check`, cleanup). `check --json` reports it as the `epic-reopened` fix. A manually closed epic stays
  closed.
- An epic from another project is rejected on every write path (web, CLI, bulk action), with a hint to clear the epic.
- The web UI refetches the task list once after your own edit instead of twice; `/api/projects` now returns
  `{ projects, revision }` — reload browser tabs opened before the update.
- The web UI runs without `eval` (zod in jitless mode), so it has no Content Security Policy violations.

## 0.3.0

CLI contract changes (scripts that parse output or exit codes may need updating):

- `take --path --json` prints a single JSON array instead of several JSON objects separated by `---`.
- `new --json` prints the same task object as `show --json` and `take --json` (with progress, blockers and links) instead of the raw stored task.
- `deletesAt` in `--json` output is a local ISO time with offset, like `created` and `closed`, instead of UTC.
- `check` exits with `5` only when there are candidates or task problems; project setup problems (no repos, missing repo, shared prefix) are reported with exit code `0`.
- `service` on a system without autostart support exits with `4` (the command failed) instead of `3` (refused).
- `backlog`, `backlog --help` and `backlog <command> --help` print help to stdout with exit code `0`.
- Argument errors are shown in the interface language and followed by the command's usage. Arguments that used to be ignored are now rejected with exit code `1`: extra words after `project list`, `--confirm` outside `project delete`, an empty `list --status`, `take <ID> --project`, `take --next|--path --force`, a `serve --port` that is not a decimal number from 1 to 65535.
- `serve` and `service install` reject a `PORT` environment variable that is not a decimal number from 1 to 65535 with exit code `1` instead of silently using 4317. `serve` exits with `0` after a clean stop on SIGTERM, SIGINT or SIGHUP.
- `stats` prints warnings about unparsed task files and journal lines before the "Open" line; `stats --json` has `unparsedTasks` and `invalidJournalLines`. `totals.open`, the age median and the open weight now count tasks by their history, so an open task whose file cannot be parsed is still counted. `forecast.windowWeeks` is replaced by `forecast.windowDays` — the span the weekly rate is computed over.
- `stats --json` also has `unknownJournalLines`, and `stats` prints a matching warning. A journal line with a renamed or otherwise unrecognized category, "how found" or resolution value is now read as `unknown` and kept in the quality breakdowns (its own row or `byReason.unknown`) instead of silently dropping out.
- `hook stop` exits with `0` on internal failures (for example, an unreadable backlog directory) and only prints a warning to stderr, so Claude Code on Windows no longer reports a hook error on every turn.

Other changes:

- `setup` writes `~/.claude/settings.json` atomically, keeps its key order and file mode, and writes through a symlink (including a dangling one) instead of replacing it.
- Windows service: `service install|uninstall` stops the process from `server.pid` only after checking that it is this p-backlog server; if the check is impossible, the PID file is kept and a warning is printed.
- The CLI trims `.runs.jsonl` by itself, so the run log no longer grows without the web server.
- `dist/server.js` is no longer shipped in the npm package.
- The server stops cleanly on SIGTERM, SIGINT and SIGHUP: it finishes edits already in progress, closes open browser tabs' event streams and removes its PID file, instead of being killed mid-write.
- The web UI cannot be embedded in another site's frame (`X-Frame-Options: DENY`, CSP `frame-ancestors 'none'`). The CSP loads scripts, styles and images only from the server itself (images also from `data:`), so an external image in a task description is not shown: text written by an agent cannot make the browser contact a third-party host.
- A file locked by another process for more than 5 seconds is reported by the API as `503` with an explanation instead of `500`.

Fixes:

- Re-check: the symbol filter looks the task's symbol up at the task's current line, so a candidate is no longer
  dropped (and the anchor re-attached to a neighbouring function) when lines above the task moved.
- Re-check: edits that arrive with a merge commit are seen; the diff base follows the first parent; a user's external
  diff tool or `diff.suppressBlankEmpty` no longer breaks hunk parsing; `git log` is limited to the tasks' paths, and a
  git failure is reported instead of silently producing no candidates.
- Re-check: `verify` clears the anchor when the task's line is past the end of the file, and moves `source` to the
  task's current place when the lines shifted.
- Task numbers of deleted tasks are never reused, even when `backlog new` races with the cleanup.
- An unparseable `project.md` no longer makes `backlog new` create a second project with the same prefix.
- Git worktrees belong to the main repository's project; the hook and checks see commits made in the worktree.
- The Stop hook remembers what it already told each session separately, so parallel sessions don't repeat each other.
- Statistics: a task whose file can't be parsed keeps its last status instead of an invented "cancelled"; the open
  count, forecast and debt curve use one history; model prices are matched by exact id (`claude-opus-5-5` added);
  fixes are dated by when they landed on the main branch.
- Web UI: a focused field no longer overwrites an edit made by the agent meanwhile (a conflict is shown instead); a
  failed background refresh no longer wipes the page and the description draft; errors are shown in the interface
  language; all tabs share one live-update connection, so many open tabs no longer stall.

## 0.2.4

- A clearer description on npm and GitHub, and a rewritten README introduction: out-of-scope fixes stay out of pull requests, audit findings don't get lost, tasks keep the context the agent needs. No code changes.

## 0.2.3

- README: screenshots of the task list, a task card and statistics (English UI in README.md, Russian UI in README.ru.md), generated from fictional demo data with `npm run screenshots`. No code changes.

## 0.2.2

- README: npm, CI, Node and license badges; a section on using p-backlog together with code-review-graph (re-check by symbol). No code changes.

## 0.2.1

- npm keywords match the GitHub topics, so the package is easier to find in npm search. No code changes.

## 0.2.0

- Two interface languages: Russian and English (`backlog config language`, RU/EN switch in the web UI).
- Installable as an npm package: `npm i -g p-backlog`.
- `backlog setup` installs the agent skill and the Stop hook (replaces `npm run install-skill` from a clone).
- `backlog serve` runs the web UI; `backlog service install|uninstall|status` starts it at login on macOS (launchd), Linux (systemd --user) and Windows (Startup folder).
- Claude Code directory respects `CLAUDE_CONFIG_DIR`.
