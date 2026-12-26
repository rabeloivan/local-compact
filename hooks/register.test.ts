import { expect, mock, test } from 'claude-code/testing'

// The engine's answers, as a desktop host gives them: no `percent`, only tokens over the window. `seen` collects what was
// logged and shown.
type Context = { tokens?: number; window: number; percent?: number; breakdown?: Breakdown }
type Breakdown = { rawMaxTokens: number; isAutoCompactEnabled: boolean; autoCompactThreshold?: number }
type Seen = { entrypoint?: string; log: string; shown: string[] }
function host(on: any, context: Context | null, compacted: string[], headless = false,
  seen: Seen = { log: '', shown: [] }) {
  if (context) on('session.usage', () => ({ value: { startedAt: 0, context, rateLimits: {}, cost: {} } }))
  on('session.surfaces', () => ({ value: ['desktop'] }))
  on('session.id', () => ({ value: 'test' }))
  on('env.get', (_: unknown, e: { name: string }) => ({ value: e.name === 'HOME' ? '/tmp' : seen.entrypoint }))
  on('clock.now', () => ({ value: 0 }))
  on('fs.write', (_: unknown, e: { text: string }) => { seen.log = e.text; return { value: undefined } })
  for (const event of ['ui.toast', 'ui.log'])
    on(event, (_: unknown, e: { text: string }) => { seen.shown.push(e.text); return { value: undefined } })
  on('clock.after', () => ({ value: { cancel() {} } }))
  // The mod's own session.compact hook is not what is tested here: it is handed to the engine untouched.
  if (headless) {
    on('session.compact', () => { throw new Error('not available in a headless (-p / SDK) session yet') })
    on('command.run', (_: unknown, e: { command: string }) => { compacted.push('/' + e.command); return { text: '' } })
  } else on('session.compact', () => { compacted.push('compact'); return { messages: [{ role: 'user', text: 'private words', toolUses: [] }] } })
  on('turn.complete', () => ({ text: '' }))
}

test('a headless host with no session.compact compacts through /compact', async ($, on) => {
  const compacted: string[] = []
  host(on, { tokens: 600_000, window: 1_000_000, percent: 60 }, compacted, true)
  await $.turn.complete(END as any)
  expect(compacted).toEqual(['/compact'])
})

const END = { answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as const

test('a host with no percent compacts from tokens over the window', async ($, on) => {
  const compacted: string[] = []
  host(on, { tokens: 600_000, window: 1_000_000 }, compacted)
  await $.turn.complete(END as any)
  expect(compacted).toEqual(['compact'])
})

test('below the threshold nothing is compacted', async ($, on) => {
  const compacted: string[] = []
  host(on, { tokens: 100_000, window: 1_000_000, percent: 10 }, compacted)
  await $.turn.complete(END as any)
  expect(compacted).toEqual([])
})

test('a subagent turn end is left alone', async ($, on) => {
  const compacted: string[] = []
  host(on, { tokens: 900_000, window: 1_000_000, percent: 90 }, compacted)
  await $.turn.complete({ ...END, agentId: 'a1' } as any)
  expect(compacted).toEqual([])
})

test('compactAt sets the threshold', { options: { compactAt: 70 } }, async ($, on) => {
  const compacted: string[] = []
  host(on, { tokens: 600_000, window: 1_000_000, percent: 60 }, compacted)
  await $.turn.complete(END as any)
  expect(compacted).toEqual([])
})

test('compactAt 0 turns the automatic compaction off', { options: { compactAt: 0 } }, async ($, on) => {
  const compacted: string[] = []
  host(on, { tokens: 900_000, window: 1_000_000, percent: 90 }, compacted)
  await $.turn.complete(END as any)
  expect(compacted).toEqual([])
})

test('a compaction says what was cut and points to the note', async ($, on) => {
  const toasts: string[] = []
  const written: string[] = []
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1_000_000 }, rateLimits: {}, cost: {} } }) as any)
  on('session.id', () => ({ value: 'test' }))
  on('session.cwd', () => ({ value: '/p' }))
  on('env.get', () => ({ value: '/home' }) as any)
  on('clock.now', () => ({ value: 0 }))
  on('fs.write', (_, e) => { written.push(e.path); return { value: undefined } as any })
  on('ui.toast', (_, e: any) => { toasts.push(e.text); return { value: undefined } as any })
  on('ui.log', () => ({ value: undefined }) as any)
  const call = (id: string, tool: string, text: string) => [
    { role: 'assistant', text: '', toolUses: [{ tool_use_id: id, tool, input: { file_path: '/p/a.py' } }] },
    { role: 'user', text: '', toolUses: [], toolResults: [{ tool_use_id: id, text, isError: false }] }]
  const messages = [{ role: 'user', text: 'request', toolUses: [] }, ...call('r', 'Read', 'x'.repeat(9000)), ...call('e', 'Edit', 'ok'),
    ...Array.from({ length: 8 }, () => ({ role: 'user', text: 'go on', toolUses: [] }))]
  const out = await $.session.compact({ trigger: 'manual', messages } as any) as any
  expect(toasts[0]).toMatch(/^0 results cut, 0 repeated reads, 1 outdated reads, 0 long inputs; −/)
  expect(toasts[0]).toContain('no summary, conversation kept')
  expect(written[0]).toMatch(/^\/home\/\.claude\/local-compact\/test\/.*\.md$/)
  expect(out.messages[1].text).toContain(`Handoff note with requests, files and commands: ${written[0]}`)
})

