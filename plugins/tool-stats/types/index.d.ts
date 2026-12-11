// skill = a Skill tool call; command = a slash command run; mcp = an mcp__<server>__<tool> call; agent = an Agent tool call
export type Kind = 'skill' | 'command' | 'mcp' | 'agent'
export type Outcome = 'ok' | 'error' | 'denied'
// One recorded call. name = the skill / command (no slash) / `server/tool` / subagent type; at = start, epoch ms; ms = how
// long it took; agent = the subagent loop it ran in (absent = the main thread); plugin = the plugin providing it, when known;
// args = the skill's or command's arguments, trimmed; id = its tool_use_id or transcript row uuid, so a backfill skips it;
// tokens = a subagent's total tokens (exact; a background one's turns summed as they end) or an MCP result's size in tokens
// (estimated, ~4 chars each); none for skills / commands; spawned = the agent id of a background subagent this Agent call
// started, whose turns add its tokens
export type Call = { kind: Kind; name: string; at: number; ms: number; outcome: Outcome; agent?: string; plugin?: string; args?: string; id?: string; tokens?: number; spawned?: string }

// Counts kept across sessions in $.store ('totals'), from live calls only: per local day (YYYY-MM-DD) and `kind:name`,
// [main, sub, last call epoch ms, tokens] (no tokens slot in tallies stored before tokens were counted); days past the
// newest 90 fold into `older`; plugins maps `kind:name` to its plugin
export type Tally = [number, number, number, number?]
export type Totals = { days: Record<string, Record<string, Tally>>; older: Record<string, Tally>; plugins: Record<string, string> }

export type View = 'session' | 'today' | 'all'
export type Sort = 'count' | 'recent' | 'tokens' | 'name'

// The pane's user settings: each is a userConfig field of the plugin (a /config row). Values and defaults come from
// plugin.json through `register`'s options; this type only names the fields the code reads.
// Defined here, not imported: the types contract must be self-contained (`claude plugin validate`).
export type Settings = { openByDefault: boolean; splitColumns: boolean; showPlugins: boolean; hour12: boolean; showTokens: boolean }
// inside the block below a bare `Settings` is claude-code's own: name ours by another name there
export type StatsSettings = Settings
// one item of the ⚙ popover: a userConfig field and the label /config draws for it
export type SettingRow = { key: keyof Settings; label: string }

declare module 'claude-code' {
  interface PluginState {
    'tool-stats': {
      isOff: boolean
      calls: Shaped<Call[]>
      // row keys (`kind:name`) unfolded to their calls; section keys folded shut
      expanded: string[]
      collapsed: string[]
      // presses in the ⚙ popover not yet back as new options (a /config change reloads the module); cleared at session start
      settings: Partial<StatsSettings>
      settingsOpen: boolean
      // the popover's items, read from /config each time it opens
      settingRows: SettingRow[]
      autoOpened: boolean
      // the session whose transcript was last scanned (a reload keeps it, so a scan never runs twice for one session)
      backfilledFor: string
      view: View
      sort: Sort
      // /tool-stats <keyword> or the search field: only matching rows are listed; '' = no filter
      keyword: string
      // the search field is unfolded under the toolbar; folded, the filter stays
      searchOpen: boolean
      // the across-sessions counts, read from $.store at session start and after each live call
      totals: Totals
      // plugin and user commands / skills $.command.list() offers, for the All view's never-used list
      offered: string[]
    }
  }
}
