import Foundation

@main @MainActor
struct RunnerLaunchTests {
    static func waitFor(_ reason: String, _ check: () -> Bool) async throws {
        for _ in 0..<300 {
            if check() { return }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        fatalError("Timed out waiting for \(reason)")
    }

    static func main() async throws {
        let fs = FileManager.default
        let dir = fs.temporaryDirectory.resolvingSymlinksInPath().appendingPathComponent("Runner Tests \(UUID())")
        defer { try? fs.removeItem(at: dir) }
        let english = dir.appendingPathComponent("Applications/Bitty Runner.app")
        let japanese = dir.appendingPathComponent("アプリケーション/Bitty Runner.app".decomposedStringWithCanonicalMapping)
        try fs.createDirectory(at: japanese, withIntermediateDirectories: true)
        precondition(isInstalledRunner(japanese, home: dir))
        precondition(!isInstalledRunner(dir.appendingPathComponent("Downloads/Bitty Runner.app"), home: dir))
        try fs.createDirectory(at: english.deletingLastPathComponent(), withIntermediateDirectories: true)
        try fs.createSymbolicLink(at: english, withDestinationURL: japanese)
        precondition(!isInstalledRunner(english, home: dir))
        try fs.removeItem(at: english)
        try fs.createDirectory(at: english, withIntermediateDirectories: false)
        precondition(isInstalledRunner(english, home: dir))

        let main = dir.appendingPathComponent("main")
        let trees = dir.appendingPathComponent("worktrees")
        let first = trees.appendingPathComponent("feat/first")
        let second = trees.appendingPathComponent("feat/second")
        let repo = RunnerRepository(main: main.path, worktrees: trees.path)!
        func script(_ root: URL) -> String { root.appendingPathComponent(RunnerRepository.script).path }
        func file(_ path: String, _ text: String, executable: Bool = false) throws {
            let url = URL(fileURLWithPath: path)
            try fs.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try text.write(to: url, atomically: true, encoding: .utf8)
            if executable { try fs.setAttributes([.posixPermissions: 0o700], ofItemAtPath: path) }
        }
        for root in [main, first, second] {
            try file(script(root), """
                #!/bin/bash
                set -eu
                test "$*" = "--mode full"
                test "$BITTY_CALL_HISTORY_ENABLED" = 1
                test "$BITTY_RUNNER_APP" = 1
                test -z "${UNTRUSTED_ARG:-}"
                if [ -e login ]; then test "$BITTY_RUNNER_LOGIN" = 1
                else test -z "${BITTY_RUNNER_LOGIN:-}"; fi
                if [ -e fail ]; then exit 1; fi
                if [ -n "${BITTY_RUNNER_PREVIOUS:-}" ]; then
                    # The mock supervisor exits by observing a file, never by PID.
                    touch "$BITTY_MAIN_REPO_ROOT/stop.$BITTY_RUNNER_PREVIOUS"
                fi
                sleep 0.1
                printf 1
                while [ ! -e "$BITTY_MAIN_REPO_ROOT/stop.$$" ]; do sleep 0.05; done
                """, executable: true)
            try file(root.path + "/private_runner/run-local.sh", "#!/bin/bash\n", executable: true)
            precondition(repo.checkout(for: script(root)) == nil)
            try file(root.path + "/private_runner/native/macos-runner/Info.plist", "")
            if root == main { continue }
            let gitdir = main.path + "/.git/worktrees/" + root.lastPathComponent
            try file(root.path + "/.git", "gitdir: " + gitdir + "\n")
            precondition(repo.checkout(for: script(root)) == nil)
            try file(gitdir + "/gitdir", root.path + "/.git\n")
            precondition(repo.checkout(for: script(root))?.path == root.path)
        }
        try fs.createDirectory(at: main.appendingPathComponent("private_runner/logs"), withIntermediateDirectories: true)
        precondition(repo.restored(second.path)?.path == second.path)
        precondition(repo.restored("/deleted")?.path == main.path)
        precondition(repo.checkout(for: first.path + "/private_runner/run-local.sh") == nil)
        let alias = trees.appendingPathComponent("alias")
        try fs.createSymbolicLink(at: alias, withDestinationURL: first)
        precondition(repo.checkout(for: script(alias)) == nil)
        let fake = trees.appendingPathComponent("forged")
        try fs.createDirectory(at: fake, withIntermediateDirectories: true)
        try fs.copyItem(at: first, to: fake.appendingPathComponent("copied"))
        precondition(repo.checkout(for: script(fake.appendingPathComponent("copied"))) == nil)

        var started: [String] = []
        let launch = RunnerLaunch(repo, saved: main.path)
        launch.didStart = { started.append($0.path) }
        defer { launch.stop() }
        precondition(!launch.restart(script(fake)))
        try file(first.path + "/login", "")
        precondition(launch.restart(script(first), automatic: true))
        precondition(launch.restart(script(main)))
        precondition(launch.restart(script(second)))
        precondition(!launch.restart(script(main), automatic: true))
        try await waitFor("serialized switches") { !launch.busy && started.count == 2 }
        precondition(started == [first.path, second.path])
        try fs.removeItem(atPath: first.path + "/login")
        try file(first.path + "/fail", "")
        precondition(launch.restart(script(first)))
        try await waitFor("failed switch") { !launch.busy }
        precondition(launch.running && launch.selected?.path == second.path)
        launch.stop()
        try await waitFor("stop") { !launch.busy && !launch.running }

        try fs.removeItem(atPath: script(first))
        try fs.createSymbolicLink(atPath: script(first), withDestinationPath: script(main))
        precondition(repo.checkout(for: script(first)) == nil)
        print("Runner launch, worktree validation and switching checks passed.")
    }
}
