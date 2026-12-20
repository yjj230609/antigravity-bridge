#!/usr/bin/env node
// Bridge relay (MCP stdio server, no external dependencies)
//
// Lets Antigravity hand a message to Claude Code or Codex, and lets each side
// drain its own inbox. Identity comes from RELAY_SELF, set per client in its
// MCP configuration (antigravity, claude, codex).

import { PEERS, readMessages, sendMessage } from './store.mjs';

const SELF = process.env.RELAY_SELF || '';
const VERSION = '0.1.0';

function log(...args) {
  process.stderr.write('[bridge-relay] ' + args.join(' ') + '\n');
}

function requireSelf() {
  if (!PEERS.includes(SELF)) {
    throw new Error(`RELAY_SELF must be one of ${PEERS.join(', ')} (got "${SELF}")`);
  }
  return SELF;
}

const TOOLS = [
  {
    name: 'send_message',
    description:
      'Send a message to another agent on this machine: claude (Claude Code) or codex (Codex). The message goes into a local mailbox and is read by the recipient with check_messages.',
    inputSchema: {
      type: 'object',
      properties: {
        to: { type: 'string', enum: PEERS, description: 'Recipient agent name.' },
        text: { type: 'string', description: 'Message text.' },
      },
      required: ['to', 'text'],
    },
  },
  {
    name: 'check_messages',
    description: 'Read messages addressed to this agent since the last read.',
    inputSchema: {
      type: 'object',
      properties: {
        peek: { type: 'boolean', description: 'When true, return messages without advancing the read cursor.' },
      },
    },
  },
  {
    name: 'whoami',
    description: 'Return the relay identity of this agent.',
    inputSchema: { type: 'object', properties: {} },
  },
];

async function callTool(name, args) {
  if (name === 'send_message') {
    const self = requireSelf();
    const rec = sendMessage({ from: self, to: args.to, text: args.text });
    return { content: [{ type: 'text', text: JSON.stringify({ ok: true, message: rec }, null, 2) }] };
  }
  if (name === 'check_messages') {
    const self = requireSelf();
    const res = readMessages(self, { peek: args.peek === true });
    return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
  }
  if (name === 'whoami') {
    return { content: [{ type: 'text', text: JSON.stringify({ self: SELF || null, peers: PEERS }) }] };
  }
  throw new Error('unknown tool: ' + name);
}

let buffer = '';

function reply(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
}

function replyError(id, code, message) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n');
}

async function handleMessage(msg) {
  const { id, method, params } = msg || {};
  if (method === 'initialize') {
    reply(id, {
      protocolVersion: '2025-03-26',
      capabilities: { tools: {} },
      serverInfo: { name: 'bridge-relay', version: VERSION },
      instructions:
        'Local agent relay. Use send_message to deliver text to claude (Claude Code) or codex (Codex); ' +
        'use check_messages to read messages addressed to this agent. Identity comes from RELAY_SELF.',
    });
    return;
  }
  if (method === 'notifications/initialized') return;
  if (method === 'ping') {
    reply(id, {});
    return;
  }
  if (method === 'tools/list') {
    reply(id, { tools: TOOLS });
    return;
  }
  if (method === 'tools/call') {
    const name = params && params.name;
    const args = (params && params.arguments) || {};
    try {
      reply(id, await callTool(name, args));
    } catch (err) {
      reply(id, { content: [{ type: 'text', text: 'ERROR: ' + String((err && err.stack) || err) }], isError: true });
    }
    return;
  }
  if (id !== undefined) replyError(id, -32601, 'method not found: ' + method);
}

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      log('bad json', line.slice(0, 200));
      continue;
    }
    handleMessage(msg).catch((err) => log('handler error', err));
  }
});

log('started; self=' + (SELF || '(unset)'));
