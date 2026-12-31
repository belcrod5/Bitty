import Foundation

// Only the simulated clock, display and input counters change in these tests.
@MainActor
final class SimulatedDesktop {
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

    func make() -> DesktopDevelopment {
        let activity = DesktopActivity(declare: { [self] id in
            id = 1
            wakes += 1
            if autoUnlock { locked = false }
            return 0
        }, release: { _ in 0 })
        return DesktopDevelopment(activity: activity, readLock: { self.locked }, inputCounters: { [self.inputs, self.motion] },
            requestLock: {
                self.locks += 1
                if self.lockWorks { self.locked = true }
            }, now: { self.now }, pause: {
                self.now += .milliseconds(100)
                self.onPause?()
                await Task.yield()
            })
    }

    func run(_ session: DesktopDevelopment) async -> Bool {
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
            precondition(!began && !locked && mac.wakes == 0 && mac.locks == 0)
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
                         mac.wakes == 1 && mac.locks == 1 && mac.interruptions == 0)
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
        }
        for cause in ["timeout", "local", "lost", "late", "noInput", "workingLocal", "workingTimeout"] {
            let mac = SimulatedDesktop()
            mac.autoUnlock = false
            let start = mac.now
            let session = mac.make()
            var handoffs = 0
            precondition(!session.allowsPIN)
            try! await session.begin(ownerReady: {
                guard cause != "noInput" else { return false }
                precondition(!session.allowsPIN)
                handoffs += 1
                return true
            }, interrupted: { mac.interruptions += 1 })
            precondition(session.allowsPIN)
            switch cause {
            case "timeout": mac.now += .seconds(90)
            case "local": mac.inputs += 1
            case "lost": mac.locked = nil
            case "late":
                session.stop()
                mac.onPause = { mac.locked = false; mac.onPause = nil }
            default: mac.locked = false
            }
            precondition(!session.allowsPIN)
            if cause.hasPrefix("working") {
                for _ in 0..<1000 where handoffs == 0 { await Task.yield() }
                precondition(handoffs == 1 && mac.interruptions == 0)
                if cause == "workingLocal" { mac.inputs += 1 } else { mac.now += .seconds(60) }
            }
            if cause != "late" {
                for _ in 0..<1000 where mac.interruptions == 0 { await Task.yield() }
            }
            let locked = await session.stop().value
            precondition(locked == (cause != "lost") && mac.interruptions == (cause == "late" ? 0 : 1))
            precondition(handoffs == (cause.hasPrefix("working") ? 1 : 0))
            precondition(mac.locks == (mac.locked == nil || ["timeout", "local"].contains(cause) ? 0 : 1))
            if cause == "local" { precondition(mac.now < start + .seconds(12)) }
        }
        print("Desktop development: 21 lifecycle checks passed")
    }
}
