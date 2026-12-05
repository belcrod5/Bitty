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
    var authenticated = false
    var sessionID: String?

    init(_ descriptor: Int32) {
        self.descriptor = descriptor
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
                    if count <= 0 { return false }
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
                guard count > 0 else { return }
                pending.append(contentsOf: buffer.prefix(count))
                guard pending.count <= 64 * 1024 else { return }
                while let newline = pending.firstIndex(of: 10) {
                    let line = pending.prefix(upTo: newline)
                    pending.removeSubrange(...newline)
                    guard let value = try? JSONSerialization.jsonObject(with: line) as? [String: Any] else { return }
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
        pixelWidth = CGDisplayPixelsWide(id)
        pixelHeight = CGDisplayPixelsHigh(id)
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
    var active = true
    var stream: SCStream?
    var frameID = 0
    var pendingFrame: (id: Int, frame: DisplayedFrame)?
    var displayed: [Int: DisplayedFrame] = [:]
    var deadline = ProcessInfo.processInfo.systemUptime + 10
    var mouseDown = false
    var pointer = CGPoint.zero
    var focus: AXUIElement?
    var focusRevision = UUID().uuidString
    var sentFocus = false
    var focusKind = "text"
    var injecting = false

    init(id: String, connection: LocalConnection) {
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
        pendingFrame = nil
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
    private var listenerSource: DispatchSourceRead?
    private var connections: [Int32: LocalConnection] = [:]
    private var owner: LocalConnection?
    private var session: ControlSession?
    private var watchdog: Timer?
    private var token = ""
    private var statusItem: NSStatusItem?
    private let imageContext = CIContext(options: [.cacheIntermediates: false])
    private let directory = "/private/tmp/bitty-desktop-\(getuid())"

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
        do { try listen() } catch { NSApp.terminate(nil) }
        watchdog = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.checkSession() }
        }
    }

    @objc private func stopControl() {
        if let owner { disconnect(owner) }
    }

    @objc private func quitApp() { NSApp.terminate(nil) }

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

    private func listen() throws {
        umask(0o077)
        if mkdir(directory, 0o700) != 0 && errno != EEXIST { throw ControlFailure.unavailable }
        var directoryInfo = stat()
        guard lstat(directory, &directoryInfo) == 0,
              directoryInfo.st_mode & S_IFMT == S_IFDIR,
              directoryInfo.st_uid == getuid(), directoryInfo.st_mode & 0o777 == 0o700 else { throw ControlFailure.unavailable }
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
        guard bound == 0, chmod(socketPath, 0o600) == 0, Darwin.listen(listener, 4) == 0 else { throw ControlFailure.unavailable }
        _ = fcntl(listener, F_SETFL, O_NONBLOCK)
        var random = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, random.count, &random) == errSecSuccess else { throw ControlFailure.unavailable }
        let credentialPath = directory + "/session-token"
        if lstat(credentialPath, &info) == 0 {
            guard info.st_uid == getuid(), info.st_mode & S_IFMT == S_IFREG else { throw ControlFailure.unavailable }
            unlink(credentialPath)
        }
        let credential = Darwin.open(credentialPath, O_WRONLY | O_CREAT | O_EXCL, 0o600)
        guard credential >= 0 else { throw ControlFailure.unavailable }
        let nextToken = Data(random).base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        let written = nextToken.withCString { Darwin.write(credential, $0, nextToken.utf8.count) }
        Darwin.close(credential)
        guard written == nextToken.utf8.count else { throw ControlFailure.unavailable }
        token = nextToken
        listenerSource = DispatchSource.makeReadSource(fileDescriptor: listener, queue: .main)
        listenerSource?.setEventHandler { [weak self] in self?.acceptConnection() }
        listenerSource?.resume()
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
        var noSignal: Int32 = 1
        _ = setsockopt(descriptor, SOL_SOCKET, SO_NOSIGPIPE, &noSignal, socklen_t(MemoryLayout<Int32>.size))
        var sendTimeout = timeval(tv_sec: 2, tv_usec: 0)
        _ = setsockopt(descriptor, SOL_SOCKET, SO_SNDTIMEO, &sendTimeout, socklen_t(MemoryLayout<timeval>.size))
        let connection = LocalConnection(descriptor)
        connections[descriptor] = connection
        connection.readMessages { [weak self, weak connection] message in
            Task { @MainActor in
                guard let self, let connection, self.connections[descriptor] === connection else { return }
                guard let message else { self.disconnect(connection); return }
                await self.command(message, connection)
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self, weak connection] in
            guard let self, let connection, !connection.authenticated else { return }
            self.disconnect(connection)
        }
    }

    private func disconnect(_ connection: LocalConnection) {
        if owner === connection {
            session?.stop()
            session = nil
            owner = nil
        }
        connections.removeValue(forKey: connection.descriptor)
        connection.close()
    }

    private func command(_ message: [String: Any], _ connection: LocalConnection) async {
        guard let id = message["id"] as? Int, id > 0,
              CFGetTypeID(message["id"] as CFTypeRef) != CFBooleanGetTypeID(),
              let method = message["method"] as? String else { disconnect(connection); return }
        var response: [String: Any] = ["id": id]
        if let sessionID = message["sessionId"] as? String { response["sessionId"] = sessionID }
        do {
            if method == "authenticate" {
                guard !connection.authenticated, Set(message.keys) == ["id", "method", "token"],
                      let provided = message["token"] as? String, provided.utf8.count == token.utf8.count else { throw ControlFailure.invalidCommand }
                let difference = zip(provided.utf8, token.utf8).reduce(UInt8(0)) { $0 | ($1.0 ^ $1.1) }
                guard difference == 0 else { throw ControlFailure.unavailable }
                guard owner == nil else { throw ControlFailure.busy }
                owner = connection
                connection.authenticated = true
            } else {
                guard connection.authenticated, owner === connection,
                      let sessionID = message["sessionId"] as? String, UUID(uuidString: sessionID) != nil else { throw ControlFailure.invalidCommand }
                switch method {
                case "start":
                    guard Set(message.keys) == ["id", "method", "sessionId"], connection.sessionID == nil else { throw ControlFailure.invalidCommand }
                    connection.sessionID = sessionID
                    try await start(sessionID, connection)
                case "stop":
                    guard Set(message.keys) == ["id", "method", "sessionId"], connection.sessionID == sessionID else { throw ControlFailure.invalidCommand }
                    session?.stop()
                    session = nil
                case "ack", "input":
                    guard let current = session, current.active, current.id == sessionID, connection.sessionID == sessionID,
                          let frameID = message["frameId"] as? Int, frameID > 0,
                          CFGetTypeID(message["frameId"] as CFTypeRef) != CFBooleanGetTypeID() else { throw ControlFailure.staleFrame }
                    guard current.geometry == DisplayGeometry() else { throw ControlFailure.staleFrame }
                    if method == "ack" {
                        guard Set(message.keys) == ["id", "method", "sessionId", "frameId"] else { throw ControlFailure.invalidCommand }
                        if let pending = current.pendingFrame, pending.id == frameID {
                            current.displayed[frameID] = pending.frame
                            if current.displayed.count > 16, let oldest = current.displayed.keys.min() { current.displayed.removeValue(forKey: oldest) }
                            current.pendingFrame = nil
                            current.deadline = .infinity
                        }
                    } else {
                        guard Set(message.keys) == ["id", "method", "sessionId", "frameId", "input"],
                              let value = message["input"] as? [String: Any] else { throw ControlFailure.invalidCommand }
                        try await input(DesktopInput(value), frameID, current)
                    }
                default: throw ControlFailure.invalidCommand
                }
            }
            response["result"] = [:] as [String: String]
        } catch {
            response["error"] = ["code": (error as? ControlFailure)?.rawValue ?? ControlFailure.unavailable.rawValue]
            if method == "start", session?.connection === connection, session?.id == message["sessionId"] as? String {
                session?.stop()
                session = nil
            }
        }
        connection.send(response)
        if method == "authenticate" && !connection.authenticated { disconnect(connection) }
    }

    private func start(_ id: String, _ connection: LocalConnection) async throws {
        guard session == nil else { throw ControlFailure.busy }
        let current = ControlSession(id: id, connection: connection)
        session = current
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
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard session === current, current.active, owner === connection else { throw ControlFailure.unavailable }
        guard let display = content.displays.first(where: { $0.displayID == current.geometry.id }) else { throw ControlFailure.unavailable }
        let configuration = SCStreamConfiguration()
        let scale = min(1, min(1280 / Double(display.width), 960 / Double(display.height)))
        configuration.width = max(1, Int(Double(display.width) * scale))
        configuration.height = max(1, Int(Double(display.height) * scale))
        configuration.minimumFrameInterval = CMTime(value: 1, timescale: 15)
        configuration.queueDepth = 3
        configuration.pixelFormat = kCVPixelFormatType_32BGRA
        configuration.showsCursor = true
        configuration.capturesAudio = false
        let filter = SCContentFilter(display: display, excludingApplications: [], exceptingWindows: [])
        let stream = SCStream(filter: filter, configuration: configuration, delegate: self)
        try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: .main)
        current.stream = stream
        do { try await stream.startCapture() }
        catch {
            try? await stream.stopCapture()
            throw error
        }
        guard session === current, current.active, owner === connection else {
            try? await stream.stopCapture()
            current.stop()
            throw ControlFailure.unavailable
        }
    }

    private func checkSession() {
        guard let current = session, current.active else { return }
        if current.geometry != DisplayGeometry() {
            current.event("invalidated")
            current.event("error", ["code": "display_changed"])
            current.stop()
            session = nil
        } else if ProcessInfo.processInfo.systemUptime > current.deadline {
            current.event("error", ["code": "frame_timeout"])
            current.stop()
            session = nil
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
            current.event("error", ["code": "desktop_control_unavailable"])
            current.stop()
            session = nil
        }
    }

    private func frame(_ sample: CMSampleBuffer, _ stream: SCStream) {
        guard let current = session, current.active, current.stream === stream, current.pendingFrame == nil,
              current.geometry == DisplayGeometry(), sample.isValid,
              let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let status = attachments.first?[.status] as? Int, status == SCFrameStatus.complete.rawValue,
              let buffer = CMSampleBufferGetImageBuffer(sample) else { return }
        let image = CIImage(cvPixelBuffer: buffer)
        guard let cgImage = imageContext.createCGImage(image, from: image.extent),
              let jpeg = NSBitmapImageRep(cgImage: cgImage).representation(using: .jpeg, properties: [.compressionFactor: 0.65]),
              jpeg.count < 2 * 1024 * 1024 else { return }
        current.frameID += 1
        let focus = updateFocus(current)
        current.pendingFrame = (current.frameID, DisplayedFrame(geometry: current.geometry, focus: focus, focusRevision: current.focusRevision))
        current.deadline = ProcessInfo.processInfo.systemUptime + 10
        current.event("frame", ["frameId": current.frameID, "data": jpeg.base64EncodedString(), "width": cgImage.width, "height": cgImage.height])
    }

    private func updateFocus(_ current: ControlSession) -> AXUIElement? {
        let focus = focusedElement()
        var subrole: CFTypeRef?
        if let focus { _ = AXUIElementCopyAttributeValue(focus, kAXSubroleAttribute as CFString, &subrole) }
        let kind = subrole as? String == kAXSecureTextFieldSubrole ? "password" : "text"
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

    private func focusedElement() -> AXUIElement? {
        var focused: CFTypeRef?
        guard AXUIElementCopyAttributeValue(AXUIElementCreateSystemWide(), kAXFocusedUIElementAttribute as CFString, &focused) == .success,
              let focused, CFGetTypeID(focused) == AXUIElementGetTypeID() else { return nil }
        return (focused as! AXUIElement)
    }

    private func input(_ input: DesktopInput, _ frameID: Int, _ current: ControlSession) async throws {
        guard !current.injecting else { throw ControlFailure.busy }
        current.injecting = true
        defer { current.injecting = false }
        guard let displayed = current.displayed[frameID], displayed.geometry == DisplayGeometry() else { throw ControlFailure.staleFrame }
        if input.type == "text" || input.type == "key" {
            guard let previous = displayed.focus, let focused = focusedElement(), CFEqual(previous, focused),
                  displayed.focusRevision == current.focusRevision,
                  input.focusRevision == nil || input.focusRevision == displayed.focusRevision else { throw ControlFailure.staleFocus }
            if input.type == "text" {
                let strokes = try DesktopInput.textStrokes(input.text)
                var applied = false
                for stroke in strokes {
                    guard session === current, current.active, current.geometry == DisplayGeometry(),
                          displayed.focusRevision == current.focusRevision,
                          let focused = focusedElement(), CFEqual(previous, focused) else {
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
                    down.post(tap: .cghidEventTap)
                    up.post(tap: .cghidEventTap)
                    applied = true
                    await Task.yield()
                }
            } else if let code = DesktopInput.keyCodes[input.key] {
                let down = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true)
                let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false)
                down?.flags = []
                up?.flags = []
                down?.post(tap: .cghidEventTap)
                up?.post(tap: .cghidEventTap)
            }
            return
        }
        let point = input.point(in: current.geometry.bounds)
        if input.type == "scroll" {
            // App input follows viewport scrolling: positive deltas scroll down/right.
            let event = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2,
                                wheel1: Int32(-input.deltaY), wheel2: Int32(-input.deltaX), wheel3: 0)
            event?.location = point
            event?.post(tap: .cghidEventTap)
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
        let event = CGEvent(mouseEventSource: nil, mouseType: eventType, mouseCursorPosition: point, mouseButton: .left)
        if input.type == "down" || input.type == "up" { event?.setIntegerValueField(.mouseEventClickState, value: 1) }
        event?.post(tap: .cghidEventTap)
    }
}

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
