import { expect, test } from 'claude-code/testing'
import type { SessionMessage } from 'claude-code'

import { handoff, NOTE_MARKER, prune, withNote } from './core'

const big = (c: string, n: number) => c.repeat(n)

// A Read's text as the engine gives it: each line with its number.
const numbered = (from: number, count: number, width = 30) =>
  Array.from({ length: count }, (_, i) => `${from + i}\t${big('c', width)}`).join('\n')

function conversation(): SessionMessage[] {
  const msgs: SessionMessage[] = [{ role: 'user', text: 'first request', toolUses: [], handle: 'h0' }]
  // An old Bash with a huge output, an old Read later read again, an old Write with long content.
  msgs.push({ role: 'assistant', text: 'let me look at the log', handle: 'h1', toolUses: [
    { tool_use_id: 'b1', tool: 'Bash', input: { command: 'tail -n 5000 var/tcp.log', description: 'Read the log' } },
    { tool_use_id: 'r1', tool: 'Read', input: { file_path: '/p/game.py' } },
    { tool_use_id: 'w1', tool: 'Write', input: { file_path: '/p/new.py', content: big('x', 9000) } }] })
  msgs.push({ role: 'user', text: '', handle: 'h2', toolUses: [], toolResults: [
    { tool_use_id: 'b1', text: big('L', 20000), isError: false },
    { tool_use_id: 'r1', text: numbered(1, 100), isError: false },
    { tool_use_id: 'w1', text: 'ok', isError: false }] })
  msgs.push({ role: 'user', text: 'now fix this, please', toolUses: [], handle: 'h3' })
  msgs.push({ role: 'assistant', text: 'reading the file again', handle: 'h4', toolUses: [
    { tool_use_id: 'r2', tool: 'Read', input: { file_path: '/p/game.py' } }] })
  msgs.push({ role: 'user', text: '', handle: 'h5', toolUses: [], toolResults: [
    { tool_use_id: 'r2', text: numbered(1, 100), isError: false }] })
  return msgs
}

test('old tool output is cut, the conversation text and pinned messages stay', async () => {
  const msgs = conversation()
  const { messages, stats } = prune(msgs, { pinRecent: 2 })
  expect(messages[0]).toBe(msgs[0])                                   // first message: the engine's own
  expect(messages[4]).toBe(msgs[4])                                   // last two pinned
  expect(messages[5]).toBe(msgs[5])
  expect(messages[3]).toBe(msgs[3])                                   // plain text untouched, handle kept
  const results = messages[2]!.toolResults!
  expect(messages[2]!.handle).toBeUndefined()                         // rebuilt
  expect(results[0]!.text.length).toBeLessThan(1200)
  expect(results[0]!.text).toContain(
    '[… local-compact: 19000 characters cut from the result of Bash (tail -n 5000 var/tcp.log); repeat the call to see them …]')
  expect(results[1]!.text).toContain('[local-compact: old read of /p/game.py; the file was read again later in the conversation]')
  expect(results[2]!.text).toBe('ok')
  const write = messages[1]!.toolUses[2]!
  expect(String(write.input.content).length).toBeLessThan(1200)
  expect(String(write.input.content)).toContain('8000 characters cut from the field content;')
  expect(messages[1]!.text).toBe('let me look at the log')
  expect(stats).toMatchObject({ resultsCut: 1, readsReplaced: 1, inputsCut: 1 })
  expect(stats.charsAfter).toBeLessThan(stats.charsBefore / 5)
})

test('a short conversation is left as it is', async () => {
  const msgs = conversation().slice(0, 2)
  const { messages, stats } = prune(msgs)
  expect(messages).toEqual(msgs)
  expect(stats.charsAfter).toBe(stats.charsBefore)
})

test('the handoff note lists requests, edited files and commands', async () => {
  const note = handoff(conversation(), { when: '2026-10-27T23:00:00Z', cwd: '/p', trigger: 'auto' })
  for (const heading of ['# Handoff note — 2026-10-27T23:00:00Z', '## User requests (in order)', '## Last assistant answers',
    '## Changed files', '## Last commands']) expect(note).toContain(heading)
  expect(note).toContain('Folder: `/p` · compaction: auto · 6 messages')
  expect(note).toContain('1. first request')
  expect(note).toContain('2. now fix this, please')
  expect(note).toContain('`/p/new.py`')
  expect(note).toContain('Read the log — `tail -n 5000 var/tcp.log`')
})

