import type { SessionMessage, ToolResultSummary, ToolUseSummary } from 'claude-code'

import { covers, linesOf, type Lines } from './reads'

// Local, rule-based compaction: no model call. The conversation's own text (the person's and the assistant's) is kept
// word for word; what fills the window is old tool output, so that is what is cut:
//   * the first message and the last `pinRecent` messages stay as the engine has them;
//   * an older tool result longer than `maxResultChars` keeps its head and tail and says what was cut and how to get
//     it again (the call's tool and input stay in the transcript); one that also holds an image stays whole;
//   * an older Read is replaced by a pointer when a later Read of the file holds all its lines (reads.ts),
//     or when the file was edited after it;
//   * an older tool input longer than `maxInputChars` (a Write's content, a long script) keeps its head and tail.
// A message left untouched is handed back as the engine's own object (its `handle`); one changed is rebuilt from its
// role, text and tool blocks.
// Credit: fast-jev-compaction, for the rebuilt messages here and the turn.complete trigger in register.ts.

export type Options = {
  pinRecent: number
  maxResultChars: number
  maxInputChars: number
  keepHead: number
  keepTail: number
}

export const DEFAULTS: Options = { pinRecent: 8, maxResultChars: 1500, maxInputChars: 2000, keepHead: 700, keepTail: 300 }

export type Stats = {
  messages: number
  charsBefore: number
  charsAfter: number
  resultsCut: number
  readsReplaced: number
  readsStale: number
  inputsCut: number
}

const json = (v: unknown) => {
  try { return JSON.stringify(v) ?? '' } catch { return '' }
}

export function size(m: SessionMessage): number {
  let n = m.text.length
  for (const u of m.toolUses) n += json(u.input).length + (u.text?.length ?? 0)
  for (const r of m.toolResults ?? []) n += r.text.length
  return n
}

export function describe(use: ToolUseSummary | undefined): string {
  if (!use) return 'a tool'
  const i = use.input
  const key = i.file_path ?? i.path ?? i.command ?? i.pattern ?? i.url ?? i.query ?? i.description
  const shown = typeof key === 'string' ? key.split('\n')[0]!.slice(0, 100) : ''
  return shown ? `${use.tool} (${shown})` : use.tool
}

function cut(text: string, o: Options, what: string): string {
  const removed = text.length - o.keepHead - o.keepTail
  return `${text.slice(0, o.keepHead)}\n[… local-compact: ${removed} characters cut from ${what}; ` +
    `repeat the call to see them …]\n${text.slice(text.length - o.keepTail)}`
}

// Whether a result holds an image besides its text. `ToolResultSummary` has no place for one, so a message rebuilt to cut
// the text would lose it. An MCP tool's record is the list of its content blocks; a notebook's has the cells and outputs.
function hasImage(r: ToolResultSummary): boolean {
  if (Array.isArray(r.result)) return r.result.some(block => block?.type === 'image')
  const cells = (r.result as { file?: { cells?: unknown } } | null | undefined)?.file?.cells
  return Array.isArray(cells) && cells.some(cell => Array.isArray(cell?.outputs) && cell.outputs.some((o: { image?: unknown } | null) => o?.image))
}

function cutInput(input: Record<string, unknown>, o: Options): Record<string, unknown> | null {
  let changed = false
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(input)) {
    if (typeof v === 'string' && v.length > o.maxInputChars) {
      out[k] = cut(v, o, `the field ${k}`)
      changed = true
    } else out[k] = v
  }
  return changed ? out : null
}

const editedPath = (u: ToolUseSummary): string | undefined => {
  if (u.tool !== 'Edit' && u.tool !== 'Write' && u.tool !== 'NotebookEdit') return undefined
  const path = u.input.file_path ?? u.input.notebook_path
  return typeof path === 'string' ? path : undefined
}

// Why an older Read is no longer worth keeping: `again`, a later Read of the file holds all its lines; `changed`, the
// file was edited after it. `again` wins, since the later read shows the current content.
function outdatedReads(messages: readonly SessionMessage[]): Map<string, 'again' | 'changed'> {
  const results = new Map<string, ToolResultSummary>()
  for (const m of messages) for (const r of m.toolResults ?? []) results.set(r.tool_use_id, r)
  const reads = new Map<string, { id: string; lines: Lines | null }[]>()
  const outdated = new Map<string, 'again' | 'changed'>()
  for (const m of messages)
    for (const u of m.toolUses) {
      const result = results.get(u.tool_use_id)
      if (!result || result.isError) continue                      // in flight or failed: read or changed nothing
      const edited = editedPath(u)
      if (edited !== undefined)
        for (const e of reads.get(edited) ?? []) if (!outdated.has(e.id)) outdated.set(e.id, 'changed')
      const path = u.input.file_path
      if (u.tool !== 'Read' || typeof path !== 'string') continue
      const lines = linesOf(u, result)
      const earlier = reads.get(path) ?? []
      for (const e of earlier) if (lines && e.lines && covers(lines, e.lines)) outdated.set(e.id, 'again')
      reads.set(path, [...earlier, { id: u.tool_use_id, lines }])
    }
  return outdated
}

