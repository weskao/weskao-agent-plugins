import type { Call, Kind, Outcome, Settings, Sort, Tally, Totals } from '../types'

// the settings popover's items, top to bottom; each key is also its userConfig field (the /config row)
export const LABELS: Record<keyof Settings, string> = {
  openByDefault: 'Open pane on start',
  splitColumns: 'Main / sub columns',
  showPlugins: 'Show Plugins section',
  hour12: '12-hour time',
}
export const KEYS = Object.keys(LABELS) as (keyof Settings)[]
export const DEFAULTS: Settings = { openByDefault: true, splitColumns: true, showPlugins: true, hour12: false }

export const loadSettings = (get: (key: string) => unknown): Settings =>
  Object.fromEntries(KEYS.map(k => [k, typeof get(k) === 'boolean' ? get(k) : DEFAULTS[k]])) as Settings

// which call a tool.call is, or undefined for one this mod does not count (built-in tools)
export const classify = (tool: string, input: { skill?: unknown; args?: unknown; subagent_type?: unknown }): { kind: Kind; name: string; args?: string } | undefined => {
  if (tool === 'Skill' && typeof input.skill === 'string') {
    return { kind: 'skill', name: input.skill, args: typeof input.args === 'string' && input.args ? input.args : undefined }
  }
  // the Agent tool (Task in older builds), by subagent type; none named is the default type
  if (tool === 'Agent' || tool === 'Task') {
    return { kind: 'agent', name: typeof input.subagent_type === 'string' && input.subagent_type ? input.subagent_type : 'general-purpose' }
  }
  const m = /^mcp__(.+?)__(.+)$/.exec(tool)
  return m ? { kind: 'mcp', name: `${m[1]}/${m[2]}` } : undefined
}

// the plugin a call comes from without asking the engine: `plugin:skill` names, and plugin MCP servers (`plugin_<plugin>_<server>`)
// shortcut: a plugin name holding `_` is cut at it, and a mod's own $.tool.register server is not told from a plain MCP server
export const pluginOf = (kind: Kind, name: string): string | undefined => {
  if (kind === 'mcp') return /^plugin_([^_/]+)_/.exec(name)?.[1]
  const i = name.indexOf(':')
  return i > 0 ? name.slice(0, i) : undefined
}

// a tool.call result as an outcome: a deny, an error result, or answered
export const outcomeOf = (r: unknown): Outcome => {
  const x = r as { deny?: unknown; isError?: unknown } | undefined
  if (typeof x?.deny === 'string') return 'denied'
  return x?.isError === true ? 'error' : 'ok'
}

// last = the newest call's start (epoch ms); calls is empty for a row built from the across-sessions totals
export type Row = { key: string; name: string; main: number; sub: number; total: number; last: number; calls: Call[] }

const SORTS: Record<Sort, (a: Row, b: Row) => number> = {
  count: (a, b) => b.total - a.total || a.name.localeCompare(b.name),
  recent: (a, b) => b.last - a.last || a.name.localeCompare(b.name),
  name: (a, b) => a.name.localeCompare(b.name),
}
export const SORT_ORDER: Sort[] = ['count', 'recent', 'name']
export const sortRows = (rows: Row[], by: Sort = 'count') => rows.sort(SORTS[by])

// calls folded into one row per name, sorted `by` (busiest first by default); each row's calls newest first
export const rowsOf = (calls: readonly Call[], keyOf: (c: Call) => string | undefined, prefix: string, by: Sort = 'count'): Row[] => {
  const rows = new Map<string, Row>()
  for (const c of calls) {
    const name = keyOf(c)
    if (name === undefined) continue
    const row = rows.get(name) ?? { key: `${prefix}:${name}`, name, main: 0, sub: 0, total: 0, last: 0, calls: [] }
    if (c.agent === undefined) row.main++
    else row.sub++
    row.total++
    row.last = Math.max(row.last, c.at)
    row.calls.push(c)
    rows.set(name, row)
  }
  for (const row of rows.values()) row.calls.reverse()
  return sortRows([...rows.values()], by)
}

// a backfill's calls merged into the record, oldest first, skipping any whose id is already there
export const merge = (have: readonly Call[], found: readonly Call[], max: number) => {
  const ids = new Set(have.map(c => c.id).filter(Boolean))
  return [...found.filter(c => !c.id || !ids.has(c.id)), ...have].sort((a, b) => a.at - b.at).slice(-max)
}

