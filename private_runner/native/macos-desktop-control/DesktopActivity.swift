import Foundation
import CoreGraphics
import IOKit.pwr_mgt

// One user's open control panel owns this remote-activity assertion.
@MainActor
final class DesktopActivity {
    private var assertion: IOPMAssertionID = 0
    private var closed = false
    private let declareActivity: (inout IOPMAssertionID) -> IOReturn
    private let releaseActivity: (IOPMAssertionID) -> IOReturn
    private let recordFailure: (DesktopDiagnostic.Stage, IOReturn) -> Void

    init(
        declare: @escaping (inout IOPMAssertionID) -> IOReturn = { assertion in
            IOPMAssertionDeclareUserActivity("Bitty remote control" as CFString, kIOPMUserActiveRemote, &assertion)
        },
        release: @escaping (IOPMAssertionID) -> IOReturn = IOPMAssertionRelease,
        recordFailure: @escaping (DesktopDiagnostic.Stage, IOReturn) -> Void = { stage, status in
            DesktopDiagnostic.record(stage, error: NSError(domain: NSOSStatusErrorDomain, code: Int(status)))
        }
    ) {
        declareActivity = declare
        releaseActivity = release
        self.recordFailure = recordFailure
    }

    @discardableResult
    func declare() -> Bool {
        guard !closed else { return false }
        var next = assertion
        let status = declareActivity(&next)
        guard status == kIOReturnSuccess else {
            recordFailure(.displayActivity, status)
            return false
        }
        assertion = next
        return true
    }

    func close() {
        guard !closed else { return }
        closed = true
        let previous = assertion
        assertion = 0
        guard previous != 0 else { return }
        let status = releaseActivity(previous)
        if status != kIOReturnSuccess {
            recordFailure(.displayActivityRelease, status)
        }
    }

    func prepareDisplay(
        _ display: CGDirectDisplayID,
        isCurrent: () -> Bool,
        readDisplay: (CGDirectDisplayID) -> (current: Bool, awake: Bool) = { display in
            (display == CGMainDisplayID(), CGDisplayIsActive(display) != 0 && CGDisplayIsAsleep(display) == 0)
        },
        now: () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
        sleep: (TimeInterval) async throws -> Void = { try await Task.sleep(nanoseconds: UInt64($0 * 1_000_000_000)) }
    ) async throws {
        do {
            guard !closed, isCurrent() else { throw ControlFailure.unavailable }
            guard display != 0 else { throw ControlFailure.displayUnavailable }
            // A failed assertion does not prevent capture if the display is already awake.
            declare()
            let deadline = now() + 1.25
            while true {
                guard !closed, isCurrent() else { throw ControlFailure.unavailable }
                let state = readDisplay(display)
                guard state.current else { throw ControlFailure.displayUnavailable }
                guard !closed, isCurrent() else { throw ControlFailure.unavailable }
                if state.awake { return }
                let remaining = deadline - now()
                guard remaining > 0 else { throw ControlFailure.displayUnavailable }
                try await sleep(min(0.05, remaining))
            }
        } catch {
            close()
            throw error
        }
    }
}
