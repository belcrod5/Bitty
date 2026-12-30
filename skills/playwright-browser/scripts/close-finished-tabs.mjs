#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { documentIdentity, validHost, validTask } from '../extension/tabs.mjs';

// Runs as a single tool call inside the official MCP server.
async function closeFinished(page, { finished, started, session, reviewed }, documentIdentity) {
  const emptyOnly = finished[0] === '--empty-bootstrap';
  const context = page.context();
  const pages = context.pages();
  async function identity(tab, checkEdits = false) {
    if (tab.frames().length !== 1) return null;
    if (pages.length === 1 && tab.url() === 'about:blank') {
      // Resume with no unique match navigates the extension connect page to a fresh blank.
      return tab.evaluate(({ started, session, reviewed }) => {
        const entries = navigation.entries();
        const previous = entries[0]?.url;
        if (opener || location.href !== 'about:blank' || document.readyState !== 'complete' ||
            document.documentElement.innerHTML !== '<head></head><body></body>') return null;
        // Some disconnected blanks have no surviving connection history. Only a
        // companion-reviewed singleton can use this path, never a fresh fallback.
        if (reviewed && history.length === 1 && entries.length === 0 && performance.timeOrigin < started &&
            !document.referrer && !window.name && !history.state && !window.onbeforeunload) return '--empty-bootstrap';
        if (history.length !== 2 || entries.length !== 2 ||
            previous?.split('?')[0] !== 'chrome-extension://mmlmfjhmonkocbjadbfplnigmagldckm/connect.html' ||
            new URL(previous).searchParams.get('tabGroupTitle') !== session) return null;
        if (performance.timeOrigin >= started) return 'bootstrap';
        return '--empty-bootstrap';
      }, { started, session, reviewed });
    }
    if (emptyOnly || !/^https?:\/\//.test(tab.url())) return null;
    return tab.evaluate(documentIdentity, checkEdits);
  }

  const urls = pages.map(tab => tab.url());
  const ids = await Promise.all(pages.map(tab => identity(tab)));
  let closed = 0;
  for (const [index, tab] of pages.entries()) {
    const id = ids[index];
    if (id !== 'bootstrap' && !finished.includes(id)) continue;
    if (ids.indexOf(id) !== ids.lastIndexOf(id)) continue;
    if (await identity(tab, true) !== id || tab.url() !== urls[index]) break;
    const remaining = context.pages();
    if (remaining.length !== pages.length - closed || !remaining.includes(tab) || remaining.some(other => !pages.includes(other))) break;
    tab.once('dialog', dialog => dialog.dismiss().catch(() => {}));
    await Promise.all([tab.waitForEvent('close', { timeout: 3000 }), tab.close({ runBeforeUnload: true })]);
    if (context.pages().includes(tab)) throw new Error('Unverified close');
    if (id === 'bootstrap') return { closed: 0, bootstrapClosed: true };
    closed++;
  }
  return { closed, bootstrapClosed: false };
}

async function resume(cli, profile, session, finished, reviewed = false) {
  const { HOME, PATH, PLAYWRIGHT_MCP_EXTENSION_TOKEN } = process.env;
  if (!PLAYWRIGHT_MCP_EXTENSION_TOKEN?.trim() || !cli?.startsWith('/') || !cli.endsWith('/@playwright/mcp/cli.js')) {
    throw new Error('Missing official MCP setup');
  }

  // A separate stdio server cannot replace a same-named live Playwright CLI daemon.
  // MCP can write console logs even with snapshots disabled.
  const cwd = await mkdtemp(join(tmpdir(), 'bitty-tab-cleaner-'));
  let child, exited;
  try {
    const started = Date.now();
    child = spawn(process.execPath, [cli, '--extension', '--background', '--resume-session',
      '--profile-dir-name', profile, '--session-name', session, '--snapshot-mode', 'none', '--codegen', 'none'], {
      cwd, env: { HOME, PATH, TMPDIR: cwd, PLAYWRIGHT_MCP_EXTENSION_TOKEN },
      stdio: ['pipe', 'pipe', 'ignore'], timeout: 45000,
    });
    exited = new Promise(resolve => child.once('close', resolve));
    await once(child, 'spawn');
    child.stdin.on('error', () => child.kill());
    const send = message => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {},
      clientInfo: { name: 'bitty-tab-cleaner', version: '1' } } });
    let initialized = false;
    for await (const line of createInterface({ input: child.stdout })) {
      const { id, result, error } = JSON.parse(line);
      if (error || result?.isError) break;
      if (id === 1 && !initialized) {
        initialized = true;
        send({ method: 'notifications/initialized' });
        const code = 'page => (' + closeFinished + ')(page,' + JSON.stringify({ finished, started, session, reviewed }) + ',' + documentIdentity + ')';
        send({ id: 2, method: 'tools/call', params: { name: 'browser_run_code_unsafe', arguments: { code } } });
      }
      if (id === 2 && initialized) {
        const [header, text] = result.content[0].text.split('\n', 2);
        const { closed, bootstrapClosed } = JSON.parse(text);
        if (header !== '### Result' || !Number.isInteger(closed) || closed < 0 || closed > finished.length ||
            typeof bootstrapClosed !== 'boolean') break;
        return { closed, skipped: finished.length - closed, bootstrapClosed };
      }
    }
    throw new Error('No verified response');
  } finally {
    child?.stdin?.end();
    await exited;
    await rm(cwd, { recursive: true, force: true });
  }
}