test('the note follows a first message in plain text, which stays as it is', async () => {
  const msgs = conversation()
  const out = withNote(msgs, '[note]')
  expect(out[0]).toBe(msgs[0])                                     // rebuilt, it would lose a pasted image
  expect(out[1]).toEqual({ role: 'user', text: '[note]', toolUses: [] })
  expect(out.slice(2)).toEqual(msgs.slice(1))
  const tooly: SessionMessage[] = [{ role: 'user', text: '', toolUses: [], toolResults: [{ tool_use_id: 'x', text: 't', isError: false }] }]
  expect(withNote(tooly, '[note]')[0]).toBe(tooly[0])
})

test('the handoff note leaves out command wrappers and its own marker', async () => {
  const msgs: SessionMessage[] = [
    { role: 'user', toolUses: [], text: '<command-name>/advisor</command-name>\n<command-message>advisor</command-message>\n<command-args>opus</command-args>\n\n[local-compact] Local compaction (x): the text was kept whole' },
    { role: 'user', toolUses: [], text: '<local-command-stdout>Advisor set to Opus</local-command-stdout>' },
    { role: 'user', toolUses: [], text: '<local-command-caveat>note</local-command-caveat>\nfix the filter' }]
  const note = handoff(msgs, { when: 'w', cwd: '/p', trigger: 'manual' })
  expect(note).toContain('1. fix the filter')
  expect(note).not.toContain('command-name')
  expect(note).not.toContain('Advisor set')
  expect(note).not.toContain('2. ')
})

test('a second compaction replaces the earlier note', async () => {
  const msgs: SessionMessage[] = [{ role: 'user', text: 'request', toolUses: [] }]
  const once = withNote(msgs, '[local-compact] Local compaction (1): note 1')
  const twice = withNote(once, '[local-compact] Local compaction (2): note 2')
  expect(twice.map(m => m.text)).toEqual(['request', '[local-compact] Local compaction (2): note 2'])
  expect(twice[0]).toBe(msgs[0])
})

test('a note left by compacta-local is replaced', async () => {
  const msgs: SessionMessage[] = [{ role: 'user', toolUses: [],
    text: 'request\n\n[compacta-local] Compactação local (1): nota' }]
  expect(withNote(msgs, `${NOTE_MARKER} (2): note`).map(m => m.text)).toEqual(['request', '[local-compact] Local compaction (2): note'])
})

type Call = { tool: string; input: Record<string, unknown>; text?: string; isError?: boolean }

// One assistant message and one result message per call, then a plain message that takes the only pinned place.
function calls(...list: Call[]): SessionMessage[] {
  const msgs: SessionMessage[] = [{ role: 'user', text: 'request', toolUses: [] }]
  list.forEach((c, i) => {
    msgs.push({ role: 'assistant', text: '', toolUses: [{ tool_use_id: `t${i}`, tool: c.tool, input: c.input }] })
    msgs.push({ role: 'user', text: '', toolUses: [], toolResults: [
      { tool_use_id: `t${i}`, text: c.text ?? big('x', 3000), isError: c.isError ?? false }] })
  })
  msgs.push({ role: 'user', text: 'go on', toolUses: [] })
  return msgs
}
const read = (offset?: number, limit?: number, over: Partial<Call> = {}): Call => ({ tool: 'Read',
  input: { file_path: '/p/a.py', ...(offset ? { offset } : {}), ...(limit ? { limit } : {}) },
  text: numbered(offset ?? 1, limit ?? 100), ...over })
const firstResult = (list: Call[]) => {
  const { messages, stats } = prune(calls(...list), { pinRecent: 1 })
  return { text: messages[2]!.toolResults![0]!.text, stats }
}

test('an older read is replaced only when a later one holds all its lines', async () => {
  const cases: [string, Call[], number][] = [
    ['full, then part', [read(), read(10, 11)], 0],
    ['part, then full', [read(10, 11), read()], 1],
    ['part, then a wider part', [read(10, 11), read(5, 26)], 1],
    ['disjoint parts', [read(10, 11), read(40, 11)], 0],
    ['full, then an errored read', [read(), read(undefined, undefined, { isError: true, text: 'no such file' })], 0],
    ['full, then unchanged', [read(), read(undefined, undefined, { text: 'File unchanged since last read.' })], 0],
    ['full, then the other unchanged answer', [read(), read(undefined, undefined, { text: 'Wasted call — file unchanged since your last Read.' })], 0],
    ['part, full, part', [read(10, 11), read(), read(40, 11)], 1],
  ]
  for (const [name, list, replaced] of cases) {
    const { text, stats } = firstResult(list)
    expect([name, stats.readsReplaced]).toEqual([name, replaced])
    expect([name, text.includes('was read again later')]).toEqual([name, replaced === 1])
  }
})

