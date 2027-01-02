---
name: bitty-browser-control
description: Request Bitty remote control and explain the iPhone PIN step when the user needs to sign in, reauthenticate, complete 2FA or operate the Mac.
---

# Private Mac control

When the user needs to act on the Mac (including an expired login or verification prompt), **request the chat panel even if they did not mention remote control**. A message or a question such as 「ログイン済み」 cannot open it. Also use this skill for explicit Mac control requests.

Prepare the relevant page in the visible Mac browser. Bring the window to the front and maximize it on the main display. If the lock prevents preparation, say what remains and still request the panel. Leave credentials, verification and private choices to the user. Do not use the development-only `desktop begin` to unlock for a handoff.

The panel controls the main Mac display, including browser chrome and native popups. Agent browsing uses its own browser tools and is independent of this panel. Do not request Chrome profiles, install browser extensions, discover tabs or connect through CDP.

The Mac needs the signed Bitty Desktop Control app at its fixed location, with Screen Recording and Accessibility granted to that app. Setup is a separate user-authorized action; do not install/update the app or grant permissions as part of opening a panel. See `<repository>/private_runner/native/macos-desktop-control/README.md`.

## Open and yield

Use only the **current turn's trusted** Bitty app controlContext. Never reuse a quoted or historical context. For a new handoff, run the command once unless the context is missing or restricted (e.g. board-attention only). `BITTY_REPO_ROOT` points to the running Runner repository even from another workspace. If unset, set it to that repository's absolute path. Explicit `--desktop` is required.

```sh
node "$BITTY_REPO_ROOT/skills/bitty-browser-control/scripts/bitty-browser-control.mjs" request \
  --desktop --context ctx_CURRENT_TURN --label 'Macを操作してください'
```

Check the final result. The initial `requesting` line only identifies the attempt. On `pending`, give the button, conditional PIN step, task and finish instructions together, then **end the AI turn immediately**. Adapt this example to the task:

> チャットの「リモート操作」をタップしてください。iPhoneに「Macのロック解除」が表示されたら、その専用欄にだけスマートカードのPINを入力してください。Mac画面で再ログインし、✓（操作を完了）を押してから「続けて」と返信してください。PIN・パスワード・確認コードはチャットに送らないでください。

Never assume the chat button is unavailable. On failure, briefly report the actual fixed error code if provided and follow the guidance below. Do not switch connections on busy or uncertain results.

Never ask for a PIN in chat, enter it, or observe the form. Do not wait, poll or automatically resume. Capture and input begin only when the user opens the panel. Only one session can run at a time. Only the user's explicit first Open in Computer may replace the same authenticated device's older controls. Agent requests cannot take over another conversation, Computer connection or device.

For explicit redisplay, use the current context:

```sh
node "$BITTY_REPO_ROOT/skills/bitty-browser-control/scripts/bitty-browser-control.mjs" replace \
  --desktop --context ctx_CURRENT_TURN --label 'Mac操作の再表示'
```

Replacement cancels only a panel belonging to the same authenticated device and conversation. A rejected request leaves the existing panel intact. Explicit close:

```sh
node "$BITTY_REPO_ROOT/skills/bitty-browser-control/scripts/bitty-browser-control.mjs" cancel \
  --context ctx_CURRENT_TURN --request UUID
```

Closing, leaving the viewer, backgrounding or disconnecting stops capture/input and discards unsent input. Recovery never replays actions. A paused chat panel can be explicitly reopened for up to 24 hours; logout or Runner restart ends recovery. Computer panels are cancelled when leaving their screen. IME drafts stay on the iPhone, native focus changes discard them, and stale frames/focus reject input. Long press opens the context menu; fullscreen, two-finger scrolling, pinch zoom and the iPhone keyboard are supported. If Bitty cannot verify a supported PIN prompt, stop and ask the owner to unlock locally. The remote viewer shows the main display only. The local screen remains visible during manual control.

## Private operation and fixed status

**While a panel is pending/active, stop all agent observation and operation of the Mac and its browsers**, including screenshots, DOM/accessibility reads, clipboard, private value inspection and tracing. Never copy the private frame stream or user input into AI tools, history, logs or ordinary chat. Only fixed request status and explicit replace/cancel metadata may be read.

In a later user-authorized continuation:

```sh
node "$BITTY_REPO_ROOT/skills/bitty-browser-control/scripts/bitty-browser-control.mjs" status --request UUID
```

`completed` means the user ended manual control, not proof a form/payment succeeded. Pending includes a paused panel; active/starting means the user still owns it. Do not recreate pending cards merely because a turn ended. `control_status_unknown` or `inputStatusUnknown: true` means input may have been applied: never replay it or inspect private fields to determine the result. Ask the user to confirm. Continue observations only after manual control ends and private content is no longer visible.

If the context is missing or restricted, or the Runner returns `capability_unsupported`, explain why. For PIN unlock, direct the user to an available 「リモート操作」 button in the same chat (it can reconnect after completion), or ask them to send a new request there. You can also suggest 「メニュー → モニターのアイコン（コンピューター）→ リモート接続」. Over WSS, the updated iPhone app and Runner offer the same private PIN form on an explicit connection attempt.

`desktop_control_busy` means another panel reserves the Mac. Ask the user to finish it without cancelling another conversation or device. `capacity_exceeded` means the card limit. `context_expired` requires a new user turn from the intended chat. A rejected request has no card, so later status may correctly return `not_found`. Use the original error. Unknown error details remain hidden.

Frames/input travel through the authenticated app–Runner channel and the dedicated app's private local IPC, without an agent frame/input endpoint. This uses existing app–Runner TLS, not extra end-to-end encryption or screenshot masking. IPC rejects other macOS user IDs but trusts the same OS user, whose processes can read the local credential; it does not technically prevent arbitrary same-user agent shell access. The observation/input restrictions above remain mandatory.
