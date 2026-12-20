# Antigravity Bridge (VS Code extension)

Companion extension for the [antigravity-bridge](https://github.com/yjj230609/antigravity-bridge) MCP bridge.

It reads the `port` and `csrfToken` exported by the `google.google-antigravity` extension, writes them to `~/.antigravity-bridge/hub.json` every 2 seconds, and exposes a loopback-only control server (token in `hub.json`) that lets the bridge focus a conversation in the Antigravity panel.

## Build and install

```sh
node build.js
code --install-extension antigravity-bridge-0.1.1.vsix --force
```

Reload the VS Code window after installing. Commands:

- `Antigravity Bridge: Refresh hub info`
- `Antigravity Bridge: Show status`

`hub.json` contains local tokens. Do not commit or share it.

## License

MIT
