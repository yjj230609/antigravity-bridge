# Antigravity Bridge

A local bridge between Claude Code (or any MCP client) and Google Antigravity, the VS Code-based coding agent. It lets an MCP client send messages into Antigravity's chat panel, read replies back into its own chat, and open or create conversations.

The project also includes a small multi-agent mailbox (`relay/`) so Antigravity, Claude Code, and Codex can exchange messages in both directions.

## Components

| Path | Purpose |
|---|---|
| `extension/` | Companion VS Code extension (`local.antigravity-bridge`). Reads the port and CSRF token from the Antigravity extension's exported hub handle and writes them to `~/.antigravity-bridge/hub.json` every 2 seconds. It also runs a loopback-only control server used to focus a conversation. |
| `mcp/server.mjs` | Zero-dependency MCP stdio server exposing `antigravity_status`, `antigravity_list_conversations`, `antigravity_new_conversation`, `antigravity_send`, `antigravity_get_messages`, and `antigravity_open`. |
| `relay/` | Local mailbox: `server.mjs` is an MCP stdio server, `cli.mjs` is a command-line client, `store.mjs` holds the shared queue. |
| `wrapper/` | Optional Windows launcher source (`claude_channel_wrapper.c`) that adds the Claude Code development-channel flag for this server before starting the real `claude` binary. |
| `test_mcp.mjs` | Manual read-only smoke test for the MCP server. |

## Requirements

- Windows with VS Code and the Google Antigravity extension installed.
- Node.js 18+.
- The Antigravity panel opened at least once in the VS Code window so its extension activates.

## Install

Build and install the companion extension:

```sh
node extension/build.js
code --install-extension extension/antigravity-bridge-0.1.1.vsix --force
```

Reload the VS Code window. With Antigravity active, `~/.antigravity-bridge/hub.json` should be created and refreshed every 2 seconds.

Then register the MCP server with your MCP client. For Claude Code, add a `.mcp.json` entry (use an absolute path on your machine):

```json
{
  "mcpServers": {
    "antigravity-bridge": {
      "command": "node",
      "args": ["C:/path/to/antigravity-bridge/mcp/server.mjs"]
    }
  }
}
```

Codex and other MCP clients can register the same command and script path through their own configuration. After changing MCP configuration, reload the client window so the `antigravity_*` tools become available.

## How it works

**Sending.** `antigravity_send` binds to the current conversation (or starts one with `StartCascade` when none is bound) and calls `SendUserCascadeMessage`, injecting the text as a user message into the Antigravity panel. It also calls the companion extension's `/open` control endpoint to focus that conversation. The message body uses the panel's own shape: `items: [{ text }]` plus `media: []`. The legacy `messageText` field is not accepted by current Antigravity builds.

**Reading replies.** `antigravity_get_messages` calls `GetCascadeTrajectorySteps { cascadeId, stepOffset: 0 }`, returns steps that appeared since the last read, and stores the read cursor as `lastReadStepCount` in `~/.antigravity-bridge/state.json`. With no new content it returns `No new messages from Antigravity`. Passing an explicit `step_offset` reads from that index without moving the cursor. Call it a few seconds after sending and repeat while the reply is still being generated.

The server also advertises `experimental: { "claude/channel": {} }` during `initialize` (protocol version `2025-03-26`). Clients that register the channel receive new steps live as `notifications/claude/channel` messages. In Claude Code, start the session with:

```sh
claude --dangerously-load-development-channels server:antigravity-bridge
```

**Model selection.** `GetCascadeModelConfigData` lists available models. The bridge prefers `claude-sonnet`, `gemini-*-flash-high`, `gemini-*-flash`, and `claude-opus` in that order. `SendUserCascadeMessage` needs `cascadeConfig.plannerConfig` with `planModel`, `requestedModel`, and `modelName`; the bridge builds this from the selected model config. Set `ANTIGRAVITY_BRIDGE_MODEL` to force a model id. Set `ANTIGRAVITY_BRIDGE_WORKSPACE` to a workspace URI to override the default current-directory workspace.

**State.** `~/.antigravity-bridge/state.json` stores the bound `cascadeId`, push cursor `lastStepCount`, read cursor `lastReadStepCount`, and model id.

## Relay (reverse direction)

`mcp/server.mjs` is initiated by the MCP client. Antigravity has no outbound tools, so `relay/` adds a local mailbox that any of the three participants can write to and read from. Identity comes from the `RELAY_SELF` environment variable and must be one of `claude`, `codex`, or `antigravity`.

| Participant | Connection |
|---|---|
| Antigravity | Register `relay/server.mjs` as an MCP server in its MCP config (`~/.gemini/config/mcp_config.json` on Windows) with `RELAY_SELF=antigravity`. |
| Codex | `codex mcp add bridge-relay --env RELAY_SELF=codex -- node relay/server.mjs` |
| Claude Code | Add a `bridge-relay` MCP entry with `RELAY_SELF=claude`, or use `node relay/cli.mjs read --as claude`. |

Tools: `send_message { to, text }` writes to the mailbox; `check_messages { peek? }` returns unread messages and advances the per-recipient cursor unless `peek` is true; `whoami` returns the identity. CLI usage:

```sh
node relay/cli.mjs send codex "Please review this." --from claude
node relay/cli.mjs read --as codex
```

Messages are appended to `~/.antigravity-bridge/relay.jsonl`; per-recipient cursors are stored in `relay-cursors.json`.

Antigravity loads MCP tools per conversation: after editing its MCP configuration, start a new conversation. The first `send_message` call may require approval in its panel.

## Optional channel wrapper

`wrapper/claude_channel_wrapper.c` launches a target executable with `--dangerously-load-development-channels server:antigravity-bridge` appended. It is optional and only useful if you want a launcher that always enables the channel for a session. Build it with your C compiler (for example `gcc -O2 -o claude-channel-wrapper.exe claude_channel_wrapper.c`) and invoke it as `claude-channel-wrapper <path-to-claude> [args...]`. The compiled binary is intentionally not included.

## Self-check

```sh
node test_mcp.mjs          # read-only: initialize, tools/list, status, get_messages
node test_mcp.mjs --send   # additionally sends one test message and prints channel notifications
```

## Limitations

- The companion extension reads the `port` and `csrfToken` exports of the Google Antigravity extension. This is an internal integration and can break when Antigravity changes its extension API or RPC methods.
- The bridge was built for Windows and uses `~/.antigravity-bridge` under the current user's home directory.
- `antigravity_send` injects text into the panel; the reply only appears for the caller when the client calls `antigravity_get_messages` or subscribes to the channel notifications.
- Antigravity may refuse to generate replies for some accounts or regions (for example an HTTP 403 from the planner); message injection and panel display still work in that case.

## Security

`~/.antigravity-bridge/hub.json` contains the local hub's `csrfToken`, the control port, and its `controlToken`. Treat it as a secret: do not commit it, share it, or sync it across machines. The bridge only listens on `127.0.0.1`. The companion extension does not read or write Antigravity's own credential store.

## License

MIT — see [LICENSE](LICENSE).
