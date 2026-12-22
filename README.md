# local-compact

A Claude Code plugin that makes room in a long conversation without calling a model:

- **[Cuts old tool output](#what-gets-cut):** files read, command results and long scripts, which fill most of the context.
- **Keeps the conversation:** what you and Claude wrote stays word for word.
- **[Saves a handoff note](#handoff-notes):** your requests, the changed files and the last commands, on your disk.
- **Costs nothing:** fixed rules on your machine, with no API key and no summary to wait for.

> Unofficial, not affiliated with Anthropic.

## Install

At the prompt of Claude Code in the terminal:

```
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
because the answer of the run would come back empty.

</details>

<details>
<summary><b>It does not seem to compact.</b></summary>

Look at `diag.log`, next to the [notes](#handoff-notes): it has one line per turn, with the context used and what was
decided. The desktop app shows fewer messages than the terminal, so there the file may be the only sign.

</details>

## What Gets Cut

The first message and the last 8 are never cut. In the others:

| What | Becomes |
| --- | --- |
| A tool result over 1,500 characters | Its start and end, and how much was cut |
| A tool input over 2,000 characters, such as the content of a new file | Its start and end |
| A file read, when all its lines were read again later | A pointer to the later read |
| A file read, when the file was edited later | A pointer that says to read it again |

Reading only part of a file does not discard an earlier read of more of it.

## Handoff Notes

Before each compaction, a note is saved in `~/.claude/local-compact/<session>/`, and the conversation gets a line that
points to it. Nothing leaves your machine.

The notes hold your requests and the first line of each command in plain text. Once per session, files older than 30 days
are deleted from the folders of the other sessions.

## Update and Uninstall

```bash
claude plugin update local-compact@local-compact
claude plugin uninstall local-compact@local-compact
```

The notes stay after uninstalling: delete `~/.claude/local-compact/` to remove them.

## Help

Found a bug? [Open an issue](https://github.com/rabeloivan/local-compact/issues/new).

## Acknowledgments

[fast-jev-compaction](https://github.com/tamaratran/fast-jev-compaction), MIT license, also keeps the conversation word for
word, and inspired how changed messages are rebuilt and the compaction at the end of a turn. It asks a model, through an API
key, which tool calls are still needed. local-compact follows fixed rules instead: free and predictable, but it cannot tell
whether an old result still matters.

## License

MIT. See [LICENSE](LICENSE).
