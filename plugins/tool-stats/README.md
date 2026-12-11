# tool-stats

A live pane showing how you use skills, slash commands, MCP tools, subagents and the plugins behind them: counts for the main thread, subagents and the total, for this session, today or all sessions, with every call's time, thread, outcome and duration one press away.

## Install

```bash
claude plugin marketplace add weskao/weskao-agent-plugins
claude plugin install tool-stats@weskao-agent-plugins
```

Needs Claude Code 2.1.287 or later (mods load by default).

## Use

`/tool-stats` opens the **Tool Stats** pane, or closes it when it is shown. You can also ask Claude to "open / close the tool stats pane".

- **Views** — the toolbar's `Session` / `Today` / `All` switch. `Session` is this session, call by call; `Today` and `All` are the counts kept across sessions (the newest 90 days day by day, older ones summed). `All` adds a folded `Never used` list: plugin and user commands and skills offered in this session that were never counted.
- **Sections** — `Skills` (Skill tool calls, by skill name), `Commands` (slash commands you ran, by name), `MCP` (`server/tool`), `Agents` (Agent tool calls, by subagent type) and `Plugins` (every call whose providing plugin is known: a `plugin:name` skill or command, a command `/` lists under a plugin, a `plugin_<name>_…` MCP server). Each section is a box with its own `main / sub / total` totals; press its header to fold it.
- **Rows** — one per name, busiest first, with `main`, `sub` and `total` columns; `!N` marks calls that errored or were denied. `⇅` in the toolbar shows the order (`count`, `recent`, `name`); a press moves to the next. In the `Session` view, press a row to unfold its calls, newest first: local time, `main` or `sub:<agent id>`, `ok` / `error` / `denied`, duration and arguments (the newest 50; older ones are counted in a `… N earlier` line).
- **⚙ Settings** (top right) — `Open pane on start`, `Main / sub columns`, `Show Plugins section` (all on by default), `12-hour time` (off). Each is also a `/config` row and the two stay in sync.
- `/tool-stats-export [path]` writes the current view as Markdown (a table per section, then each row's calls) to a new file under the working directory, `tool-stats-<session>.md` by default; it never overwrites a file.
- `/tool-stats-close` turns the mod off (it stops drawing and the choice survives new sessions); `/tool-stats-open` turns it back on.
- `/tool-stats-update` updates to the latest version; at each session start a toast says when a newer one is published (checked at most every 10 minutes).

Calls made before the mod loaded in a session (a `--resume` launch, an in-process `/resume`, an install mid-session) are read back once from the session transcript and its subagents' transcripts (`scripts/scan.py`, needs `python3` on `PATH`). They show in the `Session` view but are not added to the across-sessions counts, which count live calls only, so a resumed session is never counted twice. Built-in tools (Bash, Read, Edit…) are not counted. The session record keeps the newest 2,000 calls and survives `/reload-plugins`; `/clear`, `/resume` and `/logout` close the pane.

## Privacy

Everything is counted from the session's own tool calls and commands and from its transcript already on your disk; the across-sessions counts (names and numbers only, no arguments) stay in the mod's own store. Nothing is sent anywhere. The only network request is the version check (at most every 10 minutes), a plain GET of the public `marketplace.json` on raw.githubusercontent.com.

## License

MIT
