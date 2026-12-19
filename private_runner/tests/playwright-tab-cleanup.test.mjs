import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { runTask, documentIdentity } from '../../skills/playwright-browser/extension/tabs.mjs';

const launcher = fileURLToPath(new URL('../../skills/playwright-browser/scripts/start-session.mjs', import.meta.url));
const helper = fileURLToPath(new URL('../../skills/playwright-browser/scripts/close-finished-tabs.mjs', import.meta.url));
const id = '3020da22-ad45-48f9-bdcc-169aa226104a';
const origin = 1700000000000.5;
const finished = id + '@' + origin;
const connect = 'chrome-extension://mmlmfjhmonkocbjadbfplnigmagldckm/connect.html?tabGroupTitle=Task+One';

test('fresh MCP launches isolate same-label groups without inheriting resume or automatic closure', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'playwright-launch-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const module = join(dir, '@playwright/mcp');
  await mkdir(module, { recursive: true });
  const cli = join(module, 'cli.js');
  await writeFile(cli, `
    const assert = require('node:assert/strict');
    assert.equal(process.env.PLAYWRIGHT_MCP_EXTENSION_TOKEN, 'private-token');
    assert.equal(process.env.PLAYWRIGHT_MCP_BLOCKED_ORIGINS, 'https://blocked.invalid');
    for (const key of ['CLOSE_TABS_ON_DISCONNECT', 'RESUME_SESSION', 'NO_TAB_GROUP', 'CONFIG', 'CDP_HEADERS'])
      assert.equal(process.env['PLAYWRIGHT_MCP_' + key], undefined);
    console.log(JSON.stringify(process.argv.slice(2)));
  `);
  const env = {
    PLAYWRIGHT_MCP_EXTENSION_TOKEN: 'private-token', PLAYWRIGHT_MCP_BLOCKED_ORIGINS: 'https://blocked.invalid',
    PLAYWRIGHT_MCP_CLOSE_TABS_ON_DISCONNECT: '1', PLAYWRIGHT_MCP_RESUME_SESSION: '1', PLAYWRIGHT_MCP_NO_TAB_GROUP: '1',
    PLAYWRIGHT_MCP_CONFIG: 'private-config', PLAYWRIGHT_MCP_CDP_HEADERS: 'private-header',
  };
  const start = async (...args) => {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, [launcher, cli, 'Profile 1', 'Task One', ...args], { env });
    assert.equal(stderr, '');
    const argv = JSON.parse(stdout);
    assert.deepEqual(argv.slice(0, 4), ['--extension', '--profile-dir-name', 'Profile 1', '--session-name']);
    assert.match(argv[4], /^Task One #[0-9a-f]{24}$/);
    return argv;
  };
  const [first, second] = await Promise.all([start(), start('--output-dir', 'my output', '--output-max-size', '5000')]);
  assert.notEqual(first[4], second[4]);
  assert.deepEqual(first.slice(5), []);
  assert.deepEqual(second.slice(5), ['--output-dir=my output', '--output-max-size=5000']);
  for (const option of ['--resume-session', '--close-tabs-on-disconnect', '--config']) {
    await assert.rejects(start(option), { code: 1, stdout: '' });
  }
  delete env.PLAYWRIGHT_MCP_EXTENSION_TOKEN;
  await assert.rejects(start(), { code: 1, stdout: '' });
});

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
            args, URL, window: { length: 0 }, opener: null, history: { length: 2 },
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

function chromeFixture(t, rows) {
  const groups = [1, 2].map(id => ({ id, title: 'Task One', color: 'grey', windowId: 4, collapsed: id === 1 }));
  const tabs = rows.map((row, i) => ({
    id: i + 101, groupId: 1, windowId: 4, status: 'complete', url: 'https://test.invalid/', receipt: finished, ...row,
  }));
  const removed = [];
  const inspected = [];
  globalThis.chrome = {
    tabGroups: {
      query: async () => structuredClone(groups),
      get: async id => groups.find(g => g.id === id),
    },
    tabs: {
      getCurrent: async () => ({ windowId: 8 }),
      query: async ({ groupId, windowId, windowType }) => {
        const command = { id: 1, windowId: 8, groupId: -1 };
        if (windowId === 8) return [command];
        if (windowType === 'normal') return [command, ...tabs];
        return tabs.filter(tab => tab.groupId === groupId).map(tab => ({ ...tab }));
      },
      get: async id => tabs.find(tab => tab.id === id),
      remove: async id => {
        const index = tabs.findIndex(tab => tab.id === id);
        assert.notEqual(index, -1);
        removed.push(id);
        tabs.splice(index, 1);
      },
    },
    scripting: {
      async executeScript({ target, world, func, args }) {
        assert.equal(world, 'ISOLATED');
        assert.equal(func, documentIdentity);
        const tab = tabs.find(tab => tab.id === target.tabId);
        inspected.push(tab.id);
        const documentId = 'document-' + tab.id;
        const check = args[0];
        if (check) {
          assert.deepEqual(target.documentIds, [documentId]);
          tab.onCheck?.(tab, groups, tabs);
        }
        return [{ frameId: 0, documentId: check && tab.reloaded ? 'changed' : documentId,
          result: check && tab.edited ? null : tab.receipt }];
      },
    },
  };
  t.after(() => { delete globalThis.chrome; });
  const task = { session: 'Task One', finished: [finished], expires: Date.now() + 15000 };
  return { groups, removed, inspected, task };
}

