import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'
import type { Call, Kind, SettingRow, Settings, Sort, View } from '../types'
import { fmt } from './shared/fmt'
import { focusOn, searchLabelFor } from './shared/search'
import { settingRowsOf } from './shared/settings'
import { notifyUpdate, registerUpdate, runUpdate } from './shared/update'
import { EMPTY_TOTALS, SORT_ORDER, addTally, asTotals, classify, dayOf, duration, fit, matcher, merge, outcomeOf, pluginOf, rowsFromTotals, rowsOf, spawnedOf, sum, toMarkdown, tokenText, tokensOf, trimArgs } from './stats'
import type { Row } from './stats'

const OFF = { plugin: 'tool-stats', key: 'isOff' } as const

async function isOff($: EngineInterface) {
  return (await $.state.get(OFF)).value === true
}

// the userConfig values (plugin.json's defaults filled in) this module was loaded with; a /config change reloads it
let loaded = {} as Record<string, unknown>
// the settings in force: the loaded options, then any popover press not yet back as a reload
async function prefsOf($: EngineInterface): Promise<Settings> {
  return { ...loaded, ...(await read($, settings)) } as Settings
}
// the gear: opening reads the popover's items from /config, so they are always its rows, labels and order
async function toggleSettings($: EngineInterface) {
  if (!(await read($, settingsOpen))) {
    const rows = await $.config.list().catch(() => [])
    await update($, settingRows, () => settingRowsOf('tool-stats', rows, loaded) as SettingRow[])
  }
  await update($, settingsOpen, o => !o)
}

const PANE = 'tool-stats'
const TITLE = 'Tool Stats'
// the accent: a fixed blue, never claude orange, so this pane never reads as prompt-toc beside it. A raw colour does
// not follow light / dark, so text on the bar is fixed too: black, 5.7:1 on it (white would be 3.7:1). A terminal
// without truecolor (macOS Terminal.app, older conhost) gets the nearest 256 colour
const ACCENT = '#3b82f6'
const ON_ACCENT = '#000000'
// the settings popover's click-catching layer (backdrop.ts)
const BACKDROP = 'settings-backdrop'
// bounds the session's record; the oldest calls drop first
const MAX_CALLS = 2000
// an unfolded row lists at most this many of its newest calls, then a "… N earlier" line
const MAX_DETAIL = 50
// Change the tag when Call's fields change: it declines what an earlier version stored, which outlives a reload
const calls = atom({ plugin: 'tool-stats', key: 'calls' } as const, [], { shape: 'calls-1' })
const expanded = atom({ plugin: 'tool-stats', key: 'expanded' } as const, [])
const collapsed = atom({ plugin: 'tool-stats', key: 'collapsed' } as const, [])
const settings = atom({ plugin: 'tool-stats', key: 'settings' } as const, {})
const settingsOpen = atom({ plugin: 'tool-stats', key: 'settingsOpen' } as const, false)
const settingRows = atom({ plugin: 'tool-stats', key: 'settingRows' } as const, [])
// set once the default-open ran: a reload re-fires session.start, which must not reopen a pane the person has since closed
const autoOpened = atom({ plugin: 'tool-stats', key: 'autoOpened' } as const, false)
const backfilledFor = atom({ plugin: 'tool-stats', key: 'backfilledFor' } as const, '')
const view = atom({ plugin: 'tool-stats', key: 'view' } as const, 'session' as View)
const sort = atom({ plugin: 'tool-stats', key: 'sort' } as const, 'count' as Sort)
const totals = atom({ plugin: 'tool-stats', key: 'totals' } as const, EMPTY_TOTALS)
const offered = atom({ plugin: 'tool-stats', key: 'offered' } as const, [])
const keyword = atom({ plugin: 'tool-stats', key: 'keyword' } as const, '')
const searchOpen = atom({ plugin: 'tool-stats', key: 'searchOpen' } as const, false)
// the search button's label (shared/search.ts), set in session.start before the default open draws the pane
let searchLabel = ' Search '
// a pointer layer (backdrop.ts) spanning the open search row under the field: a click there types in the field
const SEARCH_ROW = 'search-row'
const CLEAR_HOVER = { scope: 'filter-clear', color: ON_ACCENT, backgroundColor: ACCENT, dimColor: false } as const

