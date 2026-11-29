import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { connectExtension, readExtensionConfig, serveExtensionSetup } from './chrome-extension.mjs';

const token = 'test-only-extension-token-123456';
test('local setup accepts one same-origin form, saves a private key without returning it, and closes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'shopping-setup-'));
  const path = join(directory, 'config.json');
  const setup = await serveExtensionSetup({ path });
  try {
    const form = await fetch(setup.url);
    assert.equal(form.status, 200);
    assert.equal(form.headers.get('cache-control'), 'no-store');
    assert.equal((await form.text()).includes(token), false);
    const body = new URLSearchParams({ token, profile: 'Profile 2' });
    const rejected = await fetch(setup.url, { method: 'POST', body, headers: { origin: 'https://example.com' } });
    assert.equal(rejected.status, 403);
    assert.equal(await readExtensionConfig(path), null);
    const result = await fetch(setup.url, { method: 'POST', body, headers: { origin: new URL(setup.url).origin } });
    assert.equal(result.status, 200);
    assert.equal((await result.text()).includes(token), false);
    await setup.closed;
    assert.equal(setup.saved, true);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.deepEqual(await readExtensionConfig(path), { token, profile: 'Profile 2' });
    await chmod(path, 0o644);
    await assert.rejects(readExtensionConfig(path), /0600/);
  } finally { setup.stop(); await rm(directory, { recursive: true, force: true }); }
});

test('extension connects only to its own named local server and uses the token in environment only', async () => {
  const calls = [];
  const browser = {};
  let endpoint;
  const run = async (executable, args, options) => {
    calls.push(args);
    assert.equal(args.join(' ').includes(token), false);
    assert.equal(options.env.PLAYWRIGHT_MCP_EXTENSION_TOKEN, token);
    assert.equal(options.env.PLAYWRIGHT_MCP_PROFILE_DIR_NAME, 'Default');
    return { stdout: JSON.stringify(args.includes('list') ? { servers: [
      { title: 'unrelated', workspaceDir: '/tmp/other', endpoint: '/tmp/other.sock' },
      { title: 'shopping-test', endpoint: '/tmp/own.sock' },
    ] } : {}) };
  };
  const result = await connectExtension({ token, profile: 'Default' }, 'shopping-test', {
    cwd: '/tmp/test', run, connect: async value => { endpoint = value; return browser; },
  });
  assert.equal(endpoint, '/tmp/own.sock');
  assert.equal(result.browser, browser);
  assert.equal(calls.some(args => args.includes('attach')), false);
  await result.disconnect();
  assert.ok(calls.at(-1).includes('detach'));
  assert.ok(calls.every(args => !args.includes('close-all') && !args.includes('kill-all')));
});

test('extension errors redact the key and ambiguous servers fail without a direct Chrome fallback', async () => {
  let connected = false, detached = false;
  await assert.rejects(connectExtension({ token }, 'shopping-test', {
    run: async (_, args) => {
      if (args.includes('detach')) detached = true;
      throw new Error(`connection token=${token}`);
    }, connect: async () => { connected = true; },
  }), error => error.message.includes('[redacted]') && !error.message.includes(token));
  assert.equal(detached, false); assert.equal(connected, false);
  await assert.rejects(connectExtension({ token }, 'shopping-test', {
    cwd: '/tmp/test',
    run: async (_, args) => ({ stdout: JSON.stringify(args.includes('list') ? { servers: [
      { title: 'shopping-test', workspaceDir: '/tmp/test', endpoint: '/tmp/1' },
      { title: 'shopping-test', workspaceDir: '/tmp/test', endpoint: '/tmp/2' },
    ] } : {}) }),
    connect: async () => { connected = true; },
  }), /一意/);
  assert.equal(connected, false);
});


test('a new extension connection attaches once only when no named server exists', async () => {
  let attached = false, connects = 0;
  const result = await connectExtension({token}, 'shopping-new', {
    run: async (_, args) => {
      if (args.includes('attach')) { assert.equal(attached,false); attached=true; }
      return {stdout:JSON.stringify(args.includes('list') ? {servers:attached ? [{title:'shopping-new',endpoint:'/tmp/new.sock'}] : []} : {})};
    }, connect: async () => {connects++;return {};},
  });
  assert.equal(attached,true); assert.equal(connects,1); await result.disconnect();
});

test('public CLI selects options in the same tab held by the program without reopening it', { timeout: 60_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'shopping-cli-handoff-'));
  const session = `shopping-test-${process.pid}`;
  const cli = fileURLToPath(new URL('./node_modules/playwright-core/cli.js', import.meta.url));
  const execute = promisify(execFile);
  const invoke = async (...args) => {
    const { stdout } = await execute(process.execPath, [cli, 'cli', `--session=${session}`, ...args, '--json'],
      { cwd: directory, timeout: 30_000, maxBuffer: 1_000_000 });
    const result = JSON.parse(stdout);
    assert.notEqual(result.isError, true, JSON.stringify(result));
    return result;
  };
  let requests = 0, browser;
  const server = createServer((request, response) => {
    if (request.url === '/') requests++;
    response.end('<title>Shopping selection fixture</title><label>Size<select id="size"><option>S</option><option>L</option></select></label>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  try {
    await invoke('open', url, '--browser=chrome');
    const listing = await invoke('list', '--all');
    const endpoint = listing.servers.find(entry => entry.title === session)?.endpoint;
    assert.ok(endpoint, 'public CLI lists its named browser endpoint');
    browser = await chromium.connect(endpoint);
    const page = browser.contexts().flatMap(context => context.pages()).find(page => page.url() === url);
    assert.ok(page, 'the program reaches the CLI-owned tab');
    await page.evaluate(() => { window.handoffMarker = 'same-document'; });
    const tabs = await invoke('tab-list');
    assert.ok(JSON.stringify(tabs).includes(url));
    await invoke('tab-select', '0');
    const snapshot = await invoke('snapshot');
    assert.ok(JSON.stringify(snapshot).includes('Size'));
    await invoke('select', '#size', 'L');
    assert.equal(await page.locator('#size').inputValue(), 'L');
    assert.equal(await page.evaluate(() => window.handoffMarker), 'same-document');
    assert.equal(page.url(), url);
    assert.equal(browser.contexts().flatMap(context => context.pages()).length, 1);
    assert.equal(requests, 1, 'selecting does not reload or navigate');
  } finally {
    await browser?.close();
    await invoke('close').catch(() => {});
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
