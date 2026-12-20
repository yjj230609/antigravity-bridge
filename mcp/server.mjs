#!/usr/bin/env node
// Antigravity ⇄ Claude Code bridge (MCP stdio server, no external dependencies)
//
// Sends messages into the Antigravity chat panel through the local language
// server hub and polls conversation steps. Replies are read in this chat with
// antigravity_get_messages; sessions that register Claude Code channels also
// receive the same steps as `notifications/claude/channel` notifications.

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const BRIDGE_DIR = path.join(os.homedir(), '.antigravity-bridge');
const HUB_FILE = path.join(BRIDGE_DIR, 'hub.json');
const STATE_FILE = path.join(BRIDGE_DIR, 'state.json');
const SERVICE = 'exa.language_server_pb.LanguageServerService';
const DEFAULT_MODEL_HINTS = [/claude-sonnet/i, /gemini-.*flash-high/i, /gemini-.*flash/i, /claude-opus/i];

const TOOLS = [
  {
    name: 'antigravity_status',
    description: 'Show the Antigravity bridge status: hub port, bound conversation, model and conversation list.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'antigravity_list_conversations',
    description: 'List Antigravity conversations known to the local hub.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'antigravity_new_conversation',
    description: 'Create a new Antigravity conversation, open it in the Antigravity panel and bind the bridge to it.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'antigravity_send',
    description:
      'Send a message into the Antigravity chat panel. The text is injected as a user message and Antigravity answers in its own panel. Call antigravity_get_messages after sending to read the reply into this chat.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Message text to send to Antigravity.' },
        cascade_id: { type: 'string', description: 'Optional conversation id. Defaults to the bound conversation, creating one if needed.' },
      },
      required: ['text'],
    },
  },
  {
    name: 'antigravity_get_messages',
    description:
      'Read new conversation steps from Antigravity since the last read. Without step_offset only unseen steps are returned.',
    inputSchema: {
      type: 'object',
      properties: {
        cascade_id: { type: 'string', description: 'Conversation id. Defaults to the bound conversation.' },
        step_offset: { type: 'number', description: 'Explicit start step index; when given, the read cursor is left unchanged.' },
      },
    },
  },
  {
    name: 'antigravity_open',
    description: 'Open/focus an Antigravity conversation in the chat panel.',
    inputSchema: {
      type: 'object',
      properties: {
        cascade_id: { type: 'string', description: 'Conversation id. Defaults to the bound conversation.' },
      },
    },
  },
];

function log(...args) {
  process.stderr.write('[antigravity-bridge] ' + args.map(String).join(' ') + '\n');
}

function readHub() {
  try {
    return JSON.parse(fs.readFileSync(HUB_FILE, 'utf8'));
  } catch (err) {
    throw new Error('cannot read ' + HUB_FILE + ': ' + String(err));
  }
}

function readState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    return {
      cascadeId: s.cascadeId || null,
      lastStepCount: s.lastStepCount || 0,
      lastReadStepCount: s.lastReadStepCount || 0,
      modelId: s.modelId || null,
    };
  } catch {
    return { cascadeId: null, lastStepCount: 0, lastReadStepCount: 0, modelId: null };
  }
}

function writeState(state) {
  try {
    fs.mkdirSync(BRIDGE_DIR, { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
  } catch (err) {
    log('write state failed', err);
  }
}

function postRpc(method, body, timeoutMs = 30000) {
  const hub = readHub();
  if (!hub.port || !hub.csrfToken) {
    return Promise.reject(
      new Error('hub.json has no port/csrfToken; is the Antigravity Bridge extension active? ' + JSON.stringify(hub))
    );
  }
  const payload = JSON.stringify(body || {});
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: hub.port,
        path: '/' + SERVICE + '/' + method,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
          'connect-protocol-version': '1',
          'x-codeium-csrf-token': hub.csrfToken,
        },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          text += chunk;
        });
        res.on('end', () => {
          let parsed;
          try {
            parsed = text ? JSON.parse(text) : {};
          } catch {
            parsed = { raw: text };
          }
          if (res.statusCode !== 200) {
            reject(new Error('RPC ' + method + ' HTTP ' + res.statusCode + ': ' + text.slice(0, 1000)));
          } else {
            resolve(parsed);
          }
        });
      }
    );
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('RPC ' + method + ' timeout')));
    req.end(payload);
  });
}

