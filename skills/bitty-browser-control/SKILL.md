---
name: bitty-browser-control
description: Open, replace or close a private Bitty panel for the user to control the Mac. Use for user handoff, not agent browsing.
---

# Private Mac control

Use this skill when the user asks to control the Mac or requests a private control panel. The panel controls the main Mac display, including browser chrome and native popups. Agent browsing uses its own browser tools and is independent of this panel. Do not request Chrome profiles, install browser extensions, discover tabs or connect through CDP.

The Mac needs the signed Bitty Desktop Control app at its fixed location, with Screen Recording and Accessibility granted to that app. Setup is a separate user-authorized action; do not install/update the app or grant permissions as part of opening a panel. See `<repository>/private_runner/native/macos-desktop-control/README.md`.

## Open and yield

Use the **current turn's** Bitty app controlContext. `BITTY_REPO_ROOT` points to the running Runner repository and is discovered automatically inside that repository. Explicit `--desktop` is required; legacy page/profile flags are rejected rather than expanded into Mac control.

```sh
node <skill-directory>/scripts/bitty-browser-control.mjs request \
  --desktop --context ctx_CURRENT_TURN --label 'Macを操作してください'
```

Tell the user to tap 「Macを開く」, then **end the AI turn immediately**. Do not wait, poll or automatically resume. Capture and input begin only when the user opens the panel. One control session can run at a time. The user can also connect directly from the app's Computer screen without an AI context. Only its explicit first Open may replace the same authenticated device's older controls; agent requests cannot take over another conversation, Computer connection or device.

For explicit redisplay, use the current context:

```sh
node <skill-directory>/scripts/bitty-browser-control.mjs replace \
  --desktop --context ctx_CURRENT_TURN --label 'Mac操作の再表示'
```

Replacement cancels only a panel belonging to the same authenticated device and conversation. A rejected request leaves the existing panel intact. Explicit close:

```sh
node <skill-directory>/scripts/bitty-browser-control.mjs cancel \
  --context ctx_CURRENT_TURN --request UUID
```

Closing, leaving the viewer, backgrounding or disconnecting stops capture/input and discards unsent input. Recovery never replays actions. A paused chat panel can be explicitly reopened for up to 24 hours; logout or Runner restart ends recovery. Computer panels are cancelled when leaving their screen. IME drafts stay on the iPhone, native focus changes discard them, and stale frames/focus reject input. Long press opens the context menu; fullscreen, two-finger scrolling, pinch zoom and the iPhone keyboard are supported. The user must unlock the Mac locally; protected system authentication and other displays are unsupported.

## Private operation and fixed status

**While a panel is pending/active, stop all agent observation and operation of the Mac and its browsers**, including screenshots, DOM/accessibility reads, clipboard, private value inspection and tracing. Never copy the private frame stream or user input into AI tools, history, logs or ordinary chat. Only fixed request status and explicit replace/cancel metadata may be read.

In a later user-authorized continuation:

```sh
node <skill-directory>/scripts/bitty-browser-control.mjs status --request UUID
```

`completed` means the user ended manual control, not proof a form/payment succeeded. Pending includes a paused panel; active/starting means the user still owns it. Do not recreate pending cards merely because a turn ended. `control_status_unknown` or `inputStatusUnknown: true` means input may have been applied: never replay it or inspect private fields to determine the result. Ask the user to confirm. Continue observations only after manual control ends and private content is no longer visible.

Request errors are fixed metadata: `desktop_control_busy` means another panel reserves the Mac; ask the user to close it without cancelling another conversation or device. `capacity_exceeded` means the card limit. `context_expired` requires a new user turn from the intended chat. A rejected request has no card, so later status may correctly return `not_found`; use the original error. Unknown error details remain hidden.

Frames/input travel through the authenticated app–Runner channel and the dedicated app's private local IPC, without an agent frame/input endpoint. This uses existing app–Runner TLS, not extra end-to-end encryption or screenshot masking. IPC rejects other macOS user IDs but trusts the same OS user, whose processes can read the local credential; it does not technically prevent arbitrary same-user agent shell access. The observation/input restrictions above remain mandatory.
