// The shape of the window, said to the page.
//
// A page knows its width, its height and the safe areas (CSS's env()). On an
// iPhone that folds, and on an iPad whose apps sit in windows, a window has
// more to it than that: the side the device stands its own controls down, how
// far down that side the camera and the clock reach, the fold while the device
// is part open, a window's own buttons over a top corner. UIKit says where
// those are (UIView.reservedRegions, UITraitCollection.verticalBarEdge), and
// this passes it on, as attributes and lengths on <html> that the page lays
// itself out by (src/styles.css, "The shape of the window"; docs/IOS.md).

import UIKit
import WebKit

/// What the device keeps of the window, in the page's own points.
struct Shape: Equatable {
  struct Fold: Equatable {
    /// "vertical" runs top to bottom, with a side each side of it (held like a book); "horizontal" runs across (stood like a laptop).
    var axis: String
    /// Where it starts, from the left or the top, and how much it takes, the room iOS asks for beside it included.
    var start: Double
    var size: Double
  }

  /// The side the device stands its controls down, where it does: "left" or "right". The safe area on that side is the room for them.
  var rail: String?
  /// How far down that side the device's own things come (the camera, the clock): the page's buttons start below.
  var railTop = 0.0
  /// The fold, while the device is part open.
  var fold: Fold?
  /// Room at a top corner that something sits over and the safe area doesn't speak for: a window's own buttons, on an iPad.
  var cornerLeft = 0.0
  var cornerRight = 0.0
  /// How tall that is.
  var cornerHeight = 0.0
  /// The top of a docked keyboard, including its row of controls.
  var keyboardTop: Double?

  /// The narrowest safe area that's a place for buttons, not just a rounded corner's worth.
  private static let room = 44.0

  @MainActor
  static func read(_ view: UIView) -> Shape {
    var shape = Shape()
    guard #available(iOS 27.1, *) else { return shape }
    let bounds = view.bounds
    let safe = view.safeAreaInsets
    let keyboard = view.keyboardLayoutGuide.layoutFrame
    if keyboard.height > safe.bottom, keyboard.minY > 0, keyboard.maxY >= bounds.maxY - 1 {
      shape.keyboardTop = keyboard.minY - bounds.minY
    }
    let occlusions = view.reservedRegions(kind: .occlusion).map(\.frame)

    var gutter = CGRect.null
    if view.traitCollection.verticalBarEdge != .unspecified {
      if safe.right >= room {
        shape.rail = "right"
        gutter = CGRect(x: bounds.maxX - safe.right, y: bounds.minY, width: safe.right, height: bounds.height)
      } else if safe.left >= room {
        shape.rail = "left"
        gutter = CGRect(x: bounds.minX, y: bounds.minY, width: safe.left, height: bounds.height)
      }
      if shape.rail != nil {
        shape.railTop = max(safe.top, occlusions.filter { $0.intersects(gutter) }.map(\.maxY).max() ?? 0)
      }
    }

    if let fold = view.reservedRegions(kind: .division).first?.frame {
      shape.fold = fold.width < fold.height
        ? Fold(axis: "vertical", start: fold.minX, size: fold.width)
        : Fold(axis: "horizontal", start: fold.minY, size: fold.height)
    }

    // What's over a top corner of the page's own room: below the top safe area, and not in the rail. A window's buttons
    // sit inside the window, clear of its top edge. What starts at that edge or beyond it is the status bar, which the
    // top safe area speaks for, and which UIKit goes on reporting where it was: across the top of a window that has
    // moved off it, or turned on its side down the left of a landscape one (0, 0, 32, 820).
    for region in occlusions where region.maxY > safe.top + 1 && !gutter.contains(region)
      && region.minY > bounds.minY && bounds.contains(region) {
      let inside = region.intersection(bounds.inset(by: safe))
      guard !inside.isNull, inside.width > 1, inside.height > 1, inside.minY < safe.top + room else { continue }
      if inside.midX < bounds.midX {
        shape.cornerLeft = max(shape.cornerLeft, inside.maxX - safe.left)
      } else {
        shape.cornerRight = max(shape.cornerRight, bounds.maxX - safe.right - inside.minX)
      }
      shape.cornerHeight = max(shape.cornerHeight, inside.maxY - safe.top)
    }
    return shape
  }

