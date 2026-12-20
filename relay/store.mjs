// Shared mailbox for the Antigravity relay.
//
// Messages are appended to ~/.antigravity-bridge/relay.jsonl as one JSON
// record per line. Each agent drains its own inbox by recipient name and keeps
// a per-recipient cursor in ~/.antigravity-bridge/relay-cursors.json. The
// cursor is a plain message count, which is enough because the queue is
// append-only and recipients never change.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BRIDGE_DIR = path.join(os.homedir(), '.antigravity-bridge');
const QUEUE_FILE = path.join(BRIDGE_DIR, 'relay.jsonl');
const CURSOR_FILE = path.join(BRIDGE_DIR, 'relay-cursors.json');

export const PEERS = ['claude', 'codex', 'antigravity'];

function ensureDir() {
  fs.mkdirSync(BRIDGE_DIR, { recursive: true });
}

function readQueue() {
  if (!fs.existsSync(QUEUE_FILE)) return [];
  const text = fs.readFileSync(QUEUE_FILE, 'utf8');
  const out = [];
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try {
      const rec = JSON.parse(t);
      if (rec && rec.to && rec.text) out.push(rec);
    } catch {
      // Skip a torn line; the rest of the queue stays usable.
    }
  }
  return out;
}

function readCursors() {
  try {
    return JSON.parse(fs.readFileSync(CURSOR_FILE, 'utf8')) || {};
  } catch {
    return {};
  }
}

function writeCursors(cursors) {
  ensureDir();
  fs.writeFileSync(CURSOR_FILE, JSON.stringify(cursors, null, 2), 'utf8');
}

export function sendMessage({ from, to, text }) {
  if (!PEERS.includes(to)) throw new Error(`unknown recipient "${to}" (use ${PEERS.join(', ')})`);
  if (typeof text !== 'string' || !text.trim()) throw new Error('text is required');
  ensureDir();
  const rec = {
    id: Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8),
    ts: new Date().toISOString(),
    from: from || 'unknown',
    to,
    text,
  };
  fs.appendFileSync(QUEUE_FILE, JSON.stringify(rec) + '\n', 'utf8');
  return rec;
}

export function readMessages(self, { peek = false } = {}) {
  if (!PEERS.includes(self)) throw new Error(`unknown recipient "${self}" (use ${PEERS.join(', ')})`);
  const inbox = readQueue().filter((m) => m.to === self);
  const cursors = readCursors();
  let seen = Number.isInteger(cursors[self]) ? cursors[self] : 0;
  if (seen < 0 || seen > inbox.length) seen = 0;
  const messages = inbox.slice(seen);
  if (!peek && messages.length) {
    cursors[self] = inbox.length;
    writeCursors(cursors);
  }
  return { self, total: inbox.length, unread: messages.length, messages };
}