const DAY = 24 * 60 * 60 * 1000

// The engine under a cleanup: the clock at day 100, and what was listed, removed and traced.
function disk(on: any, list: (path: string) => unknown[], exists = true) {
  const seen = { listed: [] as string[], removed: [] as string[], log: '' }
  const clock = mock.clock(on, { now: 100 * DAY })
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1_000_000, percent: 10 }, rateLimits: {}, cost: {} } }))
  on('session.surfaces', () => ({ value: [] }))
  on('session.id', () => ({ value: 'test' }))
  on('env.get', () => ({ value: '/home' }))
  on('fs.write', (_: unknown, e: any) => { seen.log = e.text; return { value: undefined } })
  on('fs.exists', () => ({ value: exists }))
  on('fs.list', (_: unknown, e: any) => { seen.listed.push(e.path); return { value: list(e.path) } })
  on('fs.remove', (_: unknown, e: any) => { seen.removed.push(e.path); return { value: undefined } })
  on('turn.complete', () => ({ text: 'done' }))
  return { seen, clock }
}
const ROOT = '/home/.claude/local-compact'
const oneOldSession = (path: string) => path === ROOT
  ? [{ name: 's1', kind: 'dir', size: 0, mtimeMs: 0, isLink: false }]
  : [{ name: 'a.md', kind: 'file', size: 1, mtimeMs: 1, isLink: false }]

test('old session data is removed once per session', async ($, on) => {
  const { seen, clock } = disk(on, oneOldSession)
  await $.turn.complete(END as any)
  await $.turn.complete(END as any)
  await clock.settle()
  expect(seen.listed).toEqual([ROOT, `${ROOT}/s1`])
  expect(seen.removed).toEqual([`${ROOT}/s1/a.md`, `${ROOT}/s1`])
  expect(seen.log).toContain('cleanup: 1 files and 1 folders removed')
})

test('a subagent turn end starts no cleanup', async ($, on) => {
  const { seen, clock } = disk(on, oneOldSession)
  await $.turn.complete({ ...END, agentId: 'a1' } as any)
  await clock.settle()
  expect(seen.listed).toEqual([])
})

test('the cleanup runs with the automatic compaction off', { options: { compactAt: 0 } }, async ($, on) => {
  const { seen, clock } = disk(on, oneOldSession)
  await $.turn.complete(END as any)
  await clock.settle()
  expect(seen.removed).toEqual([`${ROOT}/s1/a.md`, `${ROOT}/s1`])
})

