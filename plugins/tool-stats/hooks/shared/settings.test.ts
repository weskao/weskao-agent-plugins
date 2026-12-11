// generated from mods/_shared/settings.test.ts by mods/_shared/sync.py: edit the source there, then run it
import { expect, test } from 'claude-code/testing'
import { settingRowsOf } from './settings'

test("settingRowsOf keeps the named plugin's toggle rows in /config order with their labels; with none, the options by key", () => {
  const rows = [
    { key: 'theme', label: 'Theme', kind: 'choice' },
    { key: 'demo.hour12', label: '12-hour time', kind: 'boolean' },
    { key: 'other.hour12', label: 'other plugin', kind: 'boolean' },
    { key: 'demo.note', label: 'A text row', kind: 'text' },
    { key: 'demo.showTokens', label: 'Tokens column', kind: 'boolean' },
  ]
  expect(settingRowsOf('demo', rows, {})).toEqual([{ key: 'hour12', label: '12-hour time' }, { key: 'showTokens', label: 'Tokens column' }])
  expect(settingRowsOf('other', rows, {})).toEqual([{ key: 'hour12', label: 'other plugin' }])
  expect(settingRowsOf('demo', [], { hour12: false, showTokens: true, note: 'x' })).toEqual([{ key: 'hour12', label: 'hour12' }, { key: 'showTokens', label: 'showTokens' }])
})
