import type { Call, Kind, Outcome, Sort, Tally, Totals } from '../types'

// a keyword as a test over texts (case-insensitive substring; any text may be absent), or undefined for a blank one
export const matcher = (keyword: string) => {
  const kw = keyword.trim().toLowerCase()
  return kw ? (...texts: (string | undefined)[]) => texts.some(t => t?.toLowerCase().includes(kw) === true) : undefined
}

// which call a tool.call is, or undefined for one this mod does not count (built-in tools)
export const classify = (tool: string, input: { skill?: unknown; args?: unknown; subagent_type?: unknown }): { kind: Kind; name: string; args?: string } | undefined => {
  if (tool === 'Skill' && typeof input.skill === 'string') {
    return { kind: 'skill', name: input.skill, args: typeof input.args === 'string' ? trimArgs(input.args) : undefined }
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

// the tokens a call put in play: a subagent's own count (exact, its run's total), an MCP result's text at ~4 characters
// a token (an estimate of what it adds to the context); skills and commands report none
export const tokensOf = (kind: Kind, r: unknown): number | undefined => {
  const x = r as { result?: { totalTokens?: unknown }; text?: unknown } | undefined
  if (kind === 'agent') return typeof x?.result?.totalTokens === 'number' ? x.result.totalTokens : undefined
  if (kind !== 'mcp') return undefined
  // core sets `text`; a mod's own $.tool.register answer has only `result`
  let s: unknown = x?.text
  try {
    if (typeof s !== 'string') s = typeof x?.result === 'string' ? x.result : JSON.stringify(x?.result)
  } catch {}
  return typeof s === 'string' ? Math.ceil(s.length / 4) : undefined
}

// the subagent an Agent call started (a background run reports no total): `agentId`, a teammate record's older `agent_id`
export const spawnedOf = (r: unknown): string | undefined => {
  const x = (r as { result?: { agentId?: unknown; agent_id?: unknown } } | undefined)?.result
  const id = x?.agentId ?? x?.agent_id
  return typeof id === 'string' && id ? id : undefined
}

// 950 → 950, 12345 → 12.3k, 234567 → 235k, 1234567 → 1.2M; rounded first, so 999950 is 1M, never 1000k
export const compact = (n: number) => {
  if (n < 1000) return String(n)
  const k = Math.round(n / 100) / 10
  if (k < 100) return `${k}k`
  const whole = Math.round(n / 1000)
  return whole < 1000 ? `${whole}k` : `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`
}
// a token count as drawn: — for none, ~ when any part is an estimate
export const tokenText = (t: { tokens: number; est: boolean }) => (t.tokens ? `${t.est ? '~' : ''}${compact(t.tokens)}` : '—')

// a tool.call result as an outcome: a deny, an error result, or answered
export const outcomeOf = (r: unknown): Outcome => {
  const x = r as { deny?: unknown; isError?: unknown } | undefined
  if (typeof x?.deny === 'string') return 'denied'
  return x?.isError === true ? 'error' : 'ok'
}

// last = the newest call's start (epoch ms); calls is empty for a row built from the across-sessions totals
// tokens = the calls' tokens summed (0 = none reported); est = some of them are MCP estimates
// plugin = the plugin providing it, on a row built from the totals (a session row's calls carry theirs)
export type Row = { key: string; name: string; main: number; sub: number; total: number; last: number; tokens: number; est: boolean; calls: Call[]; plugin?: string }

const SORTS: Record<Sort, (a: Row, b: Row) => number> = {
  count: (a, b) => b.total - a.total || a.name.localeCompare(b.name),
  recent: (a, b) => b.last - a.last || a.name.localeCompare(b.name),
  tokens: (a, b) => b.tokens - a.tokens || b.total - a.total || a.name.localeCompare(b.name),
  name: (a, b) => a.name.localeCompare(b.name),
}
export const SORT_ORDER: Sort[] = ['count', 'recent', 'tokens', 'name']
export const sortRows = (rows: Row[], by: Sort = 'count') => rows.sort(SORTS[by])

// calls folded into one row per name, sorted `by` (busiest first by default); each row's calls newest first
export const rowsOf = (calls: readonly Call[], keyOf: (c: Call) => string | undefined, prefix: string, by: Sort = 'count'): Row[] => {
  const rows = new Map<string, Row>()
  for (const c of calls) {
    const name = keyOf(c)
    if (name === undefined) continue
    const row = rows.get(name) ?? { key: `${prefix}:${name}`, name, main: 0, sub: 0, total: 0, last: 0, tokens: 0, est: false, calls: [] }
    if (c.tokens) {
      row.tokens += c.tokens
      row.est ||= c.kind === 'mcp'
    }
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

// a backfill's calls merged into the record, oldest first, skipping any whose id is already there; a live slash command
// has no id, so a scanned one of the same name within SAME_MS of it is that one
const SAME_MS = 5000
export const merge = (have: readonly Call[], found: readonly Call[], max: number) => {
  const ids = new Set(have.map(c => c.id).filter(Boolean))
  const live = have.filter(c => c.kind === 'command' && !c.id)
  const isLive = (c: Call) => c.kind === 'command' && live.some(h => h.name === c.name && Math.abs(h.at - c.at) <= SAME_MS)
  return [...found.filter(c => !(c.id && ids.has(c.id)) && !isLive(c)), ...have].sort((a, b) => a.at - b.at).slice(-max)
}

// ms since epoch as the local date YYYY-MM-DD
export const dayOf = (ms: number) => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export const EMPTY_TOTALS: Totals = { days: {}, older: {}, plugins: {} }
const KEEP_DAYS = 90
// a tally stored before tokens were counted has no fourth slot: read as 0
const addTo = (to: Record<string, Tally>, key: string, t: Tally) => {
  const was = to[key] ?? [0, 0, 0, 0]
  to[key] = [was[0] + t[0], was[1] + t[1], Math.max(was[2], t[2]), (was[3] ?? 0) + (t[3] ?? 0)]
}

// one live call added to the totals (a new object), or with `isDelta` only its tokens (a background subagent's turn
// ended: no new call); the days past the newest KEEP_DAYS fold into `older`
export const addTally = (totals: Totals, call: Call, isDelta = false): Totals => {
  const key = `${call.kind}:${call.name}`
  const day = dayOf(call.at)
  const days = { ...totals.days, [day]: { ...totals.days[day] } }
  const n = isDelta ? 0 : 1
  addTo(days[day]!, key, [call.agent === undefined ? n : 0, call.agent === undefined ? 0 : n, call.at, call.tokens ?? 0])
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
  for (const [k, [main, sub, last, tokens = 0]] of Object.entries(all)) {
    const name = of === 'plugin' ? totals.plugins[k] : k.startsWith(`${of}:`) ? k.slice(of.length + 1) : undefined
    if (name === undefined) continue
    const row = rows.get(name) ?? { key: `${of}:${name}`, name, main: 0, sub: 0, total: 0, last: 0, tokens: 0, est: false, calls: [], plugin: totals.plugins[k] }
    row.tokens += tokens
    row.est ||= tokens > 0 && k.startsWith('mcp:')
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
    out.push(`## ${s.title} (${t.total}: main ${t.main}, sub ${t.sub}, tokens ${tokenText(t)})`, '')
    if (!s.rows.length) {
      out.push('none', '')
      continue
    }
    out.push('| name | main | sub | total | tokens |', '| --- | ---: | ---: | ---: | ---: |', ...s.rows.map(r => `| ${r.name.replace(/\|/g, '\\|')} | ${r.main} | ${r.sub} | ${r.total} | ${tokenText(r)} |`), '')
    for (const r of s.rows.filter(r => r.calls.length)) {
      out.push(`### ${r.name}`, '', ...r.calls.map(c => `- ${time(c.at)} ${c.agent === undefined ? 'main' : `sub:${c.agent}`} ${c.outcome} ${duration(c.ms)}${c.tokens ? ` ${tokenText({ tokens: c.tokens, est: c.kind === 'mcp' })} tokens` : ''}${c.args ? ` \`${c.args.replace(/`/g, "'")}\`` : ''}`), '')
    }
  }
  return out.join('\n')
}

export const sum = (rows: readonly Row[]) =>
  rows.reduce((t, r) => ({ main: t.main + r.main, sub: t.sub + r.sub, total: t.total + r.total, tokens: t.tokens + r.tokens, est: t.est || r.est }), { main: 0, sub: 0, total: 0, tokens: 0, est: false })

// 850 → 850ms, 1234 → 1.2s, 75000 → 1m15s; rounded first, so 59999 is 1m00s, never 60.0s
export const duration = (ms: number) => {
  if (Math.round(ms) < 1000) return `${Math.round(ms)}ms`
  const tenths = Math.round(ms / 100)
  if (tenths < 600) return `${(tenths / 10).toFixed(1)}s`
  const s = Math.round(ms / 1000)
  return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`
}

// terminal cells of one code point: East Asian Wide / Fullwidth and emoji take 2
// shortcut: combining marks, ZWJ sequences and skin tones count a cell each; upgrade to a full wcwidth if names hold them
const WIDE = /[ᄀ-ᅟ⺀-〾ぁ-㏿㐀-䶿一-鿿ꀀ-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦\u{20000}-\u{3FFFD}]|\p{Emoji_Presentation}/u
const cells = (ch: string) => (WIDE.test(ch) ? 2 : 1)

// a name cut to `width` cells with an ellipsis, padded to exactly `width`; cut between code points, never inside one
export const fit = (text: string, width: number) => {
  if (width <= 0) return ''
  const chars = [...text]
  const total = chars.reduce((n, ch) => n + cells(ch), 0)
  if (total <= width) return text + ' '.repeat(width - total)
  let out = ''
  let w = 0
  for (const ch of chars) {
    if (w + cells(ch) > width - 1) break
    out += ch
    w += cells(ch)
  }
  return `${out}…${' '.repeat(width - 1 - w)}`
}

// a skill's or command's arguments as one line of at most 60 cells; blank → none
export const trimArgs = (text: string) => {
  const one = text.replace(/\s+/g, ' ').trim()
  return one === '' ? undefined : fit(one, 60).trimEnd()
}
