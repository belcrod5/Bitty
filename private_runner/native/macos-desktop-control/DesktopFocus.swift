import ApplicationServices

// AX is optional keyboard metadata. It must not hold capture, input ACKs or stop behind another app.
struct DesktopFocus {
    struct SetupFailure: Error { let code: Int32 }
    private let systemWide: AXUIElement
    private let read: (AXUIElement, CFString, UnsafeMutablePointer<CFTypeRef?>) -> AXError

    init(
        read: @escaping (AXUIElement, CFString, UnsafeMutablePointer<CFTypeRef?>) -> AXError = AXUIElementCopyAttributeValue,
        setTimeout: (AXUIElement, Float) -> AXError = AXUIElementSetMessagingTimeout
    ) throws {
        systemWide = AXUIElementCreateSystemWide()
        self.read = read
        // A timeout on the system-wide element applies to every AX element in this process.
        let status = setTimeout(systemWide, 0.1)
        guard status == .success else { throw SetupFailure(code: status.rawValue) }
    }

    func element() -> AXUIElement? {
        var value: CFTypeRef?
        guard read(systemWide, kAXFocusedUIElementAttribute as CFString, &value) == .success,
              let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        return (value as! AXUIElement)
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
