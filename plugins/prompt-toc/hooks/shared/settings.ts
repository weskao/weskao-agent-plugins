// generated from mods/_shared/settings.ts by mods/_shared/sync.py: edit the source there, then run it
// the ⚙ Settings popover's items for one plugin: its toggle rows as /config lists them ($.config.list(): order, label,
// hidden rows left out), so plugin.json's userConfig is the one list and the mod keeps no LABELS / KEYS / DEFAULTS of its
// own. With no listing (an older host, a refused call), the boolean userConfig fields `options` holds, labelled by key
export const settingRowsOf = (plugin: string, rows: readonly { key: string; label: string; kind: string }[], options: Record<string, unknown>): { key: string; label: string }[] => {
  const prefix = `${plugin}.`
  const mine = rows.filter(r => r.kind === 'boolean' && r.key.startsWith(prefix)).map(r => ({ key: r.key.slice(prefix.length), label: r.label }))
  return mine.length ? mine : Object.keys(options).filter(k => typeof options[k] === 'boolean').map(k => ({ key: k, label: k }))
}
