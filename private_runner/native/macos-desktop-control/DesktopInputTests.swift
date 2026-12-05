import Foundation
import CoreGraphics

@main
struct DesktopInputTests {
    static func main() throws {
        var checks = 0
        func rejected(_ value: [String: Any]) {
            do { _ = try DesktopInput(value); fatalError("Invalid input accepted") }
            catch { precondition(error as? ControlFailure == .invalidCommand) }
            checks += 1
        }
        rejected(["type": "down", "x": true, "y": 0.5])
        rejected(["type": "move", "x": -0.1, "y": 0.5])
        rejected(["type": "move", "x": 0.5, "y": Double.infinity])
        rejected(["type": "scroll", "x": 0.5, "y": 0.5, "deltaX": 0, "deltaY": 2001])
        rejected(["type": "scroll", "x": 0.5, "y": 0.5, "deltaX": true, "deltaY": 1])
        rejected(["type": "key", "key": "Command"])
        rejected(["type": "text", "text": String(repeating: "a", count: 4097)])
        rejected(["type": "text", "text": ""])
        rejected(["type": "text", "text": "a", "extra": 1])
        rejected(["type": "text", "text": "a", "focusRevision": 1])
        rejected(["type": "move", "x": 0.5, "y": 0.5, "focusRevision": "a"])
        let point = try DesktopInput(["type": "down", "x": 0.25, "y": 0.5]).point(in: CGRect(x: -1440, y: 200, width: 1440, height: 900))
        precondition(point == CGPoint(x: -1080, y: 650))
        checks += 1
        let edge = try DesktopInput(["type": "up", "x": 1, "y": 1]).point(in: CGRect(x: 0, y: 0, width: 1440, height: 900))
        precondition(edge == CGPoint(x: 1439.5, y: 899.5))
        checks += 1
        let unicode = try DesktopInput(["type": "text", "text": "日本語👋", "focusRevision": "a"])
        precondition(unicode.text == "日本語👋" && unicode.focusRevision == "a")
        checks += 1
        for key in ["Backspace", "Delete", "Enter", "Tab", "Escape", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"] {
            let input = try DesktopInput(["type": "key", "key": key])
            precondition(input.key == key)
        }
        checks += 1
        let longText = try DesktopInput.textStrokes(String(repeating: "日", count: 100) + "👨‍👩‍👧‍👦")
        precondition(longText.count == 101 && longText.last == .unicode(Array("👨‍👩‍👧‍👦".utf16)))
        checks += 1
        let lines = try DesktopInput.textStrokes("a\nb\r\nc\rd")
        precondition(lines == [.unicode([97]), .returnKey, .unicode([98]), .returnKey, .unicode([99]), .returnKey, .unicode([100])])
        checks += 1
        do {
            _ = try DesktopInput.textStrokes("a" + String(repeating: "\u{0301}", count: 21))
            fatalError("Oversized grapheme accepted")
        } catch { precondition(error as? ControlFailure == .invalidCommand) }
        checks += 1
        print("Desktop input: \(checks) checks passed")
    }
}
