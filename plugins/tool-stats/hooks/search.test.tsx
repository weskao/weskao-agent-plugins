import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import { matcher } from './stats'

const T0 = Date.parse('2026-01-02T03:04:05Z')
type On = Parameters<typeof mock.clock>[0]
const mountPane = ($: Engine, surface = 'terminal') =>
  $.ui.mount<'terminal', 'Pane'>({
    plugin: 'tool-stats',
    surface,
    component: 'Pane',
    requestId: 'tool-stats',
    props: { title: 'Tool Stats', isFocused: false, bodyColumns: 80, placement: 'dock' },
  } as never)
const bottoms = (on: On, store: Record<string, unknown> = {}) => {
  on('tool.call', () => ({ result: 'ok', text: 'ok' }) as never)
  on('command.run', () => ({ text: '' }) as never)
  on('command.list', () => ({ value: [{ name: 'deploy', plugin: 'ship-kit', source: 'plugin' }, { name: 'format', source: 'user' }] }) as never)
  on('session.id', () => ({ value: 'sess-1' }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  mock.store(on, store)
  mock.clock(on, { now: T0 })
}
const start = ($: Engine, on: On) => {
  on('session.start', () => ({ cwd: '/t' }) as never)
  on('command.register', () => ({ value: undefined }) as never)
  on('tool.register', () => ({ value: undefined }) as never)
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '' } }) as never)
  return $.session.start({ source: 'startup', cwd: '/t' } as never)
}
// lint ×2 (one with args), deploy (ship-kit's), one MCP call
const seed = async ($: Engine) => {
  await $.tool.call({ tool: 'Skill', skill: 'lint' } as never)
  await $.tool.call({ tool: 'Skill', skill: 'lint', args: '--fix src/widgets' } as never)
  await $.tool.call({ tool: 'Skill', skill: 'deploy', args: 'staging' } as never)
  await $.tool.call({ tool: 'mcp__demo-server__fetch' } as never)
}
const type = (ui: Awaited<ReturnType<typeof mountPane>>, text: string) => ui.input({ key: 'search', text, kind: 'change' } as never)

test('matcher is a case-insensitive substring over any of its texts; a blank keyword is no filter', () => {
  expect(matcher('  ')).toBeUndefined()
  const hit = matcher(' LiN ')!
  expect(hit('lint')).toBe(true)
  expect(hit(undefined, 'x', 'go-Lint')).toBe(true)
  expect(hit('deploy', undefined)).toBe(false)
})

// 🔍 is a color emoji: tofu on Windows conhost and on Linux without an emoji font, so only macOS draws it
for (const [os, isMac, label] of [['macOS', true, ' 🔍 '], ['Windows / Linux', false, ' Search ']] as const) {
  test(`the search button reads ${JSON.stringify(label)} on ${os}, in the toolbar's colours`, async ($, on) => {
    bottoms(on)
    on('fs.exists', (_$, e) => ({ value: isMac && (e as { path: string }).path === '/System/Library/CoreServices/SystemVersion.plist' }) as never)
    await start($, on)
    const ui = await mountPane($)
    const button = await ui.find({ type: 'Button', key: 'search-toggle', text: label } as never)
    expect(button).toBeDefined()
    // drawn in every state, the empty pane included, so the header keeps its shape
    expect((await ui.find({ type: 'Text', text: label }))?.props).toMatchObject({ color: '#000000', backgroundColor: '#3b82f6' })
  })
}

test('the search button unfolds a field that filters rows by name as you type; Enter folds it and the filter stays', async ($, on) => {
  bottoms(on)
  await seed($)
  const ui = await mountPane($)
  expect(await ui.find({ type: 'Input', key: 'search' } as never)).toBeUndefined()
  await ui.press({ key: 'search-toggle' } as never)
  expect((await ui.find({ type: 'Input', key: 'search' } as never))?.props).toMatchObject({ placeholder: 'filter rows', value: '' })

  await type(ui, 'LINT')
  expect(await ui.find({ type: 'Text', text: /▸ lint/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /deploy/ })).toBeUndefined()
  // sections with no match hide; the summary counts the matches against all calls
  expect(await ui.find({ type: 'Text', text: /Skills \(1\)/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /MCP|Commands|Agents|Plugins/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^2 of 4 calls · main 2 · sub 0/ })).toBeDefined()

  await ui.input({ key: 'search', text: 'LINT' } as never)
  expect(await ui.find({ type: 'Input', key: 'search' } as never)).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: ' filter: LINT ' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /deploy/ })).toBeUndefined()

  // an empty field clears it
  await ui.press({ key: 'search-toggle' } as never)
  await type(ui, '')
  expect(await ui.find({ type: 'Text', text: /▸ deploy/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^4 calls · / })).toBeDefined()
})

