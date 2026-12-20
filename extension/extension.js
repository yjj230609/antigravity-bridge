const vscode = require('vscode');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const AG_EXT_ID = 'google.google-antigravity';
const OUT_DIR = path.join(os.homedir(), '.antigravity-bridge');
const OUT_FILE = path.join(OUT_DIR, 'hub.json');
const CONTROL_TOKEN = crypto.randomUUID();

let controlServer = null;
let controlPort = null;
let timer = null;

async function readAntigravityInfo() {
  const ext = vscode.extensions.getExtension(AG_EXT_ID);
  if (!ext) {
    return { error: 'extension not installed: ' + AG_EXT_ID, updatedAt: new Date().toISOString() };
  }
  const exported = ext.isActive ? ext.exports : await ext.activate();
  const port = exported && typeof exported.port === 'number' ? exported.port : null;
  const csrfToken = exported && typeof exported.csrfToken === 'string' ? exported.csrfToken : null;
  return {
    port,
    csrfToken,
    controlPort,
    controlToken: CONTROL_TOKEN,
    updatedAt: new Date().toISOString(),
  };
}

function writeInfo(info) {
  try {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const tmp = OUT_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(info, null, 2));
    fs.renameSync(tmp, OUT_FILE);
  } catch (err) {
    console.error('[antigravity-bridge] write hub.json failed:', err);
  }
}

async function refresh() {
  try {
    const info = await readAntigravityInfo();
    writeInfo(info);
    return info;
  } catch (err) {
    const info = { error: String(err && err.stack || err), updatedAt: new Date().toISOString() };
    writeInfo(info);
    return info;
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 1024 * 1024) {
        reject(new Error('body too large'));
        req.destroy();
      }
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

function json(res, status, value) {
  const text = JSON.stringify(value);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
  });
  res.end(text);
}

async function handleControl(req, res) {
  if (req.headers['x-bridge-token'] !== CONTROL_TOKEN) {
    json(res, 403, { ok: false, error: 'bad bridge token' });
    return;
  }
  const url = new URL(req.url, 'http://127.0.0.1');
  if (req.method === 'GET' && url.pathname === '/health') {
    json(res, 200, { ok: true, controlPort });
    return;
  }
  if (req.method !== 'POST') {
    json(res, 405, { ok: false, error: 'POST only' });
    return;
  }
  let payload = {};
  try {
    payload = JSON.parse((await readBody(req)) || '{}');
  } catch (err) {
    json(res, 400, { ok: false, error: 'bad json: ' + String(err) });
    return;
  }
  try {
    if (url.pathname === '/open') {
      const id = typeof payload.cascadeId === 'string' ? payload.cascadeId : undefined;
      let opened = false;
      if (id) {
        try {
          await vscode.commands.executeCommand('antigravity.openConversation', id);
          opened = true;
        } catch (err) {
          console.warn('[antigravity-bridge] openConversation failed:', err);
        }
      }
      try {
        await vscode.commands.executeCommand('antigravity.panel.focus');
      } catch (err) {
        console.warn('[antigravity-bridge] panel.focus failed:', err);
      }
      json(res, 200, { ok: true, opened, cascadeId: id || null });
      return;
    }
    if (url.pathname === '/refresh') {
      json(res, 200, { ok: true, info: await refresh() });
      return;
    }
    json(res, 404, { ok: false, error: 'unknown endpoint' });
  } catch (err) {
    json(res, 500, { ok: false, error: String(err && err.stack || err) });
  }
}

function startControlServer() {
  return new Promise((resolve) => {
    controlServer = http.createServer((req, res) => {
      handleControl(req, res).catch((err) => {
        try { json(res, 500, { ok: false, error: String(err) }); } catch (_) { /* ignore */ }
      });
    });
    controlServer.on('error', (err) => {
      console.error('[antigravity-bridge] control server error:', err);
      resolve(null);
    });
    controlServer.listen(0, '127.0.0.1', () => {
      controlPort = controlServer.address().port;
      console.log('[antigravity-bridge] control server on 127.0.0.1:' + controlPort);
      resolve(controlPort);
    });
  });
}

async function activate(context) {
  await startControlServer();
  await refresh();

  timer = setInterval(() => { refresh(); }, 2000);
  context.subscriptions.push({ dispose: () => clearInterval(timer) });
  context.subscriptions.push({ dispose: () => { if (controlServer) controlServer.close(); } });
  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityBridge.refresh', async () => {
      const info = await refresh();
      vscode.window.showInformationMessage('Antigravity bridge: ' + (info.error || ('port ' + info.port)));
    })
  );
  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityBridge.status', async () => {
      const info = await refresh();
      vscode.window.showInformationMessage(JSON.stringify({ port: info.port, controlPort: info.controlPort, error: info.error || null }));
    })
  );
}

function deactivate() {
  if (timer) clearInterval(timer);
  if (controlServer) controlServer.close();
}

module.exports = { activate, deactivate };
