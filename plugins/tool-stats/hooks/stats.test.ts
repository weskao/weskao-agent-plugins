import { expect, test } from 'claude-code/testing'
import { EMPTY_TOTALS, addTally, classify, duration, fit, merge, outcomeOf, pluginOf, rowsFromTotals, rowsOf, sum, compact, tokenText, tokensOf } from './stats'
import type { Call } from '../types'

test('classify counts Skill and MCP calls and skips built-in tools', async () => {
  expect(classify('Skill', { skill: 'commit', args: '-m x' })).toEqual({ kind: 'skill', name: 'commit', args: '-m x' })
  expect(classify('Skill', { skill: 'commit', args: '' })).toEqual({ kind: 'skill', name: 'commit', args: undefined })
  expect(classify('mcp__codegraph__codegraph_explore', {})).toEqual({ kind: 'mcp', name: 'codegraph/codegraph_explore' })
  expect(classify('Bash', {})).toBeUndefined()
  expect(classify('Skill', {})).toBeUndefined()
})

test('pluginOf reads plugin:name and plugin_<plugin>_<server>', async () => {
  expect(pluginOf('skill', 'ponytail:ponytail')).toBe('ponytail')
  expect(pluginOf('command', 'orch:task')).toBe('orch')
  expect(pluginOf('command', 'commit')).toBeUndefined()
  expect(pluginOf('mcp', 'plugin_figma_figma/get_screenshot')).toBe('figma')
  expect(pluginOf('mcp', 'codegraph/explore')).toBeUndefined()
})

test('outcomeOf tells deny, error and ok apart', async () => {
  expect(outcomeOf({ deny: 'no' })).toBe('denied')
  expect(outcomeOf({ result: 'x', isError: true })).toBe('error')
  expect(outcomeOf({ result: 'x' })).toBe('ok')
  expect(outcomeOf(undefined)).toBe('ok')
})

test('rowsOf splits main and subagent counts, busiest first, newest call first', async () => {
  const c = (name: string, at: number, agent?: string): Call => ({ kind: 'skill', name, at, ms: 1, outcome: 'ok', ...(agent ? { agent } : {}) })
  const rows = rowsOf([c('a', 1), c('b', 2), c('b', 3, 'x'), c('b', 4)], x => x.name, 'skill')
  expect(rows.map(r => [r.key, r.main, r.sub, r.total])).toEqual([['skill:b', 2, 1, 3], ['skill:a', 1, 0, 1]])
  expect(rows[0]!.calls.map(x => x.at)).toEqual([4, 3, 2])
  expect(sum(rows)).toEqual({ main: 3, sub: 1, total: 4, tokens: 0, est: false })
  expect(rowsOf([c('a', 1)], () => undefined, 'p')).toEqual([])
})

test('duration and fit', async () => {
  expect([duration(850), duration(1234), duration(75000)]).toEqual(['850ms', '1.2s', '1m15s'])
  expect(fit('abcdef', 4)).toBe('abc…')
  expect(fit('ab', 4)).toBe('ab  ')
})

test('addTally keeps the newest 90 days and folds older ones into `older`', async () => {
  let t = EMPTY_TOTALS
  const day0 = Date.parse('2026-01-01T12:00:00')
  for (let i = 0; i < 92; i++) t = addTally(t, { kind: 'skill', name: 'a', at: day0 + i * 86400000, ms: 0, outcome: 'ok', ...(i % 2 ? { agent: 'x' } : {}) })
  expect(Object.keys(t.days).length).toBe(90)
  expect(t.older['skill:a']?.slice(0, 2)).toEqual([1, 1])
  const all = rowsFromTotals(t, 'skill', undefined)
  expect([all[0]?.main, all[0]?.sub, all[0]?.total]).toEqual([46, 46, 92])
  expect(EMPTY_TOTALS).toEqual({ days: {}, older: {}, plugins: {} })
})

