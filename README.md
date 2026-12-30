# opencode-permission-modes

An [OpenCode](https://opencode.ai) plugin that adds per-session shell permission modes with a TUI selector, status indicator, and optional LLM-based auto review.

![Shell permission mode selector](assets/mode-selector.png)

## Modes

The plugin intercepts `shell` permission evaluations and applies the active mode for the current session:

| Mode | Behavior |
| --- | --- |
| `off` | Denies every shell command in the session. |
| `ask` | Prompts for approval before every shell command. |
| `allow` | Runs shell commands without prompting (explicit deny rules still apply). |
| `auto` | Uses an LLM reviewer (the session's current model, or the default model) to allow or deny each command. Falls back to `ask` if review fails or times out (45s). Default. |

### How mode resolution works

1. Checks the session's stored mode (`session/<sessionID>`).
2. If unset, walks up the `parentID` chain so sub-sessions inherit their parent session's mode.
3. Falls back to the configured `defaultMode` option (defaults to `auto`).
4. If resolution throws an error, falls back to `ask`.

## Features

- **Per-session persistence** via OpenCode plugin storage.
- **TUI status indicator** in `prompt.footer.status` showing `Shell: <mode>`, color-coded by mode (`off` error, `ask` warning, `allow` success, `auto` info).
- **Interactive picker** via:
  - Keybinding: `Ctrl+Alt+R`
  - Slash command: `/permissions` (alias: `/shell-mode`)
  - Command palette: **Shell permission mode**
- **RPC API** (`permission-modes`) exposing `get`, `set`, and the `changed` event for syncing state.

## Installation

### From GitHub (CLI)

```bash
opencode plugin add github:stbestichhh/opencode-permission-modes
```

### From `opencode.json` / `opencode.jsonc`

Add the plugin to your global (`~/.config/opencode/opencode.jsonc`) or project-level (`./opencode.jsonc` / `./.opencode/opencode.jsonc`) configuration:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "github:stbestichhh/opencode-permission-modes"
  ]
}
```

### Local plugin installation

Clone this repository into your project's `.opencode/plugins/` directory or reference the local path directly:

```bash
git clone https://github.com/stbestichhh/opencode-permission-modes.git .opencode/plugins/permission-modes
```

Or point to a local checkout in `opencode.jsonc`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "./path/to/opencode-permission-modes"
  ]
}
```

## Configuration

You can customize the default permission mode for new sessions with the `defaultMode` option (`"off"`, `"ask"`, `"allow"`, or `"auto"`):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "github:stbestichhh/opencode-permission-modes",
      "options": {
        "defaultMode": "ask"
      }
    }
  ]
}
```

## Auto Review Details

When a session is set to `auto`:

- Uses `ctx.experimental.generate.text` with the session's active model (falling back to `ctx.model.default()`).
- Sends the working directory, agent name, session title, most recent user prompt (truncated to 1,500 characters), and shell command(s) to the model.
- Allows routine development commands and denies dangerous, destructive, or uncertain commands.
- Enforces a 45-second timeout; any timeout, missing model, or unparseable response falls back to `ask`.

## Package Structure

- `src/index.ts` (`.`): Server plugin (`permission-modes`) handling storage, RPC handlers, mode inheritance, and the `permission` `evaluate` hook.
- `src/tui.tsx` (`./tui`): TUI plugin (`permission-modes.tui`) registering the picker dialog, keybinding, slash command, and footer status indicator.
- `src/rpc.ts` (`./rpc`): Shared RPC contract (`get`, `set`, `changed`) and mode validation helpers.

## Peer Dependencies

- `@opentui/core >= 0.8.0`
- `@opentui/solid >= 0.8.0`
- `solid-js >= 1.9.0`

## License

[MIT](LICENSE)
