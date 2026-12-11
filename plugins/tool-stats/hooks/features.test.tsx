import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

const T0 = Date.parse('2026-01-02T03:04:05Z')
type On = Parameters<typeof mock.clock>[0]
const mountPane = ($: Engine) =>
  $.ui.mount<'terminal', 'Pane'>({
    plugin: 'tool-stats',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'tool-stats',
    props: { title: 'Tool Stats', isFocused: false, bodyColumns: 80, placement: 'dock' },
  } as never)
// the engine's bottom, a plain-Map store and the commands offered
const bottoms = (on: On) => {
  on('tool.call', () => ({ result: 'ok', text: 'ok' }) as never)
  on('command.run', () => ({ text: '' }) as never)
  on('command.list', () => ({ value: [{ name: 'commit', plugin: 'git-kit', source: 'plugin' }, { name: 'lint', source: 'user' }, { name: 'help', source: 'builtin' }] }) as never)
  on('session.id', () => ({ value: 'sess-1' }) as never)
  const kv = new Map<string, unknown>()
  on('store.get', (_$, e) => ({ value: kv.get((e as { key: string }).key) }) as never)
  on('store.set', (_$, e) => (kv.set((e as { key: string }).key, (e as { value: unknown }).value), { value: undefined }) as never)
  return kv
}

test('the Agents section counts Agent calls by subagent type', async ($, on) => {
  bottoms(on)
  mock.clock(on, { now: T0 })
  await $.tool.call({ tool: 'Agent', subagent_type: 'Explore', prompt: 'x' } as never)
  await $.tool.call({ tool: 'Agent', prompt: 'y' } as never)
  const ui = await mountPane($)
  expect(await ui.find({ type: 'Text', text: /▾ Agents \(2\)/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /▸ Explore/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /▸ general-purpose/ })).toBeDefined()
})

test('a session turn backfills earlier calls from the transcript once, skipping ones recorded live', async ($, on) => {
  bottoms(on)
  mock.clock(on, { now: T0 })
  const runs: string[][] = []
  const found = [
    { id: 't1', kind: 'skill', name: 'commit', at: T0 - 5000, ms: 10, outcome: 'ok' },
    { id: 't2', kind: 'mcp', name: 'gh/pr', at: T0 - 4000, ms: 10, outcome: 'error', agent: 'abc' },
  ]
  on('process.run', (_$, e) => (runs.push((e as { argv: string[] }).argv), { value: { exitCode: 0, stdout: JSON.stringify(found), stderr: '' } }) as never)
  on('turn.start', (_$, e) => ({ turnId: (e as { turnId: string }).turnId }) as never)
  // t1 also ran live after the mod loaded: the scan must not count it twice
  await $.tool.call({ tool: 'Skill', skill: 'commit', tool_use_id: 't1' } as never)
  await $.turn.start({ text: 'go', turnId: 'x1' } as never)
  await $.turn.start({ text: 'again', turnId: 'x2' } as never)
  for (let i = 0; i < 300; i++) await Promise.resolve()
  expect(runs.length).toBe(1)
  expect(runs[0]?.[1]).toMatch(/scripts\/scan\.py$/)
  const ui = await mountPane($)
  expect(await ui.find({ type: 'Text', text: /^2 calls · main 1 · sub 1$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /▸ gh\/pr/ })).toBeDefined()
})