function inventoryResult(profile, { windows, total, ungrouped, groups }) {
  const count = n => Number.isSafeInteger(n) && n >= 0;
  if (![windows, total, ungrouped].every(count) || !Array.isArray(groups)) throw new Error('Invalid inventory');
  const ids = new Set(), groupedWindows = new Set();
  const rows = groups.map(({ windowId, id, count: size, collapsed }) => {
    if (!count(windowId) || !count(id) || ids.has(id) || !count(size) || !size || typeof collapsed !== 'boolean') {
      throw new Error('Invalid group');
    }
    ids.add(id);
    groupedWindows.add(windowId);
    return { windowId, id, count: size, collapsed };
  });
  if (rows.reduce((n, row) => n + row.count, ungrouped) !== total || (windows === 0) !== (total === 0) ||
      windows < groupedWindows.size || windows > groupedWindows.size + ungrouped) throw new Error('Inconsistent inventory');
  return { profile, windows, total, ungrouped, groups: rows };
}

async function runCompanion(extensionId, profile, command) {
  if (!/^[a-p]{32}$/.test(extensionId) || !(await stat(join(homedir(), 'Library/Application Support/Google/Chrome', profile))).isDirectory()) {
    throw new Error('Missing Chrome setup');
  }
  const origin = 'chrome-extension://' + extensionId;
  const nonce = randomBytes(24).toString('hex');
  const expires = Date.now() + 20000;
  const readOnly = command.action === 'list' || command.action === 'review';
  const result = Promise.withResolvers();
  let step = 'task';
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.headers.origin !== origin || req.headers.host !== '127.0.0.1:' + server.address()?.port ||
        !step || req.url !== '/' + nonce + '/' + step || Date.now() >= expires) {
      return res.writeHead(403).end();
    }
    res.setHeader('Cache-Control', 'no-store');
    if (step === 'task') {
      step = 'result';
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ...command, expires }));
    }
    step = null;
    try {
      let body = '';
      for await (const chunk of req) {
        if (body.length + chunk.length > (readOnly ? 256 * 1024 : 128)) throw new Error('Invalid result');
        body += chunk;
      }
      const reply = JSON.parse(body);
      let summary;
      if (command.action === 'review') {
        summary = reply.map(({ group, tab, suffix, grey, idle, host }) => {
          if (!Number.isSafeInteger(group) || group < -1 || !Number.isSafeInteger(tab) || tab <= 0 ||
              typeof suffix !== 'string' || (suffix !== '' && !/^ #[0-9a-f]{24}$/.test(suffix)) ||
              typeof grey !== 'boolean' || typeof idle !== 'boolean' ||
              (host !== null && !validHost(host)) ||
              (command.host && host !== command.host)) throw new Error('Invalid tab');
          return { group, tab, suffix, grey, idle, host };
        });
      } else if (command.action === 'list') {
        summary = inventoryResult(profile, reply);
      } else {
        const { closed } = reply;
        const requested = command.finished.length;
        if (!Number.isInteger(closed) || closed < 0 || closed > requested) throw new Error('Unverified close');
        summary = { closed, skipped: requested - closed };
      }
      res.writeHead(204).end();
      result.resolve(summary);
    } catch (error) {
      res.writeHead(400).end();
      result.reject(error);
    }
  });
  const timer = setTimeout(() => result.reject(new Error('Timeout')), 25000);
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = origin + '/clean.html#' + server.address().port + '/' + nonce;
    const child = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      ['--profile-directory=' + profile, '--new-window', '--open-in-background', url], { stdio: 'ignore', env: { HOME: homedir() } });
    child.once('error', result.reject);
    child.once('exit', code => { if (code !== 0) result.reject(new Error('Chrome launch failed')); });
    child.unref();
    return await result.promise;
  } finally {
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
  }
}