const edit = (over: Partial<Call> = {}): Call => ({ tool: 'Edit', input: { file_path: '/p/a.py' }, text: 'ok', ...over })
const STALE = '[local-compact: old read of /p/a.py; the file was changed later in the conversation, read it again for the current content]'

test('a read of a file changed later is replaced by a pointer', async () => {
  const notebook = { tool: 'NotebookEdit', input: { notebook_path: '/p/a.py' } }
  for (const change of [edit(), edit({ tool: 'Write' }), edit(notebook)]) {
    const { text, stats } = firstResult([read(), change])
    expect([change.tool, text]).toEqual([change.tool, STALE])
    expect(stats).toMatchObject({ readsStale: 1, readsReplaced: 0, resultsCut: 0 })
  }
})

test('a read is not stale when its file did not change after it', async () => {
  const failed = firstResult([read(), edit({ isError: true })])
  expect(failed.stats.readsStale).toBe(0)
  const other = firstResult([read(), edit({ input: { file_path: '/p/b.py' } })])
  expect(other.stats.readsStale).toBe(0)
  const { stats } = prune(calls(edit(), read()), { pinRecent: 1 })
  expect(stats.readsStale).toBe(0)
})

test('an edit still in flight does not make a read stale', async () => {
  const msgs = calls(read())
  msgs.push({ role: 'assistant', text: '', toolUses: [{ tool_use_id: 'e', tool: 'Edit', input: { file_path: '/p/a.py' } }] })
  expect(prune(msgs, { pinRecent: 1 }).stats.readsStale).toBe(0)
})

test('a read changed and then read again points to the later read', async () => {
  const { text, stats } = firstResult([read(), edit(), read()])
  expect(text).toContain('was read again later')
  expect(stats).toMatchObject({ readsReplaced: 1, readsStale: 0 })
})

test('a pinned read is left alone after an edit', async () => {
  const msgs = calls(read(), edit())
  const { messages } = prune(msgs, { pinRecent: 4 })
  expect(messages[2]).toBe(msgs[2])
})

test('a second compaction does not take a capped read for the whole file', async () => {
  const msgs = calls(read(2000, 30), read(undefined, undefined, { text: numbered(1, 800) }))
  msgs[4]!.toolResults![0]!.result = { type: 'text',
    file: { filePath: '/p/a.py', startLine: 1, numLines: 800, totalLines: 5000, truncatedByTokenCap: true } }
  const once = prune(msgs, { pinRecent: 1 })
  expect(once.stats.readsReplaced).toBe(0)
  expect(once.messages[4]!.toolResults![0]!.result).toBeUndefined()   // the rebuilt message lost its record
  const twice = prune(once.messages, { pinRecent: 1 })
  expect(twice.stats.readsReplaced).toBe(0)
  expect(twice.messages[2]).toBe(once.messages[2])
})

// One old result, then enough messages for it not to be pinned.
const oldResult = (tool: string, input: Record<string, unknown>, result: unknown): SessionMessage[] => [
  { role: 'user', text: 'first request', toolUses: [] },
  { role: 'assistant', text: '', toolUses: [{ tool_use_id: 't', tool, input }] },
  { role: 'user', text: '', toolUses: [], toolResults: [{ tool_use_id: 't', text: big('L', 9000), isError: false, result }] },
  { role: 'user', text: 'next', toolUses: [] },
]
const text = { type: 'text', text: big('L', 9000) }
const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }
const notebook = (output: object) => ({ type: 'notebook', file: { filePath: '/p/a.ipynb', cells: [
  { cellType: 'markdown', source: 'title' }, { cellType: 'code', source: 'plot()', outputs: [output] }] } })

test('a long result that also holds an image stays as it is: rebuilt from its text, it would lose the image', async () => {
  for (const msgs of [
    oldResult('mcp__browser__snap', {}, [text, image]),
    oldResult('Read', { file_path: '/p/a.ipynb' }, notebook({ output_type: 'display_data', image: { image_data: 'AAAA' } })),
  ]) {
    const { messages, stats } = prune(msgs, { pinRecent: 1 })
    expect(messages[2]).toBe(msgs[2])
    expect(stats.resultsCut).toBe(0)
  }
})

test('a long result with no image is cut, whatever its record', async () => {
  for (const record of [[text], notebook({ output_type: 'stream', text: 'ok' }), 'plain', null, undefined])
    expect(prune(oldResult('mcp__browser__snap', {}, record), { pinRecent: 1 }).stats.resultsCut).toBe(1)
})