export function prune(messages: readonly SessionMessage[], options: Partial<Options> = {}) {
  const o = { ...DEFAULTS, ...options }
  const uses = new Map<string, ToolUseSummary>()
  for (const m of messages)
    for (const u of m.toolUses) uses.set(u.tool_use_id, u)
  const outdated = outdatedReads(messages)
  const stats: Stats = { messages: messages.length, charsBefore: 0, charsAfter: 0, resultsCut: 0, readsReplaced: 0, readsStale: 0, inputsCut: 0 }
  const firstPinned = Math.max(1, messages.length - o.pinRecent)
  const out = messages.map((m, index) => {
    stats.charsBefore += size(m)
    if (index === 0 || index >= firstPinned) return m
    let changed = false
    const toolUses = m.toolUses.map(u => {
      const input = cutInput(u.input, o)
      if (!input) return u
      changed = true
      stats.inputsCut += 1
      const { result: _drop, ...rest } = u
      return { ...rest, input }
    })
    const toolResults = (m.toolResults ?? []).map((r): ToolResultSummary => {
      const use = uses.get(r.tool_use_id)
      const why = r.text.length > 200 ? outdated.get(r.tool_use_id) : undefined
      if (why) {
        changed = true
        if (why === 'again') stats.readsReplaced += 1
        else stats.readsStale += 1
        const what = why === 'again' ? 'the file was read again later in the conversation'
          : 'the file was changed later in the conversation, read it again for the current content'
        return { tool_use_id: r.tool_use_id, isError: r.isError, text: `[local-compact: old read of ${use?.input.file_path}; ${what}]` }
      }
      if (r.text.length > o.maxResultChars && !hasImage(r)) {
        changed = true
        stats.resultsCut += 1
        return { tool_use_id: r.tool_use_id, isError: r.isError, text: cut(r.text, o, `the result of ${describe(use)}`) }
      }
      return r
    })
    if (!changed) return m
    const rebuilt: SessionMessage = { role: m.role, text: m.text, toolUses }
    if (m.toolResults && m.toolResults.length) rebuilt.toolResults = toolResults
    return rebuilt
  })
  for (const m of out) stats.charsAfter += size(m)
  return { messages: out, stats }
}

// Opens the line that points to the handoff note. A line left by compacta-local, this plugin's Portuguese predecessor,
// is recognized too, so a conversation it compacted does not keep a stale pointer.
export const NOTE_MARKER = '[local-compact] Local compaction'
const NOTE_LINES = /\n*(?:\[local-compact\] Local compaction|\[compacta-local\] Compactação local)[^\n]*/g
export const stripNote = (text: string): string => text.replace(NOTE_LINES, '')

// A Markdown note written before every compaction, so nothing is lost even when rules cut the wrong thing.
// What the person typed, without the engine's wrappers: slash-command and local-command blocks, system reminders
// and this mod's own note marker. A message that was only those is no request.
const WRAPPERS = /<(command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat|system-reminder)>[\s\S]*?<\/\1>/g
function plainRequest(text: string): string {
  return stripNote(text.replace(WRAPPERS, '')).trim()
}

export function handoff(messages: readonly SessionMessage[], info: { when: string; cwd: string; trigger: string }): string {
  const asked = messages.filter(m => m.role === 'user' && !(m.toolResults?.length))
    .map(m => ({ ...m, text: plainRequest(m.text) })).filter(m => m.text)
  const said = messages.filter(m => m.role === 'assistant' && m.text.trim()).slice(-6)
  const files = new Set<string>()
  const commands: string[] = []
  for (const m of messages)
    for (const u of m.toolUses) {
      const p = editedPath(u)
      if (p !== undefined) files.add(p)
      if (u.tool === 'Bash') {
        const d = typeof u.input.description === 'string' ? u.input.description : ''
        const c = typeof u.input.command === 'string' ? u.input.command.split('\n')[0]!.slice(0, 160) : ''
        commands.push(d ? `${d} — \`${c}\`` : `\`${c}\``)
      }
    }
  const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)} […]` : t)
  return [
    `# Handoff note — ${info.when}`, '',
    `Folder: \`${info.cwd}\` · compaction: ${info.trigger} · ${messages.length} messages`, '',
    '## User requests (in order)', '',
    ...asked.map((m, i) => `${i + 1}. ${clip(m.text.trim(), 3000).replace(/\n/g, '\n   ')}`), '',
    '## Last assistant answers', '',
    ...said.map(m => `- ${clip(m.text.trim(), 2500).replace(/\n/g, '\n  ')}`), '',
    '## Changed files', '',
    ...(files.size ? [...files].map(f => `- \`${f}\``) : ['- (none)']), '',
    '## Last commands', '',
    ...(commands.length ? commands.slice(-40).map(c => `- ${c}`) : ['- (none)']), '',
  ].join('\n')
}

// The note's path is told to the model in a message of its own, after the first one when that is the person's plain text.
// The first message stays the engine's own object: rebuilt from its text, it would lose a pasted image.
export function withNote(messages: readonly SessionMessage[], note: string): SessionMessage[] {
  const first = messages[0]
  if (!first || first.role !== 'user' || first.toolResults?.length) return [...messages]
  // One marker only: a later compaction replaces the earlier note. Up to 0.3.0 it was inside the first message.
  const text = stripNote(first.text)
  const kept = text === first.text ? first : { role: first.role, text, toolUses: first.toolUses }
  return [kept, { role: 'user', text: note, toolUses: [] }, ...messages.slice(1).filter(m => !isNote(m))]
}

const isNote = (m: SessionMessage): boolean =>
  m.role === 'user' && !m.toolResults?.length && m.text.trim() !== '' && stripNote(m.text).trim() === ''
