import CoreGraphics
import Foundation

// Only the simulated clock, display and input counters change in these tests.
@MainActor
final class SimulatedDesktop: ScreenCurtain {
    var now = ContinuousClock.now
    var locked: Bool? = true
    var inputs: UInt32 = 0
    var motion: UInt32 = 0
    var wakes = 0
    var locks = 0
    var interruptions = 0
    var autoUnlock = true
    var lockWorks = true
    var onPause: (() -> Void)?
    var prepared = false
    var canPrepare = true
    var layoutMatches = true
    var isCovering = true
    var removals = 0

    var panelID: CGWindowID? = 42
    func windowID(for display: CGDirectDisplayID) -> CGWindowID? { prepared ? panelID : nil }

    func prepare(remote: Bool) -> Bool {
        precondition((remote || locked == true) && !prepared)
        prepared = true
        return canPrepare
    }

    func close() {
        if prepared { removals += 1 }
        prepared = false
    }

    func make(remote: Bool = false) -> DesktopUnlock {
        let activity = DesktopActivity(declare: { [self] id in
            precondition(prepared)
            id = 1
            wakes += 1
            if autoUnlock { locked = false }
            return 0
        }, release: { _ in 0 })
        return DesktopUnlock(activity: activity, remote: remote, curtain: self, readLock: { self.locked }, inputCounters: { [self.inputs, self.motion] },
            requestLock: {
                precondition(self.prepared)
                self.locks += 1
                if self.lockWorks { self.locked = true }
            }, now: { self.now }, pause: {
                self.now += .milliseconds(100)
                self.onPause?()
                await Task.yield()
            })
    }

    func run(_ session: DesktopUnlock) async -> Bool {
        do {
            try await session.begin { self.interruptions += 1 }
            return true
        } catch {
            return false
        }
    }

    static func check() async {
        for initial in [false, nil] as [Bool?] {
            let mac = SimulatedDesktop()
            mac.locked = initial
            let session = mac.make()
            let began = await mac.run(session)
            let locked = await session.stop().value
            precondition(!began && !locked && mac.wakes == 0 && mac.locks == 0 && mac.removals == 0)
        }
        do {
            let mac = SimulatedDesktop()
            mac.canPrepare = false
            let session = mac.make()
            let began = await mac.run(session)
            _ = await session.stop().value
            precondition(!began && !session.attempted && mac.wakes == 0 && mac.removals == 1)
        }
        for works in [false, true] {
            let mac = SimulatedDesktop()
            mac.lockWorks = works
            let session = mac.make()
            let began = await mac.run(session)
            let first = session.stop(), again = session.stop()
            let locked = await first.value
            let repeated = await again.value
            let restarted = await mac.run(session)
            precondition(began && !restarted && locked == works && repeated == works &&
                         mac.wakes == 1 && mac.locks == 1 && mac.interruptions == 0 && mac.removals == 1)
        }
        for cause in ["input", "timeout", "locked", "unknown"] {
            let mac = SimulatedDesktop()
            let session = mac.make()
            let began = await mac.run(session)
            switch cause {
            case "input": mac.inputs += 1
            case "timeout": mac.now += .seconds(60)
            case "locked": mac.locked = true
            default: mac.locked = nil
            }
            for _ in 0..<1000 where mac.interruptions == 0 { await Task.yield() }
            let locked = await session.stop().value
            precondition(began && mac.interruptions == 1 && locked == (cause != "unknown"))
            precondition(mac.locks == (cause == "input" || cause == "timeout" ? 1 : 0))
        }
        for cause in ["timeout", "local", "cancel", "late", "localImmediate", "localDelayed"] {
            let mac = SimulatedDesktop()
            mac.autoUnlock = false
            let start = mac.now
            let session = mac.make()
            mac.onPause = {
                switch cause {
                case "local": mac.inputs += 1
                case "cancel": session.stop()
                case "late": if mac.now > start + .seconds(8) { mac.locked = false; mac.onPause = nil }
                case "localImmediate", "localDelayed":
                    mac.inputs += 1
                    if cause == "localImmediate" || mac.now > start + .seconds(8) {
                        mac.locked = false
                        mac.onPause = nil
                    }
                default: break
                }
            }
            let began = await mac.run(session)
            let locked = await session.stop().value
            mac.onPause = nil
            let transitioned = ["late", "localImmediate", "localDelayed"].contains(cause)
            precondition(!began && locked && mac.wakes == 1 && mac.locks == (transitioned ? 1 : 0))
            precondition(mac.removals == 1)
        }
        for cause in ["timeout", "local", "lost", "late", "noInput", "workingLocal", "workingTimeout",
                      "layoutChange", "uncovered", "lockedAgain", "workingCurtainLost"] {
            let mac = SimulatedDesktop()
            mac.autoUnlock = false
            let start = mac.now
            let session = mac.make()
            var handoffs = 0
            precondition(!session.allowsPIN)
            try! await session.begin(ownerReady: {
                guard cause != "noInput" else { return false }
                precondition(!session.allowsPIN && mac.prepared && mac.isCovering && mac.locked == false)
                handoffs += 1
                return true
            }, interrupted: {
                if cause == "workingTimeout" { precondition(mac.now == start + .seconds(30 * 60)) }
                mac.interruptions += 1
            })
            precondition(session.allowsPIN)
            switch cause {
            case "timeout": mac.now += .seconds(90)
            case "local": mac.inputs += 1
            case "lost": mac.locked = nil
            case "layoutChange": mac.layoutMatches = false
            case "late":
                session.stop()
                mac.onPause = { mac.locked = false; mac.onPause = nil }
            case "uncovered", "lockedAgain", "workingCurtainLost":
                mac.locked = false
                mac.isCovering = false
                mac.onPause = {
                    precondition(handoffs == 0)
                    if cause == "lockedAgain" { mac.locked = true }
                    mac.isCovering = cause != "uncovered"
                    mac.onPause = nil
                }
            default: mac.locked = false
            }
            precondition(!session.allowsPIN)
            if cause.hasPrefix("working") {
                for _ in 0..<1000 where handoffs == 0 { await Task.yield() }
                precondition(handoffs == 1 && mac.interruptions == 0)
                switch cause {
                case "workingLocal": mac.inputs += 1
                case "workingCurtainLost": mac.isCovering = false
                default: mac.now = start + .seconds(30 * 60) - .milliseconds(100)
                }
            }
            if cause != "late" {
                for _ in 0..<1000 where mac.interruptions == 0 { await Task.yield() }
            }
            let locked = await session.stop().value
            precondition(locked == (cause != "lost") && mac.interruptions == (cause == "late" ? 0 : 1))
            precondition(handoffs == (cause.hasPrefix("working") ? 1 : 0))
            precondition(mac.locks == (mac.locked == nil || ["timeout", "local", "layoutChange", "lockedAgain"].contains(cause) ? 0 : 1))
            precondition(mac.removals == 1)
            if cause == "local" || cause == "layoutChange" {
                precondition(!session.allowsPIN && mac.now < start + .seconds(12))
            }
        }
        print("Desktop development: 26 lifecycle checks passed")
    }
}
