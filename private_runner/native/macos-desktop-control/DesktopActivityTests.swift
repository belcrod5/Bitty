import Foundation
import CoreGraphics
import IOKit.pwr_mgt

struct DesktopActivityTests {
    @MainActor static func run() async throws -> Int {
        var checks = 0
        var incoming: [IOPMAssertionID] = []
        var released: [IOPMAssertionID] = []
        var errors: [(DesktopDiagnostic.Stage, IOReturn)] = []
        let lease = DesktopActivity(declare: { id in
            incoming.append(id)
            id = IOPMAssertionID(10 + incoming.count)
            return kIOReturnSuccess
        }, release: { id in released.append(id); return kIOReturnSuccess }, recordFailure: { errors.append(($0, $1)) })
        precondition(lease.declare() && lease.declare() && incoming == [0, 11])
        checks += 1
        lease.close()
        lease.close()
        precondition(released == [12] && !lease.declare() && incoming.count == 2 && errors.isEmpty)
        checks += 1

        var attempts = 0
        released = []
        let failedRenew = DesktopActivity(declare: { id in
            attempts += 1
            id = attempts == 1 ? 42 : 999
            return attempts == 1 ? kIOReturnSuccess : kIOReturnError
        }, release: { id in released.append(id); return kIOReturnSuccess }, recordFailure: { errors.append(($0, $1)) })
        precondition(failedRenew.declare() && !failedRenew.declare())
        failedRenew.close()
        precondition(released == [42] && errors.last?.0 == .displayActivity && errors.last?.1 == kIOReturnError)
        checks += 1

        released = []
        let failedCreate = DesktopActivity(declare: { id in id = 999; return kIOReturnError },
                                          release: { id in released.append(id); return kIOReturnSuccess }, recordFailure: { errors.append(($0, $1)) })
        precondition(!failedCreate.declare())
        failedCreate.close()
        precondition(released.isEmpty)
        checks += 1

        released = []
        let failedRelease = DesktopActivity(declare: { id in id = 9; return kIOReturnSuccess },
                                           release: { id in released.append(id); return kIOReturnError }, recordFailure: { errors.append(($0, $1)) })
        precondition(failedRelease.declare())
        failedRelease.close()
        failedRelease.close()
        precondition(released == [9] && errors.last?.0 == .displayActivityRelease)
        checks += 1

        var declarations = 0
        var closes = 0
        func activity(success: Bool = true) -> DesktopActivity {
            DesktopActivity(declare: { id in declarations += 1; id = 7; return success ? kIOReturnSuccess : kIOReturnError },
                            release: { _ in closes += 1; return kIOReturnSuccess }, recordFailure: { _, _ in })
        }
        let awake = activity()
        try await awake.prepareDisplay(1, isCurrent: { true }, readDisplay: { _ in (true, true) }, now: { 0 },
                                       sleep: { _ in fatalError("An awake display waited") })
        precondition(declarations == 1 && closes == 0)
        awake.close()
        precondition(closes == 1)
        checks += 1

        declarations = 0; closes = 0
        let awakeDespiteFailure = activity(success: false)
        try await awakeDespiteFailure.prepareDisplay(1, isCurrent: { true }, readDisplay: { _ in (true, true) }, now: { 0 },
                                                     sleep: { _ in fatalError("An awake display waited after assertion failure") })
        awakeDespiteFailure.close()
        precondition(declarations == 1 && closes == 0)
        checks += 1

        declarations = 0; closes = 0
        var clock: TimeInterval = 0
        var observed: [CGDirectDisplayID] = []
        let waking = activity()
        try await waking.prepareDisplay(3, isCurrent: { true }, readDisplay: { id in observed.append(id); return (true, clock >= 0.1) },
                                        now: { clock }, sleep: { clock += $0 })
        precondition(clock >= 0.1 && clock < 1.25 && declarations == 1 && observed.allSatisfy { $0 == 3 })
        waking.close()
        precondition(closes == 1)
        checks += 1

        declarations = 0; closes = 0
        clock = 0
        let timedOut = activity()
        do {
            try await timedOut.prepareDisplay(1, isCurrent: { true }, readDisplay: { _ in (true, false) }, now: { clock }, sleep: { clock += $0 })
            fatalError("Sleeping display accepted")
        } catch { precondition(error as? ControlFailure == .displayUnavailable) }
        precondition(clock >= 1.25 && clock < 1.3 && declarations == 1 && closes == 1 && !timedOut.declare())
        checks += 1

        declarations = 0; closes = 0
        var clockReadings: [TimeInterval] = [0, 1.24, 1.26]
        var sleeps = 0
        let boundary = activity()
        do {
            try await boundary.prepareDisplay(1, isCurrent: { true }, readDisplay: { _ in (true, false) },
                                              now: { clockReadings.isEmpty ? 1.26 : clockReadings.removeFirst() }, sleep: { seconds in
                precondition(seconds > 0 && seconds <= 0.05)
                sleeps += 1
            })
            fatalError("Wake deadline boundary accepted")
        } catch { precondition(error as? ControlFailure == .displayUnavailable) }
        precondition(sleeps == 1 && declarations == 1 && closes == 1)
        checks += 1

        declarations = 0; closes = 0
        let changed = activity()
        do {
            try await changed.prepareDisplay(1, isCurrent: { true }, readDisplay: { _ in (false, true) }, now: { 0 }, sleep: { _ in fatalError("Wrong display waited") })
            fatalError("Changed main display accepted")
        } catch { precondition(error as? ControlFailure == .displayUnavailable) }
        precondition(declarations == 1 && closes == 1)
        checks += 1

        declarations = 0; closes = 0
        let stopped = activity()
        do {
            try await stopped.prepareDisplay(1, isCurrent: { true }, readDisplay: { _ in (true, false) }, now: { 0 }, sleep: { _ in stopped.close() })
            fatalError("Stopped activity woke")
        } catch { precondition(error as? ControlFailure == .unavailable) }
        precondition(declarations == 1 && closes == 1 && !stopped.declare())
        checks += 1

        declarations = 0; closes = 0
        let cancelled = activity()
        do {
            try await cancelled.prepareDisplay(1, isCurrent: { true }, readDisplay: { _ in (true, false) }, now: { 0 }, sleep: { _ in throw CancellationError() })
            fatalError("Cancelled wake accepted")
        } catch { precondition(error is CancellationError) }
        precondition(declarations == 1 && closes == 1)
        checks += 1

        declarations = 0; closes = 0
        var current = true
        let late = activity()
        do {
            try await late.prepareDisplay(1, isCurrent: { current }, readDisplay: { _ in current = false; return (true, true) }, now: { 0 }, sleep: { _ in })
            fatalError("Late wake for old session accepted")
        } catch { precondition(error as? ControlFailure == .unavailable) }
        precondition(declarations == 1 && closes == 1)
        checks += 1

        declarations = 0; closes = 0
        let invalid = activity()
        do {
            try await invalid.prepareDisplay(1, isCurrent: { false }, readDisplay: { _ in fatalError("Inactive session read display") }, now: { 0 }, sleep: { _ in })
            fatalError("Inactive session declared activity")
        } catch { precondition(error as? ControlFailure == .unavailable) }
        precondition(declarations == 0 && closes == 0)
        checks += 1
        return checks
    }
}
