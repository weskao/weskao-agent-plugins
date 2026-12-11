import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'
import type { Call, Kind, Settings, Sort, View } from '../types'
import { fmt } from './shared/fmt'
import { notifyUpdate, registerUpdate, runUpdate } from './shared/update'
import { DEFAULTS, EMPTY_TOTALS, KEYS, LABELS, SORT_ORDER, addTally, asTotals, classify, dayOf, duration, fit, loadSettings, merge, outcomeOf, pluginOf, rowsFromTotals, rowsOf, sum, toMarkdown } from './stats'
import type { Row } from './stats'

const OFF = { plugin: 'tool-stats', key: 'isOff' } as const

async function isOff($: EngineInterface) {
  return (await $.state.get(OFF)).value === true
}

const PANE = 'tool-stats'
const TITLE = 'Tool Stats'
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
const settings = atom({ plugin: 'tool-stats', key: 'settings' } as const, DEFAULTS)
const settingsOpen = atom({ plugin: 'tool-stats', key: 'settingsOpen' } as const, false)
// set once the default-open ran: a reload re-fires session.start, which must not reopen a pane the person has since closed
const autoOpened = atom({ plugin: 'tool-stats', key: 'autoOpened' } as const, false)
const backfilledFor = atom({ plugin: 'tool-stats', key: 'backfilledFor' } as const, '')
const view = atom({ plugin: 'tool-stats', key: 'view' } as const, 'session' as View)
const sort = atom({ plugin: 'tool-stats', key: 'sort' } as const, 'count' as Sort)
const totals = atom({ plugin: 'tool-stats', key: 'totals' } as const, EMPTY_TOTALS)
const offered = atom({ plugin: 'tool-stats', key: 'offered' } as const, [])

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
// the popover's items are padded to one width, so each item's whole row hovers and presses
const labelWidth = Math.max(...KEYS.map(k => LABELS[k].length))
const OUTCOME_COLOR = { ok: 'success', error: 'error', denied: 'warning' } as const

// command name → providing plugin, from $.command.list(); module memory, cleared by a reload. Bounded by the
// commands listed plus the distinct names looked up; a name the list lacks is kept as undefined so it is listed once
const plugins = new Map<string, string | undefined>()
async function pluginFor($: EngineInterface, kind: Kind, name: string) {
  const known = pluginOf(kind, name)
  if (known !== undefined || kind === 'mcp') return known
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
    await update($, calls, list => [...list, full].slice(-MAX_CALLS))
    // across sessions: re-read the store first so other sessions' counts since are kept
    // shortcut: two sessions writing in the same instant can lose one count; upgrade to a lock if it matters
    const next = addTally(asTotals(await $.store.get('totals')), full)
    await $.store.set('totals', next)
    await update($, totals, () => next)
  } catch {}
}

// counts what ran before the mod loaded in this session (a --resume launch, an in-process /resume, an install
// mid-session) from the transcript, once per session. A different session's scan replaces the record; the same
// session's merges in, skipping calls already recorded live (by id). Not added to the across-sessions totals,
// which count live calls only, so a resumed session is never counted twice
// shortcut: needs python3 on PATH; live calls are counted without it
async function backfill($: EngineInterface) {
  try {
    const sid = await $.session.id()
    const was = await read($, backfilledFor)
    if (sid === was) return
    // set before the scan, so a turn starting during it never starts another
    await update($, backfilledFor, () => sid)
    const ran = await $.process.run(['python3', `${$.plugin.root}/scripts/scan.py`, sid], { timeoutMs: 20000 })
    const found = ran.exitCode === 0 ? (JSON.parse(ran.stdout) as Call[]) : []
    const withPlugins: Call[] = []
    for (const c of found) {
      const plugin = await pluginFor($, c.kind, c.name)
      withPlugins.push(plugin ? { ...c, plugin } : c)
    }
    await update($, calls, have => merge(was === '' ? have : [], withPlugins, MAX_CALLS))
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
// `..` segment (either separator); undefined = refused (same rule as prompt-toc's export)
const exportPath = (arg: string) => {
  if (/^([\\/]|~|[A-Za-z]:)/.test(arg)) return undefined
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
      return st?.kind === 'dir' ? st.realPath?.replace(/[\\/]$/, '') : undefined
    }
    const [root, folder] = await Promise.all([real('.'), real(dir)])
    if (!root || !folder || !(folder === root || folder.startsWith(root + (root.includes('\\') ? '\\' : '/')))) {
      return `tool-stats: ${path} is outside the working directory, or its folder is not there.`
    }
    // a dangling symlink reads as absent to exists(), and macOS volumes are case-insensitive: compare the folder listing folded
    const fold = (n: string) => n.normalize('NFC').toLowerCase()
    const taken = (await $.fs.exists(path)) || (await $.fs.list(dir).catch(() => [])).some(x => fold(x.name) === fold(path.slice(cut + 1)))
    if (taken) return `tool-stats: ${path} exists, not overwritten; pass another name.`
    const { title, sections } = await viewSections($)
    const prefs = await read($, settings)
    await $.fs.write(path, toMarkdown(title, sections, ms => `${dayOf(ms)} ${fmt(ms, prefs.hour12)}`))
    return `tool-stats: exported ${title} to ${path} (under ${root}).`
  } catch (err) {
    return `tool-stats: export failed: ${String(err)}`
  }
}

