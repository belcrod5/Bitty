import AppKit
import Darwin

private final class FakeApplication: NSRunningApplication, @unchecked Sendable {
    var identifier: String? = DesktopControlInstaller.bundleIdentifier
    var bundlePath: String? = DesktopControlInstaller.destination
    var executablePath: String? = DesktopControlInstaller.destination + "/Contents/MacOS/BittyDesktopControl"
    var pid: pid_t = 12345
    var ended = false
    var normalRequests = 0
    var forceRequests = 0
    var normalAccepted = true
    var forceAccepted = true
    var normalAction: () -> Void = {}
    var forceAction: () -> Void = {}

    override var bundleIdentifier: String? { identifier }
    override var bundleURL: URL? { bundlePath.map { URL(fileURLWithPath: $0) } }
    override var executableURL: URL? { executablePath.map { URL(fileURLWithPath: $0) } }
    override var processIdentifier: pid_t { pid }
    override var isTerminated: Bool { ended }
    override func terminate() -> Bool { normalRequests += 1; normalAction(); return normalAccepted }
    override func forceTerminate() -> Bool { forceRequests += 1; forceAction(); return forceAccepted }
}

@main
struct DesktopControlInstallerTests {
    static func main() throws {
        var checks = 0
        let destination = DesktopControlInstaller.destination

        // These closures supply every app/UID/clock/wait; no real application is inspected or signalled.
        var clock: TimeInterval = 0
        func stop(_ apps: @escaping () -> [NSRunningApplication], owner: @escaping (pid_t) -> uid_t? = { _ in getuid() }, tick: @escaping () -> Void = {}) throws {
            try DesktopControlInstaller.stop(destination, applications: apps, owner: owner,
                                             now: { clock }, wait: { seconds in clock += seconds; tick() })
        }
        try stop({ [] })
        precondition(clock > 0 && clock < 0.1)
        checks += 1

        do {
            try DesktopControlInstaller.stop(destination + "/../Other.app", applications: { fatalError("Invalid destination inspected apps") },
                                             owner: { _ in fatalError("Invalid destination inspected PID") }, now: { clock }, wait: { _ in })
            fatalError("Noncanonical destination accepted")
        } catch { precondition(error as? DesktopControlInstaller.Failure == .invalidDestination) }
        checks += 1

        clock = 0
        let normal = FakeApplication()
        normal.normalAction = { }
        try stop({ [normal] }, tick: { if normal.normalRequests > 0 && clock >= 0.2 { normal.ended = true } })
        precondition(normal.normalRequests == 1 && normal.forceRequests == 0 && normal.ended && clock >= 0.2)
        checks += 1

        let otherPath = FakeApplication()
        otherPath.bundlePath = "/Applications/Bitty Desktop Control.app"
        let otherExecutable = FakeApplication()
        otherExecutable.executablePath = "/tmp/BittyDesktopControl"
        let otherIdentifier = FakeApplication()
        otherIdentifier.identifier = "com.example.fake"
        let missingIdentifier = FakeApplication()
        missingIdentifier.identifier = nil
        let missingBundle = FakeApplication()
        missingBundle.bundlePath = nil
        let missingExecutable = FakeApplication()
        missingExecutable.executablePath = nil
        for app in [otherPath, otherExecutable, otherIdentifier, missingIdentifier, missingBundle, missingExecutable] {
            try stop({ [app] }, owner: { _ in fatalError("Non-target PID inspected") })
            precondition(app.normalRequests == 0 && app.forceRequests == 0)
            checks += 1
        }

        for uid: uid_t? in [getuid() &+ 1, nil] {
            let foreign = FakeApplication()
            do { try stop({ [foreign] }, owner: { _ in uid }); fatalError("Unverified owner accepted") }
            catch { precondition(error as? DesktopControlInstaller.Failure == .ownerUnverified) }
            precondition(foreign.normalRequests == 0 && foreign.forceRequests == 0)
            checks += 1
        }

        clock = 0
        let force = FakeApplication()
        force.normalAccepted = false
        force.forceAction = { }
        try stop({ [force] }, tick: { if force.forceRequests > 0 { force.ended = true } })
        precondition(force.normalRequests == 1 && force.forceRequests == 1 && force.ended)
        checks += 1

        clock = 0
        let slow = FakeApplication()
        try stop({ [slow] }, tick: { if slow.forceRequests > 0 { slow.ended = true } })
        precondition(slow.normalRequests == 1 && slow.forceRequests == 1 && clock >= 3 && clock < 6)
        checks += 1

        clock = 0
        let changedOwner = FakeApplication()
        var ownerReads = 0
        do {
            try stop({ [changedOwner] }, owner: { _ in ownerReads += 1; return ownerReads == 1 ? getuid() : getuid() &+ 1 })
            fatalError("Changed process owner accepted")
        } catch { precondition(error as? DesktopControlInstaller.Failure == .ownerUnverified) }
        precondition(changedOwner.normalRequests == 1 && changedOwner.forceRequests == 0)
        checks += 1

        clock = 0
        let alias = FakeApplication()
        alias.bundlePath = destination + "/Contents/.."
        alias.executablePath = destination + "/Contents/./MacOS/BittyDesktopControl"
        alias.normalAction = { alias.ended = true }
        try stop({ [alias] })
        precondition(alias.normalRequests == 1 && alias.forceRequests == 0)
        checks += 1

        clock = 0
        let first = FakeApplication()
        let restarted = FakeApplication()
        first.normalAction = { first.ended = true }
        restarted.normalAction = { restarted.ended = true }
        try stop({ first.ended ? [restarted] : [first] })
        precondition(first.normalRequests == 1 && restarted.normalRequests == 1 && first.forceRequests == 0 && restarted.forceRequests == 0)
        checks += 1

        clock = 0
        let stubborn = FakeApplication()
        stubborn.normalAccepted = false
        stubborn.forceAccepted = false
        do { try stop({ [stubborn] }); fatalError("Unstopped app accepted") }
        catch { precondition(error as? DesktopControlInstaller.Failure == .didNotStop) }
        precondition(stubborn.normalRequests == 1 && stubborn.forceRequests == 1 && clock <= 2.1)
        checks += 1

        clock = 0
        var restarts: [FakeApplication] = []
        do {
            try stop({
                let app = FakeApplication()
                app.normalAction = { app.ended = true }
                restarts.append(app)
                return [app]
            })
            fatalError("Repeatedly restarted app accepted")
        } catch { precondition(error as? DesktopControlInstaller.Failure == .didNotStop) }
        precondition(clock <= 8.1 && restarts.count > 1 && restarts.allSatisfy { $0.normalRequests == 1 && $0.forceRequests == 0 })
        checks += 1

        clock = 0
        let original = FakeApplication()
        let reusedPID = FakeApplication()
        reusedPID.pid = original.pid
        reusedPID.bundlePath = "/Applications/Other.app"
        original.normalAction = { original.ended = true }
        try stop({ original.ended ? [reusedPID] : [original] })
        precondition(original.normalRequests == 1 && original.forceRequests == 0 && reusedPID.normalRequests == 0 && reusedPID.forceRequests == 0)
        checks += 1

        print("Desktop installer: \(checks) checks passed (mock applications only)")
    }
}
