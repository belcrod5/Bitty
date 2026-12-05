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
            output.pointee = attribute as String == kAXFocusedUIElementAttribute
                ? element : (secure ? kAXSecureTextFieldSubrole : "AXStandardWindow") as CFString
            return .success
        }, setTimeout: { _, seconds in configured = seconds; return .success })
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
        return checks
    }
}
