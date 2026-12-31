/**
 * ATC's agent sidecar: one Node process for every agent session. Go writes an AgentOp per
 * line on stdin and routes each `{id, ev}` line from stdout to that session's chat. Claude
 * runs through the Agent SDK, Codex through `codex app-server`.
 */
import { createInterface } from 'node:readline';
import { Claude, claudeCatalog } from './claude.ts';
import { Codex, codexCatalog } from './codex.ts';
import { emit, listFiles, log } from './events.ts';
import type { AgentOp, Model, Provider } from './protocol.ts';

// One process runs every chat, so a crash ends them all; sidecar.log says why.
for (const event of ['uncaughtException', 'unhandledRejection'] as const) {
  process.on(event, (e) => {
    log('sidecar', event, String((e as Error)?.stack ?? e));
    process.exit(1);
  });
}

process.on('exit', (code) => log('sidecar exits with', code));
log('sidecar', process.pid, process.versions.bun ? `Bun ${process.versions.bun}` : `Node ${process.version}`);
setInterval(() => {
  const m = process.memoryUsage();
  log('health', { rssMB: m.rss >> 20, heapMB: m.heapUsed >> 20, sessions: sessions.size });
}, 5 * 60_000).unref();

const sessions = new Map<string, Claude | Codex>();
const oldNode = Number(process.versions.node.split('.')[0]) < 18;
/** Each provider's models, asked once per sidecar: starting a CLI to ask takes a second. */
const catalogs = new Map<Provider, Promise<Model[]>>();

/** The page asks for these every few seconds. */
const POLLED = new Set(['agents', 'agentChat', 'files']);

function run(op: AgentOp) {
  if (!POLLED.has(op.op)) log(op.id, 'op', op.op);
  if (op.op === 'catalog') {
    if (!catalogs.has(op.provider)) {
      const asked = op.provider === 'codex' ? codexCatalog(op) : claudeCatalog(op.id, op);
      catalogs.set(op.provider, asked.catch((e) => (catalogs.delete(op.provider), Promise.reject(e))));
    }
    catalogs.get(op.provider)!.then(
      (models) => (emit(op.id, { t: 'catalog', models }), emit(op.id, { t: 'exit' })),
      (e) => emit(op.id, { t: 'exit', message: String(e?.message ?? e) }),
    );
    return;
  }
  if (op.op === 'open') {
    if (oldNode) return emit(op.id, { t: 'exit', message: `Agent sessions need Node.js 18 or later; this is ${process.version}.` });
    sessions.set(op.id, op.provider === 'codex' ? new Codex(op.id, op) : new Claude(op.id, op));
    return;
  }
  const s = sessions.get(op.id);
  // A closed op for a gone session needs no answer; anything else would vanish unseen.
  if (!s) return void (op.op !== 'close' && emit(op.id, { t: 'error', message: 'This session has ended. Resume it to keep going.' }));
  switch (op.op) {
    case 'send':
      return s.send(op.text, op.images, op.priority);
    case 'interrupt':
      return s.interrupt();
    case 'btw':
      return s instanceof Claude ? s.btw(op.question) : emit(op.id, { t: 'btw', question: op.question, error: 'Codex has no /btw' });
    case 'stopTask':
      return s.stopTask(op.task);
    case 'answer':
      return s.answer(op.request, op.answer);
    case 'callResult':
      return s.calls.answer(op.call, { text: op.text, error: op.error });
    case 'mode':
      return s.mode(op.mode);
    case 'model':
      return s.model(op.model);
    case 'effort':
      return s.effort(op.effort);
    case 'rename':
      return s.rename(op.title);
    case 'rewind':
      return void s.rewind(op.to);
    case 'wake':
      // A Codex tab that can't load its thread says so on its next message.
      return void Promise.resolve(s.wake()).catch((e) => log(op.id, 'wake:', String(e?.message ?? e)));
    case 'sleep':
      return s.sleep();
    // The page asks again while it shows them, so a failed read is only logged.
    case 'agents':
      return void s.subagents().then(
        (agents) => emit(op.id, { t: 'agents', agents }),
        (e) => log(op.id, 'agents:', String(e?.message ?? e)),
      );
    case 'agentChat':
      return void s.agentChat(op.agent).then(
        (events) => emit(op.id, { t: 'agentChat', agent: op.agent, events }),
        (e) => log(op.id, 'agentChat:', String(e?.message ?? e)),
      );
    case 'files':
      return void listFiles(s.cwd).then(
        (files) => emit(op.id, { t: 'files', files }),
        (e) => log(op.id, 'files:', String(e)),
      );
    case 'close':
      sessions.delete(op.id);
      return void s.close();
  }
}

createInterface({ input: process.stdin })
  .on('line', (line) => {
    let op: AgentOp | undefined;
    try {
      op = JSON.parse(line) as AgentOp;
      run(op);
    } catch (e) {
      // Not the line: it can hold a prompt.
      log('bad op:', op?.op, op?.id, String((e as Error)?.stack ?? e));
      // A session that failed to open, or a catalog, waits on an exit; anything else hears an error.
      const message = String((e as Error)?.message ?? e);
      if (op?.id) emit(op.id, op.op === 'open' || op.op === 'catalog' ? { t: 'exit', message } : { t: 'error', message });
    }
  })
  // Go closes stdin when ATC quits.
  .on('close', () => {
    log('sidecar input closed');
    for (const s of sessions.values()) s.close();
    setTimeout(() => process.exit(0), 500);
  });
