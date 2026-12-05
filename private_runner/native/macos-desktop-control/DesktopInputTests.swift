import Foundation
import CoreGraphics
import AppKit

@main
struct DesktopInputTests {
    @MainActor static func main() async throws {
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
        rejected(["type": "contextmenu", "x": true, "y": 0.5])
        rejected(["type": "contextmenu", "x": 0.5, "y": 1.1])
        rejected(["type": "contextmenu", "x": 0.5, "y": 0.5, "button": "right"])
        rejected(["type": "contextmenu", "x": 0.5, "y": 0.5, "focusRevision": "a"])
        let contextClick = try DesktopInput(["type": "contextmenu", "x": 0.25, "y": 0.5])
        let contextEvents = try contextClick.contextMenuEvents(in: CGRect(x: -1440, y: 200, width: 1440, height: 900), dragging: false)
        precondition(contextEvents.down.type == .rightMouseDown && contextEvents.up.type == .rightMouseUp)
        precondition(contextEvents.down.location == CGPoint(x: -1080, y: 650) && contextEvents.up.location == contextEvents.down.location)
        precondition(contextEvents.down.getIntegerValueField(.mouseEventButtonNumber) == CGMouseButton.right.rawValue)
        precondition(contextEvents.down.getIntegerValueField(.mouseEventClickState) == 1 && contextEvents.up.getIntegerValueField(.mouseEventClickState) == 1)
        checks += 1
        do {
            _ = try contextClick.contextMenuEvents(in: CGRect(x: 0, y: 0, width: 1440, height: 900), dragging: true)
            fatalError("Right click during left drag accepted")
        } catch { precondition(error as? ControlFailure == .invalidCommand) }
        checks += 1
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
        let retina = DesktopFrame.captureSize(pixelWidth: 2880, pixelHeight: 1800)
        precondition(retina.width == 2560 && retina.height == 1600)
        checks += 1
        let large = DesktopFrame.captureSize(pixelWidth: 5120, pixelHeight: 2880)
        precondition(large.width == 2560 && large.height == 1440)
        checks += 1
        let portrait = DesktopFrame.captureSize(pixelWidth: 2160, pixelHeight: 3840)
        precondition(portrait.width == 1080 && portrait.height == 1920)
        checks += 1
        let small = DesktopFrame.captureSize(pixelWidth: 800, pixelHeight: 600)
        precondition(small.width == 800 && small.height == 600)
        checks += 1
        let solid = try DesktopFrame(syntheticImage(width: 2560, height: 1920, noisy: false))
        precondition(solid.width == 2560 && solid.height == 1920 && solid.jpeg.count <= DesktopFrame.maximumJPEGBytes)
        checks += 1
        let noiseImage = syntheticImage(width: 2560, height: 1920, noisy: true)
        let highQualityNoise = NSBitmapImageRep(cgImage: noiseImage).representation(using: .jpeg, properties: [.compressionFactor: 0.85])!
        precondition(highQualityNoise.count > DesktopFrame.maximumJPEGBytes)
        let noise = try DesktopFrame(noiseImage)
        precondition(noise.width == 2560 && noise.height == 1920 && noise.jpeg.count <= DesktopFrame.maximumJPEGBytes)
        precondition(NSBitmapImageRep(data: noise.jpeg)?.pixelsWide == noise.width && NSBitmapImageRep(data: noise.jpeg)?.pixelsHigh == noise.height)
        checks += 1
        precondition(Data(repeating: 0, count: DesktopFrame.maximumJPEGBytes).base64EncodedString().utf8.count == 2 * 1024 * 1024)
        precondition(noise.jpeg.base64EncodedString().utf8.count <= 2 * 1024 * 1024)
        checks += 1
        checks += try DesktopFocusTests.run()
        checks += DesktopDiagnosticTests.run()
        checks += try await DesktopActivityTests.run()
        print("Desktop input/frame/focus/diagnostic/activity: \(checks) checks passed")
    }

    private static func syntheticImage(width: Int, height: Int, noisy: Bool) -> CGImage {
        var pixels = Data(count: width * height * 4)
        var state: UInt32 = 0x12345678
        pixels.withUnsafeMutableBytes { (bytes: UnsafeMutableRawBufferPointer) in
            for pixel in stride(from: 0, to: bytes.count, by: 4) {
                state ^= state << 13
                state ^= state >> 17
                state ^= state << 5
                bytes[pixel] = noisy ? UInt8(truncatingIfNeeded: state) : 127
                bytes[pixel + 1] = noisy ? UInt8(truncatingIfNeeded: state >> 8) : 127
                bytes[pixel + 2] = noisy ? UInt8(truncatingIfNeeded: state >> 16) : 127
                bytes[pixel + 3] = 255
            }
        }
        let provider = CGDataProvider(data: pixels as CFData)!
        return CGImage(width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32,
                       bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
                       bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
                       provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)!
    }
}
