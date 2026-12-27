import AppKit
import ServiceManagement

@main @MainActor
final class BittyRunner: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private static let savedKey = "lastRunnerCheckout"
    private let runner: RunnerLaunch
    private var receivedRequest = false
    private var statusItem: NSStatusItem?

    init(repository: RunnerRepository) {
        runner = RunnerLaunch(repository, saved: UserDefaults.standard.string(forKey: Self.savedKey))
        runner.didStart = { UserDefaults.standard.set($0.path, forKey: BittyRunner.savedKey) }
    }

    static func main() {
        let app = NSApplication.shared
        let info = Bundle.main.infoDictionary
        let installed = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications/Bitty Runner.app")
        guard Bundle.main.bundleURL.resolvingSymlinksInPath().path == installed.path,
              let repository = RunnerRepository(main: info?["BittyMainRoot"] as? String,
                                                worktrees: info?["BittyWorktreeRoot"] as? String)
        else { exit(1) }
        let delegate = BittyRunner(repository: repository)
        app.delegate = delegate
        app.run()
        withExtendedLifetime(delegate) {}
    }

    func application(_ sender: NSApplication, openFiles filenames: [String]) {
        receivedRequest = true
        let accepted = filenames.count == 1 && runner.restart(filenames[0])
        sender.reply(toOpenOrPrint: accepted ? .success : .failure)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item.button?.title = "Bitty Runner"
        let menu = NSMenu()
        menu.delegate = self
        menu.autoenablesItems = false
        item.menu = menu
        statusItem = item
        // AppKit delivers the initial open-files event before didFinishLaunching.
        if !receivedRequest, SMAppService.mainApp.status == .enabled, let root = runner.selected {
            _ = runner.restart(root.appendingPathComponent(RunnerRepository.script).path, automatic: true)
        }
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        @discardableResult func add(_ title: String, _ action: Selector? = nil, enabled: Bool = true) -> NSMenuItem {
            let item = menu.addItem(withTitle: title, action: action, keyEquivalent: "")
            item.target = self
            item.isEnabled = action != nil && enabled
            return item
        }
        add(runner.status)
        add(runner.selected?.path ?? "worktree 未選択")
        menu.addItem(.separator())
        add(runner.running ? "再起動" : "起動", #selector(restart), enabled: !runner.busy && runner.selected != nil)
        add("停止", #selector(stop), enabled: runner.running && !runner.busy)
        menu.addItem(.separator())
        let login = add("ログイン時に起動", #selector(toggleLogin))
        login.state = SMAppService.mainApp.status == .enabled ? .on : .off
        add("Bitty Runner を終了", #selector(quit))
    }

    @objc private func restart() {
        guard let root = runner.selected else { return }
        _ = runner.restart(root.appendingPathComponent(RunnerRepository.script).path)
    }

    @objc private func stop() { runner.stop() }
    @objc private func quit() { NSApp.terminate(nil) }
    func applicationWillTerminate(_ notification: Notification) { runner.stop() }

    @objc private func toggleLogin() {
        let service = SMAppService.mainApp
        do {
            if service.status == .enabled { try service.unregister() }
            else if service.status != .requiresApproval { try service.register() }
            if service.status == .requiresApproval { SMAppService.openSystemSettingsLoginItems() }
        } catch { NSAlert(error: error).runModal() }
    }
}
