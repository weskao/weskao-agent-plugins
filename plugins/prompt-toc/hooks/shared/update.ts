// generated from mods/_shared/update.ts by mods/_shared/sync.py: edit the source there, then run it
import type { EngineInterface } from 'claude-code'

// the public marketplace the mods are published to (skills/marketplace-publish). A copy loaded from anywhere else
// (the local dev marketplace, --plugin-dir) has no upstream to compare with: it is never checked or updated
export const MARKETPLACE = 'weskao-agent-plugins'
const CATALOG = `https://raw.githubusercontent.com/weskao/${MARKETPLACE}/main/.claude-plugin/marketplace.json`
// update-kit's default (ai-accounts); a raw.githubusercontent.com GET has no API rate limit and is CDN-cached ~5 min
const TTL = 10 * 60 * 1000
// { at, latest }: the last fetch's time and result, reused until TTL so every session start inside it still toasts
const CHECK = 'updateCheck'

// >0 when a is newer; dotted numbers only, a pre-release suffix (`-beta`) is ignored
export const cmpVersion = (a: string, b: string): number => {
  const pa = a.replace(/-.*/, '').split('.').map(Number)
  const pb = b.replace(/-.*/, '').split('.').map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0)
    if (d) return d
  }
  return 0
}

// an installed plugin lives under plugins/cache/<marketplace>/<name>/<version>
// (either separator: a Windows root uses backslashes)
export const isPublished = (root: string) => new RegExp(`[\\\\/]${MARKETPLACE}[\\\\/]`).test(root)

// a copy added from the claude.ai directory loads as <name>@synced from plugins/synced/; the directory updates it
export const isSynced = (root: string) => /[\\/]synced[\\/]/.test(root)

// the newer upstream version, at most one fetch per TTL; undefined when current, unpublished, offline or unparsable
export async function checkUpdate($: EngineInterface, now = Date.now(), root = $.plugin.root): Promise<string | undefined> {
  if (!isPublished(root)) return
  try {
    const local = JSON.parse((await $.fs.read(`${root}/.claude-plugin/plugin.json`)) as string).version as string
    const last = (await $.store.get(CHECK)) as { at?: number; latest?: string } | undefined
    let latest = last?.latest
    // a clock that moved backwards refetches instead of trusting the entry
    if (typeof last?.at !== 'number' || now - last.at < 0 || now - last.at >= TTL) {
      // stamped before the fetch: a failing network is not retried on every launch
      await $.store.set(CHECK, { at: now })
      const res = await $.http.fetch(CATALOG)
      if (!res.ok) return
      const plugins = JSON.parse(res.text).plugins as { name: string; version?: string }[]
      latest = plugins.find(p => p.name === $.plugin.name)?.version
      await $.store.set(CHECK, { at: now, latest })
    }
    return latest && local && cmpVersion(latest, local) > 0 ? latest : undefined
  } catch {
    return
  }
}

// /<name>-update: refresh the marketplace, then update this plugin; the new code loads after a restart
export async function runUpdate($: EngineInterface, root = $.plugin.root): Promise<string> {
  const id = `${$.plugin.name}@${MARKETPLACE}`
  // never suggest the marketplace install here: it would load a second copy that shadows the synced one
  if (isSynced(root)) return `${$.plugin.name} came from the Claude directory, which updates it for you: restart Claude Code to load the newest version.`
  if (!isPublished(root)) return `${$.plugin.name} was not installed from ${MARKETPLACE}, so it has nothing to update from. To switch: claude plugin install ${id}`
  const out: string[] = []
  for (const argv of [['claude', 'plugin', 'marketplace', 'update', MARKETPLACE], ['claude', 'plugin', 'update', id]]) {
    try {
      const r = await $.process.run(argv, { timeoutMs: 120_000 })
      if (r.exitCode !== 0) return `\`${argv.join(' ')}\` failed:\n${(r.stderr || r.stdout).trim()}`
      out.push(r.stdout.trim())
    } catch (err) {
      return `\`${argv.join(' ')}\` could not run (${String(err)}). Run it in a terminal instead.`
    }
  }
  await $.store.delete(CHECK)
  return `${out.filter(Boolean).join('\n')}\nRestart Claude Code to load the new ${$.plugin.name}.`
}

// a module may hook session.start once, so each mod calls these from its own hook and answers
// `command.run` for `<name>-update` with runUpdate
export async function registerUpdate($: EngineInterface) {
  try {
    await $.command.register({ name: `${$.plugin.name}-update`, description: `Update ${$.plugin.name} to the latest version` })
  } catch {}
}

// call unawaited after next(e): the network never holds the first prompt
export function notifyUpdate($: EngineInterface) {
  void checkUpdate($)
    .then(v => v && $.ui.toast(`${$.plugin.name} ${v} is available: run /${$.plugin.name}-update`))
    .catch(() => {})
}
