// skill = a Skill tool call; command = a slash command run; mcp = an mcp__<server>__<tool> call; agent = an Agent tool call
export type Kind = 'skill' | 'command' | 'mcp' | 'agent'
export type Outcome = 'ok' | 'error' | 'denied'
// One recorded call. name = the skill / command (no slash) / `server/tool` / subagent type; at = start, epoch ms; ms = how
// long it took; agent = the subagent loop it ran in (absent = the main thread); plugin = the plugin providing it, when known;
// args = the skill's or command's arguments, trimmed; id = its tool_use_id or transcript row uuid, so a backfill skips it
export type Call = { kind: Kind; name: string; at: number; ms: number; outcome: Outcome; agent?: string; plugin?: string; args?: string; id?: string }

// Counts kept across sessions in $.store ('totals'), from live calls only: per local day (YYYY-MM-DD) and `kind:name`,
// [main, sub, last call epoch ms]; days past the newest 90 fold into `older`; plugins maps `kind:name` to its plugin
export type Tally = [number, number, number]
export type Totals = { days: Record<string, Record<string, Tally>>; older: Record<string, Tally>; plugins: Record<string, string> }

export type View = 'session' | 'today' | 'all'
export type Sort = 'count' | 'recent' | 'name'

// The pane's user settings: each is a userConfig field of the plugin (a /config row).
// Defined here, not imported: the types contract must be self-contained (`claude plugin validate`).
export type Settings = { openByDefault: boolean; splitColumns: boolean; showPlugins: boolean; hour12: boolean }
// inside the block below a bare `Settings` is claude-code's own: name ours by another name there
export type StatsSettings = Settings

declare module 'claude-code' {
  interface PluginState {
    'tool-stats': {
      isOff: boolean
      calls: Shaped<Call[]>
      // row keys (`kind:name`) unfolded to their calls; section keys folded shut
      expanded: string[]
      collapsed: string[]
      settings: StatsSettings
      settingsOpen: boolean
      autoOpened: boolean
      // the session whose transcript was last scanned (a reload keeps it, so a scan never runs twice for one session)
      backfilledFor: string
      view: View
      sort: Sort
      // the across-sessions counts, read from $.store at session start and after each live call
      totals: Totals
      // plugin and user commands / skills $.command.list() offers, for the All view's never-used list
      offered: string[]
    }
  }
}
