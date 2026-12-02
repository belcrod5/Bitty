---
name: playwright-browser
description: Use the installed Playwright MCP for browser tasks and close disposable task tabs when finished, while preserving tabs needed for continuation or user handoff. Applies to ordinary browsing through Playwright MCP; specialized browser workflows keep their own connection and handoff rules.
---

# Playwright browser tasks

Use the installed official Playwright MCP tools. Keep the same connection throughout the browser task. This skill adds task cleanup; it does not change connection approval, switch transports, or replace a specialized workflow such as shopping or a private browser control panel.

At the first tab listing, distinguish existing user tabs from tabs opened for this task, including a new blank bootstrap tab when its origin is known. A tab being visible to this MCP connection does not make it disposable. Keep this distinction as navigation and new tabs change the list.

Before finishing browser work, decide whether each task tab is still needed:

- Keep tabs the user asked to retain, results the user still needs to inspect or act on, and tabs needed for an ongoing task.
- Keep the original tab and connection during authentication, clarification, or manual browser handoff. A pending or active private control panel can outlive the AI turn; follow its own skill and do not inspect or close its tab.
- Close only disposable task tabs once their browser work is complete. An AI reply ending is not itself the end of the browser task. Existing user tabs stay open unless the user explicitly requested their closure.

Use `browser_tabs` with `action: "close"` and the confirmed tab index on the original connection. Use the latest tab list already returned by a tool, requesting a fresh list only when needed. Closing a tab renumbers the remaining tabs: use the updated response for the next close, or close confirmed indices in descending order from the same unchanged list. Stop on unexpected list changes or uncertain ownership; keep ambiguous tabs and report the limitation briefly.

Close tabs explicitly **before** disconnecting. In extension mode, `browser_close` or `Browser.close()` can end the connection while leaving real Chrome tabs and their group open. A missing page after reconnect or `Page.isClosed()` alone does not prove physical closure. Use successful explicit tab-close responses to check the remaining targets. After the last target closes, stop; another tab-list or page action can create a new blank tab.

If the connection was lost before cleanup, do not create a replacement connection merely to search for leftovers, sweep Chrome groups by name, or claim they were closed. Briefly report that cleanup could not be verified. Retaining a tab deliberately is a valid outcome, not a cleanup failure.
