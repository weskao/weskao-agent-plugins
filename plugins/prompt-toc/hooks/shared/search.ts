// generated from mods/_shared/search.ts by mods/_shared/sync.py: edit the source there, then run it
import type { EngineInterface } from 'claude-code'

// What two panes' search shares. Folding and unfolding the field stay in each mod's register: they write the mod's
// `searchOpen` atom, and the engine refuses a state write whose atom is not named in the file that makes the call

// the toolbar's search button: 🔍 is a color emoji, tofu on Windows conhost and on Linux without an emoji font, so it is
// drawn on macOS only (the mod API names no OS; this file exists only there). Read once in session.start
export async function searchLabelFor($: EngineInterface) {
  try {
    if (await $.fs.exists('/System/Library/CoreServices/SystemVersion.plist')) return ' 🔍 '
  } catch {}
  return ' Search '
}

// moves a pane's focus ring onto one of its elements; a deny (the pane not holding the keys) leaves it where it was.
// With `title`, a pane that does not hold the keys (opened on start, never clicked into) takes them first: a field
// the person just unfolded must get what they type, or it lands in the prompt
export async function focusOn($: EngineInterface, requestId: string, key: string, title?: string) {
  try {
    // refused or failed alike: the ring did not move
    const isMoved = await $.ui.focus({ requestId, key }).then(r => !r.deny, () => false)
    if (isMoved || title === undefined) return
    await $.ui.open({ id: requestId, title, focus: true })
    await $.ui.focus({ requestId, key })
  } catch {}
}
