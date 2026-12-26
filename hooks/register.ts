import type { EngineInterface as Engine, Register } from 'claude-code'

import { cleanup } from './cleanup'
import { handoff, NOTE_MARKER, prune, withNote } from './core'

// session.compact (manual /compact, the engine's threshold, a plugin): prune locally (core.ts) and hand the pruned
// conversation back with no summary. Falls back to the engine:
//   * gain under MIN_GAIN: the engine's own summary of the original, as without this plugin;
//   * still over FIT of the model's window, or where the engine would compact again at once: the engine summarizes the
//     pruned conversation (smaller, so cheaper);
//   * any error: the engine's own.
// A `precompute` (the engine preparing a summary ahead of time) passes through: it stays the fallback.
// Auto trigger: after a main-thread turn, when the context used reaches
// the `compactAt` option (% of the auto-compact window, 0 = off), ask for a compaction; the engine's own threshold stays as a safety net.
const MIN_GAIN = 0.15
const FIT = 0.5
const CHARS_PER_TOKEN = 3.5

const stamp = (ms: number) => {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

// Points the context must grow past the post-compaction level before the next automatic compaction.
const REGROW = 10

// Where the notes and logs go. With no home folder there is no fallback: a shared folder such as /tmp would let other
// users of the machine read them.
async function dataFolder($: Engine): Promise<string | undefined> {
  const home = (await $.env.get('HOME')) || (await $.env.get('USERPROFILE'))
  return home ? `${home}/.claude/local-compact` : undefined
}

type State = { atPercent: number; compacting: boolean; floor: number; floorPending: boolean; retries: number; diag: string[]; cleaned: boolean }

// Diagnostics: one line per main-thread turn end, in ~/.claude/local-compact/<session>/diag.log. A host that draws
// no transcript line for `$.ui.log` (the desktop app, a phone) still leaves this file, so a silent skip can be read.
async function trace($: Engine, st: State, line: string) {
  try {
    const root = await dataFolder($)
    if (!root) return
    st.diag.push(`${new Date(await $.clock.now()).toISOString()} ${line}`)
    if (st.diag.length > 300) st.diag.splice(0, st.diag.length - 300)
    await $.fs.write(`${root}/${await $.session.id()}/diag.log`, st.diag.join('\n') + '\n')
  } catch { /* diagnostics never break the hook */ }
}

function say($: Engine, text: string, timeoutMs: number) {
  try { $.ui.toast(text, { timeoutMs }) } catch { /* a surface with no toasts */ }
  try { $.ui.log(text) } catch { /* nor a log line */ }
}

// The context, and the window the engine's own compaction works with: the auto-compact window (`/autocompact`, or the
// account's default) when it is on and smaller than the model's, which is all `context.window` and `percent` know of.
// `summary` is a local estimate: no request.
async function usage($: Engine) {
  const { context } = await $.session.usage({ breakdown: 'summary' }).catch(() => $.session.usage())
  const auto = context.breakdown?.isAutoCompactEnabled ? context.breakdown : undefined
  const isSmaller = auto !== undefined && auto.rawMaxTokens > 0 && auto.rawMaxTokens < context.window
  return { context, window: isSmaller ? auto.rawMaxTokens : context.window, engineAt: auto?.autoCompactThreshold ?? Infinity }
}

type Used = { percent: number | undefined; of: string; how: string }

// Context used, in % of that window: from the tokens, else from the status line's figure (a host may leave either out),
// else unknown. `of` names the window when it is not the model's, since the status line then shows another percentage.
async function used($: Engine): Promise<Used> {
  const { context, window } = await usage($)
  const of = window < context.window ? ` of ${Math.round(window / 1000)}k` : ''
  if (typeof context.tokens === 'number' && window > 0)
    return { percent: Math.round((context.tokens / window) * 100), of, how: `tokens/${window}` }
  if (typeof context.percent === 'number')
    return { percent: Math.round((context.percent * context.window) / window), of, how: `percent, window ${window}` }
  return { percent: undefined, of, how: `no data (window ${window})` }
}

// `$.session.compact()` runs between turns in the terminal; a headless or SDK host (the desktop app, Remote Control)
// has none yet and compacts through the `/compact` command instead, which still runs this mod's session.compact hook.
async function compactOnce($: Engine, st: State): Promise<string> {
  try {
    await $.session.compact()                          // answers the whole conversation: never for the log
    return 'session.compact'
  } catch (err) {
    await trace($, st, `session.compact refused: ${String((err as Error)?.message ?? err)}; trying /compact`)
    await $.command.run({ command: 'compact' })
    return '/compact'
  }
}

async function compactNow($: Engine, st: State, percent: number, of: string): Promise<void> {
  st.compacting = true
  try {
    say($, `context at ${percent}%${of} (limit ${st.atPercent}%), compacting`, 8000)
    const how = await compactOnce($, st)
    st.retries = 0
    // Right after a compaction the usage still shows the last response's figure (the one compacted away) or none:
    // the floor is read at the next turn end, before deciding anything.
    st.floorPending = true
    await trace($, st, `compacted (${how}); the new level is read at the next turn end`)
  } catch (err) {
    // Both refused: a turn running (a queued message starts the next one at once), or a host's limit.
    await trace($, st, `compact refused: ${String((err as Error)?.message ?? err)}`)
    if (st.retries < 5) {
      st.retries += 1
      $.clock.after(15000 * st.retries, () => { void retry($, st) })
    }
  } finally {
    st.compacting = false
  }
}

async function retry($: Engine, st: State): Promise<void> {
  try {
    if (st.compacting) return
    const { percent, of } = await used($)
    await trace($, st, `retry: ${percent ?? '?'}%`)
    if (percent !== undefined && percent >= st.atPercent) await compactNow($, st, percent, of)
  } catch { /* the next turn end tries again */ }
}

async function onTurnEnd($: Engine, st: State, reason: string): Promise<void> {
  try {
    const { percent, of, how } = await used($)
    const surfaces = await $.session.surfaces().catch(() => [])
    const base = `turn.complete ${reason}: ${percent ?? '?'}% (${how}), limit ${st.atPercent}%, floor ${st.floor}, ` +
      `surfaces ${JSON.stringify(surfaces)}`
    if (percent === undefined) return void await trace($, st, `${base} → no percentage, nothing to do`)
    if (st.floorPending) {                              // the first figure after an automatic compaction
      st.floor = percent
      st.floorPending = false
      return void await trace($, st, `${base} → floor after the compaction: ${percent}%`)
    }
    if (percent < st.floor) st.floor = percent          // a later compaction (manual or the engine's) went lower
    if (percent < st.atPercent || (st.floor > 0 && percent < st.floor + REGROW)) return void await trace($, st, `${base} → below the limit`)
    // A `claude -p` run gives the answer of its last turn: a /compact after it would leave an empty one.
    if (await $.env.get('CLAUDE_CODE_ENTRYPOINT') === 'sdk-cli')
      return void await trace($, st, `${base} → left alone, a claude -p run`)
    await trace($, st, `${base} → compacting`)
    await compactNow($, st, percent, of)
  } catch (err) {
    await trace($, st, `error in turn.complete: ${String((err as Error)?.stack ?? err)}`)
  }
}

// Once per session, beside the turn and not in its way.
async function removeOldData($: Engine, st: State): Promise<void> {
  try {
    const root = await dataFolder($)
    if (!root || !await $.fs.exists(root)) return
    const files = { list: (path: string) => $.fs.list(path), remove: (path: string) => $.fs.remove(path) }
    const done = await cleanup(files, root, await $.session.id(), await $.clock.now())
    const { errors } = done
    if (done.files || done.folders || errors.length)
      await trace($, st, `cleanup: ${done.files} files and ${done.folders} folders removed` +
        (errors.length ? `; ${errors.length} errors, first: ${errors[0]}` : ''))
  } catch { /* the next session tries again */ }
}

export const register: Register = (on, options) => {
  // floor: context left right after the last automatic compaction. The conversation text stays whole, so it can sit
  // above the threshold; compacting again before it grows would find little to cut and fall back to the engine's summary.
  const st: State = {
    atPercent: typeof options.compactAt === 'number' ? options.compactAt : 50,
    compacting: false, floor: 0, floorPending: false, retries: 0, diag: [], cleaned: false,
  }

  on('turn.complete', async ($, e, next) => {
    const out = await next(e)
    if (e.agentId !== undefined) return out
    if (!st.cleaned) {
      st.cleaned = true
      void removeOldData($, st)
    }
    if (st.compacting || st.atPercent <= 0) return out
    await onTurnEnd($, st, e.reason)
    return out
  }).catch(async ($, e, next) => {
    await trace($, st, 'turn.complete: hook failed (catch)')
    return next(e)
  })

  on('session.compact', async ($, e, next) => {
    if (e.trigger === 'precompute') return next(e)
    const { messages, stats } = prune(e.messages)
    const gain = stats.charsBefore ? 1 - stats.charsAfter / stats.charsBefore : 0
    const now = await $.clock.now()
    const root = await dataFolder($)
    const cwd = await $.session.cwd()
    const path = `${root}/${await $.session.id()}/${stamp(now)}${e.agentId ? `-${e.agentId}` : ''}.md`
    let saved = root !== undefined
    if (saved)
      await $.fs.write(path, handoff(e.messages, { when: new Date(now).toISOString(), cwd, trigger: e.trigger }))
        .catch(() => { saved = false })
    const tag = `${stats.resultsCut} results cut, ${stats.readsReplaced} repeated reads, ` +
      `${stats.readsStale} outdated reads, ${stats.inputsCut} long inputs; −${Math.round(gain * 100)}%`
    if (gain < MIN_GAIN) {
      $.ui.toast(`${tag} — little gain, using Claude Code's summary`, { timeoutMs: 12000 })
      $.ui.log(`${tag}; note: ${saved ? path : 'not saved'}`)
      return next(e)
    }
    const note = `${NOTE_MARKER} (${new Date(now).toISOString()}): the conversation text was kept whole; ` +
      `old tool results were cut or replaced. ` +
      (saved ? `Handoff note with requests, files and commands: ${path}` : 'Handoff note not saved.')
    const kept = withNote(messages, note)
    const { context, engineAt } = await usage($)
    if (stats.charsAfter / CHARS_PER_TOKEN > Math.min(context.window * FIT, engineAt)) {
      $.ui.toast(`${tag} — still large, Claude Code summarizes the pruned version`, { timeoutMs: 12000 })
      $.ui.log(`${tag}; note: ${saved ? path : 'not saved'}`)
      return next({ ...e, messages: kept })
    }
    $.ui.toast(`${tag} — no summary, conversation kept`, { timeoutMs: 12000 })
    $.ui.log(`${tag}; ${stats.messages} messages; note: ${saved ? path : 'not saved'}`)
    return { messages: kept }
  }).catch(($, e, next) => next(e))
}
