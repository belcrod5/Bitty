---
name: playwright-browser
description: Use the installed Playwright MCP for browser tasks, select the requested Chrome profile, diagnose connection failures, and close disposable task tabs when finished. Preserve tabs needed for continuation or user handoff; specialized browser workflows keep their own connection rules.
---

# Playwright browser tasks

Use the installed official Playwright MCP tools. Keep the selected connection throughout the browser task unless the user changes the requested profile. This skill does not change connection approval or replace specialized browser workflows.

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

Before finishing browser work, decide whether each task tab is still needed:

- Keep tabs the user asked to retain, results the user still needs to inspect or act on, and tabs needed for an ongoing task.
- Keep the original tab and connection during authentication, clarification, or manual browser handoff. A pending or active private control panel can outlive the AI turn; follow its own skill and do not inspect or close its tab.
- Close only disposable task tabs once their browser work is complete. An AI reply ending is not itself the end of the browser task. Existing user tabs stay open unless the user explicitly requested their closure.

Use `browser_tabs` with `action: "close"` and the confirmed tab index on the original connection. Use the latest tab list already returned by a tool, requesting a fresh list only when needed. Closing a tab renumbers the remaining tabs: use the updated response for the next close, or close confirmed indices in descending order from the same unchanged list. Stop on unexpected list changes or uncertain ownership; keep ambiguous tabs and report the limitation briefly.

Close tabs explicitly **before** disconnecting. In extension mode, `browser_close` or `Browser.close()` can end the connection while leaving real Chrome tabs and their group open. A missing page after reconnect or `Page.isClosed()` alone does not prove physical closure. Use successful explicit tab-close responses to check the remaining targets. After the last target closes, stop; another tab-list or page action can create a new blank tab.

If the connection was lost before cleanup, do not create a replacement connection merely to search for leftovers, sweep Chrome groups by name, or claim they were closed. Briefly report that cleanup could not be verified. Retaining a tab deliberately is a valid outcome, not a cleanup failure.
