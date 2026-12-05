import Foundation
import CoreGraphics

enum ControlFailure: String, Error {
    case invalidCommand = "invalid_command"
    case staleFrame = "stale_frame"
    case staleFocus = "stale_focus"
    case unavailable = "desktop_control_unavailable"
    case displayUnavailable = "desktop_display_unavailable"
    case busy = "desktop_control_busy"
    case permissionRequired = "desktop_permission_required"
}

struct DesktopInput {
    enum TextStroke: Equatable {
        case unicode([UInt16])
        case returnKey
    }
    let type: String
    let x: Double
    let y: Double
    let deltaX: Double
    let deltaY: Double
    let text: String
    let key: String
    let focusRevision: String?

    static let keyCodes: [String: CGKeyCode] = [
        "Backspace": 51, "Delete": 117, "Enter": 36, "Tab": 48, "Escape": 53,
        "ArrowLeft": 123, "ArrowRight": 124, "ArrowDown": 125, "ArrowUp": 126,
        "Home": 115, "End": 119,
    ]

    init(_ value: [String: Any]) throws {
        guard let type = value["type"] as? String else { throw ControlFailure.invalidCommand }
        self.type = type
        x = (value["x"] as? NSNumber)?.doubleValue ?? .nan
        y = (value["y"] as? NSNumber)?.doubleValue ?? .nan
        deltaX = (value["deltaX"] as? NSNumber)?.doubleValue ?? .nan
        deltaY = (value["deltaY"] as? NSNumber)?.doubleValue ?? .nan
        text = value["text"] as? String ?? ""
        key = value["key"] as? String ?? ""
        focusRevision = value["focusRevision"] as? String
        var keys = Set(value.keys)
        if let revision = value["focusRevision"] {
            guard let string = revision as? String, !string.isEmpty, string.utf8.count <= 120 else { throw ControlFailure.invalidCommand }
            keys.remove("focusRevision")
        }
        switch type {
        case "text":
            guard keys == ["type", "text"], !text.isEmpty, text.utf16.count <= 4096 else { throw ControlFailure.invalidCommand }
        case "key":
            guard keys == ["type", "key"], Self.keyCodes[key] != nil else { throw ControlFailure.invalidCommand }
        case "down", "move", "up", "scroll", "contextmenu":
            let allowed: Set<String> = type == "scroll" ? ["type", "x", "y", "deltaX", "deltaY"] : ["type", "x", "y"]
            guard focusRevision == nil, keys == allowed, x.isFinite, y.isFinite, (0...1).contains(x), (0...1).contains(y),
                  CFGetTypeID(value["x"] as CFTypeRef) != CFBooleanGetTypeID(),
                  CFGetTypeID(value["y"] as CFTypeRef) != CFBooleanGetTypeID() else { throw ControlFailure.invalidCommand }
            if type == "scroll" {
                guard deltaX.isFinite, deltaY.isFinite, abs(deltaX) <= 2000, abs(deltaY) <= 2000,
                      CFGetTypeID(value["deltaX"] as CFTypeRef) != CFBooleanGetTypeID(),
                      CFGetTypeID(value["deltaY"] as CFTypeRef) != CFBooleanGetTypeID() else { throw ControlFailure.invalidCommand }
            }
        default: throw ControlFailure.invalidCommand
        }
    }

    func point(in bounds: CGRect) -> CGPoint {
        CGPoint(x: bounds.minX + min(x * bounds.width, bounds.width - 0.5),
                y: bounds.minY + min(y * bounds.height, bounds.height - 0.5))
    }

    func contextMenuEvents(in bounds: CGRect, dragging: Bool) throws -> (down: CGEvent, up: CGEvent) {
        guard type == "contextmenu", !dragging else { throw ControlFailure.invalidCommand }
        let position = point(in: bounds)
        guard let down = CGEvent(mouseEventSource: nil, mouseType: .rightMouseDown, mouseCursorPosition: position, mouseButton: .right),
              let up = CGEvent(mouseEventSource: nil, mouseType: .rightMouseUp, mouseCursorPosition: position, mouseButton: .right) else { throw ControlFailure.unavailable }
        down.flags = []
        up.flags = []
        down.setIntegerValueField(.mouseEventClickState, value: 1)
        up.setIntegerValueField(.mouseEventClickState, value: 1)
        return (down, up)
    }

    // Quartz text events are limited in practice; keep each grapheme intact and bounded.
    // See Chromium remoting/host/input_injector_mac.cc (InjectTextEvent).
    static func textStrokes(_ text: String) throws -> [TextStroke] {
        try text.map { character in
            let grapheme = String(character)
            if grapheme == "\n" || grapheme == "\r" || grapheme == "\r\n" { return .returnKey }
            let units = Array(grapheme.utf16)
            guard units.count <= 20 else { throw ControlFailure.invalidCommand }
            return .unicode(units)
        }
    }
}
