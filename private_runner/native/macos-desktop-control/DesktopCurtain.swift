import AppKit

@MainActor
protocol DevelopmentCurtain {
    func prepare() -> Bool
    var layoutMatches: Bool { get }
    var isCovering: Bool { get }
    func close()
}

@MainActor
final class DesktopCurtain: DevelopmentCurtain {
    private var panels: [CGDirectDisplayID: (frame: CGRect, panel: NSPanel)] = [:]

    func prepare() -> Bool {
        let screens = NSScreen.screens
        guard !screens.isEmpty else { return false }
        for screen in screens {
            guard let id = screen.deviceDescription[.init("NSScreenNumber")] as? CGDirectDisplayID,
                  panels[id] == nil, !screen.frame.isEmpty else { return false }
            let panel = NSPanel(contentRect: screen.frame, styleMask: [.borderless, .nonactivatingPanel],
                                backing: .buffered, defer: false)
            panels[id] = (screen.frame, panel)
            panel.hidesOnDeactivate = false
            panel.ignoresMouseEvents = true
            panel.isOpaque = true
            panel.backgroundColor = .black
            panel.hasShadow = false
            panel.animationBehavior = .none
            panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle, .stationary]
            panel.level = .screenSaver
            panel.setFrame(screen.frame, display: false)

            let notice = NSTextField(labelWithString: "Bitty 開発中・キーまたはマウス操作で中断")
            notice.textColor = .lightGray
            notice.sizeToFit()
            notice.setFrameOrigin(NSPoint(x: (screen.frame.width - notice.frame.width) / 2, y: 48))
            panel.contentView?.addSubview(notice)
            panel.orderFrontRegardless()
            panel.display()
        }
        return layoutMatches
    }

    // The lock screen can obscure the panels until the session becomes active.
    var layoutMatches: Bool {
        let screens = NSScreen.screens
        guard !screens.isEmpty, screens.count == panels.count else { return false }
        return screens.allSatisfy { screen in
            guard let id = screen.deviceDescription[.init("NSScreenNumber")] as? CGDirectDisplayID,
                  let (frame, panel) = panels[id], frame == screen.frame else { return false }
            return panel.frame == frame
        }
    }

    var isCovering: Bool {
        layoutMatches && panels.values.allSatisfy { _, panel in
            panel.isVisible && panel.isOnActiveSpace && panel.occlusionState.contains(.visible) &&
            panel.level == .screenSaver && panel.isOpaque && panel.alphaValue == 1 && panel.backgroundColor == .black
        }
    }

    func close() {
        for (_, panel) in panels.values { panel.orderOut(nil) }
        panels.removeAll()
    }
}
