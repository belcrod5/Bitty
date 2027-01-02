---
name: playwright-browser
description: Use Playwright MCP for browsing and diagnosis. Count Chrome tabs, close finished task tabs or explicitly requested website tabs in the background, including while locked (「タブ掃除」「Playwright のグループを整理して」「指定サイトのタブを閉じて」).
---

# Playwright browser tasks

Use the installed official Playwright MCP tools for browsing. Keep the selected connection throughout the browser task unless the user changes the requested profile. This skill does not change connection approval or replace specialized browser workflows. While a private Bitty control panel is pending or active, suspend all browser observation and actions, including cleanup.

## Select the Chrome profile

Use the user's requested Chrome profile, which may differ from the website login account. This installation has these connections:

| Chrome profile | MCP server / tool namespace | Chrome directory |
| --- | --- | --- |
| D | `playwright_d` / `mcp__playwright_d__*` | `Default` |
| False / Falsehood | `playwright_false` / `mcp__playwright_false__*` | `Profile 3` |
| Shape Planning / shapeplanning.jp | `playwright_shape` / `mcp__playwright_shape__*` | `Profile 1` |

Discover the matching callable tools before browsing. Do not choose a connection based on Chrome's last used profile. For a different requested profile, inspect profile-name metadata and the configured MCP connections; do not reuse another profile's connection. If the intended connection is missing, explain what needs configuring. Do not create an ad hoc client during an ordinary browser task.

When MCP configuration has just changed, the new namespace may require a new Codex session or MCP reload. An old `playwright` namespace is usable for D only after verifying its loaded connection actually targets D; renaming the configuration does not rename already loaded tools. Do not claim a configured server is callable until tool discovery confirms it.

Before submitting a login, check the visible website account against the user's intent. A new-profile or sign-up page is not proof that an existing account was found; do not complete registration as a substitute for login.

When the user must sign in, reauthenticate or complete verification on the Mac, keep the task tab open and follow [bitty-browser-control](../bitty-browser-control/SKILL.md) to request the chat panel and explain the iPhone PIN step. Do not substitute a login question or send them straight to the Computer screen.

### Separate groups for new MCP launches

During authorized setup, configure the profile's stdio command with its existing credential provider and trusted absolute `@playwright/mcp/cli.js` path. Keep `PLAYWRIGHT_MCP_EXTENSION_TOKEN` in the environment. Preserve any `--output-dir` and `--output-max-size` options after the label. The launcher ignores other MCP environment overrides except host and origin restrictions and URL redaction.

```sh
node <skill-directory>/scripts/start-session.mjs "$MCP_CLI" "$PROFILE_DIR" "$LABEL"
```

Each launch appends a random suffix to the group label so the official extension can resume that group independently. Existing fixed-name launchers remain supported. Never change MCP settings during cleanup.

## Diagnose connection failures

A connection timeout proves only that the connection was not established. Distinguish launch failure, profile selection, extension connection, and website authentication before asking the user to act. Do not say a connection screen opened or a permission was denied unless the tool result or observed UI establishes that fact.

If an authorized setup or repair requires launching an official MCP helper through the shell, retain sanitized launch diagnostics and check child-process exit or spawn errors. Do not emit tokens, private connection URLs, or password values. A sandboxed launch can fail to reach the running Chrome app; when evidence supports this, use the normal narrowly scoped escalation mechanism rather than repeatedly retrying or asking for browser approval. Do not disable the sandbox globally.

Request manual connection approval or authentication only after confirming the actual prompt, or clearly state that the UI cannot be observed and describe the uncertainty. After a failed launch, do not ask the user to find an unverified Connect button. On success, use a real browser tool response to verify the connection before reporting it as connected.

## Task tabs and cleanup

At the first tab listing, distinguish existing user tabs from tabs opened for this task, including a new blank bootstrap tab when its origin is known. A tab being visible to this MCP connection does not make it disposable. Keep this distinction as navigation and new tabs change the list.

Close each disposable tab you opened as soon as its work is done, without waiting for a cleanup request. A reply can end while browser work continues.

- Keep tabs the user asked to retain, results the user still needs to inspect or act on, and tabs needed for an ongoing task.
- Keep the original tab and connection during handoff or while waiting for user input or confirmation, including login, form entry and clarification. After resuming, close the task tab once it is no longer needed.
- Keep existing user tabs unless the user explicitly requests their closure.

For a launch via `start-session.mjs`, call `browser_evaluate` on the original Playwright blank **before navigating**. Keep only the returned name in task context after checking the configured label and 24-digit hex suffix. If unavailable, skip background resume for this launch. Never guess the name or print the connection URL.

```js
() => {
  const entries = navigation.entries();
  const previous = entries[0]?.url;
  if (location.href !== 'about:blank' || entries.length !== 2 ||
      previous?.split('?')[0] !== 'chrome-extension://mmlmfjhmonkocbjadbfplnigmagldckm/connect.html') return null;
  return new URL(previous).searchParams.get('tabGroupTitle');
}
```

