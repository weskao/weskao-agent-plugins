import { expect, mock, test } from 'claude-code/testing'

test('/tool-stats-close and /tool-stats-open answer and flip the switch', async ($, on) => {
  mock.store(on)
  on('ui.status', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }) as never) // pane kind: the switch opens/closes it
  on('ui.close', () => ({ value: undefined }) as never)

  const closed = await $.command.run({ command: 'tool-stats-close', args: '' } as never)
  expect((closed as { text: string }).text).toMatch(/is off/)

  const opened = await $.command.run({ command: 'tool-stats-open', args: '' } as never)
  expect((opened as { text: string }).text).toBe('tool-stats is on.')
})
