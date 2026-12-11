import { expect, test } from 'claude-code/testing'
import { DEFAULTS, EMPTY_TOTALS, addTally, classify, duration, fit, loadSettings, outcomeOf, pluginOf, rowsFromTotals, rowsOf, sum } from './stats'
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
  expect(sum(rows)).toEqual({ main: 3, sub: 1, total: 4 })
  expect(rowsOf([c('a', 1)], () => undefined, 'p')).toEqual([])
})

test('duration, fit and loadSettings', async () => {
  expect([duration(850), duration(1234), duration(75000)]).toEqual(['850ms', '1.2s', '1m15s'])
  expect(fit('abcdef', 4)).toBe('abc…')
  expect(fit('ab', 4)).toBe('ab  ')
  expect(loadSettings(k => (k === 'hour12' ? true : 'junk'))).toEqual({ ...DEFAULTS, hour12: true })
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

test('every setting but 12-hour time is on when /config holds no value', () => {
  expect(loadSettings(() => undefined)).toEqual({ openByDefault: true, splitColumns: true, showPlugins: true, hour12: false })
})
