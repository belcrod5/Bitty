import Foundation

func isInstalledRunner(_ bundle: URL, home: URL) -> Bool {
    guard bundle.resolvingSymlinksInPath().path == bundle.path else { return false }
    return ["Applications", "アプリケーション"].contains {
        bundle.path == home.appendingPathComponent($0 + "/Bitty Runner.app").path
    }
}

// Only the two roots recorded at signing time are trusted. A request selects a
// checkout, never a command, a shell fragment, or an environment.
struct RunnerRepository {
    static let script = "private_runner/restart-keep-token.sh"
    let main: URL
    let worktrees: URL

    init?(main: String?, worktrees: String?) {
        guard let main, let worktrees, main.hasPrefix("/"), worktrees.hasPrefix("/"),
              main != "/", worktrees != "/" else { return nil }
        self.main = URL(fileURLWithPath: main, isDirectory: true)
        self.worktrees = URL(fileURLWithPath: worktrees, isDirectory: true)
    }

    func checkout(for script: String) -> URL? {
        guard script.hasPrefix("/") else { return nil }
        let root = URL(fileURLWithPath: script).deletingLastPathComponent().deletingLastPathComponent()
        guard script == root.appendingPathComponent(Self.script).path,
              main.resolvingSymlinksInPath().path == main.path,
              root.resolvingSymlinksInPath().path == root.path,
              root.path == main.path || (root.path.hasPrefix(worktrees.path + "/") && registered(root))
        else { return nil }
        // Older worktrees detach into screen and cannot signal readiness.
        for name in [Self.script, "private_runner/run-local.sh", "private_runner/native/macos-runner/Info.plist"] {
            let file = root.appendingPathComponent(name)
            guard file.resolvingSymlinksInPath().path == file.path,
                  (!name.hasSuffix(".sh") || FileManager.default.isExecutableFile(atPath: file.path)),
                  (try? file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true
            else { return nil }
        }
        return root
    }

    // Check both Git pointers. A directory containing a copy of .git is not a worktree.
    private func registered(_ root: URL) -> Bool {
        func gitPointer(_ file: URL) -> String? {
            guard file.resolvingSymlinksInPath().path == file.path,
                  let info = try? file.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]),
                  info.isRegularFile == true, let size = info.fileSize, size < 4096 else { return nil }
            return try? String(contentsOf: file, encoding: .utf8).trimmingCharacters(in: .newlines)
        }
        let pointer = root.appendingPathComponent(".git")
        let prefix = "gitdir: "
        guard let line = gitPointer(pointer), line.hasPrefix(prefix + "/") else { return false }
        let gitdir = URL(fileURLWithPath: String(line.dropFirst(prefix.count)))
        return gitdir.deletingLastPathComponent().path == main.appendingPathComponent(".git/worktrees").path
            && gitPointer(gitdir.appendingPathComponent("gitdir")) == pointer.path
    }

    func restored(_ path: String?) -> URL? {
        if let path, let saved = checkout(for: path + "/" + Self.script) { return saved }
        return checkout(for: main.appendingPathComponent(Self.script).path)
    }
}

// Keep the current Runner alive until its replacement has passed run-local's
// preflight. Serialize rapid switch requests and remember only a successful one.
@MainActor
final class RunnerLaunch {
    private let repository: RunnerRepository
    private var active: Process?
    private var launching: Process?
    private var pending: String?
    private var stopping = false
    var busy: Bool { launching != nil || stopping }
    var running: Bool { active?.isRunning == true }
    private(set) var status = "停止中"
    private(set) var selected: URL?
    var didStart: (URL) -> Void = { _ in }

    init(_ repository: RunnerRepository, saved: String?) {
        self.repository = repository
        selected = repository.restored(saved)
    }

    func restart(_ script: String, automatic: Bool = false) -> Bool {
        guard let root = repository.checkout(for: script) else { return false }
        if busy {
            guard !automatic else { return false }
            pending = script
            return true
        }
        let task = Process()
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        task.executableURL = URL(fileURLWithPath: script)
        task.currentDirectoryURL = root
        task.arguments = ["--mode", "full"]
        var environment = [
            "HOME": home, "USER": NSUserName(), "LOGNAME": NSUserName(),
            "LANG": "en_US.UTF-8", "TMPDIR": NSTemporaryDirectory(),
            "PATH": "/opt/homebrew/bin:/usr/local/bin:\(home)/.nodebrew/current/bin:\(home)/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
            "BITTY_MAIN_REPO_ROOT": repository.main.path,
            "BITTY_RUNNER_APP": "1", "BITTY_CALL_HISTORY_ENABLED": "1"
        ]
        if automatic { environment["BITTY_RUNNER_LOGIN"] = "1" }
        if let active, active.isRunning { environment["BITTY_RUNNER_PREVIOUS"] = String(active.processIdentifier) }
        task.environment = environment
        let log = repository.main.appendingPathComponent("private_runner/logs/run-local.log")
        let fd = open(log.path, O_WRONLY | O_CREAT | O_APPEND | O_NOFOLLOW, 0o600)
        guard fd >= 0 else { status = "ログを開けません"; return false }
        task.standardError = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        task.standardInput = FileHandle.nullDevice
        let ready = Pipe()
        task.standardOutput = ready
        task.terminationHandler = { [weak self] sender in
            DispatchQueue.main.async { self?.exited(sender) }
        }
        do { try task.run() }
        catch { status = "起動できません"; return false }
        launching = task
        status = "起動中…"
        ready.fileHandleForReading.readabilityHandler = { [weak self, weak task] handle in
            handle.readabilityHandler = nil
            guard handle.readData(ofLength: 1) == Data("1".utf8) else { return }
            DispatchQueue.main.async {
                guard let self, let task, self.launching === task, task.isRunning else { return }
                self.active = task
                self.launching = nil
                self.selected = root
                self.status = "稼働中"
                self.didStart(root)
                self.next()
            }
        }
        return true
    }

    private func exited(_ task: Process) {
        if task === launching {
            launching = nil
            status = "起動失敗（run-local.log を確認）"
        } else if task === active {
            active = nil
            if launching == nil { status = "停止中" }
            stopping = false
        }
        next()
    }

    private func next() {
        guard !busy, let script = pending else { return }
        pending = nil
        _ = restart(script)
    }

    func stop() {
        pending = nil
        if let active, active.isRunning {
            stopping = true
            status = "停止中…"
            active.terminate()
        }
        if let launching, launching.isRunning { launching.terminate() }
    }
}
