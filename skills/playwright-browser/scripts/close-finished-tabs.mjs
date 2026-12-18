#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

// Runs as a single tool call inside the official MCP server.
async function closeFinished(page, { finished, started, session }) {
  const emptyOnly = finished[0] === '--empty-bootstrap';
  const context = page.context();
  const pages = context.pages();
  async function identity(tab, checkEdits = false) {
    if (tab.frames().length !== 1) return null;
    if (pages.length === 1 && tab.url() === 'about:blank') {
      // Resume with no unique match navigates the extension connect page to a fresh blank.
      return tab.evaluate(({ started, session }) => {
        const entries = navigation.entries();
        const previous = entries[0]?.url;
        if (opener || history.length !== 2 || entries.length !== 2 ||
            previous?.split('?')[0] !== 'chrome-extension://mmlmfjhmonkocbjadbfplnigmagldckm/connect.html' ||
            new URL(previous).searchParams.get('tabGroupTitle') !== session ||
            document.documentElement.innerHTML !== '<head></head><body></body>') return null;
        if (performance.timeOrigin >= started) return 'bootstrap';
        return '--empty-bootstrap';
      }, { started, session });
    }
    if (emptyOnly || !/^https?:\/\//.test(tab.url())) return null;
    return tab.evaluate(checkEdits => {
      const id = navigation.currentEntry?.id + '@' + performance.timeOrigin;
      if (!checkEdits) return id;
      if (document.readyState !== 'complete' || document.querySelector('[contenteditable], [role="textbox"]')) return null;
      for (const field of document.querySelectorAll('input, textarea, option')) {
        if (field.value !== field.defaultValue && field.matches('textarea, input:not([type=checkbox],[type=radio])')) return null;
        if (field.checked !== field.defaultChecked || field.selected !== field.defaultSelected) return null;
      }
      return id;
    }, checkEdits);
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

async function resume(cli, profile, session, finished) {
  const { HOME, PATH, PLAYWRIGHT_MCP_EXTENSION_TOKEN } = process.env;
  const emptyOnly = finished.length === 1 && finished[0] === '--empty-bootstrap';
  const documentId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}@\d{13}(?:\.\d+)?$/;
  if (!PLAYWRIGHT_MCP_EXTENSION_TOKEN?.trim() || !cli?.startsWith('/') || !cli.endsWith('/@playwright/mcp/cli.js') ||
      !/^(Default|Profile [1-9]\d*)$/.test(profile) || !session?.trim() || session.startsWith('-') ||
      !finished.length || (!emptyOnly && !finished.every(id => documentId.test(id)))) {
    throw new Error('Invalid cleanup request');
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
        const code = 'page => (' + closeFinished + ')(page,' + JSON.stringify({ finished, started, session }) + ')';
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

const [cli, profile, session, ...finished] = process.argv.slice(2);
try {
  console.log(JSON.stringify(await resume(cli, profile, session, finished)));
} catch {
  console.error('Cleanup unverified. Check the authorized MCP setup and task IDs. Do not replay.');
  process.exitCode = 1;
}
