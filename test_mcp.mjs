import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const doSend = process.argv.includes('--send');
const here = path.dirname(fileURLToPath(import.meta.url));

const srv = spawn(process.execPath, [path.join(here, 'mcp', 'server.mjs')], {
  cwd: process.cwd(),
  stdio: ['pipe', 'pipe', 'pipe'],
});
let out = '';
srv.stdout.setEncoding('utf8');
srv.stderr.setEncoding('utf8');
srv.stderr.on('data', d => { process.stderr.write('[srv] ' + d); });
srv.stdout.on('data', d => {
  out += d;
  for (const line of d.split('\n')) {
    if (!line.trim()) continue;
    try {
      const m = JSON.parse(line);
      if (m.method === 'notifications/claude/channel') console.log('CHANNEL>', JSON.stringify(m.params).slice(0, 500));
      else console.log('MSG>', line.slice(0, 1200));
    } catch { console.log('RAW>', line.slice(0, 500)); }
  }
});
const send = (obj) => srv.stdin.write(JSON.stringify(obj) + '\n');
const sleep = ms => new Promise(r => setTimeout(r, ms));

send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '0' } } });
send({ jsonrpc: '2.0', method: 'notifications/initialized' });
await sleep(500);
send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
await sleep(500);
send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'antigravity_status', arguments: {} } });
await sleep(3000);
send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'antigravity_get_messages', arguments: {} } });
await sleep(2000);
if (doSend) {
  send({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'antigravity_send', arguments: { text: '[MCP bridge test] Please reply with: bridge connected.' } } });
  await sleep(20000);
  send({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'antigravity_get_messages', arguments: {} } });
  await sleep(2000);
}
srv.kill();
console.log('=== done');