function postControl(endpoint, body) {
  const hub = readHub();
  if (!hub.controlPort || !hub.controlToken) return Promise.resolve({ ok: false, error: 'no control server' });
  const payload = JSON.stringify(body || {});
  return new Promise((resolve) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: hub.controlPort,
        path: endpoint,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
          'x-bridge-token': hub.controlToken,
        },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          text += chunk;
        });
        res.on('end', () => {
          try {
            resolve(JSON.parse(text || '{}'));
          } catch {
            resolve({ ok: res.statusCode === 200, raw: text });
          }
        });
      }
    );
    req.on('error', (err) => resolve({ ok: false, error: String(err) }));
    req.setTimeout(5000, () => {
      req.destroy();
      resolve({ ok: false, error: 'control timeout' });
    });
    req.end(payload);
  });
}

function timestampOf(summary) {
  const candidates = [
    summary.lastModifiedTime,
    summary.lastModified,
    summary.modifiedTime,
    summary.updateTime,
    summary.updatedAt,
    summary.createTime,
    summary.createdAt,
  ];
  for (const value of candidates) {
    if (typeof value === 'string') {
      const ms = Date.parse(value);
      if (!Number.isNaN(ms)) return ms;
    }
    if (typeof value === 'number' && value > 0) return value;
  }
  return 0;
}

async function listConversations() {
  const res = await postRpc('GetAllCascadeTrajectories', {});
  const summaries = res.trajectorySummaries || {};
  return Object.entries(summaries).map(([id, summary]) => ({ id, summary }));
}

let modelCache = { at: 0, configs: [] };

async function getModelConfigs(force = false) {
  if (!force && modelCache.configs.length && Date.now() - modelCache.at < 5 * 60 * 1000) {
    return modelCache.configs;
  }
  const res = await postRpc('GetCascadeModelConfigData', {});
  const configs = (res.clientModelConfigs || []).filter((c) => c && c.modelOrAlias && c.modelOrAlias.model);
  modelCache = { at: Date.now(), configs };
  return configs;
}

function pickModel(configs, preferred) {
  const usable = configs.filter((c) => !/disabled/i.test(c.modelId || ''));
  if (preferred) {
    const hit = usable.find((c) => c.modelId === preferred) || usable.find((c) => (c.modelId || '').includes(preferred));
    if (hit) return hit;
  }
  for (const hint of DEFAULT_MODEL_HINTS) {
    const hit = usable.find((c) => hint.test(c.modelId || ''));
    if (hit) return hit;
  }
  return usable[0] || configs[0];
}

function workspaceUri() {
  const override = process.env.ANTIGRAVITY_BRIDGE_WORKSPACE;
  if (override) return override;
  try {
    return pathToFileURL(process.cwd()).href;
  } catch {
    return undefined;
  }
}

async function createCascade(preferredModelId) {
  const configs = await getModelConfigs();
  const cfg = pickModel(configs, preferredModelId || process.env.ANTIGRAVITY_BRIDGE_MODEL);
  if (!cfg) throw new Error('no Antigravity models available');
  const model = cfg.modelOrAlias.model;
  const started = await postRpc('StartCascade', {
    source: 'CORTEX_TRAJECTORY_SOURCE_INTERACTIVE_CASCADE',
    trajectoryType: 'CORTEX_TRAJECTORY_TYPE_INTERACTIVE_CASCADE',
    workspaceUris: [workspaceUri()].filter(Boolean),
    requestedModel: model,
  });
  if (!started.cascadeId) throw new Error('StartCascade returned no cascade id: ' + JSON.stringify(started));
  return { cascadeId: started.cascadeId, modelId: cfg.modelId, model };
}

function cascadeConfigFor(cfg) {
  if (!cfg) return undefined;
  const model = cfg.modelOrAlias.model;
  return {
    plannerConfig: {
      planModel: model,
      requestedModel: { model },
      modelName: cfg.modelId,
      conversational: {},
    },
  };
}

async function resolveCascadeId(explicit, { create = false } = {}) {
  if (explicit) return { cascadeId: explicit, created: false };
  const state = readState();
  if (state.cascadeId) return { cascadeId: state.cascadeId, created: false };
  if (!create) throw new Error('no Antigravity conversation bound yet; call antigravity_new_conversation or antigravity_send');
  const cfg = pickModel(await getModelConfigs(), process.env.ANTIGRAVITY_BRIDGE_MODEL);
  const fresh = await createCascade(cfg && cfg.modelId);
  return { cascadeId: fresh.cascadeId, created: true, model: cfg, modelId: fresh.modelId };
}

