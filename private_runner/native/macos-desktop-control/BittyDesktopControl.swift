import AppKit
import ApplicationServices
import CoreImage
import ScreenCaptureKit
import Security
import Darwin

// One local connection owns one control session. No content is logged or saved.
final class LocalConnection: @unchecked Sendable {
    let descriptor: Int32
    private let outputDescriptor: Int32
    let writes = DispatchQueue(label: "com.bitty.desktop-control.output")
    private let lock = NSLock()
    private var closed = false
    private var stopping = false
    var canSubmit: Bool { lock.withLock { !closed && !stopping } }
    var authenticated = false
    var sessionID: String?
    var unlock: DesktopUnlock?

    init(_ descriptor: Int32) {
        self.descriptor = descriptor
        var noSignal: Int32 = 1
        _ = setsockopt(descriptor, SOL_SOCKET, SO_NOSIGPIPE, &noSignal, socklen_t(MemoryLayout<Int32>.size))
        outputDescriptor = dup(descriptor)
    }

    func send(_ message: [String: Any]) {
        guard var data = try? JSONSerialization.data(withJSONObject: message) else { return }
        data.append(10)
        writes.async { [self] in
            lock.lock()
            let writable = !closed
            lock.unlock()
            guard writable else { return }
            let succeeded = data.withUnsafeBytes { bytes in
                var offset = 0
                while offset < bytes.count {
                    let count = Darwin.write(outputDescriptor, bytes.baseAddress!.advanced(by: offset), bytes.count - offset)
                    if count < 0 && errno == EINTR { continue }
                    if count <= 0 {
                        DesktopDiagnostic.record(.ipcWrite, error: POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO))
                        return false
                    }
                    offset += count
                }
                return true
            }
            if !succeeded { close() }
        }
    }

    func close() {
        lock.lock()
        guard !closed else { lock.unlock(); return }
        closed = true
        Darwin.shutdown(descriptor, SHUT_RDWR)
        writes.async { [outputDescriptor] in Darwin.close(outputDescriptor) }
        lock.unlock()
    }

    func readMessages(_ receive: @escaping @Sendable ([String: Any]?) -> Void) {
        DispatchQueue.global(qos: .userInitiated).async { [self] in
            var pending = Data()
            var buffer = [UInt8](repeating: 0, count: 8192)
            defer { close(); Darwin.close(descriptor); receive(nil) }
            while true {
                let count = Darwin.read(descriptor, &buffer, buffer.count)
                if count < 0 && errno == EINTR { continue }
                guard count > 0 else {
                    if count < 0 { DesktopDiagnostic.record(.ipcRead, error: POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)) }
                    return
                }
                pending.append(contentsOf: buffer.prefix(count))
                guard pending.count <= 64 * 1024 else { return }
                while let newline = pending.firstIndex(of: 10) {
                    let line = pending.prefix(upTo: newline)
                    pending.removeSubrange(...newline)
                    guard let value = try? JSONSerialization.jsonObject(with: line) as? [String: Any] else { return }
                    if value["method"] as? String == "stop" { lock.withLock { stopping = true } }
                    receive(value)
                }
            }
        }
    }
}

private struct DisplayGeometry: Equatable {
    let id: CGDirectDisplayID
    let bounds: CGRect
    let pixelWidth: Int
    let pixelHeight: Int

    init() {
        id = CGMainDisplayID()
        bounds = CGDisplayBounds(id)
        let mode = CGDisplayCopyDisplayMode(id)
        // SCDisplay dimensions are points; a Retina display mode exposes its backing pixels separately.
        let backingScale = mode.map { $0.width > 0 ? Double($0.pixelWidth) / Double($0.width) : 1 } ?? 1
        pixelWidth = max(1, Int(bounds.width * backingScale))
        pixelHeight = max(1, Int(bounds.height * backingScale))
    }
}

private struct DisplayedFrame {
    let geometry: DisplayGeometry
    let focus: AXUIElement?
    let focusRevision: String
}

@MainActor
private final class ControlSession {
    let id: String
    let connection: LocalConnection
    let geometry = DisplayGeometry()
    let activity: DesktopActivity
    var active = true
    var canView: Bool { active && connection.canSubmit && connection.unlock?.allowsViewer == true }
    var stream: SCStream?
    var frameID = 0
    var pendingFrames: [Int: DisplayedFrame] = [:]
    var latestFrame: (image: CIImage, metadata: DisplayedFrame)?
    var encoding = false
    var displayed: [Int: DisplayedFrame] = [:]
    var deadline = ProcessInfo.processInfo.systemUptime + 10
    var mouseDown = false
    var pointer = CGPoint.zero
    var focus: AXUIElement?
    var focusRevision = UUID().uuidString
    var sentFocus = false
    var focusKind = "text"
    var injecting = false

    init(id: String, connection: LocalConnection, activity: DesktopActivity) {
        self.activity = activity
        self.id = id
        self.connection = connection
    }

    func event(_ type: String, _ fields: [String: Any] = [:]) {
        connection.send(fields.merging(["type": type, "sessionId": id]) { _, next in next })
    }

    func releaseMouse() {
        guard mouseDown else { return }
        mouseDown = false
        CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: pointer, mouseButton: .left)?.post(tap: .cghidEventTap)
    }

    func stop() {
        active = false
        focusRevision = UUID().uuidString
        event("focus", ["focus": ["editable": false, "multiline": false, "kind": "text", "focusRevision": focusRevision]])
        pendingFrames.removeAll()
        latestFrame = nil
        displayed.removeAll()
        releaseMouse()
        let previous = stream
        stream = nil
        previous?.stopCapture(completionHandler: { _ in })
    }
}

@MainActor
final class DesktopApp: NSObject, NSApplicationDelegate, SCStreamOutput, SCStreamDelegate {
    private var listener: Int32 = -1
    private var boundSocket = stat()
    private var listenerSource: DispatchSourceRead?
    private var connections: [Int32: LocalConnection] = [:]
    private var owner: LocalConnection?
    private var session: ControlSession?
    private var makeUnlock = DesktopUnlock.live
    private var watchdog: Timer?
    private var token = ""
    private var statusItem: NSStatusItem?
    private var focusReader: DesktopFocus?
    private let imageContext = CIContext(options: [.cacheIntermediates: false])
    private let directory: String

    init(directory: String = "/private/tmp/bitty-desktop-\(getuid())") {
        self.directory = directory
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        statusItem?.button?.title = "Bitty操作"
        let menu = NSMenu()
        let stop = NSMenuItem(title: "操作を停止", action: #selector(stopControl), keyEquivalent: "")
        stop.target = self
        menu.addItem(stop)
        let quit = NSMenuItem(title: "終了", action: #selector(quitApp), keyEquivalent: "")
        quit.target = self
        menu.addItem(quit)
        statusItem?.menu = menu
        do { focusReader = try DesktopFocus() }
        catch { DesktopDiagnostic.record(.startupFocus, error: error); NSApp.terminate(nil); return }
        do { try listen() }
        catch { DesktopDiagnostic.record(.startupSocket, error: error); NSApp.terminate(nil); return }
        DesktopDiagnostic.record(.ready)
        watchdog = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.checkSession() }
        }
    }

