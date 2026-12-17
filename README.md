# master-bar

One bar above the Claude Code prompt box, in the terminal and in the Desktop app:

- **Rings** for how full the context window is and how much of the 5-hour and 7-day usage limits you have used (green under 50%, amber under 80%, red above). In the Desktop app hover a ring for when the limit resets. In the terminal the rings are pie glyphs (○ ◔ ◑ ◕ ●).
- **Prompt cache**: `Cache warm · 37m left`, or `Cache cold`. The countdown is Claude Code's own expiry time for the cache (one hour after your last request on the 1-hour cache), re-read every 15 seconds.
- **Master prompt** (hotkey `m` when the bar has focus): rewrites the draft in your prompt box into a stronger, more ambitious prompt and puts it back in the box, unsent, so you can read it first. **Undo** (`u`) brings your draft back.

The bar reads Claude Code's own figures and makes no model calls. Only pressing Master prompt calls the model (Opus by default; change it with `/config`, under master-bar).

## Install

**Claude Desktop app (no terminal):** open the **Code** tab, click **+** next to the prompt box, then **Plugins**. Choose **Add marketplace**, paste

```
https://github.com/nryan7042-boop/master-bar
```

then **Add plugin** and pick **master-bar**. Start a new Code session.

**Terminal:** at the prompt of a Claude Code session

```
/plugin install master-bar --marketplace nryan7042-boop/master-bar
```

or from a shell

```
claude plugin install master-bar --marketplace nryan7042-boop/master-bar
```

Answer `y` to add the marketplace and pick the **user** scope: it then loads in the terminal and in the Desktop app's Code sessions.

To remove it: `claude plugin uninstall master-bar`, or turn it off under **+** → **Plugins**.
