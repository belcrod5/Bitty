---
name: bitty-browser-control
description: Hand an existing Chromium tab or, when explicitly requested, the Mac desktop to the user through a private Bitty control panel. Open, replace or close that panel on request. Use for user handoff, not agent browsing.
---

# Private browser and Mac control

## Mac desktop control

The user can also connect directly from the app’s Computer screen without an AI context. Only that explicit user Open can replace their same-device controls across conversations. Agent requests/replacements keep their original conversation binding and cannot take over another device or a Computer connection.

Use `--desktop` only when the user requests control of the Mac itself, browser chrome, native popups, or other desktop UI. A page control request must never silently become desktop control. Desktop control does not require Chrome, a profile, tab discovery, or a CDP connection. The page-only instructions below apply only when `--desktop` is absent.

The Mac needs the signed Bitty Desktop Control app installed at its fixed location outside repository worktrees, with Screen Recording and Accessibility granted to that app. Setup is a separate user-authorized action; do not install, replace the app, change permissions, or grant them through remote input as part of opening a panel. An app built with ad hoc signing does not provide stable permission identity across rebuilds. A desktop failure returns only a fixed `failureCode`; never inspect private pixels to diagnose setup.

```sh
node <skill-directory>/scripts/bitty-browser-control.mjs request \
  --desktop --context ctx_CURRENT_TURN --label 'Macを操作してください'
```

Tell the user to tap 「Macを開く」, then end the AI turn. The panel shows the Mac's main display and operates the Mac, including supported Chrome native popups. Other displays, Touch ID and protected system authentication screens are not guaranteed. The user can tap 「文字入力」 to open the iPhone keyboard. Native focus changes discard the draft; stale frames or focus reject input rather than replay it. IME drafts stay on the iPhone. Only one desktop control session can run at a time.

For an explicit redisplay request use `replace --desktop --context ctx_CURRENT_TURN --label 'Mac操作の再表示'`. Replacement is restricted to the same authenticated device and conversation. `cancel` and `status` use the request ID exactly as shown below for browser cards. Do not mix `--desktop` with page/profile/origin options, and do not fall back to a different control scope on failure.

Control starts only when the user opens the panel. Closing, leaving the viewer, backgrounding the app or disconnecting stops capture/input and drops unsent input; recovery never replays actions. While the desktop card is pending/active, **stop all agent observation and operation of the Mac and its browsers**, including screenshots, DOM/accessibility reads, clipboard, value inspection and tracing. Only fixed request status and explicit replace/cancel metadata may be read. Continue only after the user completes manual control, and do not inspect remaining private content.

Desktop frames and actions pass through the authenticated app–Runner connection and a private local connection to the dedicated Mac app. They never enter AI tool responses, chat history, response caches or application logs. This uses the same private viewer, frame acknowledgements and input ordering as page control; it does not expose a desktop screenshot or input endpoint to the agent.

The local IPC trusts the current macOS user: other user IDs are rejected and an active connection cannot be taken over, but another process running as that same user can read the local IPC credential. This does not technically block arbitrary same-user agent shell access. The observation/input restrictions above remain mandatory agent behavior.

## Page-only browser control

Use this skill when the user requests a browser control panel or needs private manual input. Agent browsing uses the installed browser tool and its own instructions; this skill's tab-matching and stop rules apply only to the private panel. The agent browser connection and Bitty extension are independent: the latter gives the user a private panel. Bitty `discover`/`request` do not reconnect Playwright or restore its tab ownership. Keep private input out of ordinary chat and request_user_input.

Ordinary Chrome uses the Bitty extension and Native Messaging host, installed once in the intended profile. Setup is documented in `<repository>/private_runner/browser-extension/README.md`; the installer is dry-run by default and initial installation needs user approval. Native Messaging stays on the local Mac through the owner-only Runner Unix socket. Later panel opens attach to the selected existing tab without Chrome's remote-debugging approval dialog.

## Identify and hand off the same tab

