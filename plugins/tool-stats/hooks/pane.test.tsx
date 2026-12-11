import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

const T0 = Date.parse('2026-01-02T03:04:05Z')
// local-time text of a fixed instant, as the pane draws it
const t = (ms: number) => new Date(ms).toTimeString().slice(0, 8)
const mountPane = ($: Engine) =>
  $.ui.mount<'terminal', 'Pane'>({
    plugin: 'tool-stats',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'tool-stats',
    props: { title: 'Tool Stats', isFocused: false, bodyColumns: 80, placement: 'dock' },
  } as never)
// the engine's bottom for the calls the tests make
const bottoms = (on: Parameters<typeof mock.clock>[0]) => {
  on('tool.call', () => ({ result: 'ok', text: 'ok' }) as never)
  on('command.run', () => ({ text: '' }) as never)
  on('command.list', () => ({ value: [{ name: 'commit', plugin: 'git-kit' }] }) as never)
}

test('counts skills, commands and MCP calls with main / sub / total columns and section totals', async ($, on) => {
  bottoms(on)
  mock.clock(on, { now: T0 })
  await $.tool.call({ tool: 'Skill', skill: 'commit' } as never)
  await $.tool.call({ tool: 'Skill', skill: 'commit', agentId: 'agent123456' } as never)
  await $.tool.call({ tool: 'mcp__codegraph__explore', query: 'x' } as never)
  await $.tool.call({ tool: 'Bash', command: 'ls' } as never)
  await $.command.run({ command: 'model', args: 'opus' } as never)

  const ui = await mountPane($)
  expect(await ui.find({ type: 'Text', text: /▾ Skills \(1\)/ })).toBeDefined()
  // commit: main 1, sub 1, total 2, in its row and section header under Skills and again under Plugins (git-kit)
  expect((await ui.findAll({ type: 'Text', text: /^ +1 +1 +2 +—$/ })).length).toBe(4)
  expect(await ui.find({ type: 'Text', text: /▸ codegraph\/explore/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /▸ model/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Bash/ })).toBeUndefined()
  // the commit skill is the git-kit plugin's, by $.command.list()
  expect(await ui.find({ type: 'Text', text: /▸ git-kit/ })).toBeDefined()
  // the MCP result `ok` is 2 characters: ~1 token
  expect(await ui.find({ type: 'Text', text: /^4 calls · main 3 · sub 1 · ~1 tokens$/ })).toBeDefined()
})

test('a row unfolds to its calls with local time, thread and outcome, and folds back', async ($, on) => {
  // before bottoms: the first test hook registered for a call answers it
  on('tool.call', { tool: 'mcp__gh__fail' }, () => ({ result: 'boom', isError: true }) as never)
  bottoms(on)
  mock.clock(on, { now: T0 })
  await $.tool.call({ tool: 'mcp__gh__fail' } as never)
  await $.tool.call({ tool: 'mcp__gh__fail', agentId: 'abcdef999' } as never)

  const ui = await mountPane($)
  expect(await ui.find({ type: 'Text', text: /sub:abcdef/ })).toBeUndefined()
  await ui.press({ key: 'mcp:gh/fail' } as never)
  expect(await ui.find({ type: 'Text', text: /▾ gh\/fail/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: new RegExp(`${t(T0)}  sub:abcdef`) })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: new RegExp(`${t(T0)}  main`) })).toBeDefined()
  expect((await ui.findAll({ type: 'Text', text: /^error/ })).length).toBe(2)
  await ui.press({ key: 'mcp:gh/fail' } as never)
  expect(await ui.find({ type: 'Text', text: /sub:abcdef/ })).toBeUndefined()
})

test('a section header folds its rows away', async ($, on) => {
  bottoms(on)
  mock.clock(on, { now: T0 })
  await $.tool.call({ tool: 'Skill', skill: 'lint' } as never)
  const ui = await mountPane($)
  expect(await ui.find({ type: 'Text', text: /▸ lint/ })).toBeDefined()
  await ui.press({ key: 'sec:skill' } as never)
  expect(await ui.find({ type: 'Text', text: /▸ lint/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /▸ Skills/ })).toBeDefined()
})

test('settings: main/sub columns off leaves only totals, mirrored to /config; a blank press closes the popover', async ($, on) => {
  bottoms(on)
  mock.clock(on, { now: T0 })
  const sets: Record<string, unknown> = {}
  on('config.set', (_$, e) => ((sets[(e as { key: string }).key] = (e as { value: unknown }).value), { value: (e as { value: unknown }).value }) as never)
  await $.tool.call({ tool: 'Skill', skill: 'lint' } as never)
  const ui = await mountPane($)
  expect(await ui.find({ type: 'Text', text: /main +sub +total/ })).toBeDefined()
  await ui.press({ key: 'settings-toggle' } as never)
  await ui.press({ key: 'setting-splitColumns' } as never)
  expect(sets['tool-stats.splitColumns']).toBe(false)
  expect(await ui.find({ type: 'Text', text: /main +sub/ })).toBeUndefined()
  expect(await ui.find({ key: 'setting-splitColumns' } as never)).toBeDefined()
  await ui.pointer({ type: 'down', x: 3, y: 5, button: 'left', in: 'settings-backdrop' } as never)
  expect(await ui.find({ key: 'setting-splitColumns' } as never)).toBeUndefined()
})

