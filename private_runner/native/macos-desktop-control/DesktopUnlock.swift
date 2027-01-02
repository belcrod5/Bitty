import AppKit
import Security
import Carbon.HIToolbox

// macOS performs all authentication. Only a locked session may have a
// single-use PIN request. A successful submission alone never authorizes work.
@MainActor
final class DesktopUnlock {
    let activity: DesktopActivity
    let remote: Bool
    let curtain: ScreenCurtain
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

    init(activity: DesktopActivity, remote: Bool, curtain: ScreenCurtain, readLock: @escaping () -> Bool?,
         inputCounters: @escaping () -> [UInt32], requestLock: @escaping () -> Void,
         now: @escaping () -> ContinuousClock.Instant = { .now },
         pause: @escaping () async -> Void = { try? await Task.sleep(for: .milliseconds(40)) }) {
        self.activity = activity
        self.remote = remote
        self.curtain = curtain
        self.readLock = readLock
        self.inputCounters = inputCounters
        self.requestLock = requestLock
        self.now = now
        self.pause = pause
    }

    static func live(remote: Bool) throws -> DesktopUnlock {
        guard AXIsProcessTrusted(), CGPreflightPostEventAccess() else { throw ControlFailure.permissionRequired }
        // Keep passive pointer motion last. It cancels work, but cannot edit the PIN field.
        let events: [CGEventType] = [.keyDown, .keyUp, .flagsChanged, .leftMouseDown, .rightMouseDown,
                                     .otherMouseDown, .otherMouseUp, .leftMouseDragged, .rightMouseDragged,
                                     .otherMouseDragged, .scrollWheel, .mouseMoved]
        return DesktopUnlock(activity: DesktopActivity(), remote: remote, curtain: DesktopCurtain(), readLock: {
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

    // An owner who cancels before submitting should not lock a Mac that was
    // already open or was unlocked locally while the PIN prompt was visible.
    var needsRelock: Bool { !remote || submitted }
    var allowsViewer: Bool { canPrepareViewer && curtain.isCovering }
    var canPrepareViewer: Bool {
        remote && stopping == nil && (!attempted || (active && submitted)) && readLock() == false
    }

    var allowsPIN: Bool {
        guard let wakeDeadline else { return false }
        return !active && stopping == nil && now() < wakeDeadline && readLock() == true &&
               inputCounters() == baseline && curtain.layoutMatches
    }

    private var pendingPIN: (key: SecKey, field: DesktopFocus.PINField)?
    private var pendingClear: (focus: DesktopFocus, field: DesktopFocus.PINField)?
    private(set) var submitted = false

    func preparePIN(_ focus: DesktopFocus) async throws -> String {
        // Give the system a moment to present the PIN prompt after waking the display.
        let until = now() + .seconds(3)
        while allowsPIN, now() < until {
            if let field = focus.pinField() {
                let attrs = [kSecAttrKeyType: kSecAttrKeyTypeECSECPrimeRandom, kSecAttrKeySizeInBits: 256] as CFDictionary
                guard let key = SecKeyCreateRandomKey(attrs, nil), let publicKey = SecKeyCopyPublicKey(key),
                      let data = SecKeyCopyExternalRepresentation(publicKey, nil) as Data?, allowsPIN
                else { throw ControlFailure.unavailable }
                pendingPIN = (key, field)
                return data.base64EncodedString()
            }
            await pause()
        }
        throw ControlFailure.staleFocus
    }

    func submitPIN(_ sealed: String, focus: DesktopFocus, connected: () -> Bool) throws {
        guard let pending = pendingPIN else { throw ControlFailure.invalidCommand }
        pendingPIN = nil
        guard allowsPIN, sealed.utf8.count <= 256, let data = Data(base64Encoded: sealed),
              let digits = SecKeyCreateDecryptedData(pending.key, .eciesEncryptionStandardX963SHA256AESGCM,
                                                      data as CFData, nil) as Data?,
              (6...16).contains(digits.count), digits.allSatisfy({ (48...57).contains($0) }) else {
            throw ControlFailure.invalidCommand
        }
        try focus.submitPIN(String(decoding: digits, as: UTF8.self), to: pending.field,
                            allowed: { self.allowsPIN && connected() }, canClear: {
            self.readLock() == true && self.inputCounters().dropLast() == self.baseline.dropLast()
        })
        submitted = true
        pendingClear = (focus, pending.field)
        if let wakeDeadline { self.wakeDeadline = min(wakeDeadline, now() + .seconds(8)) }
        DesktopDiagnostic.record(.pinReturnPosted)
    }

    // Only a locked remote session needs a PIN. Keep that request on this
    // connection and stop on local input or expiry before the owner submits.
    func beginRemote(allowPIN: Bool, interrupted: @escaping () -> Void) throws -> Bool {
        guard remote, let locked = readLock() else { throw ControlFailure.unavailable }
        guard locked else {
            guard curtain.prepare(remote: true) else { throw ControlFailure.displayUnavailable }
            return false
        }
        guard allowPIN else { throw ControlFailure.displayUnavailable }
        try wake(seconds: 90)
        Task {
            while !submitted && allowsPIN { await pause() }
            if !submitted && stopping == nil { interrupted() }
        }
        return true
    }

    func confirmRemoteUnlock() async throws {
        guard remote, submitted, await waitForUnlock(), canPrepareViewer else { throw ControlFailure.unavailable }
    }

    // AppKit visibility can lag behind the unlock or display wake.
    func waitForCover() async -> Bool {
        let deadline = now() + .seconds(1)
        while stopping == nil, now() < deadline, readLock() == false, curtain.layoutMatches {
            if let wakeDeadline, now() >= wakeDeadline || inputCounters() != baseline { return false }
            if curtain.isCovering { return true }
            await pause()
        }
        return false
    }

    private func wake(seconds: Int) throws {
        guard wakeDeadline == nil, stopping == nil else { throw ControlFailure.invalidCommand }
        baseline = inputCounters()
        guard readLock() == true else { throw ControlFailure.unavailable }
        guard curtain.prepare(remote: remote) else { throw ControlFailure.displayUnavailable }
        wakeDeadline = now() + .seconds(seconds)
        guard activity.declare() else { throw ControlFailure.unavailable }
    }

    func begin(ownerReady: (() -> Bool)? = nil, interrupted: @escaping () -> Void) async throws {
        guard !remote else { throw ControlFailure.invalidCommand }
        try wake(seconds: ownerReady == nil ? 8 : 90)
        if let ownerReady {
            Task {
                if await waitForUnlock(), ownerReady() {
                    await monitor(until: now() + .seconds(30 * 60), interrupted: interrupted)
                } else if stopping == nil {
                    interrupted()
                    stop()
                }
            }
        } else {
            guard await waitForUnlock() else { throw ControlFailure.unavailable }
            let expires = now() + .seconds(60)
            Task { await monitor(until: expires, interrupted: interrupted) }
        }
    }

    private func waitForUnlock() async -> Bool {
        while stopping == nil, let deadline = wakeDeadline {
            guard let locked = readLock(), inputCounters() == baseline else {
                pendingClear = nil
                return false
            }
            if !locked { pendingClear = nil }
            guard curtain.layoutMatches else { return false }
            guard now() < deadline else {
                if submitted { DesktopDiagnostic.record(.pinUnlockTimeout, error: ControlFailure.unavailable) }
                return false
            }
            if !locked {
                active = true
                // Remote capture checks visibility after preparing the display.
                if remote { return true }
                return await waitForCover()
            }
            await pause()
        }
        return false
    }

    private func monitor(until deadline: ContinuousClock.Instant, interrupted: () -> Void) async {
        while stopping == nil {
            guard now() < deadline, inputCounters() == baseline, readLock() == false, curtain.isCovering else {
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
        pendingPIN = nil
        if let pending = pendingClear {
            pendingClear = nil
            pending.focus.clearPIN(pending.field) {
                self.readLock() == true && self.inputCounters() == self.baseline
            }
        }
        activity.close()
        let task = Task { await relock() }
        stopping = task
        return task
    }

    private func relock() async -> Bool {
        defer { curtain.close() }
        guard needsRelock else { return true }
        guard let wakeDeadline else { return false }
        // A cancelled wake may still finish. HID activity cancels the work
        // but cannot tell us whether macOS is about to complete Auto Unlock.
        if !active {
            // Allow a late unlock after cancellation without holding the reservation for 90s.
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
