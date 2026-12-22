import { cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

/** What a person would miss. Screenshots, voice models, model files, logs and browser data are big and no update rewrites them. */
const KEEP = ['settings.json', 'workflows.json', 'schedules.json', 'computers.json', 'cloud.json', 'chats', 'agents', 'vector/workspace.sqlite', 'vector/workspace.sqlite-wal', 'vector/workspace.sqlite-shm']
const COPIES = 2

/**
 * Before the first start of another version touches anything, copy the data to `backups/`. If an update goes wrong, the previous
 * version can be installed again and its files put back. Returns the folder, or null when there was nothing to do.
 * Never leaves a half-written copy that looks complete; a failed one is tried again at the next start.
 */
export async function backupProfile(root: string, version: string): Promise<string | null> {
  const dir = path.join(root, 'backups'), marker = path.join(dir, 'version.txt')
  const last = await readFile(marker, 'utf8').then((t) => t.trim(), () => '')
  if (last === version) return null
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const there = (p: string) => stat(p).then(() => true, (e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return false; throw e })
  let made: string | null = null
  if (await there(path.join(root, 'settings.json')) || await there(path.join(root, 'chats'))) {
    const name = `${new Date().toISOString().slice(0, 19).replace(/:/g, '-')} before ${version}`
    const part = path.join(dir, '.unfinished')
    await rm(part, { recursive: true, force: true })
    for (const item of KEEP) {
      const from = path.join(root, item)
      if (await there(from)) await cp(from, path.join(part, item), { recursive: true, preserveTimestamps: true })
    }
    if (await there(part)) {
      made = path.join(dir, name)
      await rename(part, made)
      const old = (await readdir(dir)).filter((n) => / before \d/.test(n)).sort().slice(0, -COPIES)
      for (const n of old) await rm(path.join(dir, n), { recursive: true, force: true })
    }
  }
  await writeFile(marker, version, { mode: 0o600 })
  return made
}
