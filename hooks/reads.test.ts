import { expect, test } from 'claude-code/testing'

import { covers, linesOf } from './reads'

const use = (input: Record<string, unknown> = {}) => ({ tool_use_id: 'r', tool: 'Read', input: { file_path: '/p/a.py', ...input } })
const answer = (over: Record<string, unknown> = {}) => ({ tool_use_id: 'r', text: 'content', isError: false, ...over })
const textRecord = (file: Record<string, unknown>) => answer({ result: { type: 'text', file } })
const WHOLE = { from: 1, to: Infinity }

test('with no record the lines come from the numbers in the text, not from what was asked for', async () => {
  expect(linesOf(use(), answer({ text: '1\tone\n2\ttwo\n3\tthree' }))).toEqual({ from: 1, to: 3 })
  expect(linesOf(use({ offset: 10, limit: 500 }), answer({ text: '    10\tone\n    11\ttwo' }))).toEqual({ from: 10, to: 11 })
  expect(linesOf(use(), answer({ text: 'no numbers here' }))).toBeNull()
})

test('a result cut by an earlier compaction still shows its first and last lines', async () => {
  const text = '1\tone\n2\tt\n[… local-compact: 900 characters cut from the result of Read (/p/a.py); repeat the call to see them …]\nrest\n799\tx\n800\ty'
  expect(linesOf(use(), answer({ text }))).toEqual({ from: 1, to: 800 })
})

test('the stored record says which lines came back', async () => {
  expect(linesOf(use(), textRecord({ startLine: 1, numLines: 62, totalLines: 62 }))).toEqual(WHOLE)
  expect(linesOf(use({ offset: 16, limit: 40 }), textRecord({ startLine: 16, numLines: 40, totalLines: 55 }))).toEqual({ from: 16, to: 55 })
  expect(linesOf({ ...use(), result: { type: 'text', file: { startLine: 3, numLines: 2, totalLines: 9 } } }, answer())).toEqual({ from: 3, to: 4 })
})

test('a whole-file read cut by the token cap covers only the lines it returned', async () => {
  const record = textRecord({ startLine: 1, numLines: 800, totalLines: 5000, truncatedByTokenCap: true })
  expect(linesOf(use(), record)).toEqual({ from: 1, to: 800 })
})

test('a read that shows no content has no lines', async () => {
  expect(linesOf(use(), answer({ text: 'File unchanged since last read. Refer to the earlier result.' }))).toBeNull()
  expect(linesOf(use(), answer({ text: 'Wasted call — file unchanged since your last Read. Refer to that earlier tool_result instead.' }))).toBeNull()
  expect(linesOf(use(), answer({ result: { type: 'file_unchanged', file: { filePath: '/p/a.py' } } }))).toBeNull()
  expect(linesOf(use(), answer({ isError: true }))).toBeNull()
  expect(linesOf(use(), undefined)).toBeNull()
})

test('a whole notebook or image is the whole file, a part of one is not', async () => {
  expect(linesOf(use(), answer({ result: { type: 'notebook', file: { cells: [] } } }))).toEqual(WHOLE)
  expect(linesOf(use(), answer({ result: { type: 'image', file: {} } }))).toEqual(WHOLE)
  expect(linesOf(use(), answer({ result: { type: 'notebook', file: { cells: [], part: { firstCell: 1, totalCells: 90 } } } }))).toBeNull()
  expect(linesOf(use(), answer({ result: { type: 'parts', file: { count: 5 } } }))).toBeNull()
  expect(linesOf(use({ pages: '1-5' }), answer())).toBeNull()
})

test('a read covers another when it holds all its lines', async () => {
  expect(covers(WHOLE, { from: 10, to: 20 })).toBe(true)
  expect(covers({ from: 5, to: 30 }, { from: 10, to: 20 })).toBe(true)
  expect(covers({ from: 10, to: 20 }, { from: 10, to: 20 })).toBe(true)
  expect(covers({ from: 10, to: 20 }, WHOLE)).toBe(false)
  expect(covers({ from: 40, to: 50 }, { from: 10, to: 20 })).toBe(false)
})
