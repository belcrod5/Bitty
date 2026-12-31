# Screenshots during development

For a web page, use Playwright MCP `browser_take_screenshot` or `page.screenshot()`. For a Godot game, use the rendered viewport after `RenderingServer.frame_post_draw` with `get_viewport().get_texture().get_image()`. These capture app content directly. A Mac display screenshot can include the black panel. Never expand an app-only request to the whole display.

## One main-display PNG behind the Bitty panel

Use only for an explicit request in the current foreground Bitty Codex chat. Do not observe a pending or active manual control panel, authentication UI or private input. The Swift script checks the console and curtain, but cannot verify chat consent. Never run capture separately, reuse an unlock or remove the panel.

Use macOS 14+ and Swift from the same execution environment for both steps. Substitute the actual skill directory and this turn's trusted context. The permission check captures nothing and does not prompt.

```sh
swift "<skill>/scripts/desktop-screenshot.swift" --check
```

If permission is missing, stop before unlocking. The command's host needs its own screen recording grant. Bitty Desktop Control's grant does not transfer. Have the owner manually unlock and check System Settings → Privacy & Security → Screen & System Audio Recording. If the host is unclear, only at the owner's explicit request, with them at the unlocked Mac and no curtain, run `swift -e 'import CoreGraphics; _ = CGRequestScreenCaptureAccess()'` from the same host to request a prompt. Let the owner decide in macOS. Never change settings automatically.

On a successful check, follow the [temporary unlock rules](../SKILL.md). Specify the purpose, capture scope and intended use in the reason. Request fresh approval once. The CLI succeeds only for `active` on begin. Run the following together so end runs immediately even on capture failure.

```sh
(
  scripts="<skill>/scripts"
  context="<current-controlContext>"
  node "$scripts/bitty-session.mjs" desktop begin --context "$context" --reason "黒幕を除くメイン画面全体を1枚撮影し、このチャットで確認します" || exit 1
  trap 'node "$scripts/bitty-session.mjs" desktop end --context "$context" || exit 1' EXIT
  swift "$scripts/desktop-screenshot.swift" --capture
)
```

Only `relocked` confirms relock. Report any failure and stop without retrying. Inspect the owner-only PNG only after relock. Keep it local unless the owner requested delivery. Remove temporary output and its empty directory after verification, preserving requested deliverables.
