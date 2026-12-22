import type { ToolResultSummary, ToolUseSummary } from 'claude-code'

// Which lines of a file a Read put in the conversation: 1-based, both ends included, `to: Infinity` for the file's end.
export type Lines = { from: number; to: number }

const WHOLE: Lines = { from: 1, to: Infinity }

type ReadRecord = {
  type?: unknown
  file?: { startLine?: unknown; numLines?: unknown; totalLines?: unknown; part?: unknown }
}

// A line of a Read's text: its number, then a tab.
const NUMBERED = /^ *(\d+)\t/gm

// null: unknown lines, or no content at all (an error, a "file unchanged" answer). Such a read replaces nothing and is
// not replaced. What was asked for (`offset`, `limit`) is never the source: a long file read whole comes back as its
// first page.
export function linesOf(use: ToolUseSummary, result: ToolResultSummary | undefined): Lines | null {
  if (!result || result.isError || use.input.pages !== undefined) return null
  const record = (result.result ?? use.result) as ReadRecord | undefined
  const file = record?.file
  if (record?.type === 'text' && typeof file?.startLine === 'number' && typeof file.numLines === 'number') {
    const isWhole = file.startLine <= 1 && typeof file.totalLines === 'number' && file.numLines >= file.totalLines
    return isWhole ? WHOLE : { from: file.startLine, to: file.startLine + file.numLines - 1 }
  }
  if (typeof record?.type === 'string' && record.type !== 'text') {
    const isWhole = record.type === 'image' || record.type === 'pdf' || (record.type === 'notebook' && !file?.part)
    return isWhole ? WHOLE : null
  }
  // No record: a subagent's transcript, or a message an earlier compaction rebuilt. Cutting keeps the text's head and
  // tail, so its first and last numbers still stand.
  const numbers = [...result.text.matchAll(NUMBERED)].map(m => Number(m[1]))
  return numbers.length ? { from: numbers[0]!, to: numbers[numbers.length - 1]! } : null
}

export const covers = (later: Lines, older: Lines): boolean => later.from <= older.from && later.to >= older.to
