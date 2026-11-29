---
name: bitty-browser-control
description: Hand an existing local Chromium tab from agent browser work to the user through a private Bitty remote control panel, or open, replace or close that panel on request. Guide manual browser-connection approval when restoring agent access to the same tab.
---

# Remote browser control

Use this skill when the user requests a browser control panel or agent browser work needs a manual step. The Playwright extension grants the agent access to selected tabs; the Bitty extension gives the user a private panel. Bitty `discover`/`request` do not reconnect Playwright or restore its tab ownership. Keep private input out of ordinary chat and request_user_input.

Ordinary Chrome uses the Bitty extension and Native Messaging host, installed once in the intended profile. Setup is documented in `<repository>/private_runner/browser-extension/README.md`; the installer is dry-run by default and initial installation needs user approval. Native Messaging stays on the local Mac through the owner-only Runner Unix socket. Later panel opens attach to the selected existing tab without Chrome's remote-debugging approval dialog.

## Identify and hand off the same tab

1. For a user panel, go directly to Bitty discovery at the page's last observed final HTTP(S) origin even if Playwright shows only an empty/blank tab: its list covers its own tabs, not all of Chrome. For agent browsing, reuse the original connection and Playwright MCP `browser_tabs` (`action: "list"`, then `"select"` when needed). If that connection cannot be recovered, use an official reconnection flow only when actually supported by the installed tool, keeping the same profile and original tab/group. Do not invent a connection API, create a replacement tab, or switch to an unrelated MCP/CDP connection or profile.
2. Preserve a healthy original connection and tab, including preparation failure; never copy profiles or close/reset the connection to force recovery. Use a retention operation only if the tool actually documents one. For official reconnection, make one attempt; if it is waiting for approval, yield without duplicate requests. Only after the tool reports an approval request or confirms its connection screen, ask the user to select the original tab/group and Allow on the Mac; an empty selection creates a blank tab. Do not approve for the user, extract extension tokens, or route that connection screen through the Bitty HTTP(S) panel. Do not claim Mac interaction is required without observing the approval request. See [Playwright's tab selection and ownership](https://github.com/microsoft/playwright/blob/main/packages/extension/README.md#browser-tab-selection). A Bitty card does not retain or close the browser-tool tab.
3. Run `discover` with the final origin observed after redirects. It returns `browserId` and matching `targetId`, Chrome `tabId`, and origin only. Confirm the intended profile; a single matching tab can then be selected. With several matches, compare an actual Chrome `tabId` or CDP `targetId` supplied by the original browser connection. MCP tab indices, opaque tool IDs, matching titles, and list order cannot establish that mapping. If the connection cannot expose a matching real ID, report that the intended tab cannot be distinguished and stop; do not try unsupported CDP methods or choose a candidate arbitrarily. `discover` does not expose URLs, titles, or page contents for further comparison.
4. Request a card with the selected **actual CDP targetId**, its `browserId`, and the **current turn's** Bitty app controlContext. BITTY_REPO_ROOT points to the repository running the Runner (automatically discovered when inside it). No page contents or private values are needed.
5. Tell the user to tap 「ブラウザを開く」 and operate the page. The command returns pending immediately. End the AI turn; do not wait, poll, or automatically resume. Do not rediscover while a panel is pending/active.

```sh
node <skill-directory>/scripts/bitty-browser-control.mjs discover --origin https://example.com
node <skill-directory>/scripts/bitty-browser-control.mjs request \
  --context ctx_CURRENT_TURN --browser-id BROWSER_UUID --target-id CDP_PAGE_ID \
  --origin https://example.com --label 'ブラウザを操作してください'
```

A successful `discover` with `targets: []` means the extension is connected but has no matching tab. Before suggesting extension setup, check the intended tab's existence, profile and current origin using browser-tool metadata only. Retry with corrected metadata only; do not guess origins, switch profiles or open a replacement tab to make discovery succeed. If the tab cannot be located, report that limitation without claiming the extension is disconnected or that a particular cause is proven.

`browser_extension_not_connected` requires the one-time setup or starting Chrome/Runner. `browser_extension_ambiguous` means several profiles are connected; do not select a profile arbitrarily. Keep Bitty installed/enabled only in the intended profile. A browserId belongs to one native connection: Chrome/native-host reconnection requires fresh discovery and a new card, so a stale request can never select another profile. App Wi-Fi changes/backgrounding do not change that native identity. Resolve a failed stale card in a new user-authorized turn; never replay uncertain input.

Only when the original browser connection already supplies a direct loopback Chromium CDP **page** WebSocket, use `--cdp-url ws://127.0.0.1:9222/devtools/page/PAGE_ID` instead of browserId/targetId. Do not enable remote debugging or attempt a new CDP connection for this handoff. External CUA/in-app browsers without local CDP or the Bitty extension are unsupported.

When the user explicitly asks to redisplay or replace the panel, use `replace` with the same browserId/targetId (or direct page CDP target) and the **current turn's** context. It cancels the previous panel only if it belongs to this authenticated device and conversation, then creates a new pending card. Validation failures leave the old panel available. The replacement retains the same page's last origin approved during manual control. Browser/page state and entered values remain in place; no page control session or stream is opened until the user taps Open. Ordinary `request` never cancels another card automatically.

```sh
node <skill-directory>/scripts/bitty-browser-control.mjs replace \
  --context ctx_CURRENT_TURN \
  --browser-id BROWSER_UUID --target-id CDP_PAGE_ID \
  --origin https://example.com --label 'ブラウザ操作の再表示'
```

When the user explicitly asks to close the panel, cancel that request using the current context:

```sh
node <skill-directory>/scripts/bitty-browser-control.mjs cancel \
  --context ctx_CURRENT_TURN --request UUID
```

Cancellation ends only the private control panel and discards queued input; it does not close the browser tab or undo actions already applied. Cancellation/replacement replies remain fixed status metadata. An uncertain in-flight action stays marked uncertain on a replacement card; never replay it to check the result.

The card stays in its original conversation after switching chats or ending a turn. Creation records only metadata, even when the phone is offline; Open establishes the private page stream after checking the original authenticated device and mounted conversation. Backgrounding, leaving the viewer, closing or completing clears private images and unsent input. A paused card can be explicitly reopened for up to 24 hours from creation; Runner restart or logout ends recovery. Connection recovery never replays input.

The private viewer supports a touchpad cursor (one-finger movement, tap to click, double-tap and drag), two-finger scrolling, pinch zoom, fullscreen and the iPhone keyboard. Uncommitted IME text stays on the device. Control covers the selected page, including supported editable elements; closed shadow-DOM editors, native select menus/popups, new tabs/windows, browser toolbar, OS dialogs and file pickers are unsupported.

Top-level navigation within the same page is allowed during manual control and the card displays its current origin. It never follows another tab. Each Open revalidates the same page target and the last origin approved during manual control.

**Yield the target browser to the user. Do not run browser actions, screenshots, DOM/accessibility reads, value inspections, network/console tracing, or page dumps while the card is pending/active.** Explicit user requests to cancel or replace the panel may use the metadata-only commands above. The app's page stream is private to the user; never fetch or copy it into an AI tool result. Do not make a second CDP connection or use shell/browser tools to observe manual input. The implementation cannot block arbitrary agent shell/CDP access; this restriction is an agent behavior rule.

In a later user-authorized continuation, read only the fixed status:

```sh
node <skill-directory>/scripts/bitty-browser-control.mjs status --request UUID
```

Continue the authorized task only after completed (the user pressed 操作を完了). This means manual control ended, not proof that a form/payment succeeded. Pending includes a paused card. Active/starting means the user still owns the page. Do not recreate or poll a pending card merely because the AI turn ended.

control_status_unknown or inputStatusUnknown: true means actions may have happened before a connection/input failure. A pending card with that flag can be reopened by the user to check the result; reopening does not clear the uncertainty. Never blindly replay or read private values to decide. Ask the user to confirm the result if needed. Even after control ends, avoid screenshots/DOM/value/tracing while private content remains visible; resume those observations only after the private page/form is gone.

Frames and actions travel only over the authenticated app–Runner connection and the selected local page connection (Native Messaging or loopback CDP). They are transient and never put into chat history, agent status, response caches, or application logs. The AI gets only request ID, status and an optional fixed uncertainty flag. Keyboard-focus metadata contains only bounded editable/type/revision information and stays on the private app channel; no remote field values are returned. There is no screenshot masking or end-to-end encryption beyond the existing app–Runner TLS path; local CDP stays loopback-only. Do not pass user text via an alternate shell/MCP command, script, environment variable, or tool result.
