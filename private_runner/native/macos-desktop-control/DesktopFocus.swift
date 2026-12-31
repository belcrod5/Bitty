import ApplicationServices
import AppKit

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

    // No AXValue reads, application activation, keyboard events or guesses based on a generic secure field.
    var isLoginWindow: (AXUIElement) -> Bool = { element in
        var pid: pid_t = 0
        guard AXUIElementGetPid(element, &pid) == .success,
              let app = NSRunningApplication(processIdentifier: pid) else { return false }
        return app.bundleIdentifier == "com.apple.loginwindow" &&
            app.bundleURL?.path == "/System/Library/CoreServices/loginwindow.app"
    }
    var supportsPIN: (AXUIElement) -> Bool = { field in
        var writable = DarwinBoolean(false)
        var actions: CFArray?
        return AXUIElementIsAttributeSettable(field, kAXValueAttribute as CFString, &writable) == .success &&
            writable.boolValue && AXUIElementCopyActionNames(field, &actions) == .success &&
            (actions as? [String])?.contains(kAXConfirmAction) == true
    }
    var confirm: (AXUIElement, CFString) -> AXError = AXUIElementPerformAction

    func pinField() -> AXUIElement? {
        var focused: CFTypeRef?
        guard read(systemWide, kAXFocusedUIElementAttribute as CFString, &focused) == .success,
              let focused, CFGetTypeID(focused) == AXUIElementGetTypeID() else { return nil }
        let field = focused as! AXUIElement
        guard isLoginWindow(field), kind(of: field) == "password" else { return nil }
        var identified = false
        for attribute in [kAXPlaceholderValueAttribute, kAXTitleAttribute, kAXDescriptionAttribute] {
            var label: CFTypeRef?
            switch read(field, attribute as CFString, &label) {
            case .noValue, .attributeUnsupported: continue
            case .success:
                guard let text = (label as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) else { return nil }
                if text.isEmpty { continue }
                guard ["PIN", "Enter PIN", "PINを入力", "PIN を入力", "スマートカードのPIN", "Smart Card PIN"].contains(text)
                    else { return nil }
                identified = true
            default: return nil
            }
        }
        return identified && supportsPIN(field) ? field : nil
    }

    func submitPIN(_ pin: String, to field: AXUIElement, allowed: () -> Bool, canClear: () -> Bool) throws {
        func sameField() -> Bool {
            pinField().map { CFEqual(field, $0) } == true
        }
        guard sameField(), allowed() else { throw ControlFailure.staleFocus }
        guard write(field, kAXValueAttribute as CFString, pin as CFString) == .success,
              sameField(), allowed(), confirm(field, kAXConfirmAction as CFString) == .success else {
            // Never overwrite a local edit. After a write attempt the result is always uncertain.
            if sameField(), canClear() { _ = write(field, kAXValueAttribute as CFString, "" as CFString) }
            throw ControlFailure.unavailable
        }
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