  /// Sets it on the page: before its first paint when it runs as the document starts, and again each time it changes.
  var script: String {
    func px(_ value: Double) -> String { String(format: "%.1fpx", value) }
    func quoted(_ value: String?) -> String { value.map { "'\($0)'" } ?? "null" }
    let lengths: [(String, String?)] = [
      ("--keyboard-top", keyboardTop.map(px)),
      ("--rail-top", rail == nil ? nil : px(railTop)),
      ("--fold-start", fold.map { px($0.start) }),
      ("--fold-size", fold.map { px($0.size) }),
      ("--corner-left", cornerLeft > 0 ? px(cornerLeft) : nil),
      ("--corner-right", cornerRight > 0 ? px(cornerRight) : nil),
      ("--corner-height", cornerHeight > 0 ? px(cornerHeight) : nil),
    ]
    let set = lengths.map { "['\($0.0)', \(quoted($0.1))]" }.joined(separator: ", ")
    return """
    (() => {
      const apply = () => {
        const html = document.documentElement
        const attributes = { rail: \(quoted(rail)), fold: \(quoted(fold?.axis)) }
        for (const [name, value] of Object.entries(attributes)) value === null ? delete html.dataset[name] : (html.dataset[name] = value)
        for (const [name, value] of [\(set)]) value === null ? html.style.removeProperty(name) : html.style.setProperty(name, value)
        // (Said as a resize too: what was measured in the old shape is measured again.)
        dispatchEvent(new Event('murmur:shape'))
        dispatchEvent(new Event('resize'))
      }
      if (document.documentElement) return apply()
      const waiting = new MutationObserver(() => {
        if (!document.documentElement) return
        waiting.disconnect()
        apply()
      })
      waiting.observe(document, { childList: true })
    })()
    """
  }
}

/// The web view, which also watches the shape of the window it's in.
final class PageView: WKWebView {
  /// The bridge (WebScreen's Bridge.script), which every page starts with. The shape goes in after it.
  var bridge: WKUserScript? {
    didSet { start() }
  }
  private var shape = Shape()
  // Only Search changes fields when the sidebar comes and goes. Leave a draft's keyboard alone.
  var searching = false
  private var hadSidebar: Bool?

  // The keyboard comes up without WebKit's bar of arrows and a checkmark: on a phone that's room the chat needs, and a
  // tap outside the field puts the keyboard away. (WebKit asks the web view for it; an iPad never shows one.)
  override var inputAccessoryView: UIView? { nil }

  /// A page starts in the shape the window is in, whatever it was when the web view was made.
  private func start() {
    let scripts = configuration.userContentController
    scripts.removeAllUserScripts()
    if let bridge { scripts.addUserScript(bridge) }
    scripts.addUserScript(WKUserScript(source: Bridge.only(shape.script), injectionTime: .atDocumentStart, forMainFrameOnly: true))
  }

  // UIKit lays the view out again when a region it read here comes or goes, as it does for a size or a trait. Not
  // always: a window's buttons can turn up a moment after the layout that moved the window (snapped to a half, turned
  // with the iPad) with no layout after it, so the shape is read again once the window has settled. And they come and
  // go with no layout at all as the window's scene stops and starts being the active one (parked at the side of the
  // screen, where they hide, and brought back), so it's read again then too.
  private var settling: [DispatchWorkItem] = []
  private var watching: [NSObjectProtocol] = []

  deinit {
    settling.forEach { $0.cancel() }
    watching.forEach(NotificationCenter.default.removeObserver)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    watching.forEach(NotificationCenter.default.removeObserver)
    watching = []
    if window == nil {
      settling.forEach { $0.cancel() }
      settling = []
      return
    }
    guard #available(iOS 27.1, *), let scene = window?.windowScene else { return }
    watching = [UIScene.didActivateNotification, UIScene.willDeactivateNotification].map {
      NotificationCenter.default.addObserver(forName: $0, object: scene, queue: .main) { [weak self] _ in
        MainActor.assumeIsolated { self?.setNeedsLayout() }
      }
    }
    // The keyboard can finish changing after a fold or a return to the app without another layout.
    watching.append(NotificationCenter.default.addObserver(forName: UIResponder.keyboardDidChangeFrameNotification, object: nil, queue: .main) { [weak self] _ in
      MainActor.assumeIsolated { self?.setNeedsLayout() }
    })
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard #available(iOS 27.1, *) else { return }
    let sidebar = bounds.width >= 840 // useIsWide in src/lib/use-media.ts
    let previous = hadSidebar
    hadSidebar = sidebar
    if let previous, previous != sidebar, searching {
      // Dismiss the accessory with the keys, before WebKit loses the old field.
      endEditing(true)
    }
    update()
    settling.forEach { $0.cancel() }
    settling = [0.3, 1.0].map { delay in
      let look = DispatchWorkItem { [weak self] in MainActor.assumeIsolated { self?.update() } }
      DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: look)
      return look
    }
  }

  private func update() {
    let now = Shape.read(self)
    guard now != shape else { return }
    shape = now
    log.debug("Window's shape: \(String(describing: now), privacy: .public)")
    start()
    evaluateJavaScript(Bridge.only(now.script))
  }

  /// The app's own page keeps the safe area of its place on its way there and back (MurmurApp's Down). UIKit gives a
  /// view only what it covers so far, and WebKit would lay the page out again on the way, a few frames late.
  override var safeAreaInsets: UIEdgeInsets {
    var insets = super.safeAreaInsets
    if let window, bounds.height == window.bounds.height {
      insets.top = window.safeAreaInsets.top
      insets.bottom = window.safeAreaInsets.bottom
    }
    return insets
  }

  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    setNeedsLayout()
  }
}
