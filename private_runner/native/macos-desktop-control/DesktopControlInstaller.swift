import AppKit
import Darwin

enum DesktopControlInstaller {
    static let bundleIdentifier = "com.bitty.private-runner.desktop-control"
    static let destination = NSHomeDirectory() + "/Applications/Bitty Desktop Control.app"

    enum Failure: Error {
        case invalidDestination
        case ownerUnverified
        case didNotStop
    }

    static func processOwner(_ pid: pid_t) -> uid_t? {
        guard pid > 0 else { return nil }
        var info = proc_bsdinfo()
        let size = MemoryLayout<proc_bsdinfo>.size
        guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, Int32(size)) == size else { return nil }
        return info.pbi_uid
    }

    static func stop(
        _ path: String,
        applications: () -> [NSRunningApplication] = { NSRunningApplication.runningApplications(withBundleIdentifier: bundleIdentifier) },
        owner: (pid_t) -> uid_t? = processOwner,
        now: () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
        wait: (TimeInterval) -> Void = { RunLoop.current.run(until: Date(timeIntervalSinceNow: $0)) }
    ) throws {
        guard path == destination else { throw Failure.invalidDestination }
        let bundle = URL(fileURLWithPath: path).standardizedFileURL.resolvingSymlinksInPath()
        let executable = bundle.appendingPathComponent("Contents/MacOS/BittyDesktopControl").standardizedFileURL.resolvingSymlinksInPath()
        let deadline = now() + 8

        func matches(_ application: NSRunningApplication) -> Bool {
            guard !application.isTerminated, application.bundleIdentifier == bundleIdentifier,
                  let bundleURL = application.bundleURL, bundleURL.isFileURL,
                  let executableURL = application.executableURL, executableURL.isFileURL else { return false }
            return bundleURL.standardizedFileURL.resolvingSymlinksInPath() == bundle
                && executableURL.standardizedFileURL.resolvingSymlinksInPath() == executable
        }
        func verifyOwner(_ application: NSRunningApplication) throws {
            guard owner(application.processIdentifier) == getuid() else { throw Failure.ownerUnverified }
        }
        func waitForExit(_ application: NSRunningApplication, seconds: TimeInterval) {
            let until = min(deadline, now() + seconds)
            while !application.isTerminated && now() < until { wait(min(0.05, until - now())) }
        }

        while now() < deadline {
            // Run the main loop so Launch Services publishes exits and newly launched instances.
            wait(min(0.05, deadline - now()))
            guard now() < deadline else { throw Failure.didNotStop }
            let targets = applications().filter(matches)
            guard !targets.isEmpty else { return }
            for application in targets {
                guard now() < deadline else { throw Failure.didNotStop }
                guard matches(application) else { continue }
                try verifyOwner(application)
                if application.terminate() { waitForExit(application, seconds: 3) }
                if !application.isTerminated {
                    // Keep this NSRunningApplication instance; never signal a numeric PID.
                    guard matches(application) else { throw Failure.didNotStop }
                    try verifyOwner(application)
                    _ = application.forceTerminate()
                    waitForExit(application, seconds: 2)
                }
                guard application.isTerminated else { throw Failure.didNotStop }
            }
            // Re-query after pumping the run loop, including an app that restarted itself.
        }
        throw Failure.didNotStop
    }
}

#if !DESKTOP_CONTROL_INSTALLER_TESTS
@main
struct DesktopControlInstallerCommand {
    static func main() {
        do {
            guard CommandLine.arguments.count == 2 else { throw DesktopControlInstaller.Failure.invalidDestination }
            try DesktopControlInstaller.stop(CommandLine.arguments[1])
            print("Bitty Desktop Control is stopped.")
        } catch {
            FileHandle.standardError.write(Data("Bitty Desktop Control could not be stopped safely. Close it manually and retry.\n".utf8))
            exit(1)
        }
    }
}
#endif