test('a keyword matches a row by its plugin, and the folded chip\'s ✕ clears the filter', async ($, on) => {
  bottoms(on)
  await seed($)
  const ui = await mountPane($)
  await ui.press({ key: 'search-toggle' } as never)
  await type(ui, 'ship')
  // deploy is ship-kit's: its row under Skills and the plugin's own row
  expect(await ui.find({ type: 'Text', text: /▸ deploy/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /▸ ship-kit/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /lint|demo-server/ })).toBeUndefined()
  await ui.input({ key: 'search', text: 'ship' } as never)
  await ui.press({ key: 'filter-clear' } as never)
  expect(await ui.find({ type: 'Text', text: / filter: / })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /▸ lint/ })).toBeDefined()
})

test('a row matched only by a call\'s args unfolds to just the matching calls', async ($, on) => {
  bottoms(on)
  await seed($)
  const ui = await mountPane($)
  await ui.press({ key: 'search-toggle' } as never)
  await type(ui, 'widgets')
  expect(await ui.find({ type: 'Text', text: /▾ lint/ })).toBeDefined()
  expect((await ui.findAll({ type: 'Text', text: /--fix src\/widgets/ })).length).toBe(1)
  // lint ran twice; only the call with the matching args is listed and counted
  expect(await ui.find({ type: 'Text', text: /^1 of 4 calls · / })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /deploy|staging/ })).toBeUndefined()
})

test('a keyword that matches nothing shows a dim no matches line and no section', async ($, on) => {
  bottoms(on)
  await seed($)
  const ui = await mountPane($)
  await ui.press({ key: 'search-toggle' } as never)
  await type(ui, 'zzz')
  expect((await ui.find({ type: 'Text', text: 'no matches' }))?.props).toMatchObject({ dimColor: true })
  expect(await ui.find({ type: 'Text', text: /Skills|No skill/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^0 of 4 calls/ })).toBeDefined()
})

test('the filter holds in Today and All, the never-used list included', async ($, on) => {
  bottoms(on, { totals: { days: { '2025-12-31': { 'skill:old-lint': [3, 0, T0 - 2 * 86400000] } }, older: {}, plugins: {} } })
  await start($, on)
  for (let i = 0; i < 300; i++) await Promise.resolve()
  await seed($)
  const ui = await mountPane($)
  await ui.press({ key: 'search-toggle' } as never)
  await type(ui, 'lint')
  await ui.press({ key: 'view-today' } as never)
  expect(await ui.find({ type: 'Text', text: /▸ lint/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /deploy|old-lint/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^2 of 4 calls/ })).toBeDefined()
  await ui.press({ key: 'view-all' } as never)
  expect(await ui.find({ type: 'Text', text: /▸ old-lint/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^5 of 7 calls/ })).toBeDefined()
  // `format` was never used and does not match: its section hides too
  expect(await ui.find({ type: 'Text', text: /Never used/ })).toBeUndefined()
  await type(ui, 'form')
  expect(await ui.find({ type: 'Text', text: /Never used \(1\)/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'no matches' })).toBeUndefined()
})

