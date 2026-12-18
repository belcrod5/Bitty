import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';

const helper = fileURLToPath(new URL('../../skills/playwright-browser/scripts/close-finished-tabs.mjs', import.meta.url));
const id = '3020da22-ad45-48f9-bdcc-169aa226104a';
const origin = 1700000000000.5;
const finished = id + '@' + origin;
const connect = 'chrome-extension://mmlmfjhmonkocbjadbfplnigmagldckm/connect.html?tabGroupTitle=Task+One';

// Execute the real MCP request against disposable pages. No browser or registered profile is used.
async function mockMcp(t, pages, expectedClosed, ...targets) {
  const dir = await mkdtemp(join(tmpdir(), 'playwright-cleanup-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const module = join(dir, '@playwright/mcp');
  await mkdir(module, { recursive: true });
  const cli = join(module, 'cli.js');
  await writeFile(cli, `
    const assert = require('node:assert/strict');
    const vm = require('node:vm');
    const fs = require('node:fs');
    fs.mkdtempSync(require('node:path').join(process.env.TMPDIR, 'playwright-artifacts-'));
    fs.mkdirSync('.playwright-mcp');
    fs.writeFileSync('.playwright-mcp/console-test.log', 'private-token');
    if (${pages.length === 0}) process.exit(1);
    const closed = [];
    const tabs = ${JSON.stringify(pages)}.map((p, index) => {
      let reads = 0;
      return {
        context: () => ({ pages: () => tabs.filter((_, i) => !closed.includes(i)) }),
        frames: () => [1],
        url: () => p.blank ? 'about:blank' : 'https://test.invalid/',
        evaluate(fn, args) {
          if (${targets[0] === '--empty-bootstrap'}) assert.ok(p.blank);
          const globals = {
            args, URL, opener: null, history: { length: 2 },
            navigation: { entries: () => [{url: p.blank}, {}], currentEntry: {id: p.id ?? '${id}'} },
            performance: {timeOrigin: p.fresh ? Date.now() : ${origin} + (p.changed ? reads++ : 0)},
            document: {
              readyState: 'complete', documentElement: {innerHTML: p.html ?? '<head></head><body></body>'},
              querySelector: () => null,
              querySelectorAll: () => p.edited ? [{value: 'draft', defaultValue: '', matches: () => true}] : [],
            },
          };
          return vm.runInNewContext('(' + fn + ')(args)', globals);
        },
        once: event => assert.equal(event, 'dialog'),
        waitForEvent: event => assert.equal(event, 'close'),
        close(options) {
          assert.equal(options.runBeforeUnload, true);
          closed.push(index);
        },
      };
    });
    assert.deepEqual(process.argv.slice(2), ['--extension', '--background', '--resume-session', '--profile-dir-name',
      'Profile 1', '--session-name', 'Task One', '--snapshot-mode', 'none', '--codegen', 'none']);
    assert.equal(process.env.PLAYWRIGHT_MCP_EXTENSION_TOKEN, 'private-token');
    assert.equal(process.env.PLAYWRIGHT_MCP_CLOSE_TABS_ON_DISCONNECT, undefined);
    console.error('private-token');
    require('node:readline').createInterface({ input: process.stdin }).on('line', async line => {
      const { id, method, params } = JSON.parse(line);
      if (method === 'initialize') return console.log(JSON.stringify({ id, result: {} }));
      if (method === 'notifications/initialized') return;
      assert.equal(params.name, 'browser_run_code_unsafe');
      const result = await vm.runInNewContext(params.arguments.code)(tabs[0]);
      assert.deepEqual(closed, ${JSON.stringify(expectedClosed)});
      const text = '### Result\\n' + JSON.stringify(result) + '\\n### Page\\nprivate-token';
      console.log(JSON.stringify({ id, result: { content: [{ type: 'text', text }] } }));
    });`);
  try {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, [helper, cli, 'Profile 1', 'Task One', ...targets], {
      cwd: dir,
      env: { ...process.env, TMPDIR: dir, PLAYWRIGHT_MCP_EXTENSION_TOKEN: 'private-token', PLAYWRIGHT_MCP_CLOSE_TABS_ON_DISCONNECT: '1' },
    });
    assert.equal(stderr, '');
    assert.doesNotMatch(stdout, /private-token/);
    return JSON.parse(stdout);
  } finally {
    assert.deepEqual(await readdir(dir), ['@playwright']);
  }
}

test('close only the finished document and protect edits, duplicates and changes during recheck', async t => {
  assert.deepEqual(await mockMcp(t, [{id: 'unrelated'}, {}], [1], finished),
    { closed: 1, skipped: 0, bootstrapClosed: false });
  for (const pages of [[{}, {}], [{edited: true}], [{changed: true}], [{blank: connect}]]) {
    assert.equal((await mockMcp(t, pages, [], finished)).closed, 0);
  }
});

test('discard only a fresh Playwright fallback and identify an old empty bootstrap by its original session', async t => {
  assert.deepEqual(await mockMcp(t, [{blank: connect, fresh: true}], [0], finished),
    { closed: 0, skipped: 1, bootstrapClosed: true });
  assert.deepEqual(await mockMcp(t, [{blank: connect}], [0], '--empty-bootstrap'),
    { closed: 1, skipped: 0, bootstrapClosed: false });
  for (const pages of [[{}], [{blank: connect}, {}], [{blank: connect + '2'}],
    [{blank: connect + '2', fresh: true}], [{blank: connect, html: 'edited'}], [{blank: 'https://test.invalid/', fresh: true}]]) {
    assert.equal((await mockMcp(t, pages, [], '--empty-bootstrap')).closed, 0);
  }
});

test('require explicit, valid, unmixed targets before connecting', async t => {
  for (const args of [[], ['junk'], ['--empty-bootstrap', finished]]) {
    await assert.rejects(mockMcp(t, [{blank: connect}], [], ...args), { code: 1 });
  }
});

test('remove isolated MCP console logs even when the server exits before initialization', async t => {
  await assert.rejects(mockMcp(t, [], [], finished), { code: 1 });
});
