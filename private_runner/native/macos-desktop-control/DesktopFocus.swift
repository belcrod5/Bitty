import ApplicationServices
import AppKit
import Carbon.HIToolbox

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
        return focusedElement()
    }

    private func focusedElement() -> AXUIElement? {
        var focused: CFTypeRef?
        guard read(systemWide, kAXFocusedUIElementAttribute as CFString, &focused) == .success,
              let focused, CFGetTypeID(focused) == AXUIElementGetTypeID() else { return nil }
        return (focused as! AXUIElement)
    }

    struct PINField: Equatable {
        let element: AXUIElement
        let pid: pid_t

        static func == (lhs: PINField, rhs: PINField) -> Bool {
            lhs.pid == rhs.pid && CFEqual(lhs.element, rhs.element)
        }
    }

    var loginWindowPID: (AXUIElement) -> pid_t? = { element in
        var pid: pid_t = 0
        guard AXUIElementGetPid(element, &pid) == .success,
              let app = NSRunningApplication(processIdentifier: pid),
              app.bundleIdentifier == "com.apple.loginwindow",
              app.bundleURL?.path == "/System/Library/CoreServices/loginwindow.app" else { return nil }
        return pid
    }
    var supportsPIN: (AXUIElement) -> Bool = { field in
        var writable = DarwinBoolean(false)
        var actions: CFArray?
        return AXUIElementIsAttributeSettable(field, kAXValueAttribute as CFString, &writable) == .success &&
            writable.boolValue && AXUIElementCopyActionNames(field, &actions) == .success &&
            (actions as? [String])?.contains(kAXConfirmAction) == true
    }
    var postReturn: (CGEvent, pid_t) -> Void = { $0.postToPid($1) }

    func pinField() -> PINField? {
        guard let field = focusedElement(), let pid = loginWindowPID(field), pid > 0,
              kind(of: field) == "password" else { return nil }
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
        guard identified, supportsPIN(field), let current = focusedElement(), CFEqual(current, field) else { return nil }
        return PINField(element: field, pid: pid)
    }

    func submitPIN(_ pin: String, to field: PINField, allowed: () -> Bool, canClear: () -> Bool) throws {
        let key = CGKeyCode(kVK_Return)
        guard let down = CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: true),
              let up = CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: false) else { throw ControlFailure.unavailable }
        down.flags = []
        up.flags = []
        guard pinField() == field, allowed() else { throw ControlFailure.staleFocus }
        guard write(field.element, kAXValueAttribute as CFString, pin as CFString) == .success,
              pinField() == field, allowed() else {
            // Never overwrite a local edit. After a write attempt the result is always uncertain.
            clearPIN(field, allowed: canClear)
            throw ControlFailure.unavailable
        }
        // Only Return goes to loginwindow. Delivery is unacknowledged, so never retry.
        postReturn(down, field.pid)
        postReturn(up, field.pid)
    }

    func clearPIN(_ field: PINField, allowed: () -> Bool) {
        guard allowed(), pinField() == field, allowed() else { return }
        _ = write(field.element, kAXValueAttribute as CFString, "" as CFString)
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
