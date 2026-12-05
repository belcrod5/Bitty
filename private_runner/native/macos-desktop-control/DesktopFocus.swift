import ApplicationServices

// AX is optional keyboard metadata. It must not hold capture, input ACKs or stop behind another app.
final class DesktopFocus {
    struct SetupFailure: Error { let code: Int32 }
    private let systemWide: AXUIElement
    private var application: AXUIElement?
    private let write: (AXUIElement, CFString, CFTypeRef) -> AXError
    private let read: (AXUIElement, CFString, UnsafeMutablePointer<CFTypeRef?>) -> AXError

    init(
        read: @escaping (AXUIElement, CFString, UnsafeMutablePointer<CFTypeRef?>) -> AXError = AXUIElementCopyAttributeValue,
        write: @escaping (AXUIElement, CFString, CFTypeRef) -> AXError = AXUIElementSetAttributeValue,
        setTimeout: (AXUIElement, Float) -> AXError = AXUIElementSetMessagingTimeout
    ) throws {
        systemWide = AXUIElementCreateSystemWide()
        self.read = read
        self.write = write
        // A timeout on the system-wide element applies to every AX element in this process.
        let status = setTimeout(systemWide, 0.1)
        guard status == .success else { throw SetupFailure(code: status.rawValue) }
    }

    func element() -> AXUIElement? {
        var value: CFTypeRef?
        guard read(systemWide, kAXFocusedApplicationAttribute as CFString, &value) == .success,
              let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        let focusedApplication = value as! AXUIElement
        if application == nil || !CFEqual(application, focusedApplication) {
            application = focusedApplication
            // Chromium exposes webpage focus only after an assistive client requests its AX tree.
            // This is asynchronous; later frames discover focus without blocking capture or retrying.
            // Other applications may not support the attribute. Never disable another client's AX tree.
            _ = write(focusedApplication, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
        }
        var focused: CFTypeRef?
        guard read(systemWide, kAXFocusedUIElementAttribute as CFString, &focused) == .success,
              let focused, CFGetTypeID(focused) == AXUIElementGetTypeID() else { return nil }
        return (focused as! AXUIElement)
    }

    func kind(of element: AXUIElement) -> String? {
        var value: CFTypeRef?
        switch read(element, kAXSubroleAttribute as CFString, &value) {
        case .success:
            return value as? String == kAXSecureTextFieldSubrole ? "password" : "text"
        case .attributeUnsupported, .noValue:
            return "text"
        default:
            // A timeout or lost connection must not turn an unknown secure field into a text field.
            return nil
        }
    }
}
