# Changelog

All notable changes to tool-stats. Versions follow [Semantic Versioning](https://semver.org/).

## 0.2.1 — 2026-12-11

### Fixed

- **A background subagent's tokens are no longer counted twice.** The engine reports each of its turns to a hook twice (the subagent's own end and the spawner's copy); a turn now counts once.

## 0.2.0 — 2026-12-11

### Added

- **Search.** A `🔍` button in the toolbar (` Search ` on Windows and Linux) unfolds a field that filters the pane as you type, in the Session, Today and All views. A keyword matches a row's name or its plugin, ignoring case; in the Session view it also matches a call's arguments, and a row found only that way unfolds to show just those calls. Sections with no match hide, the summary line reads `N of M calls`, and `no matches` shows when nothing fits. Enter folds the field and keeps the filter as a `filter: …` chip; its `✕`, or an empty field, clears it. Pressing the button puts the keyboard in the field, also when the pane opened by itself at session start.
- **`/tool-stats <keyword>`** opens the pane already filtered. A bare `/tool-stats` still toggles the pane and opens it unfiltered.
- **`/tool-stats-export` exports the filtered view** while a filter is on, and names the keyword in the file's title.
- **Tokens column.** Agents show each subagent's total tokens (exact); MCP tools show the size of their results in tokens, marked `~` as an estimate. Skills and commands show `—`. Section headers, the summary line, unfolded calls and `/tool-stats-export` carry the counts, and the across-session totals keep them from now on.
- **`tokens` sort**, between `recent` and `name`.
- **`Tokens column` setting** (on by default), in the ⚙ popover and `/config`. The column also hides itself when the pane is too narrow for a readable name.

### Changed

- **The ⚙ Settings items now come from `/config`.** The popover lists the mod's `/config` toggles, in the same order and with the same labels, so the two can never differ. A change `/config` refuses puts the checkbox back.
- **The pane now draws in blue (`#3b82f6`) with black toolbar text instead of Claude orange.** The toolbar, section borders, headers and checked boxes change, so the pane no longer looks like prompt-toc when the two sit side by side. The colour is the same in light and dark themes. The green / red / yellow outcome colours are unchanged.

### Fixed

- **Backfill works on Windows.** It tries `python3`, then `python`, then the `py -3` launcher, instead of failing when only `python` exists.
- **Backfill works with Python 3.9** (the macOS system `python3`); it failed at import before.
- **Backfill skips a malformed transcript line** instead of losing the whole session's history, prints ASCII-escaped JSON (no console codec to depend on), no longer counts tool-stats' own commands or its pane tool, and returns at most the newest 2000 calls.
- **The update notice and `/tool-stats-update` recognise a Windows install path** (backslashes).
- **Tokens show for background subagents and for MCP tools a mod answers.** A background (or teammate) subagent reports no total when it launches; each of its turns now adds its tokens (input, output, cache write and cache read) to the Agent call that started it, in the pane and in the across-session totals, without counting another call. A foreground subagent keeps its own reported total and takes nothing from its turns. An MCP tool answered by a mod's own hook (no result text) is estimated from its result. Tokens appear only for calls made after this change: earlier calls, this session's backfill and the across-session totals stored before carry none.
- **Parallel calls are all counted across sessions.** The totals are written with a compare-and-set on the store and retried on a miss, so calls finishing together (or another session writing at once) no longer lose counts.
- **Backfill no longer counts a slash command twice** (the transcript's copy of one recorded live within 5 seconds is skipped), and **keeps the calls made while a resumed session's transcript is still being read**.
- **A slash command that throws is counted as an `error`.** It was not counted at all.
- **An agent type named like a plugin's command is no longer listed under that plugin.**
- **An unfolded row lists its calls by start time.** A long call that ended after a shorter, later one was shown out of order.
- **Durations and token counts round before picking a unit:** `1m00s`, not `60.0s`; `1.0s`, not `1000ms`; `1M`, not `1000k`.
- **Long or multi-line skill arguments are kept as one line of at most 60 cells**, like command arguments, so the export and the call rows stay on one line.
- **Names with CJK characters or emoji keep their column:** they count as two cells each and are never cut inside a character.
- **A narrow pane drops the `main` / `sub` columns** (as it already dropped `tokens`) instead of wrapping rows.
- **The pane tool refuses an action other than `open` or `close`** with an error, instead of opening the pane.
- **A setting `/config` refuses to change goes back** in the ⚙ popover, with the refusal as a toast.
- **`/tool-stats-export` works when the working directory is `/`, and refuses a path ending in `/`** instead of writing a file named after the folder.

## 0.1.0 — 2026-12-11

### Added

- **Tool Stats pane, opened with `/tool-stats` or by asking Claude.** It counts skill, slash command, MCP tool and subagent (Agent) calls, plus a Plugins section grouping calls by the plugin that provides them. Each row and section shows main-thread, subagent and total counts; `!N` marks calls that errored or were denied.
- **Session / Today / All views.** Session lists this session call by call; Today and All read counts kept across sessions (90 days day by day, older days summed). All adds a folded `Never used` list of plugin and user commands never run.
- **Unfold a row to see each call.** Local time, main or subagent id, outcome (`ok` / `error` / `denied`), duration and arguments, newest first.
- **Transcript backfill.** Calls made before the mod loaded (a resume, an install mid-session) are read once from the session and subagent transcripts; they are not added to the across-session counts.
- **Sort and export.** The `⇅` toolbar button cycles count → recent → name; `/tool-stats-export [path]` writes the current view as Markdown under the working directory without overwriting a file.
- **⚙ Settings popover synced with `/config`.** Open pane on start, main / sub columns, Plugins section (all on by default), 12-hour time.
- **`/tool-stats-open`, `/tool-stats-close` and `/tool-stats-update`.** Turn the mod on or off across sessions, and update to the latest version (a toast at session start says when one is published).
- The pane closes on `/clear`, `/resume` and `/logout`.