const SECTIONS: { kind: Kind; title: string }[] = [
  { kind: 'skill', title: 'Skills' },
  { kind: 'command', title: 'Commands' },
  { kind: 'mcp', title: 'MCP' },
  { kind: 'agent', title: 'Agents' },
]
const VIEWS: { id: View; label: string }[] = [
  { id: 'session', label: 'Session' },
  { id: 'today', label: 'Today' },
  { id: 'all', label: 'All' },
]
// the view switch's sides are padded to the longest label, so each one's press range is the same width
const VIEW_WIDTH = Math.max(...VIEWS.map(v => v.label.length))
const SORT_WIDTH = Math.max(...SORT_ORDER.map(s => s.length))
const NO_DETAIL = 'tool-stats: per-call detail is kept for this session only (the Session view).'
const OUTCOME_COLOR = { ok: 'success', error: 'error', denied: 'warning' } as const
// count column widths, right-aligned; tokens fits `~999.9k` plus a gap
const TOTAL_W = 7
const TOKENS_W = 8
const MIN_NAME = 12

// command name → providing plugin, from $.command.list(); module memory, cleared by a reload. Bounded by the
// commands listed plus the distinct names looked up; a name the list lacks is kept as undefined so it is listed once
const plugins = new Map<string, string | undefined>()
async function pluginFor($: EngineInterface, kind: Kind, name: string) {
  const known = pluginOf(kind, name)
  // the command list names commands: an agent type of the same name is not that command
  if (known !== undefined || kind === 'mcp' || kind === 'agent') return known
  if (!plugins.has(name)) {
    try {
      for (const c of await $.command.list()) plugins.set(c.name, c.plugin)
    } catch {}
    if (!plugins.has(name)) plugins.set(name, undefined)
  }
  return plugins.get(name)
}

async function record($: EngineInterface, call: Omit<Call, 'plugin' | 'ms'>, startedAt: number) {
  try {
    const plugin = await pluginFor($, call.kind, call.name)
    const ms = Math.max(0, (await $.clock.now()) - startedAt)
    const full: Call = { ...call, ms, ...(plugin ? { plugin } : {}) }
    // kept in start order: a long call ends after shorter ones that started later
    await update($, calls, list => [...list, full].sort((a, b) => a.at - b.at).slice(-MAX_CALLS))
    await addTotals($, full)
  } catch {}
}

// across sessions: a compare-and-set on the store, again on a miss, so parallel calls and other sessions' counts all land
// shortcut: after 8 misses in a row the count is dropped; the pane's copy is the value this call wrote, so a racing
// call's write can show a moment late
async function addTotals($: EngineInterface, call: Call, isDelta = false) {
  for (let i = 0; i < 8; i++) {
    const held = await $.store.get('totals', { isVersioned: true })
    const next = addTally(asTotals(held.value), call, isDelta)
    if ((await $.store.set('totals', next, { ifVersion: held.version })).isSet) return update($, totals, () => next)
  }
}

// the last turn counted per subagent id (one short entry per subagent of this process; a reload starts it empty)
const lastTurn = new Map<string, string>()
// a background subagent's turn ended: its tokens go to the Agent call that started it, here and across sessions
async function addSpawnedTokens($: EngineInterface, agentId: string, n: number) {
  try {
    const call = (await read($, calls)).find(c => c.spawned === agentId)
    if (!call || n <= 0) return
    await update($, calls, list => list.map(c => (c.spawned === agentId ? { ...c, tokens: (c.tokens ?? 0) + n } : c)))
    await addTotals($, { ...call, tokens: n }, true)
  } catch {}
}

// Python by the name each OS gives it: python3 on macOS / Linux; Windows often has only `python` or the `py` launcher, and
// its `python3` may be the Store stub, which exits non-zero (9009) without running anything
const PYTHONS = [['python3'], ['python'], ['py', '-3']]
async function scan($: EngineInterface, sid: string): Promise<Call[]> {
  for (const py of PYTHONS) {
    const ran = await $.process.run([...py, `${$.plugin.root}/scripts/scan.py`, sid], { timeoutMs: 20000 }).catch(() => undefined)
    if (ran?.exitCode === 0) return JSON.parse(ran.stdout) as Call[]
  }
  return []
}

// counts what ran before the mod loaded in this session (a --resume launch, an in-process /resume, an install
// mid-session) from the transcript, once per session. A different session's scan replaces the record; the same
// session's merges in, skipping calls already recorded live (by id). Not added to the across-sessions totals,
// which count live calls only, so a resumed session is never counted twice
// shortcut: needs Python 3 on PATH (see PYTHONS); live calls are counted without it
async function backfill($: EngineInterface) {
  try {
    const sid = await $.session.id()
    const was = await read($, backfilledFor)
    if (sid === was) return
    // set before the scan, so a turn starting during it never starts another
    await update($, backfilledFor, () => sid)
    const since = await $.clock.now()
    const found = await scan($, sid)
    const withPlugins: Call[] = []
    for (const c of found) {
      const plugin = await pluginFor($, c.kind, c.name)
      withPlugins.push(plugin ? { ...c, plugin } : c)
    }
    // another session's calls go, but not live ones of this session recorded while the scan ran
    await update($, calls, have => merge(was === '' ? have : have.filter(c => c.at >= since), withPlugins, MAX_CALLS))
  } catch {}
}