test('Today and All read the across-sessions totals; their rows answer with a toast; All lists never-used commands', async ($, on) => {
  const kv = bottoms(on)
  mock.clock(on, { now: T0 })
  const toasts: string[] = []
  on('ui.toast', (_$, e) => (toasts.push(String((e as { text?: string }).text ?? '')), { value: undefined }) as never)
  // an earlier session's count already in the store, two days back
  kv.set('totals', { days: { '2025-12-31': { 'skill:old-skill': [3, 0, T0 - 2 * 86400000] } }, older: {}, plugins: {} })
  on('session.start', () => ({ cwd: '/t' }) as never)
  on('command.register', () => ({ value: undefined }) as never)
  on('tool.register', () => ({ value: undefined }) as never)
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '' } }) as never)
  await $.session.start({ source: 'startup', cwd: '/t' } as never)
  for (let i = 0; i < 300; i++) await Promise.resolve()
  await $.tool.call({ tool: 'Skill', skill: 'commit' } as never)
  const ui = await mountPane($)

  await ui.press({ key: 'view-today' } as never)
  expect(await ui.find({ type: 'Text', text: /▸ commit/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /old-skill/ })).toBeUndefined()
  await ui.press({ key: 'skill:commit' } as never)
  expect(toasts.at(-1)).toMatch(/Session view/)

  await ui.press({ key: 'view-all' } as never)
  expect(await ui.find({ type: 'Text', text: /▸ old-skill/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /▸ Never used \(1\)/ })).toBeDefined()
  await ui.press({ key: 'sec:unused' } as never)
  // lint is a user command never run; help is built-in, so never listed
  expect(await ui.find({ type: 'Text', text: /^ +lint/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /help/ })).toBeUndefined()
})

test('the sort button cycles count → recent → name and reorders the rows', async ($, on) => {
  bottoms(on)
  let now = T0
  on('clock.now', () => ({ value: now }) as never)
  for (const s of ['b', 'b', 'a', 'c']) {
    now += 1000
    await $.tool.call({ tool: 'Skill', skill: s } as never)
  }
  const ui = await mountPane($)
  const order = async () => (await ui.findAll({ type: 'Text', text: /^ +▸ [abc] / })).map(n => n.text.trim()[2])
  expect(await order()).toEqual(['b', 'a', 'c'])
  await ui.press({ key: 'sort' } as never)
  expect(await ui.find({ type: 'Text', text: /⇅ recent/ })).toBeDefined()
  expect(await order()).toEqual(['c', 'a', 'b'])
  await ui.press({ key: 'sort' } as never)
  expect(await order()).toEqual(['a', 'b', 'c'])
})

test('/tool-stats-export writes the view as Markdown under the cwd and refuses an absolute path', async ($, on) => {
  bottoms(on)
  mock.clock(on, { now: T0 })
  const writes: { path: string; text: string }[] = []
  on('fs.stat', () => ({ value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false, realPath: '/work' } }) as never)
  on('fs.list', () => ({ value: [] }) as never)
  on('fs.exists', () => ({ value: false }) as never)
  on('fs.write', (_$, e) => (writes.push(e as { path: string; text: string }), { value: undefined }) as never)
  await $.tool.call({ tool: 'Skill', skill: 'commit', args: 'msg' } as never)
  const run = async (args: string) => ((await $.command.run({ command: 'tool-stats-export', args } as never)) as { text: string }).text

  expect(await run('/etc/x.md')).toMatch(/plain relative path/)
  expect(await run('')).toMatch(/exported .* to tool-stats-sess-1\.md/)
  expect(writes[0]?.text).toMatch(/## Skills \(1: main 1, sub 0\)/)
  expect(writes[0]?.text).toMatch(/\| commit \| 1 \| 0 \| 1 \|/)
  expect(writes[0]?.text).toMatch(/- 2026-01-0\d \d\d:04:05 main ok \d+ms `msg`/)
})

test('the pane opens at session start by default, once per process, and a refused open is handled', async ($, on) => {
  bottoms(on)
  mock.clock(on, { now: T0 })
  on('session.start', () => ({ cwd: '/t' }) as never)
  on('command.register', () => ({ value: undefined }) as never)
  on('tool.register', () => ({ value: undefined }) as never)
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '' } }) as never)
  const opens: string[] = []
  on('ui.open', (_$, e) => {
    opens.push((e as { id: string }).id)
    throw new Error('no room')
  })
  await $.session.start({ source: 'startup', cwd: '/t' } as never)
  await $.session.start({ source: 'startup', cwd: '/t' } as never)
  for (let i = 0; i < 300; i++) await Promise.resolve()
  expect(opens).toEqual(['tool-stats'])
})
