import Foundation
import ScreenCaptureKit

struct DesktopDiagnosticTests {
    static func run() -> Int {
        var checks = 0
        let ready = DesktopDiagnostic(.ready)
        precondition(ready.domain == "none" && ready.code == 0)
        checks += 1
        let setup = DesktopDiagnostic(.startupFocus, error: DesktopFocus.SetupFailure(code: -25204))
        precondition(setup.domain == "AXError" && setup.code == -25204)
        checks += 1
        let busy = DesktopDiagnostic(.authenticate, error: ControlFailure.busy)
        precondition(busy.domain == "BittyControl" && busy.code == 5)
        checks += 1
        let missingDisplay = DesktopDiagnostic(.captureNoDisplays, error: ControlFailure.displayUnavailable)
        precondition(missingDisplay.domain == "BittyControl" && missingDisplay.code == 7)
        checks += 1
        for (domain, expected) in [(NSPOSIXErrorDomain, "POSIX"), (NSCocoaErrorDomain, "Cocoa"), (NSOSStatusErrorDomain, "OSStatus"), (SCStreamErrorDomain, "ScreenCaptureKit"), ("PRIVATE_DOMAIN", "other")] {
            let error = NSError(domain: domain, code: -7, userInfo: [NSLocalizedDescriptionKey: "PRIVATE_INPUT_PATH_TOKEN", "PRIVATE_AX_VALUE": "PRIVATE"])
            let value = DesktopDiagnostic(.captureStart, error: error)
            precondition(value.domain == expected && value.code == -7)
            precondition(!String(describing: value).contains("PRIVATE"))
            checks += 1
        }
        return checks
    }
}
