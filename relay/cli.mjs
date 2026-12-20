#!/usr/bin/env node
// Command-line access to the bridge relay mailbox.
//
//   node cli.mjs send <to> <text...> [--from <name>]
//   node cli.mjs read [--as <name>] [--peek]
//
// Used by agents that read the mailbox through a shell instead of an MCP
// client, and for manual checks.

import { PEERS, readMessages, sendMessage } from './store.mjs';

const argv = process.argv.slice(2);
const command = argv[0];

function takeOption(name, fallback) {
  const i = argv.indexOf(name);
  if (i < 0) return fallback;
  const val = argv[i + 1];
  argv.splice(i, 2);
  return val;
}

const fromOpt = takeOption('--from', process.env.RELAY_SELF || 'unknown');
const asOpt = takeOption('--as', process.env.RELAY_SELF || 'claude');
const peek = argv.includes('--peek');
if (peek) argv.splice(argv.indexOf('--peek'), 1);

function usage() {
  console.error('usage: cli.mjs send <to> <text...> [--from <name>]');
  console.error('       cli.mjs read [--as <name>] [--peek]');
  console.error('peers: ' + PEERS.join(', '));
  process.exit(2);
}

try {
  if (command === 'send') {
    const to = argv[1];
    const text = argv.slice(2).join(' ').trim();
    if (!to || !text) usage();
    const rec = sendMessage({ from: fromOpt, to, text });
    console.log(JSON.stringify({ ok: true, message: rec }, null, 2));
  } else if (command === 'read') {
    const res = readMessages(asOpt, { peek });
    console.log(JSON.stringify(res, null, 2));
  } else {
    usage();
  }
} catch (err) {
  console.error('ERROR: ' + String((err && err.message) || err));
  process.exit(1);
}
