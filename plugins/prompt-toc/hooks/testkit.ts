import { test as kitTest } from 'claude-code/testing'
import type { TestBody as Body, TestRest } from 'claude-code/testing'

// an engine test mounts the pane (~1-2 s); with every test file running at once on a busy machine those outran
// the kit's 5 s default and failed at random (seen at 5.1-6.4 s). 15 s still fails a real hang
const TIMEOUT_MS = 15_000

const row = (key: string, label: string) => ({ key: `prompt-toc.${key}`, label, value: true, kind: 'boolean', provider: { plugin: 'prompt-toc', tier: 'user' }, isLocked: false })
// what the engine answers unless a test answers the event itself: no pane open (a bare /prompt-toc asks, as it
// toggles), and /config listing this plugin's rows as plugin.json's userConfig titles them (the ⚙ popover's items)
const DEFAULTS: Record<string, unknown> = {
  'ui.panes': [],
  'config.list': [row('openByDefault', 'Open pane on start'), row('showTime', 'Show time'), row('showTokens', 'Show cost share')],
}
// the kit refuses a second handler for one event, so each default passes to the test's own
const noPanes = (body: Body): Body =>
  ((...a: Parameters<Body>) => {
    const [$, on, ...more] = a
    const own: Record<string, ((...h: unknown[]) => unknown) | undefined> = {}
    for (const event of Object.keys(DEFAULTS)) (on as (...x: unknown[]) => unknown)(event, (...h: unknown[]) => (own[event] ? own[event](...h) : { value: DEFAULTS[event] }))
    const wrapped = ((event: string, ...h: unknown[]) =>
      event in DEFAULTS ? void (own[event] = h.at(-1) as (typeof own)[string]) : (on as (...x: unknown[]) => unknown)(event, ...h)) as typeof on
    return body(...([$, wrapped, ...more] as Parameters<Body>))
  }) as Body

// the kit's `test`, defaulting `timeoutMs`; a test's own options still win
export const test = (name: string, ...rest: TestRest) =>
  rest.length === 1
    ? kitTest(name, { timeoutMs: TIMEOUT_MS }, noPanes(rest[0]))
    : kitTest(name, { timeoutMs: TIMEOUT_MS, ...rest[0] }, noPanes(rest[1]))
