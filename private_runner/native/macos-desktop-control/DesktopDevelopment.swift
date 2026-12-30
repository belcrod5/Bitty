import AppKit
import Carbon.HIToolbox

// macOS performs all authentication. Only a locked session may have a
// temporary private viewer. The viewer must close before work can begin.
@MainActor
final class DesktopDevelopment {
    private let activity: DesktopActivity
    private let readLock: () -> Bool?
    private let inputCounters: () -> [UInt32]
    private let requestLock: () -> Void
    private let now: () -> ContinuousClock.Instant
    private let pause: () async -> Void
    private var baseline = [UInt32]()
    private var wakeDeadline: ContinuousClock.Instant?
    var attempted: Bool { wakeDeadline != nil }
    private var active = false
    private var stopping: Task<Bool, Never>?

    init(activity: DesktopActivity, readLock: @escaping () -> Bool?,
         inputCounters: @escaping () -> [UInt32], requestLock: @escaping () -> Void,
         now: @escaping () -> ContinuousClock.Instant = { .now },
         pause: @escaping () async -> Void = { try? await Task.sleep(for: .milliseconds(40)) }) {
        self.activity = activity
        self.readLock = readLock
        self.inputCounters = inputCounters
        self.requestLock = requestLock
        self.now = now
        self.pause = pause
    }

    static func live() throws -> DesktopDevelopment {
        guard AXIsProcessTrusted(), CGPreflightPostEventAccess() else { throw ControlFailure.permissionRequired }
        let events: [CGEventType] = [.keyDown, .keyUp, .flagsChanged, .leftMouseDown, .rightMouseDown,
                                     .otherMouseDown, .mouseMoved, .leftMouseDragged, .rightMouseDragged,
                                     .otherMouseDragged, .scrollWheel]
        return DesktopDevelopment(activity: DesktopActivity(), readLock: {
            guard let session = CGSessionCopyCurrentDictionary() as? [String: Any],
                  session[kCGSessionUserIDKey as String] as? uid_t == getuid(),
                  session[kCGSessionOnConsoleKey as String] as? Bool == true,
                  session[kCGSessionLoginDoneKey as String] as? Bool == true else { return nil }
            // macOS commonly omits the flag while unlocked.
            guard let flag = session["CGSSessionScreenIsLocked"] else { return false }
            guard let value = flag as? NSNumber, CFGetTypeID(value) == CFBooleanGetTypeID() else { return nil }
            return value.boolValue
        }, inputCounters: {
            // Hardware counts only. Never observe key values or pointer locations.
            events.map { CGEventSource.counterForEventType(.hidSystemState, eventType: $0) }
        }, requestLock: {
            guard let down = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(kVK_ANSI_Q), keyDown: true),
                  let up = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(kVK_ANSI_Q), keyDown: false) else { return }
            down.flags = [.maskControl, .maskCommand]
            up.flags = down.flags
            down.post(tap: .cghidEventTap)
            up.post(tap: .cghidEventTap)
        })
    }

    var allowsViewer: Bool {
        guard let wakeDeadline else { return false }
        return !active && stopping == nil && now() < wakeDeadline && readLock() == true && inputCounters() == baseline
    }

    func begin(viewerReady: (() -> Bool)? = nil, interrupted: @escaping () -> Void) async throws {
        guard wakeDeadline == nil, stopping == nil else { throw ControlFailure.invalidCommand }
        baseline = inputCounters()
        guard readLock() == true else { throw ControlFailure.unavailable }
        let deadline = now() + .seconds(viewerReady == nil ? 8 : 90)
        wakeDeadline = deadline
        guard activity.declare() else { throw ControlFailure.unavailable }
        if let viewerReady {
            // Return immediately so the owner can open the existing viewer.
            Task {
                if await waitForUnlock(until: deadline), viewerReady() {
                    await monitor(until: now() + .seconds(60), interrupted: interrupted)
                } else if stopping == nil {
                    interrupted()
                    stop()
                }
            }
        } else {
            guard await waitForUnlock(until: deadline) else { throw ControlFailure.unavailable }
            let expires = now() + .seconds(60)
            Task { await monitor(until: expires, interrupted: interrupted) }
        }
    }

    private func waitForUnlock(until deadline: ContinuousClock.Instant) async -> Bool {
        while stopping == nil, now() < deadline, let locked = readLock(), inputCounters() == baseline {
            if !locked {
                active = true
                return true
            }
            await pause()
        }
        return false
    }

    private func monitor(until deadline: ContinuousClock.Instant, interrupted: () -> Void) async {
        while stopping == nil {
            guard now() < deadline, inputCounters() == baseline, readLock() == false else {
                interrupted()
                stop()
                return
            }
            await pause()
        }
    }

    // A stop command, EOF, local input and the native timeout may race. Keep
    // the reservation until all of them see the same confirmed lock result.
    @discardableResult
    func stop() -> Task<Bool, Never> {
        if let stopping { return stopping }
        activity.close()
        let task = Task { await relock() }
        stopping = task
        return task
    }

    private func relock() async -> Bool {
        guard let wakeDeadline else { return false }
        // A cancelled wake may still finish. HID activity cancels the work
        // but cannot tell us whether macOS is about to complete Auto Unlock.
        if !active {
            // Allow a late unlock after cancellation without holding an idle viewer for 90s.
            let settleUntil = min(wakeDeadline + .seconds(1), now() + .seconds(9))
            while now() < settleUntil, readLock() != false {
                await pause()
            }
        }
        let deadline = now() + .seconds(2)
        var requested = false
        repeat {
            if let locked = readLock() {
                if locked { return true }
                if !requested {
                    requestLock()
                    requested = true
                }
            }
            await pause()
        } while now() < deadline
        return readLock() == true
    }
}