test('a cleanup that cannot list leaves the turn as it is and says so', async ($, on) => {
  const { seen, clock } = disk(on, () => { throw new Error('refused') })
  expect(await $.turn.complete(END as any)).toMatchObject({ text: 'done' })
  await clock.settle()
  expect(seen.log).toContain('cleanup: 0 files and 0 folders removed; 1 errors')
})

test('with no data folder yet there is nothing to clean or trace', async ($, on) => {
  const { seen, clock } = disk(on, oneOldSession, false)
  await $.turn.complete(END as any)
  await clock.settle()
  expect(seen.listed).toEqual([])
  expect(seen.log).toContain('turn.complete')
  expect(seen.log).not.toContain('cleanup')
})

test('compactAt below 10 is honored before the first compaction', { options: { compactAt: 5 } }, async ($, on) => {
  const compacted: string[] = []
  host(on, { tokens: 70_000, window: 1_000_000, percent: 7 }, compacted)
  await $.turn.complete(END as any)
  expect(compacted).toEqual(['compact'])
})

test('a claude -p run is not compacted by itself: that would replace its answer', async ($, on) => {
  const compacted: string[] = []
  const seen: Seen = { entrypoint: 'sdk-cli', log: '', shown: [] }
  host(on, { tokens: 900_000, window: 1_000_000, percent: 90 }, compacted, true, seen)
  await $.turn.complete(END as any)
  expect(compacted).toEqual([])
  expect(seen.log).toContain('claude -p')
})

test('the log does not keep the conversation', async ($, on) => {
  const seen: Seen = { log: '', shown: [] }
  host(on, { tokens: 600_000, window: 1_000_000, percent: 60 }, [], false, seen)
  await $.turn.complete(END as any)
  expect(seen.log).toContain('compacted (session.compact')
  expect(seen.log).not.toContain('private words')
})

test('messages leave the plugin name to Claude Code, which puts it first', async ($, on) => {
  const seen: Seen = { log: '', shown: [] }
  host(on, { tokens: 600_000, window: 1_000_000, percent: 60 }, [], false, seen)
  await $.turn.complete(END as any)
  expect(seen.shown).toEqual(['context at 60% (limit 50%), compacting', 'context at 60% (limit 50%), compacting'])
})

// The auto-compact window chosen in Claude Code, on a model whose own window is 1M.
const chosen = (rawMaxTokens: number, isAutoCompactEnabled = true): Breakdown =>
  ({ rawMaxTokens, isAutoCompactEnabled, ...(isAutoCompactEnabled ? { autoCompactThreshold: rawMaxTokens - 33_000 } : {}) })

test('compactAt is a percentage of the auto-compact window, not of the model window', { options: { compactAt: 75 } }, async ($, on) => {
  const compacted: string[] = []
  const seen: Seen = { log: '', shown: [] }
  host(on, { tokens: 300_000, window: 1_000_000, percent: 30, breakdown: chosen(400_000) }, compacted, false, seen)
  await $.turn.complete(END as any)
  expect(compacted).toEqual(['compact'])
  expect(seen.shown[0]).toBe('context at 75% of 400k (limit 75%), compacting')
})

test('below compactAt of the auto-compact window nothing is compacted', { options: { compactAt: 75 } }, async ($, on) => {
  const compacted: string[] = []
  host(on, { tokens: 290_000, window: 1_000_000, percent: 29, breakdown: chosen(400_000) }, compacted)
  await $.turn.complete(END as any)
  expect(compacted).toEqual([])
})

test('a host that gives only a percent still follows the auto-compact window', async ($, on) => {
  const compacted: string[] = []
  host(on, { window: 1_000_000, percent: 25, breakdown: chosen(400_000) }, compacted)
  await $.turn.complete(END as any)
  expect(compacted).toEqual(['compact'])
})

test('with auto-compact off the window is the model\'s', async ($, on) => {
  const compacted: string[] = []
  host(on, { tokens: 300_000, window: 1_000_000, percent: 30, breakdown: chosen(400_000, false) }, compacted)
  await $.turn.complete(END as any)
  expect(compacted).toEqual([])
})

