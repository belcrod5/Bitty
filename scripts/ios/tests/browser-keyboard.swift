import UIKit

// The harness substitutes only the Expo container and event sink, not UIKit input behavior.
final class AppContext {}
class ExpoView: UIView {
  required init(appContext: AppContext? = nil) { super.init(frame: .zero) }
  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
}
var events = [[String: Any]]()
struct EventDispatcher {
  func callAsFunction(_ event: [String: Any]) { events.append(event) }
}

final class BrowserKeyboardController: UIViewController {
  let keyboard = BittyBrowserKeyboardView()
  let controls = UIView()
  var pasteboardReads = 0
  var failure: String?

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .white
    controls.frame = CGRect(x: 20, y: 80, width: 44, height: 44)
    controls.backgroundColor = .white
    keyboard.frame = CGRect(x: 0, y: 0, width: 44, height: 44)
    controls.addSubview(keyboard)
    view.addSubview(controls)
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    Task { await runTests() }
  }

  func check(_ condition: @autoclosure () -> Bool, _ message: String) {
    if !condition(), failure == nil { failure = message }
  }

  func waitForPaste() async {
    for _ in 0..<100 {
      if !events.isEmpty { return }
      try? await Task.sleep(nanoseconds: 20_000_000)
    }
  }

  func text() -> String { events.compactMap { $0["text"] as? String }.joined() }

  func delayedProvider(_ text: String) -> NSItemProvider {
    let provider = NSItemProvider()
    provider.registerDataRepresentation(forTypeIdentifier: "public.utf8-plain-text", visibility: .all) { completion in
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { completion(text.data(using: .utf8), nil) }
      return nil
    }
    return provider
  }

  func paste(_ providers: [NSItemProvider]) {
    keyboard.readPasteboard = { self.pasteboardReads += 1; return providers }
    keyboard.subviews.compactMap { $0 as? UIButton }.first!.sendActions(for: .touchUpInside)
  }

  func runTests() async {
    keyboard.updateFocus()
    var button = keyboard.subviews.compactMap { $0 as? UIButton }.first!
    paste([NSItemProvider(object: "ignored" as NSString)])
    check(pasteboardReads == 0, "unfocused tap read the clipboard")
    check(!button.isEnabled, "unfocused paste button is enabled")
    NotificationCenter.default.post(name: UIPasteboard.changedNotification, object: nil)
    try? await Task.sleep(nanoseconds: 100_000_000)
    check(!button.isEnabled, "clipboard notification enabled an unfocused paste button")
    keyboard.keyboardOpen = true
    keyboard.nextRevision = "first"
    keyboard.updateFocus()
    try? await Task.sleep(nanoseconds: 300_000_000)
    let input = keyboard.subviews.compactMap { $0 as? BrowserKeyboardTextView }.first!
    let accessory = input.inputAccessoryView as! BrowserCompositionPreview
    button = keyboard.subviews.compactMap { $0 as? UIButton }.first!
    check(input.isFirstResponder, "native input did not acquire focus")
    check(button.actions(forTarget: keyboard, forControlEvent: .touchUpInside)?.contains("pasteFromClipboard") == true, "row paste button has wrong action")
    check(button.title(for: .normal) == nil && button.image(for: .normal) != nil && button.accessibilityLabel == "ペースト", "paste icon lost its image or accessible label")
    check(button.tintColor == keyboard.foregroundColor, "paste icon does not use the toolbar tint")
    check(button.image(for: .normal)?.size.height ?? 45 <= 26 && button.image(for: .normal)?.size.width ?? 45 <= 26, "paste glyph is larger than the other toolbar icons")
    check(button.frame == keyboard.bounds && button.bounds.size == CGSize(width: 44, height: 44), "paste button does not use the toolbar 44-point target")
    check(input.bounds.size == CGSize(width: 1, height: 1) && !input.isUserInteractionEnabled && input.alpha < 0.02, "native input is no longer hidden")
    check(accessory.intrinsicContentSize.height == 0 && !accessory.subviews.contains(where: { $0 is UIPasteControl }), "paste button remains in keyboard accessory")
    let center = button.convert(CGPoint(x: button.bounds.midX, y: button.bounds.midY), to: view.window)
    let hit = view.window?.hitTest(center, with: nil)
    check(hit === button || hit?.isDescendant(of: button) == true, "row paste button cannot receive touch")
    let image = UIGraphicsImageRenderer(bounds: controls.bounds).image { _ in
      controls.drawHierarchy(in: controls.bounds, afterScreenUpdates: true)
    }
    let imageURL = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("controls.png")
    try! image.pngData()!.write(to: imageURL)

    events = []
    paste([NSItemProvider(object: "日本語\nline 👨‍👩‍👧‍👦" as NSString)])
    await waitForPaste()
    check(text() == "日本語\nline 👨‍👩‍👧‍👦", "Unicode/multiline paste changed text")
    check(events.allSatisfy { $0["focusRevision"] as? String == "first" }, "paste lost focus ownership")
    check(events.allSatisfy { $0["key"] == nil }, "multiline paste submitted Enter")
    check(input.text.isEmpty, "pasted contents retained in native buffer")

    events = []
    paste([NSItemProvider(object: "\n" as NSString)])
    await waitForPaste()
    check(text() == "\n" && events.allSatisfy { $0["key"] == nil }, "newline-only paste became Enter")
    events = []
    let acceptsReturn = keyboard.textView(input, shouldChangeTextIn: NSRange(location: 0, length: 0), replacementText: "\n")
    check(!acceptsReturn && events.count == 1 && events.first?["key"] as? String == "Enter", "typed Return delegate no longer sends Enter")

    events = []
    let longText = String(repeating: "a", count: 4095) + "👨‍👩‍👧‍👦" + String(repeating: "é", count: 4096)
    paste([NSItemProvider(object: longText as NSString)])
    await waitForPaste()
    check(text() == longText, "long Unicode paste lost characters")
    check(events.count == 3 && events.allSatisfy { ($0["text"] as? String)?.utf16.count ?? 4097 <= 4096 }, "paste bypassed existing chunk bounds")

    events = []
    input.setMarkedText("変換中", selectedRange: NSRange(location: 3, length: 0))
    check(events.isEmpty, "IME draft escaped before commit")
    paste([NSItemProvider(object: "貼付" as NSString)])
    await waitForPaste()
    check(text() == "変換中貼付", "paste lost or reordered existing IME composition")

    events = []
    keyboard.readPasteboard = {
      self.pasteboardReads += 1
      input.resignFirstResponder()
      return [NSItemProvider(object: "lost local focus" as NSString)]
    }
    button.sendActions(for: .touchUpInside)
    keyboard.updateFocus()
    try? await Task.sleep(nanoseconds: 100_000_000)
    check(text() == "lost local focus" && button.isEnabled, "paste unnecessarily depended on the local keyboard responder")
    keyboard.nextRevision = "local-focus-restored"
    keyboard.updateFocus()

    events = []
    keyboard.readPasteboard = {
      self.pasteboardReads += 1
      self.keyboard.nextRevision = nil
      self.keyboard.updateFocus()
      self.keyboard.nextRevision = "local-focus-restored"
      self.keyboard.updateFocus()
      return [NSItemProvider(object: "stale acquisition" as NSString)]
    }
    button.sendActions(for: .touchUpInside)
    try? await Task.sleep(nanoseconds: 100_000_000)
    check(events.isEmpty, "clipboard acquisition survived clearing and restoring the same field")

    events = []
    paste([delayedProvider("stale")])
    keyboard.nextRevision = "second"
    keyboard.updateFocus()
    try? await Task.sleep(nanoseconds: 400_000_000)
    check(events.isEmpty, "delayed paste reached a different field")

    events = []
    paste([delayedProvider("stale same revision")])
    keyboard.nextRevision = nil
    keyboard.updateFocus()
    keyboard.nextRevision = "second"
    keyboard.updateFocus()
    try? await Task.sleep(nanoseconds: 400_000_000)
    check(events.isEmpty, "delayed paste survived clearing and republishing the same focus revision")

    events = []
    paste([delayedProvider("closed")])
    keyboard.nextRevision = nil
    keyboard.updateFocus()
    try? await Task.sleep(nanoseconds: 400_000_000)
    check(events.isEmpty, "delayed paste survived control close")
    button = keyboard.subviews.compactMap { $0 as? UIButton }.first!
    check(!button.isEnabled, "closed input left paste button enabled")
    let readsBeforeClosedTap = pasteboardReads
    paste([NSItemProvider(object: "closed tap" as NSString)])
    check(pasteboardReads == readsBeforeClosedTap, "closed input tap read the clipboard")

    keyboard.kind = "password"
    keyboard.nextRevision = "secure"
    keyboard.updateFocus()
    events = []
    check(input.isSecureTextEntry, "password input lost secure mode")
    paste([NSItemProvider(object: "secret" as NSString)])
    await waitForPaste()
    check(text() == "secret" && input.text.isEmpty, "secure paste did not use transient input path")

    events = []
    let readsBeforeOverlappingTaps = pasteboardReads
    paste([delayedProvider("accepted")])
    button = keyboard.subviews.compactMap { $0 as? UIButton }.first!
    check(!button.isEnabled, "paste button remains enabled during a pending load")
    paste([NSItemProvider(object: "ignored" as NSString)])
    await waitForPaste()
    check(text() == "accepted" && button.isEnabled && pasteboardReads == readsBeforeOverlappingTaps + 1, "overlapping paste bypassed the pending-load guard")

    events = []
    paste([delayedProvider("later"), NSItemProvider(object: "first" as NSString)])
    await waitForPaste()
    check(text() == "later\nfirst", "item-provider completion reordered pasted fragments")

    keyboard.keyboardOpen = false
    keyboard.nextRevision = "keyboard-closed"
    keyboard.updateFocus()
    events = []
    check(!input.isFirstResponder && button.isEnabled, "closing the keyboard disabled focused paste")
    paste([NSItemProvider(object: "without keyboard" as NSString)])
    await waitForPaste()
    check(text() == "without keyboard" && !input.isFirstResponder, "paste opened or depended on the keyboard")

    events = []
    paste([delayedProvider("after permission")])
    keyboard.applicationState = { .inactive }
    try? await Task.sleep(nanoseconds: 400_000_000)
    check(events.isEmpty && !button.isEnabled, "paste escaped while an iOS permission prompt was active")
    keyboard.applicationState = { .active }
    NotificationCenter.default.post(name: UIApplication.didBecomeActiveNotification, object: nil)
    await waitForPaste()
    check(text() == "after permission" && !input.isFirstResponder, "permission prompt lost the pending paste")

    events = []
    paste([delayedProvider("background paste")])
    keyboard.applicationState = { .background }
    NotificationCenter.default.post(name: UIApplication.didEnterBackgroundNotification, object: nil)
    try? await Task.sleep(nanoseconds: 400_000_000)
    keyboard.applicationState = { .active }
    NotificationCenter.default.post(name: UIApplication.didBecomeActiveNotification, object: nil)
    try? await Task.sleep(nanoseconds: 100_000_000)
    check(events.isEmpty && !button.isEnabled && input.text.isEmpty, "backgrounding retained or replayed clipboard input")

    let result = failure.map { "FAIL: \($0)" } ?? "PASS: icon row paste, disabled gating, Unicode/chunking, newline/Return, IME order, focus/close cancellation, secure fields, provider order, keyboard-closed paste, inactive permission deferral, background cancellation"
    let url = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("result.txt")
    try! result.write(to: url, atomically: true, encoding: .utf8)
  }
}

@main final class BrowserKeyboardApp: UIResponder, UIApplicationDelegate {
  var window: UIWindow?
  func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
    let window = UIWindow(frame: UIScreen.main.bounds)
    window.rootViewController = BrowserKeyboardController()
    self.window = window
    window.makeKeyAndVisible()
    return true
  }
}
