import type { FsEntry } from 'claude-code'
import { expect, test } from 'claude-code/testing'

import { cleanup, RETENTION_MS } from './cleanup'

const NOW = 100 * 24 * 60 * 60 * 1000
const OLD = NOW - RETENTION_MS - 1
const file = (name: string, mtimeMs: number): FsEntry => ({ name, kind: 'file', size: 1, mtimeMs, isLink: false })
const dir = (name: string): FsEntry => ({ name, kind: 'dir', size: 0, mtimeMs: 0, isLink: false })
const link = (name: string): FsEntry => ({ name, kind: 'other', size: 0, mtimeMs: 0, isLink: true })

// A disk of listings by path. `stuck` paths refuse to be removed.
function disk(listings: Record<string, FsEntry[]>, stuck: string[] = []) {
  const removed: string[] = []
  const listed: string[] = []
  return { removed, listed,
    list: async (path: string) => {
      listed.push(path)
      if (!listings[path]) throw new Error(`ENOENT ${path}`)
      return listings[path]!
    },
    remove: async (path: string) => {
      if (stuck.includes(path)) throw new Error(`EBUSY ${path}`)
      removed.push(path)
    } }
}
const run = (fs: ReturnType<typeof disk>) => cleanup(fs, '/data', 'current', NOW)

test('a folder with only old files goes away', async () => {
  const fs = disk({ '/data': [dir('s1')], '/data/s1': [file('a.md', OLD), file('diag.log', OLD)] })
  expect(await run(fs)).toEqual({ files: 2, folders: 1, errors: [] })
  expect(fs.removed).toEqual(['/data/s1/a.md', '/data/s1/diag.log', '/data/s1'])
})

test('a recent file stays, with its folder', async () => {
  const fs = disk({ '/data': [dir('s1')], '/data/s1': [file('a.md', OLD), file('b.md', NOW)] })
  expect(await run(fs)).toEqual({ files: 1, folders: 0, errors: [] })
  expect(fs.removed).toEqual(['/data/s1/a.md'])
})

test('a file exactly at the retention limit stays', async () => {
  const fs = disk({ '/data': [dir('s1')], '/data/s1': [file('a.md', NOW - RETENTION_MS)] })
  await run(fs)
  expect(fs.removed).toEqual([])
})

test("the current session's folder is left alone", async () => {
  const fs = disk({ '/data': [dir('current')], '/data/current': [file('a.md', OLD)] })
  await run(fs)
  expect(fs.removed).toEqual([])
})

test('links are neither followed nor removed, nor are loose files', async () => {
  const fs = disk({ '/data': [link('elsewhere'), file('loose.txt', OLD), dir('s1')], '/data/elsewhere': [file('x', OLD)],
    '/data/s1': [file('a.md', OLD), link('b')] })
  await run(fs)
  expect(fs.listed).toEqual(['/data', '/data/s1'])
  expect(fs.removed).toEqual(['/data/s1/a.md'])
})

test('a file that cannot be removed does not stop the rest', async () => {
  const fs = disk({ '/data': [dir('s1'), dir('s2')], '/data/s1': [file('a.md', OLD), file('b.md', OLD)],
    '/data/s2': [file('c.md', OLD)] }, ['/data/s1/a.md'])
  const out = await run(fs)
  expect(out).toMatchObject({ files: 2, folders: 1 })
  expect(out.errors).toHaveLength(1)
  expect(fs.removed).toEqual(['/data/s1/b.md', '/data/s2/c.md', '/data/s2'])
})

test('a missing data folder is one error, not a rejection', async () => {
  const out = await run(disk({}))
  expect(out).toMatchObject({ files: 0, folders: 0 })
  expect(out.errors).toHaveLength(1)
})
