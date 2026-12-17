---
name: playwright-browser
description: Use Playwright MCP for browser tasks, Chrome profile selection and connection diagnosis. Automatically close finished task tabs, keep tabs awaiting user input and handle requests to clean up leftover Chrome tabs and saved groups (「Playwright のタブやグループを掃除して」).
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

Use `browser_tabs` with `action: "close"` and the confirmed tab index on the original connection. Use the latest tab list already returned by a tool, requesting a fresh list only when needed. Closing a tab renumbers the remaining tabs: use the updated response for the next close, or close confirmed indices in descending order from the same unchanged list. Stop on unexpected list changes or uncertain ownership; keep ambiguous tabs and report the limitation briefly.

Close tabs explicitly **before** disconnecting. In extension mode, `browser_close` or `Browser.close()` can end the connection while leaving real Chrome tabs and their group open. A missing page after reconnect or `Page.isClosed()` alone does not prove physical closure. Use successful explicit tab-close responses to check the remaining targets. After the last target closes, stop; another tab-list or page action can create a new blank tab.

If the connection was lost, report unverified cleanup. Never start a new MCP connection to look for leftovers. It has its own tabs and can create another group.

## On request — clean up leftovers

For a preview or unclear scope, list candidates only and ask for any missing scope before acting. Use the original live connection for known task tabs as above. For leftovers outside it, use the Mac `computer-use` skill to operate Chrome's own UI only on request. If unavailable or access is denied, report what could not be done. Leave Chrome's profile database and MCP settings untouched.

Verify the intended Chrome profile in the window. Inspect the tab strip and **⋮ → Tab groups**. Look for the configured `--session-name` or `PLAYWRIGHT_MCP_SESSION_NAME`, or the default `Playwright · <client>`. A gray group can indicate disconnection. Names and colors alone never establish ownership. Check members against the task and the Playwright extension's **Manage clients**. Never emit tokens or raw configuration or client-page output. Close the inspection tab only if you opened it.

Apply the same protections after disconnect, including pending user input or confirmation. Keep tabs unless you can rule out active clients. Summarize candidates by profile, group and tab count. If ownership is unclear, ask the user to identify the targets. Skip indistinguishable duplicates. Never act on a whole group with unrelated or uncertain tabs.

Choose one action per target and recheck its identity and members immediately before acting.

- **Close only** — Close individual confirmed disposable tabs with their own **×**. For a wholly disposable open group, right-click its header and choose **Close group**. This keeps the saved group.
- **Remove a saved group** — Go directly to **⋮ → Tab groups** and right-click the entry. Before **Delete group**, identify the exact group, explain that deletion can also close open tabs and remove the group across synced devices, and obtain explicit confirmation at that point. A general cleanup request does not authorize deletion. Recheck after confirmation. Any change to the target or membership invalidates approval.

Inspect the updated UI after each action. Stop on unexpected changes or unsaved work. Report verified closures, saved-group deletions and skipped items separately.
