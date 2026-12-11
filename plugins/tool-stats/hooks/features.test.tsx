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
// the engine's bottom, the kit's versioned store and the commands offered
const bottoms = (on: On, store: Record<string, unknown> = {}) => {
  on('tool.call', () => ({ result: 'ok', text: 'ok' }) as never)
  on('command.run', () => ({ text: '' }) as never)
  on('command.list', () => ({ value: [{ name: 'commit', plugin: 'git-kit', source: 'plugin' }, { name: 'lint', source: 'user' }, { name: 'help', source: 'builtin' }] }) as never)
  on('session.id', () => ({ value: 'sess-1' }) as never)
  mock.store(on, store)
}
const flush = async () => {
  for (let i = 0; i < 300; i++) await Promise.resolve()
}
const usage = (n: number) => ({ input_tokens: n, output_tokens: n, cache_creation_input_tokens: n, cache_read_input_tokens: n })
const turnEnd = ($: Engine, n: number, agentId?: string) =>
  $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: `t${n}`, reason: 'answer', usage: usage(n), ...(agentId ? { agentId } : {}) } as never)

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
  expect(await ui.find({ type: 'Text', text: /^2 calls · main 1 · sub 1 · — tokens$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /▸ gh\/pr/ })).toBeDefined()
})

test('Today and All read the across-sessions totals; their rows answer with a toast; All lists never-used commands', async ($, on) => {
  // an earlier session's count already in the store, two days back
  bottoms(on, { totals: { days: { '2025-12-31': { 'skill:old-skill': [3, 0, T0 - 2 * 86400000] } }, older: {}, plugins: {} } })
  mock.clock(on, { now: T0 })
  const toasts: string[] = []
  on('ui.toast', (_$, e) => (toasts.push(String((e as { text?: string }).text ?? '')), { value: undefined }) as never)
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

test('the sort button cycles count → recent → tokens → name and reorders the rows', async ($, on) => {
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
  // skills report no tokens: ties fall back to the count, then the name
  await ui.press({ key: 'sort' } as never)
  expect(await ui.find({ type: 'Text', text: /⇅ tokens/ })).toBeDefined()
  expect(await order()).toEqual(['b', 'a', 'c'])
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
  expect(writes[0]?.text).toMatch(/## Skills \(1: main 1, sub 0, tokens —\)/)
  expect(writes[0]?.text).toMatch(/\| name \| main \| sub \| total \| tokens \|/)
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

test('the pane draws in blue with black on the bar, never claude orange (prompt-toc keeps orange)', async ($, on) => {
  bottoms(on)
  mock.clock(on, { now: T0 })
  await $.tool.call({ tool: 'Skill', skill: 'commit' } as never)
  const ui = await mountPane($)
  const colors = (await ui.findAll({})).flatMap(n => {
    const p = (n as { props?: Record<string, unknown> }).props ?? {}
    return [p.color, p.backgroundColor, p.borderColor].filter((c): c is string => typeof c === 'string')
  })
  expect(colors).toContain('#3b82f6')
  expect(colors).toContain('#000000')
  expect(colors).not.toContain('claude')
  // a theme-following inverseText on a fixed blue would be black in dark themes
  expect(colors).not.toContain('inverseText')
})

test('tokens: a subagent shows its exact total, an MCP result its ~estimate, a skill none; the column gives way on a narrow pane', async ($, on) => {
  // as the engine answers: a foreground Agent's completed record, an MCP tool's content and the text core joins from it
  on('tool.call', { tool: 'Agent' }, () => ({ result: { status: 'completed', agentId: 'a1', totalTokens: 12345, content: [{ type: 'text', text: 'done' }], prompt: 'x' }, text: 'done' }) as never)
  on('tool.call', { tool: 'mcp__gh__pr' }, () => ({ result: { content: [{ type: 'text', text: 'x'.repeat(4000) }] }, text: 'x'.repeat(4000) }) as never)
  bottoms(on)
  mock.clock(on, { now: T0 })
  await $.tool.call({ tool: 'Agent', subagent_type: 'Explore', prompt: 'x' } as never)
  await $.tool.call({ tool: 'mcp__gh__pr' } as never)
  await $.tool.call({ tool: 'Skill', skill: 'lint' } as never)
  const ui = await mountPane($)
  expect(await ui.find({ type: 'Text', text: /^name +main +sub +total +tokens$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: / 12\.3k$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: / ~1k$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^ +1 +0 +1 +—$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^3 calls · main 3 · sub 0 · ~13\.3k tokens$/ })).toBeDefined()
  await ui.press({ key: 'agent:Explore' } as never)
  expect(await ui.find({ type: 'Text', text: /12\.3k/ })).toBeDefined()
  await ui.redraw({ bodyColumns: 36 } as never)
  expect(await ui.find({ type: 'Text', text: /tokens$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^name +main +sub +total$/ })).toBeDefined()
})

test('turning the tokens column off in Settings hides it and writes /config', async ($, on) => {
  bottoms(on)
  mock.clock(on, { now: T0 })
  const sets: unknown[] = []
  on('config.set', (_$, e) => (sets.push(e), { value: (e as { value: unknown }).value }) as never)
  await $.tool.call({ tool: 'Skill', skill: 'lint' } as never)
  const ui = await mountPane($)
  await ui.press({ key: 'settings-toggle' } as never)
  await ui.press({ key: 'setting-showTokens' } as never)
  expect(sets).toContainEqual(expect.objectContaining({ key: 'tool-stats.showTokens', value: false }))
  expect(await ui.find({ type: 'Text', text: /tokens/ })).toBeUndefined()
})

test('tokens: a background subagent adds its turns as they end; one that reported its total takes no more', async ($, on) => {
  on('tool.call', { tool: 'Agent' }, (_$, e) =>
    ((e as { run_in_background?: boolean }).run_in_background
      ? { result: { status: 'async_launched', agentId: 'bg1', description: 'd', prompt: 'p', outputFile: 'out.txt' }, text: 'Async agent launched' }
      : { result: { status: 'completed', agentId: 'fg1', totalTokens: 500, content: [{ type: 'text', text: 'done' }], prompt: 'p' }, text: 'done' }) as never)
  on('turn.complete', () => ({ text: '' }) as never)
  bottoms(on)
  mock.clock(on, { now: T0 })
  await $.tool.call({ tool: 'Agent', subagent_type: 'Explore', prompt: 'p', run_in_background: true } as never)
  await $.tool.call({ tool: 'Agent', subagent_type: 'Plan', prompt: 'p' } as never)
  // each turn's four counts summed: 400, then 1000, for bg1; fg1 already reported its total; the main loop is nobody's
  await turnEnd($, 100, 'bg1')
  await turnEnd($, 250, 'bg1')
  await turnEnd($, 1000, 'fg1')
  await turnEnd($, 2000)
  await flush()
  const ui = await mountPane($)
  expect(await ui.find({ type: 'Text', text: /^ +1 +0 +1 +1\.4k$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^ +1 +0 +1 +500$/ })).toBeDefined()
  // across sessions: the turns add tokens to the one call, never another call
  await ui.press({ key: 'view-today' } as never)
  expect(await ui.find({ type: 'Text', text: /^ +1 +0 +1 +1\.4k$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^ +2 +0 +2 +1\.9k$/ })).toBeDefined()
})

test('tokens: a subagent turn the engine reports twice (same turnId) is counted once', async ($, on) => {
  on('tool.call', { tool: 'Agent' }, () => ({ result: { status: 'async_launched', agentId: 'bg2', description: 'd', prompt: 'p', outputFile: 'out.txt' } }) as never)
  on('turn.complete', () => ({ text: '' }) as never)
  bottoms(on)
  mock.clock(on, { now: T0 })
  await $.tool.call({ tool: 'Agent', subagent_type: 'Explore', prompt: 'p', run_in_background: true } as never)
  // seen live: the agent's own end and the spawner's copy of it
  await Promise.all([turnEnd($, 100, 'bg2'), turnEnd($, 100, 'bg2')])
  await flush()
  const ui = await mountPane($)
  expect(await ui.find({ type: 'Text', text: /^ +1 +0 +1 +400$/ })).toBeDefined()
})

test('tokens: an MCP result a mod answered itself (no text) is estimated from its result', async ($, on) => {
  on('tool.call', { tool: 'mcp__own__q' }, () => ({ result: { rows: 'x'.repeat(389) } }) as never)
  bottoms(on)
  mock.clock(on, { now: T0 })
  await $.tool.call({ tool: 'mcp__own__q' } as never)
  const ui = await mountPane($)
  // {"rows":"x…"} is 400 characters
  expect(await ui.find({ type: 'Text', text: /^ +1 +0 +1 +~100$/ })).toBeDefined()
})

test('parallel calls all land in the across-sessions totals', async ($, on) => {
  bottoms(on)
  mock.clock(on, { now: T0 })
  await Promise.all([1, 2, 3, 4, 5].map(() => $.tool.call({ tool: 'Skill', skill: 'p' } as never)))
  await flush()
  const ui = await mountPane($)
  await ui.press({ key: 'view-today' } as never)
  expect(await ui.find({ type: 'Text', text: /^5 calls · main 5 · sub 0/ })).toBeDefined()
})

test("a new session's backfill keeps the live calls made while its scan ran", async ($, on) => {
  let sid = 'sess-1'
  on('session.id', () => ({ value: sid }) as never)
  let now = T0
  on('clock.now', () => ({ value: now }) as never)
  let release = () => {}
  let started = () => {}
  const scanning = new Promise<void>(r => (started = r))
  on('process.run', () => {
    if (sid === 'sess-1') return { value: { exitCode: 0, stdout: '[]', stderr: '' } } as never
    started()
    return new Promise(r => (release = () => r({ value: { exitCode: 0, stdout: JSON.stringify([{ id: 'u9', kind: 'skill', name: 'old', at: T0 + 500, ms: 1, outcome: 'ok' }]), stderr: '' } }))) as never
  })
  on('turn.start', (_$, e) => ({ turnId: (e as { turnId: string }).turnId }) as never)
  // bottoms' own, but session.id: that one moves with sid here
  on('tool.call', () => ({ result: 'ok', text: 'ok' }) as never)
  on('command.list', () => ({ value: [] }) as never)
  mock.store(on)
  await $.tool.call({ tool: 'Skill', skill: 'before' } as never)
  await $.turn.start({ text: 'go', turnId: 'x1' } as never)
  await flush()
  // /resume to another session: its scan runs while a call is made
  now = T0 + 1000
  sid = 'sess-2'
  await $.turn.start({ text: 'go', turnId: 'x2' } as never)
  await scanning
  now = T0 + 2000
  await $.tool.call({ tool: 'Skill', skill: 'during' } as never)
  release()
  await flush()
  const ui = await mountPane($)
  expect(await ui.find({ type: 'Text', text: /▸ during/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /▸ old/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /▸ before/ })).toBeUndefined()
})

test('a slash command that throws is counted as an error and the error goes on', async ($, on) => {
  on('command.run', { command: 'boom' }, () => {
    throw new Error('broke')
  })
  bottoms(on)
  mock.clock(on, { now: T0 })
  let threw = false
  await $.command.run({ command: 'boom', args: '' } as never).catch(() => (threw = true))
  expect(threw).toBe(true)
  const ui = await mountPane($)
  expect(await ui.find({ type: 'Text', text: /▸ boom/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /!1/ })).toBeDefined()
})

test('an agent type named like a plugin command is not given that plugin', async ($, on) => {
  bottoms(on)
  mock.clock(on, { now: T0 })
  await $.tool.call({ tool: 'Agent', subagent_type: 'commit', prompt: 'x' } as never)
  const ui = await mountPane($)
  expect(await ui.find({ type: 'Text', text: /▸ commit/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /git-kit/ })).toBeUndefined()
})

test('a denied /config write puts the checkbox back', async ($, on) => {
  bottoms(on)
  mock.clock(on, { now: T0 })
  const toasts: string[] = []
  on('ui.toast', (_$, e) => (toasts.push(String((e as { text?: string }).text ?? '')), { value: undefined }) as never)
  on('config.set', () => ({ deny: 'managed by policy' }) as never)
  await $.tool.call({ tool: 'Skill', skill: 'lint' } as never)
  const ui = await mountPane($)
  await ui.press({ key: 'settings-toggle' } as never)
  await ui.press({ key: 'setting-showTokens' } as never)
  expect(toasts.at(-1)).toMatch(/managed by policy/)
  expect(await ui.find({ type: 'Text', text: /total +tokens$/ })).toBeDefined()
})

test('/tool-stats-export works from the filesystem root and refuses a path ending in a separator', async ($, on) => {
  bottoms(on)
  mock.clock(on, { now: T0 })
  const writes: string[] = []
  // the session's cwd is `/`: the folder `sub` under it is `/sub`
  on('fs.stat', (_$, e) => ({ value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false, realPath: /[\\/]sub$/.test((e as { path: string }).path) ? '/sub' : '/' } }) as never)
  on('fs.list', () => ({ value: [] }) as never)
  on('fs.exists', () => ({ value: false }) as never)
  on('fs.write', (_$, e) => (writes.push((e as { path: string }).path), { value: undefined }) as never)
  await $.tool.call({ tool: 'Skill', skill: 'commit' } as never)
  const run = async (args: string) => ((await $.command.run({ command: 'tool-stats-export', args } as never)) as { text: string }).text
  expect(await run('notes/')).toMatch(/plain relative path/)
  expect(await run('out.md')).toMatch(/exported .* to out\.md/)
  expect(await run('sub/out.md')).toMatch(/exported .* to sub\/out\.md/)
  expect(writes.length).toBe(2)
  expect(writes[0]).toMatch(/(^|[\\/])out\.md$/)
  expect(writes[1]).toMatch(/(^|[\\/])sub[\\/]out\.md$/)
})

test('Settings lists exactly the /config rows of tool-stats, with the label /config draws', async ($, on) => {
  bottoms(on)
  mock.clock(on, { now: T0 })
  on('session.start', () => ({ cwd: '/t' }) as never)
  on('command.register', () => ({ value: undefined }) as never)
  on('tool.register', () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '' } }) as never)
  // /config as the engine lists it: the popover keeps no key or label list of its own, so a relabelled row,
  // another plugin's row and a non-toggle row all come out as /config says
  const row = (key: string, label: string, value: unknown, kind = 'boolean', plugin = 'tool-stats') =>
    ({ key, label, value, kind, provider: { plugin, tier: 'user' }, isLocked: false })
  on('config.list', () => ({ value: [
    row('theme', 'Theme', 'dark', 'choice', 'engine'),
    row('tool-stats.showTokens', 'Tokens column', true),
    row('tool-stats.hour12', '12h clock (relabelled)', false),
    row('prompt-toc.hour12', 'prompt-toc clock', true, 'boolean', 'prompt-toc'),
  ] }) as never)
  await $.session.start({ source: 'startup', cwd: '/t' } as never)
  await flush()
  const ui = await mountPane($)
  await ui.press({ key: 'settings-toggle' } as never)
  const items = (await ui.findAll({ type: 'Button' } as never)).filter(i => String((i as { key?: unknown }).key).startsWith('setting-'))
  expect(items.map(i => (i as { key: string }).key)).toEqual(['setting-showTokens', 'setting-hour12'])
  expect(items[0]?.text).toContain('[x] Tokens column')
  expect(items[1]?.text).toContain('[ ] 12h clock (relabelled)')
})