test('list counts normal tabs by group ID without inspecting or closing any document', async t => {
  const { task, groups, removed, inspected } = chromeFixture(t, [
    {}, {discarded: true}, {groupId: 2}, {groupId: -1, windowId: 5}, {incognito: true, windowId: 7},
  ]);
  groups.push({ id: 3, title: 'Saved only', windowId: 5 });
  const list = { action: 'list', expires: task.expires };
  assert.deepEqual(await runTask(list), {
    windows: 2, total: 4, ungrouped: 1, groups: [
      { windowId: 4, id: 1, collapsed: true, count: 2 },
      { windowId: 4, id: 2, collapsed: false, count: 1 },
    ],
  });
  groups[1].windowId = 6;
  await assert.rejects(runTask(list), /changed/);
  for (const invalid of [{...task, action: 'list'}, {...task, action: 'unexpected'}, {...list, expires: 1}]) {
    await assert.rejects(runTask(invalid), /Invalid cleanup request/);
  }
  assert.deepEqual(inspected, []);
  assert.deepEqual(removed, []);
});

test('an empty profile excludes the command window and never returns a false zero on a failed query', async t => {
  const { task } = chromeFixture(t, []);
  const list = { action: 'list', expires: task.expires };
  assert.deepEqual(await runTask(list), { windows: 0, total: 0, ungrouped: 0, groups: [] });
  chrome.tabGroups.query = async () => { throw new Error('unavailable'); };
  await assert.rejects(runTask(list), /unavailable/);
});

test('same-named groups close only recorded tabs and revalidate remaining members after each close', async t => {
  const second = id + '@' + (origin + 1);
  const { task, removed } = chromeFixture(t, [{ receipt: 'other' }, {groupId: 2}, {groupId: 2, receipt: second}]);
  task.finished.push(second);
  assert.deepEqual(await runTask(task), { closed: 2 });
  assert.deepEqual(removed, [102, 103]);
});

test('skip protected tabs, shared groups, duplicates and groups not exactly matching the task', async t => {
  const { groups, removed, inspected, task } = chromeFixture(t, [
    {}, {}, {active: true}, {incognito: true}, {audible: true}, {discarded: true}, {pinned: true},
    {status: 'loading'}, {pendingUrl: 'https://pending.invalid/'}, {url: 'about:blank'}, {groupId: 2},
  ]);
  for (const group of [{shared: true}, {title: 'Task One*'}, {color: 'blue'}]) {
    groups[1] = { ...groups[0], id: 2, ...group };
    assert.deepEqual(await runTask(task), { closed: 0 });
  }
  assert.deepEqual(inspected, [101, 102, 101, 102, 101, 102]);
  assert.deepEqual(removed, []);
});

test('skip changes to document, edits, active tab, group, or membership on final recheck', async t => {
  for (const row of [{reloaded: true}, {edited: true}, {onCheck: tab => { tab.active = true; }},
    {onCheck: (_, groups) => { groups[0].color = 'blue'; }},
    {onCheck: (_, groups, tabs) => tabs.push({groupId: 1, id: 999})}]) {
    const { task, removed } = chromeFixture(t, [row]);
    assert.deepEqual(await runTask(task), { closed: 0 });
    assert.deepEqual(removed, []);
  }
});

