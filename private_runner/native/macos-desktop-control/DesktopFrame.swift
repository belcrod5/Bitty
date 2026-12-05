import AppKit
import CoreGraphics

struct DesktopFrame {
    let jpeg: Data
    let width: Int
    let height: Int

    // The phone's existing limit is 2 MiB of base64, including its 4:3 expansion.
    static let maximumJPEGBytes = (2 * 1024 * 1024 / 4) * 3

    static func captureSize(pixelWidth: Int, pixelHeight: Int) -> (width: Int, height: Int) {
        let width = Double(max(1, pixelWidth))
        let height = Double(max(1, pixelHeight))
        let fit = min(1, min(2560 / width, 1920 / height))
        return (max(1, Int(width * fit)), max(1, Int(height * fit)))
    }

    init(_ image: CGImage) throws {
        let bitmap = NSBitmapImageRep(cgImage: image)
        // Keep dimensions stable so detailed frames do not reset the phone's zoom or keyboard.
        for quality in [0.85, 0.65, 0.45, 0.25, 0.1] {
            if let data = bitmap.representation(using: .jpeg, properties: [.compressionFactor: quality]), data.count <= Self.maximumJPEGBytes {
                jpeg = data
                width = image.width
                height = image.height
                return
            }
        }
        throw ControlFailure.unavailable
    }
}