function extractStepText(step) {
  if (!step || typeof step !== 'object') return '';
  const type = step.type || '';
  if (type === 'CORTEX_STEP_TYPE_ERROR_MESSAGE') {
    const e = (step.errorMessage && step.errorMessage.error) || {};
    const detail = e.userErrorMessage || e.shortError || e.modelErrorMessage || 'Antigravity returned an error';
    return '⚠️ ' + detail;
  }
  const parts = [];
  const push = (s) => {
    if (typeof s === 'string') {
      const t = s.trim();
      if (t && !parts.includes(t)) parts.push(t);
    }
  };
  const pr = step.plannerResponse;
  if (pr) {
    push(pr.response);
    push(pr.thinking);
    push(pr.modifiedResponse);
  }
  const ui = step.userInput;
  if (ui) {
    if (typeof ui === 'string') push(ui);
    else {
      if (Array.isArray(ui.items)) for (const item of ui.items) push(item && item.text);
      push(ui.userResponse);
      push(ui.userInput);
    }
  }
  if (step.generic && typeof step.generic === 'object') push(step.generic.output);
  return parts.join('\n');
}

export function extractStepTexts(steps) {
  return (steps || []).map((step, index) => ({ index, type: step.type || '', text: extractStepText(step), raw: step }));
}

let bound = readState();
let pollTimer = null;
let polling = false;

function pushChannel(text, cascadeId, type) {
  const content = type ? `[${type}] ${text}` : text;
  send({
    jsonrpc: '2.0',
    method: 'notifications/claude/channel',
    params: {
      content,
      source: 'antigravity',
      thread: cascadeId || bound.cascadeId || 'antigravity',
    },
  });
}

async function pollOnce({ push = true } = {}) {
  if (polling || !bound.cascadeId) return;
  polling = true;
  try {
    const res = await postRpc('GetCascadeTrajectorySteps', { cascadeId: bound.cascadeId, stepOffset: 0 });
    const steps = res.steps || [];
    if (steps.length < (bound.lastStepCount || 0)) {
      bound.lastStepCount = 0;
      if ((bound.lastReadStepCount || 0) > steps.length) bound.lastReadStepCount = steps.length;
      writeState(bound);
    }
    if (steps.length > (bound.lastStepCount || 0)) {
      const fresh = steps.slice(bound.lastStepCount || 0);
      bound.lastStepCount = steps.length;
      writeState(bound);
      if (push) {
        for (const item of extractStepTexts(fresh)) {
          if (item.text) pushChannel(item.text, bound.cascadeId, item.type.replace(/^CORTEX_STEP_TYPE_/, '').toLowerCase());
        }
      }
    }
  } catch (err) {
    log('poll failed:', err.message || err);
  } finally {
    polling = false;
  }
}

function startPolling() {
  if (pollTimer) return;
  pollTimer = setInterval(() => {
    pollOnce().catch(() => {});
  }, 2000);
  pollTimer.unref?.();
}

async function toolStatus() {
  const hub = readHub();
  const state = readState();
  let conversations = null;
  let models = null;
  let error = null;
  try {
    conversations = await listConversations();
  } catch (err) {
    error = String(err.message || err);
  }
  try {
    models = (await getModelConfigs()).map((c) => ({ modelId: c.modelId, model: c.modelOrAlias.model }));
  } catch {
    /* model list is informational */
  }
  return {
    hub: { port: hub.port, controlPort: hub.controlPort, updatedAt: hub.updatedAt, error: hub.error || null },
    bound: state,
    models,
    conversations: conversations && conversations.map((c) => ({ id: c.id, summary: c.summary })),
    error,
  };
}

async function sendMessage(text, explicitCascade) {
  const resolved = await resolveCascadeId(explicitCascade, { create: true });
  const cascadeId = resolved.cascadeId;
  const cfg =
    resolved.model ||
    pickModel(await getModelConfigs(), process.env.ANTIGRAVITY_BRIDGE_MODEL) ||
    null;

  const beforeRes = await postRpc('GetCascadeTrajectorySteps', { cascadeId, stepOffset: 0 });
  const before = (beforeRes.steps || []).length;

  bound = { cascadeId, lastStepCount: before, lastReadStepCount: before, modelId: cfg && cfg.modelId };
  writeState(bound);

  const openResult = await postControl('/open', { cascadeId });
  const result = await postRpc('SendUserCascadeMessage', {
    cascadeId,
    items: [{ text }],
    media: [],
    cascadeConfig: cascadeConfigFor(cfg),
  });
  startPolling();
  pollOnce().catch(() => {});

  return { cascadeId, created: resolved.created, modelId: cfg && cfg.modelId, open: openResult, result };
}