test('reject malformed or expired extension tasks before touching Chrome', async () => {
  const task = { session: 'Task One', finished: [finished], expires: Date.now() + 15000 };
  for (const invalid of [{finished: [null]}, {finished}, {finished: ['--empty-bootstrap']}, {session: ''},
    {expires: 1}, {expires: Date.now() + 60000}]) {
    await assert.rejects(runTask({ ...task, ...invalid }), /Invalid cleanup request/);
  }
});

test('do not clean if the command displaced another active tab in the same window', async t => {
  const { task, inspected } = chromeFixture(t, [{}]);
  chrome.tabs.query = async () => [{ id: 1 }, { id: 2 }];
  await assert.rejects(runTask(task), /dedicated cleanup window/);
  await assert.rejects(runTask({ action: 'list', expires: task.expires }), /dedicated cleanup window/);
  assert.deepEqual(inspected, []);
});

test('companion CLI accepts one request from the intended extension and bounds the reply', async t => {
  const home = await mkdtemp(join(tmpdir(), 'playwright-command-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(join(home, 'Library/Application Support/Google/Chrome/Default'), { recursive: true });
  const mock = join(home, 'mock.mjs');
  // Intercept Chrome launch in the child. Exercise the real loopback listener.
  await writeFile(mock, `
    import assert from 'node:assert/strict';
    import cp from 'node:child_process';
    import { EventEmitter } from 'node:events';
    import { request } from 'node:http';
    import { syncBuiltinESMExports } from 'node:module';

    cp.spawn = (binary, args) => {
      assert.deepEqual(args.slice(0, -1), ['--profile-directory=Default', '--new-window', '--open-in-background']);
      const [port, nonce] = new URL(args.at(-1)).hash.slice(1).split('/');
      assert.match(nonce, /^[a-f0-9]{48}$/);
      const origin = 'chrome-extension://' + 'a'.repeat(32);
      function post(path, headers = {}, body = '') {
        return new Promise((resolve, reject) => {
          request({ host: '127.0.0.1', port, method: 'POST', path: '/' + path, headers: { origin, ...headers } }, res => {
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => resolve({ status: res.statusCode, data }));
          }).on('error', reject).end(body);
        });
      }
      queueMicrotask(async () => {
        const task = nonce + '/task';
        assert.equal((await post(task, {origin: 'https://test.invalid'})).status, 403);
        assert.equal((await post(task, {host: 'test.invalid'})).status, 403);
        assert.equal((await post('wrong/task')).status, 403);
        assert.equal((await post(nonce + '/result')).status, 403);
        const { expires, ...command } = JSON.parse((await post(task)).data);
        assert.ok(expires > Date.now());
        assert.deepEqual(command, process.env.LIST ? {action: 'list'} : {session: 'Task One', finished: ['${finished}']});
        assert.equal((await post(task)).status, 403);
        const reply = await post(nonce + '/result', {}, process.env.REPLY);
        console.error(reply.status);
      });
      return Object.assign(new EventEmitter(), { unref() {} });
    };
    syncBuiltinESMExports();
  `);
  const run = (args, reply) => promisify(execFile)(process.execPath,
    ['--import', mock, helper, '--extension-id', 'a'.repeat(32), 'Default', ...args],
    { env: { HOME: home, REPLY: JSON.stringify(reply), LIST: args[0] === '--list' ? '1' : '' }, timeout: 5000 });
  const close = ['Task One', finished];
  const list = ['--list'];
  assert.deepEqual(JSON.parse((await run(close, {closed: 1})).stdout), {closed: 1, skipped: 0});
  await assert.rejects(run(close, {closed: 1, padding: ' '.repeat(150)}), {code: 1, stdout: '', stderr: /400/});
  const group = {windowId: 1, id: 3, count: 2, collapsed: false};
  const counts = {windows: 1, total: 2, ungrouped: 0, groups: [group]};
  const result = await run(list, {...counts, url: 'private', groups: [{...group, title: 'private'}]});
  assert.deepEqual(JSON.parse(result.stdout), {profile: 'Default', ...counts});
  for (const invalid of [{closed: 1}, {...counts, total: 3}, {...counts, windows: 0},
    {...counts, total: 4, groups: [group, group]}, {...counts, groups: [{...group, collapsed: 'private'}]}]) {
    await assert.rejects(run(list, invalid), {code: 1, stdout: '', stderr: /400/});
  }
  for (const args of [['--list', finished], ['Task One', '--list'], ['--unknown', finished]]) {
    await assert.rejects(run(args, counts), {code: 1, stdout: '', stderr: /^(Inventory unavailable|Cleanup unverified)/});
  }
});