1. Identify the intended profile and the existing tab using the original browser tool's metadata. Go directly to Bitty discovery at its last observed final HTTP(S) origin even if Playwright shows only an empty/blank tab: its list covers its own tabs, not all of Chrome. Opening a panel does not require reconnecting Playwright.
2. Preserve the original connection and tab, including preparation failure. If agent access needs recovery, use the installed tool's documented connection flow in the same profile; discover the available official browser tools before declaring access unavailable. Official Chrome tooling can list profiles and connect to ordinary Chrome independently of Playwright. Do not invent APIs, create a replacement tab or copy/reset profiles. A Playwright approval screen is relevant only when that tool actually requests reconnection approval; it is not part of opening this panel. Only after observing that request, ask the user to select the original tab/group and Allow on the Mac. Do not approve for the user, extract extension tokens or put that screen in the HTTP(S) panel. A Bitty card does not retain or close the browser-tool tab.
3. Select the intended profile before tab discovery. Run `profiles` to read the saved name→fixed-ID mappings; when the user names a configured profile, use `discover --profile <name>` directly. Unknown names fail; do not guess another mapping. On the user’s explicit instruction to save a name, use `set-profile --name <name> --profile-id <confirmed UUID>` once. This stores only name/UUID mappings in the shared, gitignored, owner-only `private_runner/logs/browser-control-profiles.json`, so later sessions/worktrees can reuse the name. Names are case-sensitive; quote shell arguments containing spaces/parentheses. Setting an existing name explicitly replaces its mapping and preserves other names; no default profile is stored. `--profile`, `--profile-id`, and `--browser-id` are mutually exclusive. Run `browsers` to list connected `profileId` / `browserId` pairs (IDs only; no tab inspection). In the intended Chrome profile, the user can click the Bitty extension toolbar icon to copy its fixed **profile ID** once. Reuse that user-confirmed `profileId` with `discover --profile-id <ID>` and the final observed origin across restarts/reconnections; do not ask for a new ID each time. It is generated once in `chrome.storage.local`, never sync storage, and survives extension reloads. It is an identifier, not a credential. Never infer a named profile from list order, active state, or another profile’s matching URL/tab ID. An offline/unknown explicit profile fails without fallback; duplicate live profile IDs also fail without selection. Profile data cloning can duplicate that ID; resolve the duplicate before proceeding. `--browser-id` remains supported for one current native connection, mutually exclusive with `--profile-id`; omitting both is supported only for a single confirmed connection. Discovery returns the selected `profileId` when supported, the current `browserId` and matching `targetId`, Chrome `tabId`, and origin. Within that confirmed profile, use an actual Chrome `tabId` or CDP `targetId` from the original connection when available. With opaque tool IDs or tab indices, add `--url` with the exact final URL already observed by that tool. The CLI sends only a URL fingerprint and the extension filters locally, without returning other tabs' URLs, titles or contents. Select only a single match. Multiple matches for that same URL still require a shared actual ID; never use titles, active state or list order to guess. If no unique match or real-ID mapping is available, stop this panel request and explain the ambiguity; this does not mean agent browsing is unavailable. `browser_extension_update_required` means update the Runner, rerun `install-extension.mjs --apply` and reload the extension in Chrome; do not remove it for ordinary updates (see setup above); do not retry without the filter and choose arbitrarily.
4. Request a card with the selected **actual CDP targetId**, its `browserId`, and the **current turn's** Bitty app controlContext. BITTY_REPO_ROOT points to the repository running the Runner (automatically discovered when inside it). No page contents or private values are needed.
5. Tell the user to tap 「ブラウザを開く」 and operate the page. The command returns pending immediately. End the AI turn; do not wait, poll, or automatically resume. Do not rediscover while a panel is pending/active.

```sh
node <skill-directory>/scripts/bitty-browser-control.mjs profiles
node <skill-directory>/scripts/bitty-browser-control.mjs browsers
node <skill-directory>/scripts/bitty-browser-control.mjs discover --profile-id PROFILE_UUID --origin https://example.com --url https://example.com/account
node <skill-directory>/scripts/bitty-browser-control.mjs request \
  --context ctx_CURRENT_TURN --browser-id BROWSER_UUID --target-id CDP_PAGE_ID \
  --origin https://example.com --label 'ブラウザを操作してください'
```

A successful `discover` with `targets: []` means the extension is connected but has no matching tab. Before suggesting extension setup, check the intended tab's existence, profile and current origin using browser-tool metadata only. Retry with corrected metadata only; do not guess origins, switch profiles or open a replacement tab to make discovery succeed. If the tab cannot be located, report that limitation without claiming the extension is disconnected or that a particular cause is proven.

`browser_extension_not_connected` requires the intended profile/Chrome/Runner connection or one-time setup; never fall back from an explicit offline profile to another connection. `browser_extension_ambiguous` means multiple unselected connections or duplicate live profile IDs; never select arbitrarily. Leave other profiles enabled and use the intended profile’s fixed ID. Storage read/write failures prevent registration; do not invent a temporary ID. The fixed ID survives restarts/reloads, but extension removal/reinstallation or storage deletion changes it. Cloned profile storage must be reidentified in the cloned profile by removing/reinstalling Bitty before use. Updated native hosts and extensions must be installed/reloaded together; existing legacy-host/legacy-extension pairs retain only current connection-ID mode.

A browserId belongs to one native connection. After Chrome/native-host/Runner reconnection, use the same confirmed fixed profile ID for fresh discovery and a new card; never reuse an old card or substitute a new browserId in an existing card. App Wi-Fi changes/backgrounding do not change the native identity. Resolve a failed stale card in a new user-authorized turn; never replay uncertain input.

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

Page frames and actions travel only over the authenticated app–Runner connection and the selected local page connection (Native Messaging or loopback CDP). They are transient and never put into chat history, agent status, response caches, or application logs. The AI gets only request ID, status, an optional fixed uncertainty flag and a fixed desktop setup failure code when applicable. Keyboard-focus metadata contains only bounded editable/type/revision information and stays on the private app channel; no remote field values are returned. There is no screenshot masking or end-to-end encryption beyond the existing app–Runner TLS path; local CDP stays loopback-only. Do not pass user text via an alternate shell/MCP command, script, environment variable, or tool result.

Request rejection codes are fixed metadata: `desktop_control_busy` means another panel reserves the Mac; ask the user to close it without cancelling a foreign conversation or device. `capacity_exceeded` means a duplicate page reservation or the card limit. `context_expired` requires a new user turn from the intended chat. A rejected request has no card, so a subsequent `status` can correctly return `not_found`; use the original request error rather than inferring the reason from that status. Unknown backend error details remain hidden.