test('tokensOf: exact for agents, ~4 chars a token for MCP, none for skills; compact and tokenText', () => {
  expect(tokensOf('agent', { result: { totalTokens: 900 }, text: 'x' })).toBe(900)
  expect(tokensOf('agent', { result: 'no count' })).toBeUndefined()
  expect(tokensOf('mcp', { result: 'x', text: 'abcde' })).toBe(2)
  expect(tokensOf('skill', { text: 'Launching skill: x' })).toBeUndefined()
  expect([compact(950), compact(1000), compact(12345), compact(234567), compact(1234567)]).toEqual(['950', '1k', '12.3k', '235k', '1.2M'])
  expect([tokenText({ tokens: 0, est: true }), tokenText({ tokens: 2000, est: true }), tokenText({ tokens: 2000, est: false })]).toEqual(['—', '~2k', '2k'])
})

test('tokens add up across sessions; a tally stored without the tokens slot reads as 0', () => {
  const legacy = { days: { '2026-01-01': { 'mcp:gh/pr': [1, 0, 5] as [number, number, number] } }, older: {}, plugins: {} }
  const t = addTally(legacy, { kind: 'mcp', name: 'gh/pr', at: Date.parse('2026-01-01T12:00:00'), ms: 0, outcome: 'ok', tokens: 300 })
  const [row] = rowsFromTotals(t, 'mcp', undefined)
  expect([row?.total, row?.tokens, row?.est]).toEqual([2, 300, true])
  const [agent] = rowsFromTotals(addTally(EMPTY_TOTALS, { kind: 'agent', name: 'Explore', at: 1, ms: 0, outcome: 'ok', tokens: 50 }), 'agent', undefined)
  expect([agent?.tokens, agent?.est]).toEqual([50, false])
})

test("classify keeps a skill's args as one trimmed line of at most 60 cells", () => {
  expect(classify('Skill', { skill: 's', args: 'a\n\n  b\tc ' })?.args).toBe('a b c')
  expect(classify('Skill', { skill: 's', args: 'x'.repeat(100) })?.args).toBe(`${'x'.repeat(59)}…`)
  expect(classify('Skill', { skill: 's', args: '  \n ' })?.args).toBeUndefined()
})

test('tokensOf estimates an MCP result without text (a mod answered it) from the result itself', () => {
  expect(tokensOf('mcp', { result: 'abcdefgh' })).toBe(2)
  expect(tokensOf('mcp', { result: { a: 1 } })).toBe(2)
  expect(tokensOf('mcp', {})).toBeUndefined()
})

test('merge takes a scanned slash command for the live one of that name a few seconds apart', () => {
  const live: Call = { kind: 'command', name: 'model', at: 10_000, ms: 5, outcome: 'ok' }
  const scanned: Call[] = [
    { id: 'u1', kind: 'command', name: 'model', at: 10_800, ms: 5, outcome: 'ok' },
    { id: 'u2', kind: 'command', name: 'model', at: 60_000, ms: 5, outcome: 'ok' },
    { id: 'u3', kind: 'command', name: 'clear', at: 10_500, ms: 5, outcome: 'ok' },
  ]
  expect(merge([live], scanned, 100).map(c => c.id ?? 'live')).toEqual(['live', 'u3', 'u2'])
})

test('duration and compact round before they pick a unit', () => {
  expect([duration(59999), duration(999.6), duration(59940), duration(1234)]).toEqual(['1m00s', '1.0s', '59.9s', '1.2s'])
  expect([compact(999950), compact(999999), compact(999499), compact(1e6)]).toEqual(['1M', '1M', '999k', '1M'])
})

test('fit counts wide characters as two cells and never cuts a surrogate pair; fit(x, 0) is empty', () => {
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
  expect(fit('日本語', 4)).toBe('日… ')
  expect(fit('日本', 4)).toBe('日本')
  expect(fit('😀😀', 2)).toBe('… ')
  expect(fit('abc', 0)).toBe('')
  const args = classify('Skill', { skill: 's', args: '😀'.repeat(40) })?.args ?? ''
  expect(lone.test(args)).toBe(false)
  expect(args).toBe(`${'😀'.repeat(29)}…`)
})
