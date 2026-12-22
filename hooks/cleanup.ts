import type { FsEntry } from 'claude-code'

// Handoff notes and diagnostics of sessions long gone. A file goes by its own age, a session's folder once it is empty.
export const RETENTION_MS = 30 * 24 * 60 * 60 * 1000

type Files = { list(path: string): Promise<FsEntry[]>; remove(path: string): Promise<void> }

// Looks only at plain files one level down, in folders of `root` other than the current session's: a link is neither
// followed nor removed. Never rejects; what failed is in `errors`.
export async function cleanup(fs: Files, root: string, current: string, now: number) {
  const done = { files: 0, folders: 0, errors: [] as string[] }
  const attempt = async <T>(work: () => Promise<T>): Promise<{ value: T } | undefined> => {
    try { return { value: await work() } } catch (err) {
      done.errors.push(String((err as Error)?.message ?? err))
      return undefined
    }
  }
  const sessions = await attempt(() => fs.list(root))
  for (const session of sessions?.value ?? []) {
    if (session.kind !== 'dir' || session.name === current) continue
    const folder = `${root}/${session.name}`
    const entries = await attempt(() => fs.list(folder))
    if (!entries) continue
    let left = entries.value.length
    for (const entry of entries.value) {
      if (entry.kind !== 'file' || now - entry.mtimeMs <= RETENTION_MS) continue
      if (!await attempt(() => fs.remove(`${folder}/${entry.name}`))) continue
      done.files += 1
      left -= 1
    }
    if (left === 0 && await attempt(() => fs.remove(folder))) done.folders += 1
  }
  return done
}
