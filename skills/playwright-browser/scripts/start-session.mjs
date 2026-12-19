#!/usr/bin/env node
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const [cli, profile, label, ...args] = process.argv.slice(2);
try {
  if (!cli?.startsWith('/') || !cli.endsWith('/@playwright/mcp/cli.js') ||
      !/^(Default|Profile [1-9]\d*)$/.test(profile) || !label?.trim() || /^\s*-|[\r\n]/.test(label) ||
      !process.env.PLAYWRIGHT_MCP_EXTENSION_TOKEN?.trim()) throw new Error();

  const { values } = parseArgs({ args, options: {
    'output-dir': { type: 'string' }, 'output-max-size': { type: 'string' },
  } });
  const session = label.trim() + ' #' + randomBytes(12).toString('hex');
  process.argv = [process.execPath, cli, '--extension', '--profile-dir-name', profile, '--session-name', session];
  for (const [name, value] of Object.entries(values)) process.argv.push('--' + name + '=' + value);

  // Keep origin restrictions and redaction. Ignore inherited session and connection overrides.
  const allowed = ['EXTENSION_TOKEN', 'ALLOWED_HOSTS', 'ALLOWED_ORIGINS', 'BLOCKED_ORIGINS', 'REDACT_URL_PARAMS'];
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('PLAYWRIGHT_MCP_') && !allowed.includes(key.slice('PLAYWRIGHT_MCP_'.length))) delete process.env[key];
  }
  await import(pathToFileURL(cli));
} catch {
  console.error('Cannot start Playwright. Check the installed MCP CLI, profile, label, credentials and output options.');
  process.exitCode = 1;
}