// /tool-stats toggles: it closes the shown pane and opens it otherwise; one behind another tab comes to the front
test('/tool-stats toggles the pane, bringing a hidden one to the front', async ($, on) => {
  const open = new Set<string>()
  const hidden = new Set<string>()
  const calls: string[] = []
  on('ui.open', (_$, e) => (open.add(e.id), hidden.delete(e.id), calls.push('open'), { value: { isPlaced: true } }) as never)
  on('ui.close', (_$, e) => (open.delete(e.id), calls.push('close'), { value: undefined }) as never)
  on('ui.panes', () => ({ value: [...open].map(id => ({ id, title: id, isShown: !hidden.has(id), isFocused: false, isPlaced: true })) }) as never)
  const run = async () => ((await $.command.run({ command: 'tool-stats', args: '' } as never)) as { text: string }).text

  expect([await run(), await run(), await run()]).toEqual(['tool-stats pane opened.', 'tool-stats pane closed.', 'tool-stats pane opened.'])
  hidden.add('tool-stats')
  expect(await run()).toBe('tool-stats pane opened.')
  expect(calls).toEqual(['open', 'close', 'open', 'open'])
})

// /clear, /resume, /logout go on in the same process, so the pane would linger; exit and signals take it with them.
test('closes its pane on /clear, /resume, /logout, not on exit', async ($, on) => {
  const calls: string[] = []
  on('session.end', async ($, e) => ({ sessionId: e.sessionId }) as never)
  on('ui.close', async () => {
    calls.push('close')
    return { value: undefined } as never
  })
  for (const reason of ['prompt_input_exit', 'other']) await $.session.end({ reason, sessionId: 's' } as never)
  expect(calls).toEqual([])
  for (const reason of ['clear', 'resume', 'logout']) await $.session.end({ reason, sessionId: 's' } as never)
  expect(calls).toEqual(['close', 'close', 'close'])
})

test('mcp__tool-stats__pane opens and closes the pane', async ($, on) => {
  const calls: string[] = []
  on('ui.open', async () => (calls.push('open'), { value: { isPlaced: true } }) as never)
  on('ui.close', async () => (calls.push('close'), { value: undefined }) as never)
  await $.tool.call({ tool: 'mcp__tool-stats__pane', action: 'open' } as never)
  await $.tool.call({ tool: 'mcp__tool-stats__pane', action: 'close' } as never)
  expect(calls).toEqual(['open', 'close'])
})

test('mcp__tool-stats__pane answers an error for an action other than open or close, and does nothing', async ($, on) => {
  const calls: string[] = []
  on('ui.open', async () => (calls.push('open'), { value: { isPlaced: true } }) as never)
  on('ui.close', async () => (calls.push('close'), { value: undefined }) as never)
  const toggled = (await $.tool.call({ tool: 'mcp__tool-stats__pane', action: 'toggle' } as never)) as { result?: string; isError?: true }
  const bare = (await $.tool.call({ tool: 'mcp__tool-stats__pane' } as never)) as { result?: string; isError?: true }
  expect(calls).toEqual([])
  expect([toggled.isError, bare.isError]).toEqual([true, true])
  expect(toggled.result).toMatch(/"open" or "close"/)
})

test('an unfolded row lists its calls by start time, newest first, not by when they ended', async ($, on) => {
  let n = 0
  let finish = () => {}
  let reached = () => {}
  const atBottom = new Promise<void>(r => (reached = r))
  let now = T0
  // the first call is slow: it ends after the second one started a minute later and ended
  on('tool.call', { tool: 'Skill' }, () => {
    if (n++ > 0) return { result: 'ok', text: 'ok' } as never
    now = T0 + 60000
    reached()
    return new Promise(r => (finish = () => r({ result: 'ok', text: 'ok' }))) as never
  })
  bottoms(on)
  on('clock.now', () => ({ value: now }) as never)
  const slow = $.tool.call({ tool: 'Skill', skill: 'x' } as never)
  await atBottom
  await $.tool.call({ tool: 'Skill', skill: 'x' } as never)
  finish()
  await slow
  const ui = await mountPane($)
  await ui.press({ key: 'skill:x' } as never)
  const times = (await ui.findAll({ type: 'Text', text: /^    \S+ +main/ })).map(x => x.text)
  expect(times.length).toBe(2)
  expect(times[0]).toContain(t(T0 + 60000))
  expect(times[1]).toContain(t(T0))
})

test('a narrow pane drops the main / sub columns before a row would wrap', async ($, on) => {
  bottoms(on)
  mock.clock(on, { now: T0 })
  await $.tool.call({ tool: 'Skill', skill: 'lint' } as never)
  const ui = await mountPane($)
  await ui.redraw({ bodyColumns: 28 } as never)
  expect(await ui.find({ type: 'Text', text: /^name +total$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^ +1$/ })).toBeDefined()
})
