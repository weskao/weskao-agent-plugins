# Changelog

All notable changes to tool-stats. Versions follow [Semantic Versioning](https://semver.org/).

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
