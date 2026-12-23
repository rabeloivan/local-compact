# local-compact

A Claude Code plugin that makes room in a long conversation without calling a model:

- **[Cuts old tool output](#what-gets-cut):** files read, command results and long scripts, which fill most of the context.
- **Keeps the conversation:** what you and Claude wrote stays word for word.
- **[Saves a handoff note](#handoff-notes):** your requests, Claude's last answers, the changed files and the last commands,
  on your disk.
- **Costs nothing:** fixed rules on your machine, with no API key and no summary to wait for.

> Unofficial, not affiliated with Anthropic.

## Install

At the prompt of Claude Code in the terminal:

```text
/plugin install local-compact --marketplace rabeloivan/local-compact
```

Answer `y` to add the marketplace, then choose where to install it.

It needs Claude Code 2.1.355 or newer, the version it is tested on.

<details>
<summary><b>Can I install it from a shell or from the desktop app?</b></summary>

Yes. From a shell:

```bash
claude plugin install local-compact --marketplace rabeloivan/local-compact
```

In the desktop app, click **+** next to the prompt box, then **Plugins** and **Add marketplace**, enter
`rabeloivan/local-compact`, and click **Add plugin**.

</details>

<details>
<summary><b>Why does the install warn that it may approve or rewrite tool calls?</b></summary>

Claude Code shows that when it could not check what a plugin's code does. local-compact acts only at the end of a turn and
on compaction. It never approves, blocks or changes a tool call: see [`hooks/register.ts`](hooks/register.ts).

</details>

## Usage

It works by itself: at the end of a turn, when half of the auto-compact window is used, it compacts. `/compact` uses it
too.

| Setting | Values |
| --- | --- |
| `compactAt` | Percentage of the auto-compact window that starts a compaction. `50` (default); `0` turns it off |

To change it, open `/config` or run `/plugin configure local-compact@local-compact`.

<details>
<summary><b>Which window is the percentage of?</b></summary>

The auto-compact window of Claude Code, the one `/autocompact` sets. With 400k, `50` compacts at 200k tokens, even if the
model takes 1M. The status line counts from the model's window, so it shows a lower percentage. With auto-compact off, the
model's window is used.

Claude Code compacts by itself a little before that window is full, so keep `compactAt` under 90 on 400k, under 80 on
200k and under 65 on 100k.

</details>

<details>
<summary><b>Does it replace Claude Code's own compaction?</b></summary>

It runs first. Claude Code's summary, which calls a model, is still used when:

- cutting would save less than 15%;
- after the cuts, the conversation still takes more than half of the model's window, or enough for Claude Code to compact
  again at once. Claude Code then summarizes the cut version, which is smaller.

Claude Code's automatic compaction also stays on, as a safety net.

</details>

<details>
<summary><b>It did not compact again, although the context is above the limit.</b></summary>

After an automatic compaction, it waits until the context grows 10 points. Sooner, there would be little to cut.

</details>

<details>
<summary><b>Does it work with <code>claude -p</code>?</b></summary>

Only when Claude Code itself compacts, or when the prompt is `/compact`. It does not compact at the end of a turn there,
because the answer of the run would come back empty. A `claude -p` started from inside the desktop app is not recognized as
one, so there it can still happen: set `compactAt` to `0` to avoid it.

</details>

<details>
<summary><b>It does not seem to compact.</b></summary>

Look at `diag.log`, next to the [notes](#handoff-notes): it has one line per turn, with the context used and what was
decided. The desktop app shows fewer messages than the terminal, so there the file may be the only sign.

</details>

## What Gets Cut

The first message and the last 8 are never cut. Tool calls and their results count as messages too, so the last 8 are the
last few steps, not your last 8 requests. In the others:

| What | Becomes |
| --- | --- |
| A tool result over 1,500 characters | Its start and end, and how much was cut |
| A tool input over 2,000 characters, such as the content of a new file | Its start and end |
| A file read, when all its lines were read again later | A pointer to the later read |
| A file read, when the file was edited later | A pointer that says to read it again |

Reading only part of a file does not discard an earlier read of more of it. A result with text and an image, such as a
notebook with plots, is not shortened, so the image is not lost.

## Handoff Notes

Before each compaction, a note is saved in `~/.claude/local-compact/<session>/`, and the conversation gets a line that
points to it. Nothing leaves your machine.

The notes are plain text: your requests, Claude's last 6 answers, the paths of the changed files and the first line of the
last 40 commands. Long requests and answers are shortened. Once per session, files older than 30 days are deleted from the
folders of the other sessions.

## Limits

- It cannot tell whether an old result still matters: it goes by size, age and later reads or edits. Claude can repeat the
  call to see what was cut.
- It checks the context only at the end of a turn, so a long turn can go past `compactAt` before anything happens.
- A conversation compacted many times has little left to cut. Claude Code's summary then takes over.

## Update and Uninstall

```bash
claude plugin update local-compact@local-compact
claude plugin uninstall local-compact@local-compact
```

Restart Claude Code after updating. The notes stay after uninstalling: delete `~/.claude/local-compact/` to remove them.

## Development

From a clone of the repository, try your copy in a session, run the tests and check the manifest:

```bash
claude --plugin-dir .
claude plugin test .
claude plugin validate . --profile directory
```

The first command can create `tsconfig.json` and `.claude-plugin/types/` in the clone: leave them out of your commits.

The rules for what is cut are in [`hooks/core.ts`](hooks/core.ts), and the calls to Claude Code in
[`hooks/register.ts`](hooks/register.ts).

## Help

Found a bug? [Open an issue](https://github.com/rabeloivan/local-compact/issues/new).

## Acknowledgments

[fast-jev-compaction](https://github.com/tamaratran/fast-jev-compaction), MIT license, also keeps the conversation word for
word, and inspired how changed messages are rebuilt and the compaction at the end of a turn. It asks a model, through an API
key, which tool calls are still needed. local-compact follows fixed rules instead: free and predictable, but it cannot tell
whether an old result still matters.

## License

MIT. See [LICENSE](LICENSE).