    @objc private func stopControl() {
        if let owner { disconnect(owner) }
    }

    @objc private func quitApp() { NSApp.terminate(nil) }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let owner, let current = owner.unlock else { return .terminateNow }
        stopViewer(owner)
        let stopping = current.stop()
        Task {
            if await !stopping.value { DesktopDiagnostic.record(.stop, error: ControlFailure.unavailable) }
            sender.reply(toApplicationShouldTerminate: true)
        }
        return .terminateLater
    }

    func applicationWillTerminate(_ notification: Notification) {
        session?.stop()
        for connection in connections.values { connection.close() }
        listenerSource?.cancel()
        if listener >= 0 { Darwin.close(listener) }
        if !token.isEmpty {
            unlink(directory + "/control.sock")
            unlink(directory + "/session-token")
        }
    }

    // Runner reopens the app before every connection. /tmp cleanup can remove
    // the token while the original listener and authenticated sessions survive.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        guard listenerSource != nil else { return false }
        do {
            try recoverMissingToken()
        } catch {
            DesktopDiagnostic.record(.tokenRecovery, error: error)
        }
        return false
    }

    private func openControlDirectory() throws -> Int32 {
        let folder = Darwin.open(directory, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard folder >= 0 else { throw ControlFailure.unavailable }
        var info = stat()
        guard fstat(folder, &info) == 0, info.st_uid == getuid(), info.st_mode & 0o777 == 0o700 else {
            Darwin.close(folder)
            throw ControlFailure.unavailable
        }
        return folder
    }

    private func recoverMissingToken() throws {
        let folder = try openControlDirectory()
        defer { Darwin.close(folder) }
        var info = stat()
        guard fstatat(folder, "control.sock", &info, AT_SYMLINK_NOFOLLOW) == 0,
              info.st_dev == boundSocket.st_dev, info.st_ino == boundSocket.st_ino,
              info.st_mode & S_IFMT == S_IFSOCK, info.st_uid == getuid(),
              info.st_mode & 0o777 == 0o600 else { throw ControlFailure.unavailable }
        if fstatat(folder, "session-token", &info, AT_SYMLINK_NOFOLLOW) == 0 { return }
        guard errno == ENOENT else { throw ControlFailure.unavailable }
        try issueToken(in: folder)
        DesktopDiagnostic.record(.tokenRecovery)
    }

    private func listen() throws {
        umask(0o077)
        if mkdir(directory, 0o700) != 0 && errno != EEXIST { throw ControlFailure.unavailable }
        let folder = try openControlDirectory()
        defer { Darwin.close(folder) }
        let socketPath = directory + "/control.sock"
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        let path = Array(socketPath.utf8CString)
        guard path.count <= MemoryLayout.size(ofValue: address.sun_path) else { throw ControlFailure.unavailable }
        withUnsafeMutableBytes(of: &address.sun_path) { bytes in
            for (index, character) in path.enumerated() { bytes[index] = UInt8(bitPattern: character) }
        }
        let addressLength = socklen_t(MemoryLayout<sockaddr_un>.size)
        address.sun_len = UInt8(addressLength)
        let existing = socket(AF_UNIX, SOCK_STREAM, 0)
        guard existing >= 0 else { throw ControlFailure.unavailable }
        let isRunning = withUnsafePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(existing, $0, addressLength) == 0 }
        }
        Darwin.close(existing)
        guard !isRunning else { throw ControlFailure.busy }
        var info = stat()
        if lstat(socketPath, &info) == 0 {
            guard info.st_uid == getuid(), info.st_mode & S_IFMT == S_IFSOCK else { throw ControlFailure.unavailable }
            unlink(socketPath)
        }
        listener = socket(AF_UNIX, SOCK_STREAM, 0)
        guard listener >= 0 else { throw ControlFailure.unavailable }
        let bound = withUnsafePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.bind(listener, $0, addressLength) }
        }
        guard bound == 0, chmod(socketPath, 0o600) == 0, Darwin.listen(listener, 4) == 0,
              fstatat(folder, "control.sock", &boundSocket, AT_SYMLINK_NOFOLLOW) == 0 else { throw ControlFailure.unavailable }
        _ = fcntl(listener, F_SETFL, O_NONBLOCK)
        if fstatat(folder, "session-token", &info, AT_SYMLINK_NOFOLLOW) == 0 {
            guard info.st_uid == getuid(), info.st_mode & S_IFMT == S_IFREG,
                  info.st_mode & 0o777 == 0o600, unlinkat(folder, "session-token", 0) == 0 else { throw ControlFailure.unavailable }
        }
        try issueToken(in: folder)
        listenerSource = DispatchSource.makeReadSource(fileDescriptor: listener, queue: .main)
        listenerSource?.setEventHandler { [weak self] in self?.acceptConnection() }
        listenerSource?.resume()
    }

    private func issueToken(in folder: Int32) throws {
        var random = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, random.count, &random) == errSecSuccess else { throw ControlFailure.unavailable }
        let credential = openat(folder, "session-token", O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600)
        guard credential >= 0 else { throw ControlFailure.unavailable }
        let nextToken = Data(random).base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        let written = nextToken.withCString { Darwin.write(credential, $0, nextToken.utf8.count) }
        guard Darwin.close(credential) == 0, written == nextToken.utf8.count else {
            unlinkat(folder, "session-token", 0)
            throw ControlFailure.unavailable
        }
        token = nextToken
    }

    private func acceptConnection() {
        let descriptor = Darwin.accept(listener, nil, nil)
        guard descriptor >= 0 else { return }
        var peerUID: uid_t = 0
        var peerGID: gid_t = 0
        guard getpeereid(descriptor, &peerUID, &peerGID) == 0, peerUID == getuid(), connections.count < 4 else {
            Darwin.close(descriptor)
            return
        }
        let flags = fcntl(descriptor, F_GETFL)
        guard flags >= 0, fcntl(descriptor, F_SETFL, flags & ~O_NONBLOCK) == 0 else {
            Darwin.close(descriptor)
            return
        }
        var sendTimeout = timeval(tv_sec: 2, tv_usec: 0)
        _ = setsockopt(descriptor, SOL_SOCKET, SO_SNDTIMEO, &sendTimeout, socklen_t(MemoryLayout<timeval>.size))
        let connection = LocalConnection(descriptor)
        connections[descriptor] = connection
        connection.readMessages { [weak self, weak connection] message in
            Task { @MainActor in
                guard let self, let connection else { return }
                // The reader closes its descriptor before scheduling EOF. A new
                // socket can already have the same number; always stop its old owner.
                guard let message else { self.disconnect(connection); return }
                guard self.connections[descriptor] === connection else { return }
                await self.command(message, connection)
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self, weak connection] in
            guard let self, let connection, !connection.authenticated, connection.unlock == nil else { return }
            self.disconnect(connection)
        }
    }

    private func disconnect(_ connection: LocalConnection) {
        if owner === connection {
            stopViewer(connection)
            if let current = connection.unlock {
                let stopping = current.stop()
                Task {
                    if await !stopping.value { DesktopDiagnostic.record(.stop, error: ControlFailure.unavailable) }
                    if owner === connection { owner = nil }
                }
            } else {
                owner = nil
            }
        }
        if connections[connection.descriptor] === connection { connections.removeValue(forKey: connection.descriptor) }
        connection.close()
    }

    private func stopViewer(_ connection: LocalConnection) {
        guard session?.connection === connection else { return }
        session?.stop()
        session = nil
        connection.unlock?.stop()
    }

    private func cancelUnlock(_ connection: LocalConnection) {
        stopViewer(connection)
        let stopping = connection.unlock?.stop()
        Task {
            _ = await stopping?.value
            // Give Runner a chance to request the final lock result, but
            // never keep the manual panel reserved for a stalled client.
            try? await Task.sleep(for: .seconds(2))
            if owner === connection { disconnect(connection) }
        }
    }

    private func command(_ message: [String: Any], _ connection: LocalConnection) async {
        guard let id = message["id"] as? Int, id > 0,
              CFGetTypeID(message["id"] as CFTypeRef) != CFBooleanGetTypeID(),
              let method = message["method"] as? String else { disconnect(connection); return }
        var response: [String: Any] = ["id": id]
        var result: [String: Any] = [:]
        var starting = false
        if let sessionID = message["sessionId"] as? String { response["sessionId"] = sessionID }
        do {
            if method == "authenticate" {
                guard !connection.authenticated, connection.sessionID == nil, Set(message.keys) == ["id", "method", "token"],
                      let provided = message["token"] as? String, provided.utf8.count == token.utf8.count else { throw ControlFailure.invalidCommand }
                let difference = zip(provided.utf8, token.utf8).reduce(UInt8(0)) { $0 | ($1.0 ^ $1.1) }
                guard difference == 0 else { throw ControlFailure.unavailable }
                guard owner == nil else { throw ControlFailure.busy }
                owner = connection
                connection.authenticated = true
                result = ["protocolVersion": 3, "development": true, "developmentPIN": true, "developmentCurtain": true, "remotePIN": true]
            } else if method == "stop" {
                guard Set(message.keys) == ["id", "method", "sessionId"],
                      let sessionID = message["sessionId"] as? String, UUID(uuidString: sessionID) != nil,
                      connection.sessionID == nil || connection.sessionID == sessionID else { throw ControlFailure.invalidCommand }
                // A stopped connection cannot authenticate or start later, including an aborted prepare.
                connection.sessionID = sessionID
                connection.authenticated = false
                result["stopped"] = true
                stopViewer(connection)
                if let current = connection.unlock {
                    let locked = await current.stop().value
                    if current.needsRelock { result["relocked"] = locked }
                }
                if owner === connection { owner = nil }
            } else {
                guard connection.authenticated, owner === connection,
                      let sessionID = message["sessionId"] as? String, UUID(uuidString: sessionID) != nil else { throw ControlFailure.invalidCommand }
                switch method {
                case "beginDevelopment", "startDevelopmentPIN":
                    guard Set(message.keys) == ["id", "method", "sessionId"], connection.sessionID == nil else { throw ControlFailure.invalidCommand }
                    starting = true
                    connection.sessionID = sessionID
                    let current = try makeUnlock(false)
                    connection.unlock = current
                    let needsPIN = method == "startDevelopmentPIN"
                    let handoff: () -> Bool = {
                        guard self.owner === connection, connection.canSubmit, current.submitted else { return false }
                        connection.send(["type": "developmentReady", "sessionId": sessionID])
                        return true
                    }
                    try await current.begin(ownerReady: needsPIN ? handoff : nil) {
                        connection.send(["type": "error", "sessionId": sessionID, "code": "development_interrupted"])
                        self.cancelUnlock(connection)
                    }
                    if needsPIN {
                        guard let focusReader else { throw ControlFailure.permissionRequired }
                        result["pinKey"] = try await current.preparePIN(focusReader)
                    } else {
                        result["unlocked"] = true
                    }
                case "submitDevelopmentPIN", "submitRemotePIN":
                    guard Set(message.keys) == ["id", "method", "sessionId", "sealed"],
                          connection.sessionID == sessionID, let current = connection.unlock, let focusReader,
                          current.remote == (method == "submitRemotePIN"), current.attempted, !current.submitted,
                          let sealed = message["sealed"] as? String else { throw ControlFailure.invalidCommand }
                    starting = current.remote
                    try current.submitPIN(sealed, focus: focusReader) { connection.canSubmit }
                    if current.remote {
                        try await current.confirmRemoteUnlock()
                        try await start(sessionID, connection)
                        result["started"] = true
                    } else {
                        result["submitted"] = true
                    }
                case "start", "startRemote":
                    guard Set(message.keys) == ["id", "method", "sessionId"], connection.sessionID == nil else { throw ControlFailure.invalidCommand }
                    connection.sessionID = sessionID
                    starting = true
                    try requireViewingPermissions()
                    let current = try makeUnlock(true)
                    connection.unlock = current
                    let needsPIN = try current.beginRemote(allowPIN: method == "startRemote") { self.disconnect(connection) }
                    if needsPIN {
                        guard let focusReader else { throw ControlFailure.permissionRequired }
                        result["pinKey"] = try await current.preparePIN(focusReader)
                        break
                    }
                    try await start(sessionID, connection)
                    if method == "startRemote" { result["started"] = true }
                case "ack", "input":
                    guard let current = session, current.canView, current.id == sessionID, connection.sessionID == sessionID,
                          let frameID = message["frameId"] as? Int, frameID > 0,
                          CFGetTypeID(message["frameId"] as CFTypeRef) != CFBooleanGetTypeID() else { throw ControlFailure.staleFrame }
                    guard current.geometry == DisplayGeometry() else { throw ControlFailure.staleFrame }
                    if method == "ack" {
                        guard Set(message.keys) == ["id", "method", "sessionId", "frameId"] else { throw ControlFailure.invalidCommand }
                        if let pending = current.pendingFrames[frameID] {
                            // A viewer can skip an older frame. Only the one actually rendered permits input.
                            current.pendingFrames = current.pendingFrames.filter { $0.key > frameID }
                            current.displayed[frameID] = pending
                            if current.displayed.count > 16, let oldest = current.displayed.keys.min() { current.displayed.removeValue(forKey: oldest) }
                            current.deadline = current.pendingFrames.isEmpty ? .infinity : ProcessInfo.processInfo.systemUptime + 10
                            sendNextFrame(current)
                        }
                    } else {
                        guard Set(message.keys) == ["id", "method", "sessionId", "frameId", "input"],
                              let value = message["input"] as? [String: Any] else { throw ControlFailure.invalidCommand }
                        try await input(DesktopInput(value), frameID, current)
                    }
                default: throw ControlFailure.invalidCommand
                }
            }
            response["result"] = result
        } catch {
            let stage: DesktopDiagnostic.Stage
            switch method {
            case "authenticate": stage = .authenticate
            case "start", "startRemote", "startDevelopmentPIN": stage = .start
            case "ack": stage = .ack
            case "input": stage = .input
            case "stop": stage = .stop
            default: stage = .command
            }
            DesktopDiagnostic.record(stage, error: error)
            var detail: [String: Any] = ["code": (error as? ControlFailure)?.rawValue ?? ControlFailure.unavailable.rawValue]
            if starting {
                if method != "start", connection.unlock?.attempted != true || connection.unlock?.needsRelock != true {
                    detail["attempted"] = false
                }
                cancelUnlock(connection)
            }
            response["error"] = detail
        }
        connection.send(response)
        if method == "authenticate" && !connection.authenticated { disconnect(connection) }
    }

    private func requireViewingPermissions() throws {
        #if !DESKTOP_CONTROL_PROTOCOL_TESTS
        // These prompts belong to this Launch Services app, and occur only after the user's Open.
        let screenAllowed = CGPreflightScreenCaptureAccess()
        let accessibilityAllowed = AXIsProcessTrusted()
        guard screenAllowed && accessibilityAllowed else {
            // Return the fixed error before a system dialog can delay the local response.
            DispatchQueue.main.async {
                if !screenAllowed { _ = CGRequestScreenCaptureAccess() }
                if !accessibilityAllowed {
                    _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
                }
            }
            throw ControlFailure.permissionRequired
        }
        #endif
    }

    private func start(_ id: String, _ connection: LocalConnection) async throws {
        guard session == nil else { throw ControlFailure.busy }
        guard connection.authenticated, connection.canSubmit, owner === connection,
              let unlock = connection.unlock, unlock.canPrepareViewer else { throw ControlFailure.unavailable }
        let current = ControlSession(id: id, connection: connection, activity: unlock.activity)
        #if !DESKTOP_CONTROL_PROTOCOL_TESTS
        do {
            try await unlock.activity.prepareDisplay(current.geometry.id, isCurrent: {
                self.owner === connection && connection.canSubmit && unlock.canPrepareViewer
            })
        } catch {
            DesktopDiagnostic.record(.displayWake, error: error)
            throw error
        }
        #endif
        guard await unlock.waitForCover(), let panelID = unlock.curtain.windowID(for: current.geometry.id) else {
            throw ControlFailure.displayUnavailable
        }
        guard owner === connection, current.canView else { throw ControlFailure.unavailable }
        session = current
        #if !DESKTOP_CONTROL_PROTOCOL_TESTS
        let content: SCShareableContent
        do { content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true) }
        catch { DesktopDiagnostic.record(.captureContent, error: error); throw error }
        guard session === current, current.canView, owner === connection else {
            DesktopDiagnostic.record(.captureReservationLost, error: ControlFailure.unavailable)
            throw ControlFailure.unavailable
        }
        guard let display = content.displays.first(where: { $0.displayID == current.geometry.id }) else {
            let stage: DesktopDiagnostic.Stage = current.geometry != DisplayGeometry() ? .captureGeometryChanged
                : content.displays.isEmpty ? .captureNoDisplays : .captureMainDisplayMissing
            DesktopDiagnostic.record(stage, error: ControlFailure.displayUnavailable)
            throw ControlFailure.displayUnavailable
        }
        let configuration = SCStreamConfiguration()
        let size = DesktopFrame.captureSize(pixelWidth: current.geometry.pixelWidth, pixelHeight: current.geometry.pixelHeight)
        configuration.width = size.width
        configuration.height = size.height
        configuration.minimumFrameInterval = CMTime(value: 1, timescale: 30)
        configuration.queueDepth = 3
        configuration.pixelFormat = kCVPixelFormatType_32BGRA
        configuration.showsCursor = true
        configuration.capturesAudio = false
        guard let panel = content.windows.first(where: { $0.windowID == panelID }) else {
            throw ControlFailure.displayUnavailable
        }
        let filter = SCContentFilter(display: display, excludingWindows: [panel])
        let stream = SCStream(filter: filter, configuration: configuration, delegate: self)
        try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: .main)
        current.stream = stream
        do { try await stream.startCapture() }
        catch {
            DesktopDiagnostic.record(.captureStart, error: error)
            try? await stream.stopCapture()
            throw error
        }
        guard session === current, current.canView, owner === connection else {
            DesktopDiagnostic.record(.captureStartedReservationLost, error: ControlFailure.unavailable)
            try? await stream.stopCapture()
            current.stop()
            throw ControlFailure.unavailable
        }
        DesktopDiagnostic.record(.captureStarted)
        #endif
    }

    private func checkSession() {
        guard let current = session, current.active else { return }
        if current.connection.unlock?.allowsViewer != true {
            disconnect(current.connection)
        } else if current.geometry != DisplayGeometry() {
            DesktopDiagnostic.record(.displayChanged, error: ControlFailure.staleFrame)
            current.event("invalidated")
            current.event("error", ["code": "display_changed"])
            stopViewer(current.connection)
        } else if ProcessInfo.processInfo.systemUptime > current.deadline {
            DesktopDiagnostic.record(.frameTimeout, error: ControlFailure.unavailable)
            current.event("error", ["code": "frame_timeout"])
            stopViewer(current.connection)
        } else if current.sentFocus {
            _ = updateFocus(current)
        }
    }

    nonisolated func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen else { return }
        MainActor.assumeIsolated { frame(sampleBuffer, stream) }
    }

    nonisolated func stream(_ stream: SCStream, didStopWithError error: Error) {
        Task { @MainActor in
            guard let current = session, current.stream === stream else { return }
            DesktopDiagnostic.record(.captureStream, error: error)
            current.event("error", ["code": "desktop_control_unavailable"])
            stopViewer(current.connection)
        }
    }

    private func frame(_ sample: CMSampleBuffer, _ stream: SCStream) {
        guard let current = session, current.canView, current.stream === stream,
              current.geometry == DisplayGeometry(), sample.isValid,
              let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let status = attachments.first?[.status] as? Int, status == SCFrameStatus.complete.rawValue,
              let buffer = CMSampleBufferGetImageBuffer(sample) else { return }
        let focus = updateFocus(current)
        current.latestFrame = (CIImage(cvPixelBuffer: buffer),
            DisplayedFrame(geometry: current.geometry, focus: focus, focusRevision: current.focusRevision))
        sendNextFrame(current)
    }

    private func sendNextFrame(_ current: ControlSession) {
        // Allow one transfer to overlap the phone's decode. Keep only the latest
        // complete sample when both slots are occupied, even if motion stops.
        guard current.pendingFrames.count < 2, !current.encoding, let next = current.latestFrame else { return }
        current.latestFrame = nil
        current.encoding = true
        Task {
            let encoded: DesktopFrame
            do {
                encoded = try await DesktopFrame(next.image, context: imageContext)
            } catch {
                current.encoding = false
                guard session === current, current.canView else { return }
                DesktopDiagnostic.record(.frameEncode, error: error)
                current.event("error", ["code": "desktop_control_unavailable"])
                stopViewer(current.connection)
                return
            }
            current.encoding = false
            guard session === current, current.canView else { return }
            guard current.geometry == DisplayGeometry() else { checkSession(); return }
            current.frameID += 1
            if current.pendingFrames.isEmpty { current.deadline = ProcessInfo.processInfo.systemUptime + 10 }
            current.pendingFrames[current.frameID] = next.metadata
            current.event("frame", ["frameId": current.frameID, "data": encoded.jpeg.base64EncodedString(), "width": encoded.width, "height": encoded.height])
            sendNextFrame(current)
        }
    }

    private func updateFocus(_ current: ControlSession) -> AXUIElement? {
        let observed = focusReader?.element()
        let observedKind = observed.flatMap { focusReader?.kind(of: $0) }
        let focus = observedKind == nil ? nil : observed
        let kind = observedKind ?? "text"
        let sameFocus = current.focus != nil && focus != nil && CFEqual(current.focus, focus)
        if !current.sentFocus || current.focusKind != kind || (!sameFocus && (current.focus != nil || focus != nil)) {
            current.focus = focus
            current.focusRevision = UUID().uuidString
            current.sentFocus = true
            current.focusKind = kind
            current.event("focus", ["focus": ["editable": focus != nil, "multiline": false, "kind": kind, "focusRevision": current.focusRevision]])
        }
        return focus
    }

    private func input(_ input: DesktopInput, _ frameID: Int, _ current: ControlSession) async throws {
        guard !current.injecting else { throw ControlFailure.busy }
        current.injecting = true
        defer { current.injecting = false }
        guard let displayed = current.displayed[frameID], displayed.geometry == DisplayGeometry() else { throw ControlFailure.staleFrame }
        if input.type == "text" || input.type == "key" {
            guard let previous = displayed.focus, let focused = focusReader?.element(), CFEqual(previous, focused),
                  displayed.focusRevision == current.focusRevision,
                  input.focusRevision == nil || input.focusRevision == displayed.focusRevision else { throw ControlFailure.staleFocus }
            if input.type == "text" {
                let strokes = try DesktopInput.textStrokes(input.text)
                var applied = false
                for stroke in strokes {
                    guard session === current, current.canView, current.geometry == DisplayGeometry(),
                          displayed.focusRevision == current.focusRevision,
                          let focused = focusReader?.element(), CFEqual(previous, focused) else {
                        // A partial text event must never be reported as safely not applied.
                        throw applied ? ControlFailure.unavailable : ControlFailure.staleFocus
                    }
                    let keyCode: CGKeyCode = stroke == .returnKey ? 36 : 49
                    guard let down = CGEvent(keyboardEventSource: nil, virtualKey: keyCode, keyDown: true),
                          let up = CGEvent(keyboardEventSource: nil, virtualKey: keyCode, keyDown: false) else { throw ControlFailure.unavailable }
                    if case let .unicode(units) = stroke {
                        units.withUnsafeBufferPointer { down.keyboardSetUnicodeString(stringLength: units.count, unicodeString: $0.baseAddress) }
                        units.withUnsafeBufferPointer { up.keyboardSetUnicodeString(stringLength: units.count, unicodeString: $0.baseAddress) }
                    }
                    down.flags = []
                    up.flags = []
                    if !applied { current.activity.declare() }
                    down.post(tap: .cghidEventTap)
                    up.post(tap: .cghidEventTap)
                    applied = true
                    await Task.yield()
                }
            } else if let code = DesktopInput.keyCodes[input.key] {
                guard let down = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true),
                      let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false) else { throw ControlFailure.unavailable }
                down.flags = []
                up.flags = []
                current.activity.declare()
                down.post(tap: .cghidEventTap)
                up.post(tap: .cghidEventTap)
            }
            return
        }
        let point = input.point(in: current.geometry.bounds)
        if input.type == "contextmenu" {
            let events = try input.contextMenuEvents(in: current.geometry.bounds, dragging: current.mouseDown)
            current.pointer = point
            // Both events are ready before posting, with no suspension between them.
            current.activity.declare()
            events.down.post(tap: .cghidEventTap)
            events.up.post(tap: .cghidEventTap)
            return
        }
        if input.type == "scroll" {
            // App input follows viewport scrolling: positive deltas scroll down/right.
            guard let event = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2,
                                      wheel1: Int32(-input.deltaY), wheel2: Int32(-input.deltaX), wheel3: 0) else { throw ControlFailure.unavailable }
            event.location = point
            current.activity.declare()
            event.post(tap: .cghidEventTap)
            return
        }
        if input.type == "down" && current.mouseDown || input.type == "up" && !current.mouseDown { throw ControlFailure.invalidCommand }
        let eventType: CGEventType
        switch input.type {
        case "down": current.mouseDown = true; eventType = .leftMouseDown
        case "up": current.mouseDown = false; eventType = .leftMouseUp
        default: eventType = current.mouseDown ? .leftMouseDragged : .mouseMoved
        }
        current.pointer = point
        guard let event = CGEvent(mouseEventSource: nil, mouseType: eventType, mouseCursorPosition: point, mouseButton: .left) else { throw ControlFailure.unavailable }
        if input.type == "down" || input.type == "up" { event.setIntegerValueField(.mouseEventClickState, value: 1) }
        current.activity.declare()
        event.post(tap: .cghidEventTap)
    }
}