// ms since epoch as the local date YYYY-MM-DD
export const dayOf = (ms: number) => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export const EMPTY_TOTALS: Totals = { days: {}, older: {}, plugins: {} }
const KEEP_DAYS = 90
const addTo = (to: Record<string, Tally>, key: string, t: Tally) => {
  const was = to[key] ?? [0, 0, 0]
  to[key] = [was[0] + t[0], was[1] + t[1], Math.max(was[2], t[2])]
}

// one live call added to the totals (a new object); the days past the newest KEEP_DAYS fold into `older`
export const addTally = (totals: Totals, call: Call): Totals => {
  const key = `${call.kind}:${call.name}`
  const day = dayOf(call.at)
  const days = { ...totals.days, [day]: { ...totals.days[day] } }
  addTo(days[day]!, key, [call.agent === undefined ? 1 : 0, call.agent === undefined ? 0 : 1, call.at])
  const older = { ...totals.older }
  for (const gone of Object.keys(days).sort().slice(0, -KEEP_DAYS)) {
    for (const [k, t] of Object.entries(days[gone]!)) addTo(older, k, t)
    delete days[gone]
  }
  return { days, older, plugins: call.plugin ? { ...totals.plugins, [key]: call.plugin } : totals.plugins }
}

// a stored value read back as Totals, anything else as empty (a hand-edited or older store never breaks the pane)
export const asTotals = (v: unknown): Totals => {
  const t = v as Partial<Totals> | undefined
  return t && typeof t.days === 'object' && typeof t.older === 'object' && typeof t.plugins === 'object' ? (t as Totals) : EMPTY_TOTALS
}

// the totals of one day (`today`) or all of them, as rows of one kind (or of plugins); rows carry no calls
export const rowsFromTotals = (totals: Totals, of: Kind | 'plugin', day: string | undefined, by: Sort = 'count'): Row[] => {
  const all: Record<string, Tally> = {}
  for (const src of day ? [totals.days[day] ?? {}] : [totals.older, ...Object.values(totals.days)]) for (const [k, t] of Object.entries(src)) addTo(all, k, t)
  const rows = new Map<string, Row>()
  for (const [k, [main, sub, last]] of Object.entries(all)) {
    const name = of === 'plugin' ? totals.plugins[k] : k.startsWith(`${of}:`) ? k.slice(of.length + 1) : undefined
    if (name === undefined) continue
    const row = rows.get(name) ?? { key: `${of}:${name}`, name, main: 0, sub: 0, total: 0, last: 0, calls: [] }
    row.main += main
    row.sub += sub
    row.total += main + sub
    row.last = Math.max(row.last, last)
    rows.set(name, row)
  }
  return sortRows([...rows.values()], by)
}

// the sections as a Markdown document: one table per section, then each session row's calls
export const toMarkdown = (title: string, sections: { title: string; rows: Row[] }[], time: (ms: number) => string) => {
  const out = [`# ${title}`, '']
  for (const s of sections) {
    const t = sum(s.rows)
    out.push(`## ${s.title} (${t.total}: main ${t.main}, sub ${t.sub})`, '')
    if (!s.rows.length) {
      out.push('none', '')
      continue
    }
    out.push('| name | main | sub | total |', '| --- | ---: | ---: | ---: |', ...s.rows.map(r => `| ${r.name.replace(/\|/g, '\\|')} | ${r.main} | ${r.sub} | ${r.total} |`), '')
    for (const r of s.rows.filter(r => r.calls.length)) {
      out.push(`### ${r.name}`, '', ...r.calls.map(c => `- ${time(c.at)} ${c.agent === undefined ? 'main' : `sub:${c.agent}`} ${c.outcome} ${duration(c.ms)}${c.args ? ` \`${c.args.replace(/`/g, "'")}\`` : ''}`), '')
    }
  }
  return out.join('\n')
}

export const sum = (rows: readonly Row[]) => rows.reduce((t, r) => ({ main: t.main + r.main, sub: t.sub + r.sub, total: t.total + r.total }), { main: 0, sub: 0, total: 0 })

// 850 → 850ms, 1234 → 1.2s, 75000 → 1m15s
export const duration = (ms: number) => {
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`
  const s = Math.round(ms / 1000)
  return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`
}

// a name cut to `width` cells with an ellipsis, padded to exactly `width`
export const fit = (text: string, width: number) => (text.length > width ? `${text.slice(0, Math.max(0, width - 1))}…` : text).padEnd(width)