// the across-sessions totals and the offered commands, read once per session start
async function hydrate($: EngineInterface) {
  try {
    const stored = asTotals(await $.store.get('totals'))
    await update($, totals, () => stored)
    const names = (await $.command.list()).filter(c => c.source === 'plugin' || c.source === 'user').map(c => c.name)
    await update($, offered, () => names)
  } catch {}
}

// the export's file, as a plain relative path under the session cwd: no absolute / drive / network / `~` spelling and no
// `..` segment (either separator), no trailing separator (a folder, not a file); undefined = refused (same rule as
// prompt-toc's export)
const exportPath = (arg: string) => {
  if (/^([\\/]|~|[A-Za-z]:)|[\\/]$/.test(arg)) return undefined
  const parts = arg.split(/[\\/]+/).filter(x => x && x !== '.')
  return parts.length && !parts.includes('..') ? parts.join('/') : undefined
}

// /tool-stats-export [path]: the pane's current view as Markdown into a new file under the cwd
// shortcut: check-then-write races with another writer, and a folder not there yet is refused; upgrade if asked
async function exportStats($: EngineInterface, arg: string) {
  if (await isOff($)) return 'tool-stats is off (/tool-stats-open to turn it on).'
  const id = (await $.session.id().catch(() => '')).replace(/[^\w-]/g, '').slice(0, 8)
  const path = exportPath(arg || `tool-stats-${id || 'export'}.md`)
  if (!path) return `tool-stats: "${arg}" must be a plain relative path inside the working directory.`
  try {
    const cut = path.lastIndexOf('/')
    const dir = cut < 0 ? '.' : path.slice(0, cut)
    const real = async (p: string) => {
      const st = await $.fs.stat(p, { resolve: true }).catch(() => undefined)
      // a trailing separator off, but a root's own (`/`) kept
      return st?.kind === 'dir' ? st.realPath?.replace(/(.)[\\/]$/, '$1') : undefined
    }
    const [root, folder] = await Promise.all([real('.'), real(dir)])
    const sep = root?.includes('\\') ? '\\' : '/'
    if (!root || !folder || !(folder === root || folder.startsWith(root.endsWith(sep) ? root : root + sep))) {
      return `tool-stats: ${path} is outside the working directory, or its folder is not there.`
    }
    // a dangling symlink reads as absent to exists(), and macOS volumes are case-insensitive: compare the folder listing folded
    const fold = (n: string) => n.normalize('NFC').toLowerCase()
    const taken = (await $.fs.exists(path)) || (await $.fs.list(dir).catch(() => [])).some(x => fold(x.name) === fold(path.slice(cut + 1)))
    if (taken) return `tool-stats: ${path} exists, not overwritten; pass another name.`
    const { title, sections } = await viewSections($)
    const prefs = await prefsOf($)
    await $.fs.write(path, toMarkdown(title, sections, ms => `${dayOf(ms)} ${fmt(ms, prefs.hour12)}`))
    return `tool-stats: exported ${title} to ${path} (under ${root}).`
  } catch (err) {
    return `tool-stats: export failed: ${String(err)}`
  }
}