#if DESKTOP_CONTROL_PROTOCOL_TESTS
extension DesktopApp {
    @MainActor static func checkProtocol() async throws {
        let directory = "/private/tmp/bitty-test-\(UUID().uuidString)"
        let app = DesktopApp(directory: directory)
        let mac = SimulatedDesktop()
        app.makeUnlock = mac.make
        try app.listen()
        defer {
            app.listenerSource?.cancel()
            Darwin.close(app.listener)
            try? FileManager.default.removeItem(atPath: directory)
        }
        let path = directory + "/session-token"
        let socketPath = directory + "/control.sock"
        let initialToken = try String(contentsOfFile: path, encoding: .utf8)
        try app.recoverMissingToken()
        precondition(initialToken == app.token)
        var peers = [Int32](), connections = [LocalConnection]()
        func connection() -> LocalConnection {
            var pair: [Int32] = [0, 0]
            precondition(socketpair(AF_UNIX, SOCK_STREAM, 0, &pair) == 0)
            peers.append(pair[1])
            let connection = LocalConnection(pair[0])
            connections.append(connection)
            return connection
        }
        defer {
            for connection in connections { connection.close(); Darwin.close(connection.descriptor) }
            for peer in peers { Darwin.close(peer) }
        }
        var sequence = 0
        func command(_ method: String, _ connection: LocalConnection, session: String? = nil, token: String? = nil, frameID: Int? = nil) async {
            sequence += 1
            var message: [String: Any] = ["id": sequence, "method": method]
            if method == "authenticate" { message["token"] = token ?? app.token }
            if let session { message["sessionId"] = session }
            if let frameID { message["frameId"] = frameID }
            await app.command(message, connection)
            connection.writes.sync {}
        }
        let first = connection(), second = connection(), session = UUID().uuidString
        await command("authenticate", first)
        precondition(app.owner === first && first.authenticated)
        precondition(unlink(path) == 0)
        try app.recoverMissingToken()
        let renewed = try String(contentsOfFile: path, encoding: .utf8)
        var info = stat()
        precondition(renewed != initialToken && renewed.utf8.count == 43)
        precondition(lstat(path, &info) == 0 && info.st_mode & 0o777 == 0o600)
        precondition(app.owner === first && first.authenticated && app.session == nil)
        // Aborted authentication/prepare has no start/session yet, but stop must still release its lease.
        await command("stop", first, session: session)
        precondition(app.owner == nil && !first.authenticated && first.sessionID == session)
        await command("authenticate", connection(), token: initialToken)
        precondition(app.owner == nil)
        await command("authenticate", second, token: renewed)
        precondition(app.owner === second)
        await command("stop", first, session: session)
        precondition(app.owner === second)
        await command("authenticate", first)
        precondition(app.owner === second && !first.authenticated)
        second.sessionID = session
        await command("stop", second, session: UUID().uuidString)
        precondition(app.owner === second && second.authenticated)
        await command("stop", second, session: session)
        precondition(app.owner == nil && !second.authenticated)
        let cancelled = connection()
        await command("stop", cancelled, session: session)
        await command("authenticate", cancelled)
        precondition(app.owner == nil && !cancelled.authenticated)
        let developer = connection()
        var client = peers.last!
        func reply() throws -> [String: Any] {
            var data = [UInt8](repeating: 0, count: 1024)
            let count = recv(client, &data, data.count, MSG_DONTWAIT)
            precondition(count > 0)
            // Stopping the viewer also emits a non-editable focus event.
            let lines = data.prefix(count).split(separator: 10)
            if lines.count > 1 {
                let focus = try JSONSerialization.jsonObject(with: Data(lines.first!)) as! [String: Any]
                precondition(lines.count == 2 && focus["type"] as? String == "focus")
            }
            return try JSONSerialization.jsonObject(with: Data(lines.last!)) as! [String: Any]
        }
        await command("authenticate", developer)
        let auth = try reply()["result"] as! [String: Any]
        precondition(auth["protocolVersion"] as? Int == 3 && auth["development"] as? Bool == true &&
                     auth["developmentPIN"] as? Bool == true && auth["developmentCurtain"] as? Bool == true && auth["remotePIN"] as? Bool == true)
        await command("beginDevelopment", developer, session: session)
        let began = try reply()["result"] as! [String: Bool]
        precondition(began["unlocked"] == true && app.session == nil && app.owner === developer)
        await command("authenticate", connection())
        precondition(app.owner === developer)
        for method in ["beginDevelopment", "start", "startRemote", "input"] {
            await command(method, developer, session: session)
            let refusal = try reply()
            precondition(refusal["error"] != nil && mac.wakes == 1 && app.session == nil)
        }
        await command("stop", developer, session: session)
        let ended = try reply()["result"] as! [String: Bool]
        precondition(ended["stopped"] == true && ended["relocked"] == true && app.owner == nil && mac.locks == 1)
        for initial in [false, nil] as [Bool?] {
            let screen = SimulatedDesktop()
            screen.locked = initial
            app.makeUnlock = screen.make
            let viewer = connection()
            client = peers.last!
            await command("authenticate", viewer)
            _ = try reply()
            await command("startRemote", viewer, session: session)
            let opened = try reply()
            if initial == false {
                precondition((opened["result"] as? [String: Bool])?["started"] == true && app.session?.connection === viewer)
                precondition(screen.prepared && app.session?.canView == true)
                for method in ["start", "startRemote", "startDevelopmentPIN"] {
                    await command(method, viewer, session: session)
                    let rejected = try reply()
                    precondition(rejected["error"] != nil && app.session?.connection === viewer)
                }
                let current = app.session!
                func offer(_ revision: String) {
                    let image = CIImage(color: .black).cropped(to: CGRect(x: 0, y: 0, width: 8, height: 8))
                    current.latestFrame = (image, DisplayedFrame(geometry: current.geometry, focus: nil, focusRevision: revision))
                    app.sendNextFrame(current)
                }
                func waitForEncoding() async throws {
                    for _ in 0..<500 where current.encoding { try await Task.sleep(nanoseconds: 10_000_000) }
                    precondition(!current.encoding)
                    viewer.writes.sync {}
                    var data = [UInt8](repeating: 0, count: 8192)
                    while recv(client, &data, data.count, MSG_DONTWAIT) > 0 {}
                }
                offer("one")
                offer("two")
                try await waitForEncoding()
                precondition(current.pendingFrames.count == 2 && current.displayed.isEmpty)
                offer("obsolete")
                offer("latest")
                precondition(current.frameID == 2 && current.latestFrame?.metadata.focusRevision == "latest")
                await command("ack", viewer, session: session, frameID: 2)
                try await waitForEncoding()
                precondition(current.displayed.count == 1 && current.displayed[2]?.focusRevision == "two")
                precondition(current.pendingFrames.count == 1 && current.pendingFrames[3]?.focusRevision == "latest")
                await command("ack", viewer, session: session, frameID: 1)
                _ = try reply()
                precondition(current.displayed[1] == nil && current.pendingFrames.count == 1)
                await command("ack", viewer, session: session, frameID: 3)
                _ = try reply()
                precondition(current.displayed[3]?.focusRevision == "latest" && current.deadline.isInfinite)
                screen.locked = true
                precondition(app.session?.canView == false)
            } else {
                let error = opened["error"] as! [String: Any]
                precondition(error["attempted"] as? Bool == false && app.session == nil)
            }
            await command("stop", viewer, session: session)
            let stopped = try reply()["result"] as! [String: Bool]
            precondition(stopped == ["stopped": true] && app.session == nil && app.owner == nil && screen.wakes == 0 && screen.locks == 0)
            precondition(!screen.prepared && screen.removals == (initial == false ? 1 : 0))
        }
        for mode in ["locked", "prepareFailed", "uncovered", "missingPanel", "delayed", "lost"] {
            let screen = SimulatedDesktop()
            screen.locked = mode == "locked"
            screen.canPrepare = mode != "prepareFailed"
            screen.isCovering = mode != "uncovered" && mode != "delayed"
            if mode == "missingPanel" { screen.panelID = nil }
            if mode == "delayed" {
                screen.onPause = {
                    precondition(screen.prepared && app.session == nil)
                    screen.isCovering = true
                    screen.onPause = nil
                }
            }
            app.makeUnlock = screen.make
            let viewer = connection()
            client = peers.last!
            await command("authenticate", viewer)
            _ = try reply()
            await command("start", viewer, session: session)
            let opened = try reply()
            if mode == "delayed" || mode == "lost" {
                precondition(opened["result"] != nil && screen.prepared && app.session?.canView == true)
            } else {
                precondition(opened["error"] != nil && app.session == nil)
            }
            if mode == "lost" {
                screen.isCovering = false
                precondition(app.session?.canView == false)
                app.checkSession()
                for _ in 0..<1000 where app.owner != nil { await Task.yield() }
            } else {
                await command("stop", viewer, session: session)
            }
            precondition(app.owner == nil && app.session == nil && screen.wakes == 0 && screen.locks == 0)
            precondition(!screen.prepared && screen.removals == (mode == "locked" ? 0 : 1))
        }
        let confirmed = ["ok", "noUnlock", "lateUnlock", "cancel", "postLocal", "postMove", "postFocus", "postPID", "postUnknown",
                         "remote", "remoteDrop", "remoteTimeout", "remoteLockFailed", "remoteDelayed", "remoteUncovered"]
        for mode in confirmed + ["wrongField", "unsupported", "password", "untrusted", "invalidPID", "invalid", "local",
                                 "missing", "writeFailed", "move", "expiry", "focusChanged", "pidChanged", "lockLost", "remoteCancel", "remoteInvalid", "remoteExpired"] {
            let remote = mode.hasPrefix("remote")
            let shouldConfirm = confirmed.contains(mode)
            let phone = connection()
            client = peers.last!
            let lockedMac = SimulatedDesktop()
            lockedMac.autoUnlock = false
            app.makeUnlock = lockedMac.make
            let element = AXUIElementCreateApplication(getpid())
            var label = mode == "password" ? "Password" : "PIN"
            var focused = element
            var pid: pid_t = mode == "invalidPID" ? 0 : 101
            var cleared = false
            var posted = [CGEventType]()
            let focus = try DesktopFocus(read: { _, attribute, output in
                switch attribute as String {
                case kAXFocusedUIElementAttribute: output.pointee = focused
                case kAXSubroleAttribute: output.pointee = kAXSecureTextFieldSubrole as CFString
                case kAXPlaceholderValueAttribute: output.pointee = label as CFString
                default: return .noValue
                }
                return .success
            }, write: { field, attribute, value in
                precondition(CFEqual(field, element) && attribute as String == kAXValueAttribute)
                if value as? String == "" { precondition(!cleared); cleared = true; return .success }
                precondition(value as? String == "012345" && (shouldConfirm || ["local", "writeFailed", "move",
                    "expiry", "focusChanged", "pidChanged", "lockLost"].contains(mode)))
                if mode == "writeFailed" { return .cannotComplete }
                if mode == "focusChanged" { focused = AXUIElementCreateSystemWide() }
                if mode == "pidChanged" { pid += 1 }
                if mode == "lockLost" { lockedMac.locked = false }
                if mode == "local" { lockedMac.inputs += 1 }
                if mode == "move" { lockedMac.motion += 1 }
                if mode == "expiry" { lockedMac.now += .seconds(91) }
                return .success
            }, setTimeout: { _, _ in .success })
            focus.loginWindowPID = { _ in mode == "untrusted" ? nil : pid }
            focus.supportsPIN = { _ in mode != "unsupported" }
            focus.postReturn = { event, target in
                precondition(target == 101 && event.flags.isEmpty && event.getIntegerValueField(.keyboardEventKeycode) == 36)
                posted.append(event.type)
                if remote && event.type == .keyUp && mode != "remoteTimeout" {
                    if mode == "remoteUncovered" { lockedMac.isCovering = false }
                    if mode == "remoteDelayed" {
                        lockedMac.onPause = {
                            precondition(app.session == nil)
                            lockedMac.locked = false
                            lockedMac.onPause = nil
                        }
                    } else { lockedMac.locked = false }
                }
            }
            app.focusReader = focus
            await command("authenticate", phone)
            _ = try reply()
            await command(remote ? "startRemote" : "startDevelopmentPIN", phone, session: session)
            let start = try reply()
            precondition(app.session == nil && lockedMac.locked == true && lockedMac.wakes == 1)
            precondition(lockedMac.prepared)
            if ["password", "unsupported", "untrusted", "invalidPID"].contains(mode) {
                precondition(start["error"] != nil)
            } else {
                let encoded = (start["result"] as! [String: String])["pinKey"]!
                let attrs = [kSecAttrKeyType: kSecAttrKeyTypeECSECPrimeRandom, kSecAttrKeyClass: kSecAttrKeyClassPublic] as CFDictionary
                let key = SecKeyCreateWithData(Data(base64Encoded: encoded)! as CFData, attrs, nil)!
                let digits = Data((["invalid", "remoteInvalid"].contains(mode) ? "12345" : "012345").utf8)
                let data = SecKeyCreateEncryptedData(key, .eciesEncryptionStandardX963SHA256AESGCM, digits as CFData, nil)! as Data
                if mode == "wrongField" { label = "Password" }
                if mode != "missing" && mode != "remoteCancel" {
                    var submit: [String: Any] = ["id": 321, "sessionId": session, "method": remote ? "submitDevelopmentPIN" : "submitRemotePIN", "sealed": data.base64EncodedString()]
                    await app.command(submit, phone)
                    phone.writes.sync {}
                    let crossMode = try reply()
                    precondition(crossMode["error"] != nil && posted.isEmpty && app.session == nil)
                    submit["method"] = remote ? "submitRemotePIN" : "submitDevelopmentPIN"
                    if mode == "remoteExpired" { lockedMac.now += .seconds(91) }
                    await app.command(submit, phone)
                    phone.writes.sync {}
                    let response = try reply()
                    let success = shouldConfirm && mode != "remoteTimeout" && mode != "remoteUncovered"
                    precondition((response["result"] != nil) == success)
                    if remote {
                        precondition((app.session?.connection === phone) == success)
                        if success {
                            precondition(response["result"] as? [String: Bool] == ["started": true])
                            precondition(lockedMac.prepared && app.session?.canView == true)
                        } else {
                            let error = response["error"] as! [String: Any]
                            precondition((error["attempted"] as? Bool == false) == !shouldConfirm)
                        }
                    }
                    precondition(cleared == ["writeFailed", "move", "expiry", "remoteTimeout"].contains(mode))
                    if mode == "writeFailed" || mode == "local" {
                        precondition((response["error"] as? [String: String])?["code"] == ControlFailure.unavailable.rawValue)
                    }
                    await app.command(submit, phone)
                    phone.writes.sync {}
                    let duplicate = try reply()
                    precondition(duplicate["error"] != nil)
                }
                if mode == "postFocus" { focused = AXUIElementCreateSystemWide() }
                if mode == "postPID" { pid += 1 }
                if mode == "postLocal" { lockedMac.inputs += 1 }
                if mode == "postMove" { lockedMac.motion += 1 }
                if mode == "postUnknown" { lockedMac.locked = nil }
                if ["ok", "missing", "noUnlock", "lateUnlock"].contains(mode) {
                    if ["noUnlock", "lateUnlock"].contains(mode) { lockedMac.now += .seconds(9) }
                    if mode != "noUnlock" { lockedMac.locked = false }
                    for _ in 0..<1000 {
                        await Task.yield()
                        phone.writes.sync {}
                        var byte: UInt8 = 0
                        if recv(client, &byte, 1, MSG_PEEK | MSG_DONTWAIT) > 0 { break }
                    }
                    let event = try reply()
                    precondition(event["type"] as? String == (mode == "ok" ? "developmentReady" : "error"))
                }
            }
            if mode == "remoteDrop" {
                app.disconnect(phone)
                for _ in 0..<1000 where app.owner != nil { await Task.yield() }
                precondition(app.owner == nil && app.session == nil && lockedMac.locks == 1 && lockedMac.locked == true)
                precondition(!lockedMac.prepared && lockedMac.removals == 1)
                continue
            }
            if mode == "remoteLockFailed" { lockedMac.lockWorks = false }
            if mode == "remoteCancel" { lockedMac.locked = false }
            await command("stop", phone, session: session)
            let stopped = try reply()["result"] as! [String: Bool]
            if remote {
                precondition(app.session == nil && app.owner == nil && lockedMac.removals == 1)
                precondition(stopped["relocked"] == (shouldConfirm ? mode != "remoteLockFailed" : nil))
                precondition(lockedMac.locks == (shouldConfirm && mode != "remoteTimeout" ? 1 : 0))
                precondition(posted == (shouldConfirm ? [.keyDown, .keyUp] : []))
                continue
            }
            precondition(stopped["relocked"] == (mode != "postUnknown") && app.owner == nil && lockedMac.removals == 1)
            precondition(posted == (shouldConfirm ? [.keyDown, .keyUp] : []))
            precondition(cleared == ["writeFailed", "move", "expiry", "noUnlock", "cancel"].contains(mode))
        }
        for mode in ["noPermission", "unlocked", "timeout"] {
            let unavailable = connection()
            let blocked = SimulatedDesktop()
            blocked.locked = mode != "unlocked"
            blocked.autoUnlock = false
            app.makeUnlock = { remote in
                precondition(!remote)
                if mode == "noPermission" { throw ControlFailure.permissionRequired }
                return blocked.make()
            }
            client = peers.last!
            await command("authenticate", unavailable)
            _ = try reply()
            await command("beginDevelopment", unavailable, session: session)
            let error = try reply()["error"] as! [String: Any]
            if mode == "timeout" {
                precondition(error["attempted"] == nil && blocked.wakes == 1)
            } else {
                precondition(error["attempted"] as? Bool == false && blocked.wakes == 0)
            }
            await command("stop", unavailable, session: session)
            precondition(app.owner == nil && blocked.locks == 0)
        }
        app.makeUnlock = mac.make
        let dropped = connection()
        await command("authenticate", dropped)
        await command("beginDevelopment", dropped, session: UUID().uuidString)
        app.disconnect(dropped)
        for _ in 0..<1000 where app.owner != nil { await Task.yield() }
        precondition(mac.locks == 2 && mac.removals == 2 && app.owner == nil)
        let stalled = connection()
        await command("authenticate", stalled)
        await command("beginDevelopment", stalled, session: UUID().uuidString)
        mac.inputs += 1
        for _ in 0..<40 where app.owner != nil { try await Task.sleep(for: .milliseconds(100)) }
        precondition(mac.locks == 3 && mac.removals == 3 && app.owner == nil)
        let manual = connection()
        await command("authenticate", manual)
        precondition(app.owner === manual)
        await command("stop", manual, session: session)
        let disconnected = connection()
        Darwin.shutdown(peers.last!, SHUT_RDWR)
        disconnected.send(["type": "test"])
        disconnected.writes.sync {}
        try "tampered".write(toFile: path, atomically: false, encoding: .utf8)
        try app.recoverMissingToken()
        let unchanged = try String(contentsOfFile: path, encoding: .utf8)
        precondition(unchanged == "tampered" && app.token == renewed)
        precondition(unlink(path) == 0 && symlink("missing", path) == 0)
        try app.recoverMissingToken()
        precondition(lstat(path, &info) == 0 && info.st_mode & S_IFMT == S_IFLNK && app.token == renewed)
        precondition(unlink(path) == 0)
        func expectRefusal() {
            precondition((try? app.recoverMissingToken()) == nil)
            precondition(lstat(path, &info) != 0 && errno == ENOENT && app.token == renewed)
        }
        precondition(chmod(directory, 0o755) == 0)
        expectRefusal()
        precondition(chmod(directory, 0o700) == 0 && chmod(socketPath, 0o666) == 0)
        expectRefusal()
        precondition(chmod(socketPath, 0o600) == 0 && unlink(socketPath) == 0)
        expectRefusal()
        print("Desktop protocol and token recovery passed (no app launch, capture or input)")
    }
}
@main
struct DesktopProtocolTests {
    @MainActor static func main() async throws {
        await SimulatedDesktop.check()
        try await DesktopApp.checkProtocol()
    }
}
#else
@main
struct BittyDesktopControl {
    @MainActor static func main() {
        let app = NSApplication.shared
        let delegate = DesktopApp()
        app.delegate = delegate
        app.run()
        withExtendedLifetime(delegate) {}
    }
}

#endif
