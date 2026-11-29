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
  var failure: String?

  override func viewDidLoad() {
    super.viewDidLoad()
    keyboard.frame = CGRect(x: 20, y: 80, width: 1, height: 1)
    keyboard.alpha = 0.01
    keyboard.isUserInteractionEnabled = false
    view.addSubview(keyboard)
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

  func runTests() async {
    keyboard.nextRevision = "first"
    keyboard.updateFocus()
    try? await Task.sleep(nanoseconds: 300_000_000)
    let input = keyboard.subviews.compactMap { $0 as? BrowserKeyboardTextView }.first!
    let accessory = input.inputAccessoryView as! BrowserKeyboardAccessory
    check(input.isFirstResponder, "native input did not acquire focus")
    check(accessory.pasteControl.target === keyboard, "standard paste control has wrong target")
    accessory.layoutIfNeeded()
    check(accessory.bounds.height >= 44, "paste button disappears without an IME draft")
    let button = accessory.pasteControl
    check(accessory.window != nil, "accessory never attached to the keyboard window")
    let center = button.convert(CGPoint(x: button.bounds.midX, y: button.bounds.midY), to: accessory.window)
    let hit = accessory.window?.hitTest(center, with: nil)
    check(hit === button || hit?.isDescendant(of: button) == true, "paste button cannot receive touch through its keyboard window")
    var ancestor: UIView? = button
    while let view = ancestor {
      check(!view.isHidden && view.alpha > 0.01, "paste button inherits hidden input visibility")
      ancestor = view.superview
    }

    events = []
    keyboard.paste(itemProviders: [NSItemProvider(object: "日本語\nline 👨‍👩‍👧‍👦" as NSString)])
    await waitForPaste()
    check(text() == "日本語\nline 👨‍👩‍👧‍👦", "Unicode/multiline paste changed text")
    check(events.allSatisfy { $0["focusRevision"] as? String == "first" }, "paste lost focus ownership")
    check(events.allSatisfy { $0["key"] == nil }, "multiline paste submitted Enter")
    check(input.text.isEmpty, "pasted contents retained in native buffer")

    events = []
    keyboard.paste(itemProviders: [NSItemProvider(object: "\n" as NSString)])
    await waitForPaste()
    check(text() == "\n" && events.allSatisfy { $0["key"] == nil }, "newline-only paste became Enter")
    events = []
    let acceptsReturn = keyboard.textView(input, shouldChangeTextIn: NSRange(location: 0, length: 0), replacementText: "\n")
    check(!acceptsReturn && events.count == 1 && events.first?["key"] as? String == "Enter", "typed Return delegate no longer sends Enter")

    events = []
    let longText = String(repeating: "a", count: 4095) + "👨‍👩‍👧‍👦" + String(repeating: "é", count: 4096)
    keyboard.paste(itemProviders: [NSItemProvider(object: longText as NSString)])
    await waitForPaste()
    check(text() == longText, "long Unicode paste lost characters")
    check(events.count == 3 && events.allSatisfy { ($0["text"] as? String)?.utf16.count ?? 4097 <= 4096 }, "paste bypassed existing chunk bounds")

    events = []
    input.setMarkedText("変換中", selectedRange: NSRange(location: 3, length: 0))
    check(events.isEmpty, "IME draft escaped before commit")
    keyboard.paste(itemProviders: [NSItemProvider(object: "貼付" as NSString)])
    await waitForPaste()
    check(text() == "変換中貼付", "paste lost or reordered existing IME composition")

    events = []
    keyboard.paste(itemProviders: [delayedProvider("stale")])
    keyboard.nextRevision = "second"
    keyboard.updateFocus()
    try? await Task.sleep(nanoseconds: 400_000_000)
    check(events.isEmpty, "delayed paste reached a different field")

    events = []
    keyboard.paste(itemProviders: [delayedProvider("stale same revision")])
    keyboard.nextRevision = nil
    keyboard.updateFocus()
    keyboard.nextRevision = "second"
    keyboard.updateFocus()
    try? await Task.sleep(nanoseconds: 400_000_000)
    check(events.isEmpty, "delayed paste survived clearing and republishing the same focus revision")

    events = []
    keyboard.paste(itemProviders: [delayedProvider("closed")])
    keyboard.nextRevision = nil
    keyboard.updateFocus()
    try? await Task.sleep(nanoseconds: 400_000_000)
    check(events.isEmpty, "delayed paste survived control close")

    keyboard.kind = "password"
    keyboard.nextRevision = "secure"
    keyboard.updateFocus()
    events = []
    check(input.isSecureTextEntry, "password input lost secure mode")
    keyboard.paste(itemProviders: [NSItemProvider(object: "secret" as NSString)])
    await waitForPaste()
    check(text() == "secret" && input.text.isEmpty, "secure paste did not use transient input path")

    events = []
    keyboard.paste(itemProviders: [delayedProvider("accepted")])
    check(!button.isEnabled, "paste button remains enabled during a pending load")
    keyboard.paste(itemProviders: [NSItemProvider(object: "ignored" as NSString)])
    await waitForPaste()
    check(text() == "accepted" && button.isEnabled, "overlapping paste bypassed the pending-load guard")

    events = []
    keyboard.paste(itemProviders: [delayedProvider("later"), NSItemProvider(object: "first" as NSString)])
    await waitForPaste()
    check(text() == "later\nfirst", "item-provider completion reordered pasted fragments")

    let result = failure.map { "FAIL: \($0)" } ?? "PASS: paste accessory, Unicode/chunking, newline/Return, IME order, focus/close cancellation, secure fields, provider order"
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
