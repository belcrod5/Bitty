import Foundation
import OSLog
import ScreenCaptureKit

struct DesktopDiagnostic {
    enum Stage: String {
        case startupFocus = "startup_focus"
        case startupSocket = "startup_socket"
        case tokenRecovery = "token_recovery"
        case ready
        case authenticate, start, ack, input, stop, command
        case captureContent = "capture_content"
        case captureReservationLost = "capture_reservation_lost"
        case captureNoDisplays = "capture_no_displays"
        case captureMainDisplayMissing = "capture_main_display_missing"
        case captureGeometryChanged = "capture_geometry_changed"
        case captureStart = "capture_start"
        case captureStartedReservationLost = "capture_started_reservation_lost"
        case captureStarted = "capture_started"
        case captureStream = "capture_stream"
        case frameEncode = "frame_encode"
        case frameTimeout = "frame_timeout"
        case displayChanged = "display_changed"
        case displayActivity = "display_activity"
        case displayActivityRelease = "display_activity_release"
        case displayWake = "display_wake"
        case pinReturnPosted = "pin_return_posted"
        case pinUnlockTimeout = "pin_unlock_timeout"
        case ipcRead = "ipc_read"
        case ipcWrite = "ipc_write"
    }

    let stage: Stage
    let domain: String
    let code: Int
    private static let logger = Logger(subsystem: "com.bitty.private-runner.desktop-control", category: "lifecycle")

    init(_ stage: Stage, error: Error? = nil) {
        self.stage = stage
        if let failure = error as? DesktopFocus.SetupFailure {
            domain = "AXError"; code = Int(failure.code)
        } else if let failure = error as? ControlFailure {
            domain = "BittyControl"
            switch failure {
            case .invalidCommand: code = 1
            case .staleFrame: code = 2
            case .staleFocus: code = 3
            case .unavailable: code = 4
            case .busy: code = 5
            case .permissionRequired: code = 6
            case .displayUnavailable: code = 7
            }
        } else if let error {
            let failure = error as NSError
            switch failure.domain {
            case NSPOSIXErrorDomain: domain = "POSIX"
            case NSCocoaErrorDomain: domain = "Cocoa"
            case NSOSStatusErrorDomain: domain = "OSStatus"
            case SCStreamErrorDomain: domain = "ScreenCaptureKit"
            default: domain = "other"
            }
            code = failure.code
        } else { domain = "none"; code = 0 }
    }

    static func record(_ stage: Stage, error: Error? = nil) {
        let value = DesktopDiagnostic(stage, error: error)
        // Never interpolate Error, userInfo, paths, credentials, pixels, input or AX values.
        logger.log(level: error == nil ? .default : .error,
                   "stage=\(value.stage.rawValue, privacy: .public) domain=\(value.domain, privacy: .public) code=\(value.code, privacy: .public)")
    }
}