test('/tool-stats <keyword> opens the pane filtered and never closes it; bare /tool-stats toggles and opens unfiltered', async ($, on) => {
  const open = new Set<string>()
  on('ui.open', (_$, e) => (open.add(e.id), { value: { isPlaced: true } }) as never)
  on('ui.close', (_$, e) => (open.delete(e.id), { value: undefined }) as never)
  on('ui.panes', () => ({ value: [...open].map(id => ({ id, title: id, isShown: true, isFocused: false, isPlaced: true })) }) as never)
  const hints: Record<string, unknown> = {}
  on('command.register', (_$, e) => ((hints[(e as { name: string }).name] = (e as { argumentHint?: string }).argumentHint), { value: undefined }) as never)
  on('tool.call', () => ({ result: 'ok', text: 'ok' }) as never)
  on('command.list', () => ({ value: [] }) as never)
  on('session.id', () => ({ value: 'sess-1' }) as never)
  on('session.start', () => ({ cwd: '/t' }) as never)
  on('tool.register', () => ({ value: undefined }) as never)
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '' } }) as never)
  mock.store(on, { isOff: false })
  mock.clock(on, { now: T0 })
  await $.session.start({ source: 'startup', cwd: '/t' } as never)
  expect(hints['tool-stats']).toBe('[keyword]')
  open.clear()
  await seed($)
  const run = async (args: string) => ((await $.command.run({ command: 'tool-stats', args } as never)) as { text: string }).text

  expect(await run(' lint ')).toBe('tool-stats pane opened, filtered by "lint" (/tool-stats clears it).')
  expect(await run('deploy')).toMatch(/opened, filtered by "deploy"/)
  expect(open.has('tool-stats')).toBe(true)
  const ui = await mountPane($)
  expect(await ui.find({ type: 'Text', text: ' filter: deploy ' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /lint/ })).toBeUndefined()
  // the field holds the command's keyword
  await ui.press({ key: 'search-toggle' } as never)
  expect((await ui.find({ type: 'Input', key: 'search' } as never))?.props.value).toBe('deploy')

  expect(await run('')).toBe('tool-stats pane closed.')
  expect(await run('')).toBe('tool-stats pane opened.')
  expect(await ui.find({ type: 'Text', text: /▸ lint/ })).toBeDefined()
})

test('/tool-stats-export writes the filtered view and names the keyword in its title', async ($, on) => {
  bottoms(on)
  const writes: string[] = []
  on('fs.stat', () => ({ value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false, realPath: '/work' } }) as never)
  on('fs.list', () => ({ value: [] }) as never)
  on('fs.exists', () => ({ value: false }) as never)
  on('fs.write', (_$, e) => (writes.push((e as { text: string }).text), { value: undefined }) as never)
  await seed($)
  await $.command.run({ command: 'tool-stats', args: 'deploy' } as never)
  const said = ((await $.command.run({ command: 'tool-stats-export', args: '' } as never)) as { text: string }).text
  expect(said).toMatch(/filtered by "deploy"/)
  expect(writes[0]).toMatch(/^# Tool Stats: this session, filtered by "deploy"\n/)
  expect(writes[0]).toMatch(/\| deploy \| 1 \| 0 \| 1 \|/)
  expect(writes[0]).not.toMatch(/lint|## MCP/)
})

test('the open search row has a click layer spanning the row that leaves the field open', async ($, on) => {
  bottoms(on)
  await seed($)
  const ui = await mountPane($)
  expect(await ui.find({ key: 'search-row' } as never)).toBeUndefined()
  await ui.press({ key: 'search-toggle' } as never)
  expect((await ui.find({ key: 'search-row' } as never))?.props).toMatchObject({ width: 80, height: 1 })
  await ui.pointer({ type: 'down', x: 3, y: 0, button: 'left', in: 'search-row' } as never)
  expect(await ui.find({ type: 'Input', key: 'search' } as never)).toBeDefined()
})

// every surface of this build (2.1.345) has an Input, mobile included, so the button is drawn there too
test('/tool-stats <keyword> filters the pane on mobile too', async ($, on) => {
  bottoms(on)
  await seed($)
  await $.command.run({ command: 'tool-stats', args: 'deploy' } as never)
  const ui = await mountPane($, 'mobile')
  expect(await ui.find({ type: 'Button', key: 'search-toggle' } as never)).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /▸ deploy/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /lint/ })).toBeUndefined()
})

test('the search button takes the keyboard for a pane that does not hold it (opened on start), then focuses the field', async ($, on) => {
  const opens: unknown[] = []
  // no ui.focus answer here: the kit fails the move for a pane that does not hold the keys, where the engine denies it
  on('ui.open', (_$, e) => (opens.push((e as { focus?: boolean }).focus), { value: { isPlaced: true } }) as never)
  on('tool.call', () => ({ result: 'ok', text: 'ok' }) as never)
  on('command.list', () => ({ value: [] }) as never)
  on('session.id', () => ({ value: 'sess-1' }) as never)
  mock.store(on, {})
  mock.clock(on, { now: T0 })
  await seed($)
  const ui = await mountPane($)
  await ui.press({ key: 'search-toggle' } as never)
  expect(await ui.find({ type: 'Input', key: 'search' } as never)).toBeDefined()
  // the press does not wait for the focus round trip: let it land
  for (let i = 0; i < 50 && !opens.length; i++) await ui.find({ type: 'Input', key: 'search' } as never)
  // the move did not happen, so the pane re-opened taking the keys before the field is focused again
  expect(opens).toEqual([true])
})