Automatically record the profile, full session name and document ID in task context for each disposable HTTP(S) tab **while still connected**. Use `browser_evaluate` on that tab with `() => navigation.currentEntry?.id ? navigation.currentEntry.id + '@' + performance.timeOrigin : null` and refresh after navigation. Never ask the user for IDs or store page contents, URLs or tokens as cleanup evidence. A document ID alone does not establish ownership or completion.

Even when the Mac is locked, use `browser_tabs` with `action: "close"` and the confirmed tab index on the original connection. Use the latest tab list already returned by a tool, requesting a fresh list only when needed. Closing a tab renumbers the remaining tabs: use the updated response for the next close, or close confirmed indices in descending order from the same unchanged list. Stop on unexpected list changes or uncertain ownership; keep ambiguous tabs and report the limitation briefly.

Close tabs explicitly **before** disconnecting. In extension mode, `browser_close` or `Browser.close()` can end the connection while leaving real Chrome tabs and their group open. A missing page after reconnect or `Page.isClosed()` alone does not prove physical closure. Use successful explicit tab-close responses to check the remaining targets. After the last target closes, stop using MCP. Another MCP tab-list or page action can create a new blank tab.

After a lost connection, report any uncertain close. Never replay it or start an ordinary MCP connection to search for leftovers. It can create another group.

## On request — clean up leftovers

For general cleanup, close only finished Playwright tabs and verified empty Playwright tabs. Questions about the skill authorize no cleanup. Use the original live connection first, then the background commands below. Run the same commands while locked. Do not check the screen, invoke Computer Use or request macOS UI permissions for ordinary cleanup. Leave Chrome's profile database and MCP settings untouched.

### Count open tabs directly in Chrome

With the companion 1.1+ installed, use this read-only command first for counts and before and after requested cleanup, even while locked. Run it once per authorized profile, one at a time. It opens and closes a temporary command window. It needs no MCP connection, page scripts or screenshots.

```sh
node <skill-directory>/scripts/close-finished-tabs.mjs --extension-id "$EXTENSION_ID" "$PROFILE_DIR" --list
```

Report `windows`, `total`, `ungrouped` and group counts by profile. Each open group has a window ID, group ID, tab count and collapsed state. Only normal windows count. The command window, incognito tabs and closed saved groups are excluded. No titles or URLs are returned. If unavailable, report the count as unknown. Never infer ownership, disconnection or a verified close from these counts. Keep using the close response to verify each target.

### Find abandoned Playwright blanks without a previous task record

Use the updated companion and the official MCP prerequisites below. For each requested profile use its configured launcher label (D `Chrome D`, False `AXREN False`, Shape `Shape` on this installation).

```sh
node <skill-directory>/scripts/close-finished-tabs.mjs --extension-id "$EXTENSION_ID" "$PROFILE_DIR" --review "$LABEL"
node <skill-directory>/scripts/close-finished-tabs.mjs --extension-id "$EXTENSION_ID" "$PROFILE_DIR" --close-blanks "$LABEL" "$MCP_CLI" "$GROUP_ID" ...
```

Review returns group and tab IDs, a generated suffix, grey and idle flags and a hostname when visible. Keep this metadata private. A null host can also mean a restricted page. Select only unique, single-tab grey groups with a generated suffix, idle tab and null host. Exclude pending, retained and uncertain tabs. The close command repeats the review and resumes only selected candidates through the official extension. It checks twice for a pristine blank with either a matching extension launch or no prior history. The latter must predate reconnection and have no opener, referrer, window name or history state. A group name or color alone never authorizes closure. Report closed, skipped and fresh fallback counts separately. Verify the selected group IDs disappeared with `--list`. Do not retry uncertain closes.

### Close explicitly requested website tabs

Only when the user explicitly asks to close tabs on a specific site, review that exact hostname in the requested profile. Never use this path to expand a generic cleanup request. Use the returned group and tab IDs for each requested group (`-1` for ungrouped tabs).

```sh
node <skill-directory>/scripts/close-finished-tabs.mjs --extension-id "$EXTENSION_ID" "$PROFILE_DIR" --review-host "$HOST"
node <skill-directory>/scripts/close-finished-tabs.mjs --extension-id "$EXTENSION_ID" "$PROFILE_DIR" --close-host "$HOST" "$GROUP_ID" "$TAB_ID" ...
```

Exclude active clients, pending work and uncertain selections. Only idle HTTP(S) tabs in unshared grey groups or outside groups qualify. The helper checks for edits and rechecks the document and membership before closing. Verify with a fresh host review. These commands close open tabs only. Saved group deletion still requires the separate UI workflow.

### Resume a known finished task in the background

Even while locked, use the original profile directory and full recorded session name for a task independently known to be finished and disconnected. Exclude pending, retained, uncertain or already attempted tabs. Never derive targets after reconnecting, scan profiles, or infer ownership from names and colors. An unchanged document can still contain unsaved application state. Skip any such risk.

#### Same-named groups with the optional Chrome companion