async function callTool(name, args) {
  switch (name) {
    case 'antigravity_status':
      return { content: [{ type: 'text', text: JSON.stringify(await toolStatus(), null, 2) }] };
    case 'antigravity_list_conversations': {
      const list = await listConversations();
      return { content: [{ type: 'text', text: JSON.stringify(list, null, 2).slice(0, 20000) }] };
    }
    case 'antigravity_new_conversation': {
      const cfg = pickModel(await getModelConfigs(), process.env.ANTIGRAVITY_BRIDGE_MODEL);
      const fresh = await createCascade(cfg && cfg.modelId);
      bound = { cascadeId: fresh.cascadeId, lastStepCount: 0, lastReadStepCount: 0, modelId: fresh.modelId };
      writeState(bound);
      const open = await postControl('/open', { cascadeId: fresh.cascadeId });
      startPolling();
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, ...fresh, open }, null, 2) }],
      };
    }
    case 'antigravity_send': {
      if (!args || typeof args.text !== 'string' || !args.text.trim()) throw new Error('text is required');
      const info = await sendMessage(args.text, args.cascade_id);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              { ok: true, ...info, note: 'message injected into the Antigravity chat panel; call antigravity_get_messages to read the reply' },
              null,
              2
            ),
          },
        ],
      };
    }
    case 'antigravity_get_messages': {
      const resolved = await resolveCascadeId(args && args.cascade_id);
      const explicit =
        args && Number.isFinite(args.step_offset) ? Math.max(0, Math.floor(args.step_offset)) : null;
      const isBound = !bound.cascadeId || resolved.cascadeId === bound.cascadeId;
      const offset = explicit !== null ? explicit : isBound ? bound.lastReadStepCount || 0 : 0;
      const res = await postRpc('GetCascadeTrajectorySteps', { cascadeId: resolved.cascadeId, stepOffset: 0 });
      const all = res.steps || [];
      const steps = all.slice(Math.min(offset, all.length));
      const parsed = extractStepTexts(steps);
      if (explicit === null && isBound) {
        bound.lastReadStepCount = all.length;
        if (all.length > (bound.lastStepCount || 0)) bound.lastStepCount = all.length;
        writeState(bound);
      }
      const body = {
        cascadeId: resolved.cascadeId,
        newCount: steps.length,
        totalCount: all.length,
        steps: parsed.map((p) => ({
          index: offset + p.index,
          type: p.type,
          text: p.text,
          raw: p.text ? undefined : p.raw,
        })),
      };
      return {
        content: [
          {
            type: 'text',
            text:
              steps.length === 0
                ? `No new messages from Antigravity (${all.length} steps in the conversation).`
                : JSON.stringify(body, null, 2).slice(0, 30000),
          },
        ],
      };
    }
    case 'antigravity_open': {
      const resolved = await resolveCascadeId(args && args.cascade_id);
      const result = await postControl('/open', { cascadeId: resolved.cascadeId });
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    }
    default:
      throw new Error('unknown tool: ' + name);
  }
}

let buffer = '';

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

function reply(id, result) {
  send({ jsonrpc: '2.0', id, result });
}

function replyError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

async function handleMessage(msg) {
  const { id, method, params } = msg;
  if (method === 'initialize') {
    reply(id, {
      // Claude Code only accepts unsolicited channel notifications from a
      // pre-2025-06-18 protocol era; gossip negotiates 2025-03-26 as well.
      protocolVersion: '2025-03-26',
      capabilities: { tools: {}, experimental: { 'claude/channel': {} } },
      serverInfo: { name: 'antigravity-bridge', version: '0.3.0' },
      instructions:
        'Antigravity is a Google coding agent running in its own VS Code panel on this machine. ' +
        'Use antigravity_send to put a message into its chat panel; it answers there. After sending, ' +
        'wait a few seconds and call antigravity_get_messages, repeating while the reply is still ' +
        'being generated, so the answer appears in this chat. antigravity_status shows hub state; ' +
        'antigravity_new_conversation starts a fresh conversation.',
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

log('started; hub file', HUB_FILE);
if (bound.cascadeId) startPolling();