const useExtension = process.argv[2] === '--extension-id';
const [client, profile, session, ...finished] = process.argv.slice(useExtension ? 3 : 2);
const option = useExtension && session;
async function main() {
  if (!/^(Default|Profile [1-9]\d*)$/.test(profile)) throw new Error('Invalid profile');
  if (option === '--list' && !finished.length) return runCompanion(client, profile, { action: 'list' });

  if (option === '--review-host' || option === '--close-host') {
    const [host, group, ...ids] = finished;
    if (!validHost(host)) throw new Error('Invalid host');
    if (option === '--review-host') {
      if (finished.length !== 1) throw new Error('Unexpected selection');
      return runCompanion(client, profile, { action: 'review', host });
    }
    if (!/^(?:-1|\d+)$/.test(group) || !ids.length || !ids.every(id => /^[1-9]\d*$/.test(id))) throw new Error('Invalid selection');
    return runCompanion(client, profile, { action: 'close-host', host, groupId: Number(group), finished: ids.map(Number) });
  }

  if (option === '--review' || option === '--close-blanks') {
    const [label, cli, ...ids] = finished;
    if (!label?.trim() || label.startsWith('-')) throw new Error('Invalid label');
    if (option === '--review' && finished.length !== 1) throw new Error('Unexpected selection');
    if (option === '--close-blanks' && (!ids.length || !ids.every(id => /^\d+$/.test(id)) ||
        new Set(ids).size !== ids.length)) throw new Error('Invalid selection');
    const rows = await runCompanion(client, profile, { action: 'review', session: label });
    if (option === '--review') return rows;

    // Chrome can hide URLs. Verify the actual blank through the official extension.
    const result = { closed: 0, skipped: ids.length, bootstrapClosed: 0 };
    for (const row of rows) {
      if (!ids.includes(String(row.group)) || !row.grey || !row.idle || row.host !== null || !row.suffix ||
          rows.some(other => other !== row && (other.suffix === row.suffix || other.group === row.group))) continue;
      const reply = await resume(cli, profile, label + row.suffix, ['--empty-bootstrap'], true);
      result.closed += reply.closed;
      result.skipped -= reply.closed;
      result.bootstrapClosed += Number(reply.bootstrapClosed);
    }
    return result;
  }

  const emptyOnly = !useExtension && finished.length === 1 && finished[0] === '--empty-bootstrap' &&
    session?.trim() && !session.startsWith('-');
  if (!emptyOnly && !validTask(session, finished)) throw new Error('Invalid cleanup request');
  return useExtension ? runCompanion(client, profile, { session, finished }) : resume(client, profile, session, finished);
}

try {
  console.log(JSON.stringify(await main()));
} catch {
  console.error(['--list', '--review', '--review-host'].includes(option) ?
    'Inventory unavailable. Check the authorized Chrome profile and companion.' :
    'Cleanup unverified. Check the authorized browser setup and task IDs. Do not replay.');
  process.exitCode = 1;
}