When installed, use the companion for recorded HTTP(S) tabs, including duplicate group names. It uses Chrome group, tab and document IDs and opens a temporary command window. It skips active tabs and closes only unique matches. Use it once in place of MCP resume. A failure is unverified. Do not replay.

```sh
node <skill-directory>/scripts/close-finished-tabs.mjs --extension-id "$EXTENSION_ID" "$PROFILE_DIR" "$SESSION_NAME" "$DOCUMENT_ID"
```

Installation is separate and user-controlled. Never install automatically. On Chrome 137+, the user can load the reviewed `extension/` directory as an unpacked extension at `chrome://extensions` in the intended profile. Use its installed extension ID. It requests tab group and scripting access plus HTTP(S) host access, which permits reading and changing site data. Site access can be restricted to the task sites and `http://127.0.0.1` for the single local exchange. There is no background service. Never enable incognito access.

#### Single matching group with the official Playwright extension

Run once with the trusted installed `@playwright/mcp/cli.js` supporting `--resume-session`, official Chrome extension 0.7.0 or later, and that profile's existing authorized `PLAYWRIGHT_MCP_EXTENSION_TOKEN` in the process environment. Use the configured credential provider without printing the token or placing it on a command line. For example, in an existing Python launcher pass `env=credentials_env(token)` to `subprocess.run` using its existing profile-specific authorization. Do not modify the launcher. Skip this path if these prerequisites are missing.

```sh
node <skill-directory>/scripts/close-finished-tabs.mjs "$MCP_CLI" "$PROFILE_DIR" "$SESSION_NAME" "$DOCUMENT_ID"
```

- Pass one or more recorded document IDs as separate arguments for known finished HTTP(S) tabs opened by this task. Never use IDs obtained after reconnecting.
- For an explicit cleanup of an old Playwright blank with no recorded ID, replace the ID with `--empty-bootstrap`. Use only a known task session. The helper requires a single pristine blank with the matching official extension connection in its navigation history.

The extension resumes only one matching free gray group. Without a unique match it creates a fresh blank, which the helper verifies and closes separately. Never enable `--close-tabs-on-disconnect`, which also closes user-selected tabs. Report `closed`, `skipped` and `bootstrapClosed` (fresh blank only) separately. A failure leaves the outcome unverified. Do not retry.

### Inspect Chrome on an unlocked Mac

Use the Mac `computer-use` skill only for explicitly requested UI inspection, saved-group operations or screenshot verification. Never fall back to it automatically for skipped tabs.

1. Before accessing Chrome's UI, run `/usr/bin/swift <skill-directory>/scripts/screen-lock.swift`. If sandboxed access returns `unknown` or fails, retry this read-only check once with normal sandbox escalation. The helper checks the current user's logged-in console session. macOS may omit the lock flag while unlocked. Never log or save session data. Proceed only on a successful `false` result. On `true`, `unknown` or error, skip only the UI steps and report outstanding verification. Never unlock the Mac yourself.
2. Read `sky.get_app_state({ app: "com.google.Chrome" })`. If Computer Use is unavailable or permission is denied, stop and report the blocker. Never retry permissions or switch to Finder.
3. A missing or hidden window (`cgWindowNotFound`) is a separate case. If the user requested automatic cleanup including foregrounding or reopening Chrome, use that authorization without asking again. Run `/usr/bin/open -b com.google.Chrome` once without a URL, then refresh Chrome's state with Computer Use. Stop if activation was not requested or the window remains unavailable. Never infer a lock from a missing window or replay a close or delete action during recovery.

Verify the intended Chrome profile in the window. Inspect the tab strip and **⋮ → Tab groups**. Look for the configured `--session-name` or `PLAYWRIGHT_MCP_SESSION_NAME`, or the default `Playwright · <client>`. A gray group can indicate disconnection. Names and colors alone never establish ownership. Check members against the task and the Playwright extension's **Manage clients**. Never emit tokens or raw configuration or client-page output. Close the inspection tab only if you opened it.

Apply the same protections after disconnect, including pending user input or confirmation. Keep tabs unless you can rule out active clients. Summarize candidates by profile, group and tab count. If ownership is unclear, ask the user to identify the targets. Skip indistinguishable duplicates. Never act on a whole group with unrelated or uncertain tabs.

Choose one action per target and recheck its identity and members immediately before acting.

- **Close only** — Close individual confirmed disposable tabs with their own **×**. For a wholly disposable open group, right-click its header and choose **Close group**. This keeps the saved group.
- **Remove a saved group** — Go directly to **⋮ → Tab groups** and right-click the entry. Before **Delete group**, identify the exact group, explain that deletion can also close open tabs and remove the group across synced devices, and obtain explicit confirmation at that point. A general cleanup request does not authorize deletion. Recheck after confirmation. Any change to the target or membership invalidates approval.

Inspect the updated UI after each UI action. Stop on unexpected changes or unsaved work. Only when requested, capture and inspect a fresh Mac screenshot of Chrome via Computer Use. Check the tab strip and, for deletions, the Tab groups menu. Report verified closures, saved-group deletions, skipped items and any unverified result separately.