// the sections the pane draws for its current view, sort and keyword: one derived list feeds both the drawing and the
// export. A keyword keeps a row by its name or plugin and, in the Session view, a call by its args too (a row matched
// only by args holds just those calls), and drops the sections left empty; `total` counts every call, matching or not
async function viewSections($: EngineInterface) {
  const v = await read($, view)
  const by = await read($, sort)
  const prefs = await prefsOf($)
  const kw = (await read($, keyword)).trim()
  const hit = matcher(kw)
  const kinds: { key: string; title: string; of: Kind | 'plugin' }[] = [...SECTIONS.map(s => ({ key: s.kind, title: s.title, of: s.kind })), ...(prefs.showPlugins ? [{ key: 'plugin', title: 'Plugins', of: 'plugin' as const }] : [])]
  const titled = (title: string) => `${TITLE}: ${title}${hit ? `, filtered by "${kw}"` : ''}`
  if (v === 'session') {
    const all = await read($, calls)
    const list = hit ? all.filter(c => hit(c.name, c.plugin, c.args)) : all
    const keyOf = (of: Kind | 'plugin') => (c: Call) => (of === 'plugin' ? c.plugin : c.kind === of ? c.name : undefined)
    const sections = kinds.map(k => ({ ...k, rows: rowsOf(list, keyOf(k.of), k.of, by) }))
    return { title: titled('this session'), sections: hit ? sections.filter(s => s.rows.length) : sections, total: all.length }
  }
  const t = await read($, totals)
  const day = v === 'today' ? dayOf(await $.clock.now()) : undefined
  const sections = kinds.map(k => ({ ...k, rows: rowsFromTotals(t, k.of, day, by) }))
  // the Plugins section regroups calls the other sections already hold
  const total = sum(sections.filter(s => s.of !== 'plugin').flatMap(s => s.rows)).total
  const kept = hit ? sections.map(s => ({ ...s, rows: s.rows.filter(r => hit(r.name, r.plugin)) })).filter(s => s.rows.length) : sections
  return { title: titled(day ? `today (${day})` : 'all sessions'), sections: kept, total }
}

// close the settings popover on a press on, or focus moving to, anything but the gear or one of its toggles (focus
// first lands on the element being clicked: closing then would let its press reopen it)
async function dismiss($: EngineInterface, key?: string) {
  try {
    const inPopover = key === 'settings-toggle' || key?.startsWith('setting-') === true
    if (!inPopover && (await read($, settingsOpen))) await update($, settingsOpen, () => false)
  } catch {}
}

const toggleIn = (list: readonly string[], key: string) => (list.includes(key) ? list.filter(k => k !== key) : [...list, key])

// the pane was focused at the last drawing: a click outside it (transcript, prompt) shows only as this turning false
let wasFocused = false