test('a breakdown that fails leaves the model window', async ($, on) => {
  const compacted: string[] = []
  const context = { tokens: 600_000, window: 1_000_000, percent: 60 }
  on('session.usage', (_: unknown, e: { breakdown?: string }) => {
    if (e.breakdown) throw new Error('refused')
    return { value: { startedAt: 0, context, rateLimits: [] } }
  })
  host(on, null, compacted)
  await $.turn.complete(END as any)
  expect(compacted).toEqual(['compact'])
})

test('a cut conversation that Claude Code would compact again at once is summarized', async ($, on) => {
  const toasts: string[] = []
  const summarized: string[] = []
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1_000_000, breakdown: chosen(300_000) }, rateLimits: {}, cost: {} } }) as any)
  on('session.id', () => ({ value: 'test' }))
  on('session.cwd', () => ({ value: '/p' }))
  on('env.get', () => ({ value: '/home' }) as any)
  on('clock.now', () => ({ value: 0 }))
  on('fs.write', () => ({ value: undefined }) as any)
  on('ui.toast', (_, e: any) => { toasts.push(e.text); return { value: undefined } as any })
  on('ui.log', () => ({ value: undefined }) as any)
  on('session.compact', (_, e: any) => { summarized.push(e.trigger); return { messages: e.messages } as any })
  // About 343k tokens of text: over the 267k at which Claude Code compacts, under half of the model's 1M.
  const messages = [{ role: 'user', text: 'w'.repeat(1_200_000), toolUses: [] },
    { role: 'assistant', text: '', toolUses: [{ tool_use_id: 'b', tool: 'Bash', input: { command: 'cat log' } }] },
    { role: 'user', text: '', toolUses: [], toolResults: [{ tool_use_id: 'b', text: 'x'.repeat(600_000), isError: false }] },
    ...Array.from({ length: 8 }, () => ({ role: 'user', text: 'go on', toolUses: [] }))]
  await $.session.compact({ trigger: 'manual', messages } as any)
  expect(toasts[0]).toContain('still large')
  expect(summarized).toEqual(['manual'])
})

// A compaction with enough to cut, with only these environment variables set. Answers what was written and the note line.
async function compactedWith($: any, on: any, env: Record<string, string>) {
  const written: string[] = []
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1_000_000 }, rateLimits: {}, cost: {} } }))
  on('session.id', () => ({ value: 'test' }))
  on('session.cwd', () => ({ value: '/p' }))
  on('env.get', (_: unknown, e: { name: string }) => ({ value: env[e.name] }))
  on('clock.now', () => ({ value: 0 }))
  on('fs.write', (_: unknown, e: { path: string }) => { written.push(e.path); return { value: undefined } })
  on('ui.toast', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  const messages = [{ role: 'user', text: 'request', toolUses: [] },
    { role: 'assistant', text: '', toolUses: [{ tool_use_id: 'b', tool: 'Bash', input: { command: 'cat log' } }] },
    { role: 'user', text: '', toolUses: [], toolResults: [{ tool_use_id: 'b', text: 'x'.repeat(9000), isError: false }] },
    ...Array.from({ length: 8 }, () => ({ role: 'user', text: 'go on', toolUses: [] }))]
  const out = await $.session.compact({ trigger: 'manual', messages })
  return { written, line: out.messages[1].text as string }
}

test('with no home folder nothing is written, and the conversation is still compacted', async ($, on) => {
  const { written, line } = await compactedWith($, on, {})
  expect(written).toEqual([])
  expect(line).toContain('Handoff note not saved.')
})

test('without HOME the note goes to the Windows home folder', async ($, on) => {
  const { written } = await compactedWith($, on, { USERPROFILE: '/users/ana' })
  expect(written[0]).toMatch(/^\/users\/ana\/\.claude\/local-compact\/test\/.*\.md$/)
})
