import ApplicationServices
import Darwin

struct DesktopFocusTests {
    static func run() throws -> Int {
        var checks = 0
        let element = AXUIElementCreateApplication(getpid())
        var failure: AXError = .success
        var secure = false
        var requests = 0
        var configured: Float = 0
        let focus = try DesktopFocus(read: { _, attribute, output in
            requests += 1
            guard failure == .success else { return failure }
            output.pointee = [kAXFocusedApplicationAttribute, kAXFocusedUIElementAttribute].contains(attribute as String)
                ? element : (secure ? kAXSecureTextFieldSubrole : "AXStandardWindow") as CFString
            return .success
        }, write: { _, _, _ in .attributeUnsupported }, setTimeout: { _, seconds in configured = seconds; return .success })
        precondition(configured == 0.1 && requests == 0)
        checks += 1
        precondition(focus.element().map { CFEqual($0, element) } == true)
        checks += 1
        precondition(focus.kind(of: element) == "text")
        secure = true
        precondition(focus.kind(of: element) == "password")
        checks += 1

        for status: AXError in [.cannotComplete, .invalidUIElement, .apiDisabled] {
            failure = status
            precondition(focus.element() == nil && focus.kind(of: element) == nil)
            checks += 1
        }
        for status: AXError in [.attributeUnsupported, .noValue] {
            failure = status
            precondition(focus.kind(of: element) == "text")
            checks += 1
        }
        failure = .success
        precondition(focus.element() != nil && focus.kind(of: element) == "password")
        checks += 1

        do {
            _ = try DesktopFocus(read: { _, _, _ in fatalError("AX read before timeout was configured") }, setTimeout: { _, _ in .cannotComplete })
            fatalError("Unbounded AX reader accepted")
        } catch { precondition((error as? DesktopFocus.SetupFailure)?.code == AXError.cannotComplete.rawValue) }
        checks += 1
        let malformed = try DesktopFocus(read: { _, _, output in output.pointee = "not an AX element" as CFString; return .success }, setTimeout: { _, _ in .success })
        precondition(malformed.element() == nil)
        checks += 1
        let app = AXUIElementCreateApplication(101)
        let otherApp = AXUIElementCreateApplication(102)
        var currentApp = app
        var enabled = false, settled = false
        var writes = 0
        var focusedElement = element
        var globalElement: AXUIElement?
        let lazy = try DesktopFocus(read: { source, attribute, output in
            if attribute as String == kAXFocusedApplicationAttribute {
                globalElement = source
                output.pointee = currentApp
                return .success
            }
            // Query global focus after activation, never a background app's remembered text field.
            precondition(CFEqual(source, globalElement))
            guard enabled && settled else { return .noValue }
            output.pointee = focusedElement
            return .success
        }, write: { application, attribute, value in
            precondition(CFEqual(application, currentApp))
            precondition(attribute as String == "AXEnhancedUserInterface" && CFEqual(value, kCFBooleanTrue))
            enabled = true
            // A global focus change during activation must win over the app snapshot.
            if CFEqual(currentApp, otherApp) { focusedElement = otherApp }
            writes += 1
            return .success
        }, setTimeout: { _, _ in .success })
        precondition(lazy.element() == nil && enabled && writes == 1)
        precondition(lazy.element() == nil && writes == 1) // No repeated writes while Chromium activates asynchronously.
        settled = true
        precondition(lazy.element().map { CFEqual($0, element) } == true && writes == 1)
        checks += 3
        currentApp = otherApp
        precondition(lazy.element().map { CFEqual($0, otherApp) } == true && writes == 2)
        checks += 1
        let unsupported = try DesktopFocus(read: { _, attribute, output in
            output.pointee = attribute as String == kAXFocusedApplicationAttribute ? app : element
            return .success
        }, write: { _, _, _ in .attributeUnsupported }, setTimeout: { _, _ in .success })
        precondition(unsupported.element().map { CFEqual($0, element) } == true)
        checks += 1
        return checks
    }
}