export const register: Register = (on, options) => {
  loaded = options
  on('command.run', { command: ['tool-stats-open', 'tool-stats-close'] }, async ($, e) => {
    const off = e.command === 'tool-stats-close'
    await $.state.set(OFF, off)
    await $.store.set('isOff', off)
    if (off) $.ui.status(undefined)
    if (off) await $.ui.close({ id: PANE })
    else await $.ui.open({ id: PANE, title: TITLE })
    return { text: off ? 'tool-stats is off (/tool-stats-open to turn it on).' : 'tool-stats is on.' }
  })

  on('command.run', { command: 'tool-stats-update' }, async $ => ({ text: await runUpdate($) }))
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'tool-stats', description: 'Toggle the Tool Stats pane (skill / command / MCP / plugin usage); a keyword opens it filtered', argumentHint: '[keyword]' })
    searchLabel = await searchLabelFor($)
    // /tool-stats-open and /tool-stats-close; the choice is kept across sessions in $.store
    try {
      await $.command.register({ name: 'tool-stats-open', description: 'Turn tool-stats on' })
      await $.command.register({ name: 'tool-stats-close', description: 'Turn tool-stats off' })
      if ((await $.store.get('isOff')) === true) await $.state.set(OFF, true)
    } catch {}
    try {
      await $.command.register({ name: 'tool-stats-export', description: 'Export the Tool Stats view as a Markdown file', argumentHint: '[path]' })
    } catch {}
    await registerUpdate($)
    try {
      await $.tool.register({
        name: 'pane',
        description: 'Open or close the Tool Stats pane (skill, slash command, MCP and plugin usage) when the person asks to show or hide it.',
        inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['open', 'close'] } }, required: ['action'] },
        isDeferred: false,
      })
    } catch {}
    // the settings live in the plugin's userConfig (the /config rows); a change made there reloads this module with new
    // options, so presses kept from before the reload give way to them
    try {
      await update($, settings, () => ({}))
    } catch {}
    const started = await next(e)
    // unawaited: the version check and a big transcript's scan never hold the first prompt
    notifyUpdate($)
    void hydrate($).then(() => backfill($))
    // open on start: once per process, never while off; unasked, so the host seats it only on a wide terminal
    try {
      if ((await prefsOf($)).openByDefault &&!(await isOff($)) && !(await read($, autoOpened))) {
        await update($, autoOpened, () => true)
        // unawaited, so a host that cannot seat a pane answers late or refuses; a refusal must not go unhandled
        $.ui.open({ id: PANE, title: TITLE }).catch(() => {})
      }
    } catch {}
    return started
  })

  // an in-process /resume raises no session.start (and classic.SessionStart never reaches a user-tier mod): the first
  // main-loop turn of a session not yet scanned is the signal; unawaited as at startup
  on('turn.start', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined) void backfill($)
    return result
  })

  on('command.run', { command: 'tool-stats-export' }, async ($, e) => ({ text: await exportStats($, e.args.trim()) }))

  // /tool-stats <keyword> opens the pane filtered; no argument toggles it (closes the shown pane; a closed one, or one
  // behind another tab, is opened to the front), clearing the filter when it opens
  on('command.run', { command: 'tool-stats' }, async ($, e) => {
    const kw = e.args.trim()
    if (!kw && (await $.ui.panes()).some(p => p.id === PANE && p.isShown)) {
      await $.ui.close({ id: PANE })
      return { text: 'tool-stats pane closed.' }
    }
    await update($, keyword, () => kw)
    await $.ui.open({ id: PANE, title: TITLE })
    return { text: kw ? `tool-stats pane opened, filtered by "${kw}" (/tool-stats clears it).` : 'tool-stats pane opened.' }
  })

  // every other slash command is counted once it has run (the matched hooks above answer for themselves)
  on('command.run', async ($, e, next) => {
    const at = await $.clock.now()
    const base = { kind: 'command' as const, name: e.command, at, args: trimArgs(e.args) }
    let ran
    try {
      ran = await next(e)
    } catch (err) {
      await record($, { ...base, outcome: 'error' }, at)
      throw err
    }
    await record($, { ...base, outcome: outcomeOf(ran) }, at)
    return ran
  })

  // /clear, /resume, /logout end the session but may keep the process (no `session.start` follows /clear),
  // so the old session's pane would linger; exit and signals end the process, pane included.
  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear' || e.reason === 'resume' || e.reason === 'logout') await $.ui.close({ id: PANE })
    return next(e)
  }).catch(($, e, next) => next(e))

  // natural-language open/close: the model calls mcp__tool-stats__pane (registered in session.start)
  on('tool.call', { tool: 'mcp__tool-stats__pane' }, async ($, e) => {
    const action = (e as { action?: unknown }).action
    if (action !== 'open' && action !== 'close') return { result: `tool-stats: action must be "open" or "close", not ${JSON.stringify(action ?? null)}.`, isError: true }
    const isClose = action === 'close'
    if (isClose) await $.ui.close({ id: PANE })
    else await $.ui.open({ id: PANE, title: TITLE })
    return { result: `tool-stats pane ${isClose ? 'closed' : 'opened'}.` }
  })

  // Skill and MCP calls, main thread and subagents alike; built-in tools pass untouched
  on('tool.call', async ($, e, next) => {
    const hit = classify(e.tool, e as { skill?: unknown; args?: unknown })
    if (!hit) return next(e)
    const at = await $.clock.now()
    const base = { ...hit, at, ...(e.agentId ? { agent: e.agentId } : {}), ...(e.tool_use_id ? { id: e.tool_use_id } : {}) }
    let ran
    try {
      ran = await next(e)
    } catch (err) {
      await record($, { ...base, outcome: 'error' }, at)
      throw err
    }
    const tokens = tokensOf(hit.kind, ran)
    // a background subagent reports no total: its turns add theirs as they end (turn.complete below)
    const spawned = hit.kind === 'agent' && tokens === undefined ? spawnedOf(ran) : undefined
    await record($, { ...base, outcome: outcomeOf(ran), ...(tokens ? { tokens } : {}), ...(spawned ? { spawned } : {}) }, at)
    return ran
  })

  // a subagent's turn: its four token counts go to the background Agent call that started it, if this session has one
  on('turn.complete', async ($, e, next) => {
    const u = e.agentId === undefined ? undefined : e.usage
    // unawaited: the turn's end never waits on the store
    // every hook hears an agent's end twice (its own and the spawner's copy): a turn counts once
    if (u && lastTurn.get(e.agentId!) === e.turnId) return next(e)
    if (u) lastTurn.set(e.agentId!, e.turnId)
    if (u) void addSpawnedTokens($, e.agentId!, u.input_tokens + u.output_tokens + u.cache_creation_input_tokens + u.cache_read_input_tokens)
    return next(e)
  })

  // the settings popover closes when the person goes elsewhere (see dismiss)
  on('ui.press', { plugin: 'tool-stats', component: 'Pane', requestId: PANE }, async ($, e, next) => {
    await dismiss($, e.element)
    return next(e)
  })
  on('ui.focus', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    await dismiss($, e.element)
    return next(e)
  })
  on('ui.message', { component: 'Pane', requestId: PANE, element: BACKDROP }, async ($, e, next) => {
    await dismiss($)
    return next(e)
  })
  on('ui.message', { component: 'Pane', requestId: PANE, element: SEARCH_ROW }, async ($, e, next) => {
    await focusOn($, PANE, 'search', TITLE)
    return next(e)
  })

  // the pane is this mod's own, so it draws without next
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const elements = $.ui.resolve(e)
    const { Box, Text, Button } = elements
    const Client = 'Client' in elements ? elements.Client : undefined
    // a surface with no Input draws no search button; /tool-stats <keyword> still filters there
    const Input = 'Input' in elements ? elements.Input : undefined
    if (await isOff($)) return <Text dimColor>tool-stats is off (/tool-stats-open).</Text>
    // a click outside the pane raises no press here: the keyboard leaving is the signal. Deferred, as a render hook may not write state
    if (wasFocused && !e.props.isFocused) $.clock.after(0, () => void dismiss($))
    wasFocused = e.props.isFocused

    const prefs = await prefsOf($)
    const open = await read($, expanded)
    const shut = await read($, collapsed)
    const isSettingsOpen = await read($, settingsOpen)
    const items = isSettingsOpen ? await read($, settingRows) : []
    const labelWidth = Math.max(0, ...items.map(i => i.label.length))
    const v = await read($, view)
    const by = await read($, sort)
    const { sections, total } = await viewSections($)
    const isSession = v === 'session'
    const kw = await read($, keyword)
    const hit = matcher(kw)
    const isSearchOpen = Input !== undefined && (await read($, searchOpen))
    const filterBy = (text: string) => void update($, keyword, () => text)
    // folding hands the ring to the button first: left on the field as it goes, the engine re-lands it on the first row
    // below, drawn inverted as if selected (prompt-toc's search, same reason)
    const foldSearch = async () => {
      await focusOn($, PANE, 'search-toggle')
      await update($, searchOpen, () => false)
    }
    // unfolding puts the keys in the field
    const toggleSearch = async () => {
      try {
        if (await read($, searchOpen)) return await foldSearch()
        await update($, searchOpen, () => true)
        await focusOn($, PANE, 'search', TITLE)
      } catch {}
    }

    // each section is a round box (border and padding take 4 cells); counts sit in fixed right-aligned columns
    const cols = Math.max(20, e.props.bodyColumns - 4)
    // the main / sub columns, then the tokens column, give way on a narrow pane, so a name always keeps MIN_NAME cells
    const hasSplit = prefs.splitColumns && cols - 12 - TOTAL_W >= MIN_NAME
    const splitW = hasSplit ? 12 : 0
    const hasTokens = prefs.showTokens && cols - splitW - TOTAL_W - TOKENS_W >= MIN_NAME
    const countW = splitW + TOTAL_W + (hasTokens ? TOKENS_W : 0)
    const counts = (t: { main: number; sub: number; total: number; tokens: number; est: boolean }) =>
      `${hasSplit ? `${String(t.main).padStart(6)}${String(t.sub).padStart(6)}` : ''}${String(t.total).padStart(TOTAL_W)}${hasTokens ? tokenText(t).padStart(TOKENS_W) : ''}`
    const nameW = Math.max(6, cols - countW)

    const flip = async (key: keyof Settings) => {
      try {
        const value = !(await prefsOf($))[key]
        await update($, settings, s => ({ ...s, [key]: value }))
        const { deny } = await $.config.set({ key: `tool-stats.${key}`, value })
        if (deny) {
          // /config kept the old value: so does the checkbox
          await update($, settings, s => ({ ...s, [key]: !value }))
          $.ui.toast(`tool-stats: ${deny}`)
        }
      } catch (err) {
        $.ui.toast(`tool-stats: ${String(err)}`)
      }
    }
    // the toolbar is a solid accent bar in theme keys (follows light and dark); the open gear is an inverted pill
    const chrome = (active: boolean, text: string) => (
      <Text color={active ? ACCENT : ON_ACCENT} backgroundColor={active ? ON_ACCENT : ACCENT} weight={active ? 'bold' : 'regular'}>
        {text}
      </Text>
    )
    // the view switch's sides: the active one is bold with its ◉, never a pill (a hovered inactive side, inverted by the
    // pointer, would look just like the pill: prompt-toc's segmented control, same reason)
    const side = (active: boolean, text: string) => (
      <Text color={ON_ACCENT} backgroundColor={ACCENT} weight={active ? 'bold' : 'regular'}>
        {text}
      </Text>
    )

    const detail = (row: Row, c: Call, i: number, showKind: boolean) => {
      const who = c.agent === undefined ? 'main' : `sub:${c.agent.slice(0, 6)}`
      const head = `    ${fmt(c.at, prefs.hour12)}  ${who.padEnd(10)} `
      const tok = hasTokens ? (c.tokens ? tokenText({ tokens: c.tokens, est: c.kind === 'mcp' }) : '').padStart(TOKENS_W - 1) : ''
      const tail = ` ${duration(c.ms).padStart(6)}${tok}  ${showKind ? `${c.kind} ${c.name}` : ''}${c.args ? `${showKind ? '  ' : ''}${c.args}` : ''}`
      return (
        <Box key={`${row.key}#${i}`} flexDirection="row">
          <Text dimColor>{head}</Text>
          <Text color={OUTCOME_COLOR[c.outcome]}>{c.outcome.padEnd(6)}</Text>
          <Text dimColor wrap="truncate-end">{fit(tail, Math.max(0, cols - head.length - 6))}</Text>
        </Box>
      )
    }

    const section = (key: string, title: string, rows: Row[], showKind: boolean) => {
      const isOpen = !shut.includes(key)
      const total = sum(rows)
      return (
        <Box key={key} flexDirection="column" borderStyle="round" borderColor={isOpen ? ACCENT : 'subtle'} paddingX={1}>
          <Button key={`sec:${key}`} plain onPress={() => void update($, collapsed, l => toggleIn(l, key))}>
            <Text color={ACCENT} weight="bold">{fit(`${isOpen ? '▾' : '▸'} ${title} (${rows.length})`, nameW)}</Text>
            <Text weight="bold">{counts(total)}</Text>
          </Button>
          {isOpen && rows.length === 0 && <Text dimColor>  none yet</Text>}
          {isOpen &&
            rows.flatMap(row => {
              // a row the keyword matched only by its calls' args is unfolded: those calls are why it is listed
              const isRowOpen = isSession && (open.includes(row.key) || (hit !== undefined && !hit(row.name, row.calls[0]?.plugin)))
              const errs = row.calls.filter(c => c.outcome !== 'ok').length
              return [
                // a Today / All row has no calls to unfold: it still answers, with why
                <Button key={row.key} plain onPress={() => (isSession ? void update($, expanded, l => toggleIn(l, row.key)) : $.ui.toast(NO_DETAIL))}>
                  <Text weight={isRowOpen ? 'bold' : 'regular'}>{fit(`  ${isRowOpen ? '▾' : '▸'} ${row.name}`, nameW - (errs ? 4 : 0))}</Text>
                  {errs > 0 && <Text color="error">{` !${errs}`.padEnd(4)}</Text>}
                  <Text dimColor={!isRowOpen}>{counts(row)}</Text>
                </Button>,
                ...(isRowOpen ? row.calls.slice(0, MAX_DETAIL).map((c, i) => detail(row, c, i, showKind)) : []),
                ...(isRowOpen && row.calls.length > MAX_DETAIL ? [<Text key={`${row.key}#more`} dimColor>{`    … ${row.calls.length - MAX_DETAIL} earlier`}</Text>] : []),
              ]
            })}
        </Box>
      )
    }

    // the summary counts each call once: the Plugins section regroups calls the other sections already hold
    const all = sum(sections.filter(s => s.of !== 'plugin').flatMap(s => s.rows))
    // All view: plugin and user commands / skills offered in this session and never counted
    const used = new Set(sections.filter(s => s.of === 'skill' || s.of === 'command').flatMap(s => s.rows.map(r => r.name)))
    const unused = v === 'all' ? (await read($, offered)).filter(n => !used.has(n) && (!hit || hit(n))).sort() : []
    const isUnusedOpen = open.includes('unused')
    const isNoMatch = hit !== undefined && all.total === 0 && unused.length === 0
    return (
      <Box flexDirection="column">
        {/* the toolbar never changes shape: the view switch left (each side sets its view), sort and the gear right */}
        <Box flexDirection="row" backgroundColor={ACCENT}>
          {VIEWS.map(x => (
            <Button key={`view-${x.id}`} plain onPress={() => void update($, view, () => x.id)}>
              {side(v === x.id, ` ${v === x.id ? '◉' : '○'} ${x.label.padEnd(VIEW_WIDTH)} `)}
            </Button>
          ))}
          <Box flexGrow={1} />
          {/* shows the current order; a press moves to the next one */}
          <Button key="sort" plain onPress={() => void update($, sort, s => SORT_ORDER[(SORT_ORDER.indexOf(s) + 1) % SORT_ORDER.length]!)}>
            {chrome(false, ` ⇅ ${by.padEnd(SORT_WIDTH)} `)}
          </Button>
          {/* drawn in every state, so the header never changes shape */}
          {Input && (
            <Button key="search-toggle" plain onPress={() => void toggleSearch()}>
              {chrome(isSearchOpen, searchLabel)}
            </Button>
          )}
          <Button key="settings-toggle" plain onPress={() => void toggleSettings($)}>
            {chrome(isSettingsOpen, ' ⚙ Settings ')}
          </Button>
        </Box>
        {isSearchOpen && Input ? (
          // one row, like the folded chip below: Enter keeps the filter and folds the field back into that chip
          <Box flexDirection="row">
            {/* the Input takes a click only on its own cells: a pointer layer spans the whole row under it and focuses it;
                sized in cells, as a Client sized by flexGrow alone draws zero cells wide (prompt-toc, same row) */}
            {Client && (
              <Box position="absolute" top={0} left={0}>
                <Client key={SEARCH_ROW} module="./backdrop.ts" width={e.props.bodyColumns} height={1} />
              </Box>
            )}
            <Box flexShrink={1}>
              <Input key="search" placeholder="filter rows" value={kw} submitLabel="done" onInput={filterBy} onSubmit={() => void foldSearch()} />
            </Box>
            <Box flexGrow={1} />
            {kw && (
              <Button key="filter-clear" plain dimColor hover={CLEAR_HOVER} onPress={() => filterBy('')}>
                {' ✕ '}
              </Button>
            )}
          </Box>
        ) : (
          // only the ✕ presses and lights: the keyword beside it is a plain label
          kw && (
            <Box flexDirection="row">
              <Text dimColor>{` filter: ${kw} `}</Text>
              <Button key="filter-clear" plain dimColor hover={CLEAR_HOVER} onPress={() => filterBy('')}>
                {' ✕ '}
              </Button>
            </Box>
          )
        )}
        <Box paddingX={2}>
          <Text dimColor>{`${hit ? `${all.total} of ${total}` : all.total} calls · main ${all.main} · sub ${all.sub}${prefs.showTokens ? ` · ${tokenText(all)} tokens` : ''}`}</Text>
        </Box>
        <Box paddingX={2}>
          <Text dimColor>{`${'name'.padEnd(nameW)}${hasSplit ? `${'main'.padStart(6)}${'sub'.padStart(6)}` : ''}${'total'.padStart(TOTAL_W)}${hasTokens ? 'tokens'.padStart(TOKENS_W) : ''}`}</Text>
        </Box>
        {sections.map(s => section(s.key, s.title, s.rows, s.of === 'plugin'))}
        {v === 'all' && (!hit || unused.length > 0) && (
          // folded by default: a long list of names, and only what was never used
          <Box key="unused" flexDirection="column" borderStyle="round" borderColor={isUnusedOpen ? ACCENT : 'subtle'} paddingX={1}>
            <Button key="sec:unused" plain onPress={() => void update($, expanded, l => toggleIn(l, 'unused'))}>
              <Text color={ACCENT} weight="bold">{fit(`${isUnusedOpen ? '▾' : '▸'} Never used (${unused.length})`, cols)}</Text>
            </Button>
            {isUnusedOpen && unused.map(n => <Text key={`unused:${n}`} dimColor>{fit(`    ${n}`, cols)}</Text>)}
          </Box>
        )}
        {isNoMatch && <Text dimColor>no matches</Text>}
        {!hit && all.total === 0 && <Text dimColor>{isSession ? 'No skill, command, MCP or agent calls yet this session.' : 'Nothing counted for this view yet.'}</Text>}
        {isSettingsOpen && Client && (
          // a blank cell holds no Button, so a click there raises no press: this layer under the popover catches it and dismisses
          <Box position="absolute" top={0} left={0}>
            <Client key={BACKDROP} module="./backdrop.ts" width={e.props.bodyColumns} height={e.props.scroll ? e.props.scroll.bodyRows : 40} />
          </Box>
        )}
        {isSettingsOpen && (
          // a popover under the gear: absolute, so unfolding it never reflows the sections
          <Box position="absolute" top={1} right={0} flexDirection="column" backgroundColor="userMessageBackground">
            {items.map(({ key, label }) => (
              // padded to the longest label, so each item's whole row hovers and presses
              <Button key={`setting-${key}`} plain onPress={() => void flip(key)}>
                {' '}{prefs[key] ? <Text color={ACCENT}>[x]</Text> : '[ ]'}{` ${label.padEnd(labelWidth)} `}
              </Button>
            ))}
          </Box>
        )}
      </Box>
    )
  })
}
