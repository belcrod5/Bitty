import AppKit
import Carbon.HIToolbox
import ScreenCaptureKit

func stop(_ reason: String) -> Never {
    FileHandle.standardError.write(Data((reason + "\n").utf8))
    exit(1)
}

func unlocked(_ session: [String: Any]?) -> Bool {
    guard let session, session[kCGSessionUserIDKey as String] as? uid_t == getuid(),
          session[kCGSessionOnConsoleKey as String] as? Bool == true,
          session[kCGSessionLoginDoneKey as String] as? Bool == true else { return false }
    // macOS may omit the lock flag on an unlocked console.
    guard let flag = session["CGSSessionScreenIsLocked"] else { return true }
    guard let value = flag as? NSNumber, CFGetTypeID(value) == CFBooleanGetTypeID() else { return false }
    return !value.boolValue
}

func requireUnlockedConsole() {
    guard unlocked(CGSessionCopyCurrentDictionary() as? [String: Any]), !IsSecureEventInputEnabled()
    else { stop("console unavailable or secure input active") }
}

func matchesCurtain(bundle: String?, layer: Int, frame: CGRect, display: CGRect) -> Bool {
    bundle == "com.bitty.private-runner.desktop-control" && layer == NSWindow.Level.screenSaver.rawValue &&
        !display.isEmpty && frame == display
}

func mainCurtain() async throws -> (SCDisplay, SCWindow) {
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
    let id = CGMainDisplayID()
    guard let display = content.displays.first(where: { $0.displayID == id }),
          display.frame == CGDisplayBounds(id), CGDisplayIsAsleep(id) == 0 else { stop("main display unavailable") }
    let matches = content.windows.filter {
        $0.isOnScreen && matchesCurtain(bundle: $0.owningApplication?.bundleIdentifier,
                                       layer: $0.windowLayer, frame: $0.frame, display: display.frame)
    }
    let helper = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications/Bitty Desktop Control.app")
    guard matches.count == 1, let curtain = matches.first, let owner = curtain.owningApplication,
          NSRunningApplication(processIdentifier: owner.processID)?.bundleURL?.path == helper.path
    else { stop("expected one Bitty curtain") }
    requireUnlockedConsole()
    return (display, curtain)
}

@available(macOS 14, *)
func capture() async throws -> Data {
    requireUnlockedConsole()
    let (display, curtain) = try await mainCurtain()
    let config = SCStreamConfiguration()
    config.width = display.width
    config.height = display.height
    config.showsCursor = false
    let filter = SCContentFilter(display: display, excludingWindows: [curtain])
    let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
    let (current, panel) = try await mainCurtain()
    guard current.displayID == display.displayID, current.frame == display.frame,
          panel.windowID == curtain.windowID, panel.owningApplication?.processID == curtain.owningApplication?.processID,
          let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])
    else { stop("display or curtain changed, or encoding failed") }
    return png
}

#if SELF_TEST
let session: [String: Any] = [kCGSessionUserIDKey as String: getuid(), kCGSessionOnConsoleKey as String: true,
                              kCGSessionLoginDoneKey as String: true]
precondition(unlocked(session) && !unlocked(nil))
let rejected: [(String, Any)] = [("CGSSessionScreenIsLocked", true), ("CGSSessionScreenIsLocked", 0),
                                 (kCGSessionUserIDKey as String, getuid() &+ 1),
                                 (kCGSessionOnConsoleKey as String, false), (kCGSessionLoginDoneKey as String, false)]
for (key, value) in rejected {
    var invalid = session
    invalid[key] = value
    precondition(!unlocked(invalid))
}
let frame = CGRect(x: 0, y: 0, width: 1920, height: 1080)
let bundle = "com.bitty.private-runner.desktop-control"
let level = NSWindow.Level.screenSaver.rawValue
precondition(matchesCurtain(bundle: bundle, layer: level, frame: frame, display: frame))
precondition(!matchesCurtain(bundle: nil, layer: level, frame: frame, display: frame))
precondition(!matchesCurtain(bundle: bundle, layer: 0, frame: frame, display: frame))
precondition(!matchesCurtain(bundle: bundle, layer: level, frame: frame.offsetBy(dx: -1920, dy: 0), display: frame))
print("PASS console and curtain checks")
#else
let args = Array(CommandLine.arguments.dropFirst())
guard args == ["--check"] || args == ["--capture"] else { stop("expected --check or --capture") }
do {
    guard #available(macOS 14, *) else { stop("macOS 14 or later required") }
    guard CGPreflightScreenCaptureAccess() else { stop("screen recording permission required") }
    if args == ["--check"] { print("screen recording allowed"); exit(0) }

    alarm(8)
    let png = try await capture()
    alarm(0)
    umask(0o077)
    let directory = URL(fileURLWithPath: "/private/tmp/bitty-desktop-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
    let output = directory.appendingPathComponent("main.png")
    do { try png.write(to: output, options: .atomic) }
    catch {
        try? FileManager.default.removeItem(at: directory)
        throw error
    }
    print(output.path)
} catch { stop("desktop screenshot failed") }
#endif