// the sections the pane draws for its current view and sort: one derived list feeds both the drawing and the export
async function viewSections($: EngineInterface) {
  const v = await read($, view)
  const by = await read($, sort)
  const prefs = await read($, settings)
  const kinds: { key: string; title: string; of: Kind | 'plugin' }[] = [...SECTIONS.map(s => ({ key: s.kind, title: s.title, of: s.kind })), ...(prefs.showPlugins ? [{ key: 'plugin', title: 'Plugins', of: 'plugin' as const }] : [])]
  if (v === 'session') {
    const list = await read($, calls)
    const keyOf = (of: Kind | 'plugin') => (c: Call) => (of === 'plugin' ? c.plugin : c.kind === of ? c.name : undefined)
    return { title: `${TITLE}: this session`, sections: kinds.map(k => ({ ...k, rows: rowsOf(list, keyOf(k.of), k.of, by) })) }
  }
  const t = await read($, totals)
  const day = v === 'today' ? dayOf(await $.clock.now()) : undefined
  return { title: `${TITLE}: ${day ? `today (${day})` : 'all sessions'}`, sections: kinds.map(k => ({ ...k, rows: rowsFromTotals(t, k.of, day, by) })) }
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
const trimArgs = (text: string) => {
  const one = text.replace(/\s+/g, ' ').trim()
  return one === '' ? undefined : one.length > 60 ? `${one.slice(0, 59)}…` : one
}

// the pane was focused at the last drawing: a click outside it (transcript, prompt) shows only as this turning false
let wasFocused = false

export const register: Register = (on, options) => {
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
    await $.command.register({ name: 'tool-stats', description: 'Toggle the Tool Stats pane (skill / command / MCP / plugin usage)' })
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
    // the settings live in the plugin's userConfig (the /config rows); a change made there reloads this module with new options
    try {
      await update($, settings, () => loadSettings(k => options[k]))
    } catch {}
    const started = await next(e)
    // unawaited: the version check and a big transcript's scan never hold the first prompt
    notifyUpdate($)
    void hydrate($).then(() => backfill($))
    // open on start: once per process, never while off; unasked, so the host seats it only on a wide terminal
    try {
      if ((await read($, settings)).openByDefault && !(await isOff($)) && !(await read($, autoOpened))) {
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

  // toggles: closes the shown pane; a closed one, or one behind another tab, is opened to the front
  on('command.run', { command: 'tool-stats' }, async $ => {
    if ((await $.ui.panes()).some(p => p.id === PANE && p.isShown)) {
      await $.ui.close({ id: PANE })
      return { text: 'tool-stats pane closed.' }
    }
    await $.ui.open({ id: PANE, title: TITLE })
    return { text: 'tool-stats pane opened.' }
  })

  // every other slash command is counted once it has run (the matched hooks above answer for themselves)
  on('command.run', async ($, e, next) => {
    const at = await $.clock.now()
    const ran = await next(e)
    await record($, { kind: 'command', name: e.command, at, outcome: outcomeOf(ran), args: trimArgs(e.args) }, at)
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
    const isClose = (e as { action?: string }).action === 'close'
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
    await record($, { ...base, outcome: outcomeOf(ran) }, at)
    return ran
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

  // the pane is this mod's own, so it draws without next
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const elements = $.ui.resolve(e)
    const { Box, Text, Button } = elements
    const Client = 'Client' in elements ? elements.Client : undefined
    if (await isOff($)) return <Text dimColor>tool-stats is off (/tool-stats-open).</Text>
    // a click outside the pane raises no press here: the keyboard leaving is the signal. Deferred, as a render hook may not write state
    if (wasFocused && !e.props.isFocused) $.clock.after(0, () => void dismiss($))
    wasFocused = e.props.isFocused

    const prefs = await read($, settings)
    const open = await read($, expanded)
    const shut = await read($, collapsed)
    const isSettingsOpen = await read($, settingsOpen)
    const v = await read($, view)
    const by = await read($, sort)
    const { sections } = await viewSections($)
    const isSession = v === 'session'

    // each section is a round box (border and padding take 4 cells); counts sit in fixed right-aligned columns
    const cols = Math.max(20, e.props.bodyColumns - 4)
    const counts = (t: { main: number; sub: number; total: number }) =>
      prefs.splitColumns ? `${String(t.main).padStart(6)}${String(t.sub).padStart(6)}${String(t.total).padStart(7)}` : String(t.total).padStart(7)
    const countW = prefs.splitColumns ? 19 : 7
    const nameW = Math.max(6, cols - countW)

    const flip = async (key: keyof Settings) => {
      try {
        const value = !(await read($, settings))[key]
        await update($, settings, s => ({ ...s, [key]: value }))
        const { deny } = await $.config.set({ key: `tool-stats.${key}`, value })
        if (deny) $.ui.toast(`tool-stats: ${deny}`)
      } catch (err) {
        $.ui.toast(`tool-stats: ${String(err)}`)
      }
    }
    // the toolbar is a solid accent bar in theme keys (follows light and dark); the open gear is an inverted pill
    const chrome = (active: boolean, text: string) => (
      <Text color={active ? 'claude' : 'inverseText'} backgroundColor={active ? 'inverseText' : 'claude'} weight={active ? 'bold' : 'regular'}>
        {text}
      </Text>
    )
    // the view switch's sides: the active one is bold with its ◉, never a pill (a hovered inactive side, inverted by the
    // pointer, would look just like the pill: prompt-toc's segmented control, same reason)
    const side = (active: boolean, text: string) => (
      <Text color="inverseText" backgroundColor="claude" weight={active ? 'bold' : 'regular'}>
        {text}
      </Text>
    )

    const detail = (row: Row, c: Call, i: number, showKind: boolean) => {
      const who = c.agent === undefined ? 'main' : `sub:${c.agent.slice(0, 6)}`
      const head = `    ${fmt(c.at, prefs.hour12)}  ${who.padEnd(10)} `
      const tail = ` ${duration(c.ms).padStart(6)}  ${showKind ? `${c.kind} ${c.name}` : ''}${c.args ? `${showKind ? '  ' : ''}${c.args}` : ''}`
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
        <Box key={key} flexDirection="column" borderStyle="round" borderColor={isOpen ? 'claude' : 'subtle'} paddingX={1}>
          <Button key={`sec:${key}`} plain onPress={() => void update($, collapsed, l => toggleIn(l, key))}>
            <Text color="claude" weight="bold">{fit(`${isOpen ? '▾' : '▸'} ${title} (${rows.length})`, nameW)}</Text>
            <Text weight="bold">{counts(total)}</Text>
          </Button>
          {isOpen && rows.length === 0 && <Text dimColor>  none yet</Text>}
          {isOpen &&
            rows.flatMap(row => {
              const isRowOpen = isSession && open.includes(row.key)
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
    const unused = v === 'all' ? (await read($, offered)).filter(n => !used.has(n)).sort() : []
    const isUnusedOpen = open.includes('unused')
    return (
      <Box flexDirection="column">
        {/* the toolbar never changes shape: the view switch left (each side sets its view), sort and the gear right */}
        <Box flexDirection="row" backgroundColor="claude">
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
          <Button key="settings-toggle" plain onPress={() => void update($, settingsOpen, o => !o)}>
            {chrome(isSettingsOpen, ' ⚙ Settings ')}
          </Button>
        </Box>
        <Box paddingX={2}>
          <Text dimColor>{`${all.total} calls · main ${all.main} · sub ${all.sub}`}</Text>
        </Box>
        <Box paddingX={2}>
          <Text dimColor>{`${'name'.padEnd(nameW)}${prefs.splitColumns ? `${'main'.padStart(6)}${'sub'.padStart(6)}` : ''}${'total'.padStart(7)}`}</Text>
        </Box>
        {sections.map(s => section(s.key, s.title, s.rows, s.of === 'plugin'))}
        {v === 'all' && (
          // folded by default: a long list of names, and only what was never used
          <Box key="unused" flexDirection="column" borderStyle="round" borderColor={isUnusedOpen ? 'claude' : 'subtle'} paddingX={1}>
            <Button key="sec:unused" plain onPress={() => void update($, expanded, l => toggleIn(l, 'unused'))}>
              <Text color="claude" weight="bold">{fit(`${isUnusedOpen ? '▾' : '▸'} Never used (${unused.length})`, cols)}</Text>
            </Button>
            {isUnusedOpen && unused.map(n => <Text key={`unused:${n}`} dimColor>{fit(`    ${n}`, cols)}</Text>)}
          </Box>
        )}
        {all.total === 0 && <Text dimColor>{isSession ? 'No skill, command, MCP or agent calls yet this session.' : 'Nothing counted for this view yet.'}</Text>}
        {isSettingsOpen && Client && (
          // a blank cell holds no Button, so a click there raises no press: this layer under the popover catches it and dismisses
          <Box position="absolute" top={0} left={0}>
            <Client key={BACKDROP} module="./backdrop.ts" width={e.props.bodyColumns} height={e.props.scroll ? e.props.scroll.bodyRows : 40} />
          </Box>
        )}
        {isSettingsOpen && (
          // a popover under the gear: absolute, so unfolding it never reflows the sections
          <Box position="absolute" top={1} right={0} flexDirection="column" backgroundColor="userMessageBackground">
            {KEYS.map(key => (
              <Button key={`setting-${key}`} plain onPress={() => void flip(key)}>
                {' '}{prefs[key] ? <Text color="claude">[x]</Text> : '[ ]'}{` ${LABELS[key].padEnd(labelWidth)} `}
              </Button>
            ))}
          </Box>
        )}
      </Box>
    )
  })
}
