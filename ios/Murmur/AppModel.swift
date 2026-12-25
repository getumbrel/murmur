// What the window is showing, and the relay behind it.

import CryptoKit
import Darwin
import MurmurKit
import SwiftUI
import UIKit
import WebKit
import os

/// How long things take, for Console and Instruments: a launch should have the page on screen well under a second.
let log = Logger(subsystem: "com.umbrel.murmur", category: "app")
let launched = Date()
func sinceLaunch() -> Int { Int(Date().timeIntervalSince(launched) * 1000) }

/// A page the window can be on: the app's own (connecting to a Murmur), or one of the person's Murmurs.
/// Each has storage of its own, so one Murmur's chats, drafts and sign-in never meet another's.
struct Page: Hashable {
  enum Kind: Hashable {
    case shell
    /// By the id it's known by (`Server.id`).
    case murmur(String)
  }

  var kind: Kind
  /// Where in it to open: a path, with its query.
  var path: String
  /// Changes to open the same page afresh.
  var turn = 0

  // Only a screen in Murmur. Never keep the way in, a sign-in, a share, or a one-time action.
  private var placeKey: String { "place.\(store)" }
  var lastPath: String { UserDefaults.standard.string(forKey: placeKey) ?? path }

  func remember(_ path: String) {
    guard case .murmur = kind,
          path.range(of: #"^/(?:agents|settings(?:/[^/]+)?|(?:agent|chats|made|group|project)/[^/]+|chat/[^/]+(?:/[^/]+){0,2})?$"#, options: .regularExpression) != nil
    else { return }
    UserDefaults.standard.set(path, forKey: placeKey)
  }

  func forgetPlace() { UserDefaults.standard.removeObject(forKey: placeKey) }

  /// The web view's storage for this page: the same one every time for the same Murmur.
  var store: UUID {
    let name: String
    switch kind {
    case .shell: name = "shell"
    case .murmur(let id): name = id
    }
    var bytes = Array(SHA256.hash(data: Data("murmur:\(name)".utf8)).prefix(16))
    // The shape of a UUID made from a name (version 5, RFC 4122).
    bytes[6] = bytes[6] & 0x0F | 0x50
    bytes[8] = bytes[8] & 0x3F | 0x80
    return UUID(uuid: (bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7], bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]))
  }
}

@MainActor
final class AppModel: ObservableObject {
  static let shared = AppModel()

  static let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"

  let relay: Relay
  /// The way to a Murmur (Away.swift).
  let carrier: Away
  /// The person's Murmur, once this device has one.
  @Published private(set) var murmur: Page? {
    didSet {
      guard murmur != oldValue else { return }
      callRequested = nil
      going = nil
      drawn = false
      painted = false
      answered = false
      began = Date()
    }
  }
  /// The app's own page, while it's up: before there's a Murmur, or over it, opened from Murmur's Settings.
  @Published private(set) var own: Page? {
    didSet {
      if own == nil {
        ownUnstickTask?.cancel()
        ownUnstickTask = nil
      }
    }
  }
  /// Over Murmur, the app's own page rises once it has drawn, not before: a page coming up empty is a blank moment.
  @Published private(set) var ownUp = true {
    didSet {
      if ownUp {
        ownUnstickTask?.cancel()
        ownUnstickTask = nil
      }
    }
  }
  /// The Murmur under the app's own page is one just chosen there: the page gives way to it, where from over a Murmur
  /// that was already open it goes back down.
  @Published private(set) var chosen = false
  /// The relay is up: there's an address to open.
  @Published private(set) var listening = false
  /// Set when the app couldn't finish starting up (relay or loopback rules failed); offers a Retry button instead of a blank screen.
  @Published private(set) var startError: String?
  /// The launch colour is still over the page, until the page has drawn.
  @Published private(set) var covered = true {
    didSet {
      if !covered {
        unstickTask?.cancel()
        unstickTask = nil
      }
      guard oldValue, !covered else { return }
      log.info("Page shown at \(sinceLaunch(), privacy: .public) ms")
    }
  }
  /// When that wait began. It's the clock the launch colour's mark rises by, and Murmur's own splash after it (the bridge's
  /// `coveredSince`), so the one becomes the other wherever the rise has got to.
  private(set) var coveredSince = launched
  /// Murmur's page as it is now: when it began loading, and whether it has drawn (or never will).
  private var began = launched
  private var drawn = false
  /// It has really painted (the bridge's ready), not just been shown for want of that.
  private var painted = false
  /// It has answered: it's on its way, however slowly.
  private var answered = false
  /// The app's own page is done with, and goes once the launch colour is over it (leaveOwn).
  private var leaving = false
  /// Counts each time the launch colour goes up, so a wait that's over isn't mistaken for the one that's on.
  private var coverings = 0
  private var unstickTask: Task<Void, Never>?
  private var ownUnstickTask: Task<Void, Never>?
  /// The page's own choice of light or dark (Settings › Appearance), which the status bar and keyboard follow. Nil follows the device.
  @Published var theme: ColorScheme?
  /// The pages showing a screen that's dark whatever the theme (the scanner, which says so with `<html data-chrome="dark">`).
  @Published private(set) var darkChrome: Set<Page> = []
  /// How the window looks, the status bar first: the page's own theme, or dark while a page on screen shows a dark screen.
  var scheme: ColorScheme? { darkChrome.contains { $0 == murmur || $0 == own } ? .dark : theme }

  /// A page's screen is dark whatever the theme, or no longer is (or the page has gone).
  func chrome(dark: Bool, on page: Page) {
    if dark { darkChrome.insert(page) } else { darkChrome.remove(page) }
  }
  /// The host of a page that isn't Murmur's, while the window is on one.
  @Published var elsewhere: String?
  @Published var elsewhereSecure = false
  /// The rules that keep every web view off this device's other loopback ports (Loopback.swift) are ready for the relay's
  /// address: no web view is made before they are.
  @Published private(set) var guarded = false
  private(set) var loopbackRules: WKContentRuleList?
  private var rulesFor: String?
  private var lastOrigin: String?
  private var starting: Task<Void, Never>?

  /// The pages (by their storage) that lay themselves out by the window's shape (Shape.swift), so are given the whole window
  /// from the start. Any other keeps to the safe area's sides: beside a folding iPhone's camera and clock, not under them.
  @Published var whole: Set<UUID> = Set((UserDefaults.standard.stringArray(forKey: "whole") ?? []).compactMap(UUID.init)) {
    didSet {
      guard whole != oldValue else { return }
      UserDefaults.standard.set(whole.map(\.uuidString), forKey: "whole")
    }
  }

  /// How Murmur's page looks (its theme and text size, as it set them on itself), for the app's own page to match: it has storage of its own.
  var look: [String: String] = UserDefaults.standard.dictionary(forKey: "look") as? [String: String] ?? [:] {
    didSet {
      guard look != oldValue else { return }
      UserDefaults.standard.set(look, forKey: "look")
      switch look["theme"] {
      case "light": theme = .light
      case "dark": theme = .dark
      default: theme = nil
      }
    }
  }

  /// The page has the microphone: a call, or a message being spoken. With the app off the screen it goes on (Info.plist's
  /// audio mode keeps the app and its microphone running), so the relay stays up to carry it, and comes down once it's over.
  var listeningIn = false {
    didSet {
      bg.setListeningIn(listeningIn)
      guard oldValue, !listeningIn, away else { return }
      log.info("Call over with the app away: the relay stops after a moment")
      background()
    }
  }

  /// While developing, MURMUR_LOOPBACK_OPEN in the environment leaves the loopback rules off, to show what they stop.
  static let loopbackOpen: Bool = {
    #if DEBUG
      return ProcessInfo.processInfo.environment["MURMUR_LOOPBACK_OPEN"] != nil
    #else
      return false
    #endif
  }()

  /// While developing: MURMUR_HOLD in the environment keeps the relay up with the app away as a call does. The Simulator
  /// can't show the real thing, because it ends a web view's microphone the moment the app leaves the screen (docs/IOS.md).
  private static let held: Bool = {
    #if DEBUG
      return ProcessInfo.processInfo.environment["MURMUR_HOLD"] != nil
    #else
      return false
    #endif
  }()

  /// Thread-safe holder for the active UIBackgroundTaskIdentifier and proactive shutdown timer so iOS's expiration
  /// handler always ends the background task synchronously and at most once.
  private final class BackgroundState: @unchecked Sendable {
    private let lock = NSLock()
    private var id: UIBackgroundTaskIdentifier = .invalid
    private var timer: Task<Void, Never>?
    private var listeningIn = false

    func setListeningIn(_ value: Bool) {
      lock.withLock { listeningIn = value }
    }

    var isListeningIn: Bool {
      lock.withLock { listeningIn }
    }

    var hasTask: Bool {
      lock.withLock { id != .invalid }
    }

    @MainActor
    func begin(_ newId: UIBackgroundTaskIdentifier, timer: Task<Void, Never>) {
      let old: (UIBackgroundTaskIdentifier, Task<Void, Never>?) = lock.withLock {
        let prev = (id, self.timer)
        id = newId
        self.timer = timer
        return prev
      }
      old.1?.cancel()
      if old.0 != .invalid { UIApplication.shared.endBackgroundTask(old.0) }
    }

    @MainActor
    @discardableResult
    func end() -> Bool {
      let prev: (UIBackgroundTaskIdentifier, Task<Void, Never>?) = lock.withLock {
        let current = (id, timer)
        id = .invalid
        timer = nil
        return current
      }
      prev.1?.cancel()
      if prev.0 != .invalid {
        UIApplication.shared.endBackgroundTask(prev.0)
        return true
      }
      return false
    }
  }

  private let bg = BackgroundState()
  /// The app is off the screen.
  private var away = false
  private var known: Server?
  private var turn = 0

  private static var deviceName: String {
    let name = UIDevice.current.name.trimmingCharacters(in: .whitespacesAndNewlines)
    if !name.isEmpty { return name }
    var system = utsname()
    uname(&system)
    let machine = withUnsafePointer(to: &system.machine) {
      $0.withMemoryRebound(to: CChar.self, capacity: 1) { String(cString: $0) }
    }
    return machine.isEmpty ? UIDevice.current.model : machine
  }

  private static func excludeFromBackup(_ url: URL) {
    var target = url
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? target.setResourceValues(values)
  }

  private init() {
    let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Murmur", isDirectory: true)
    try? FileManager.default.createDirectory(at: support, withIntermediateDirectories: true)
    Self.excludeFromBackup(support)
    let device = UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone"
    relay = Relay(
      app: .init(platform: "ios", device: device, name: Self.deviceName, version: Self.version),
      shell: Bundle.main.url(forResource: "Shell", withExtension: nil),
      storage: support
    )
    let kept = support.appendingPathComponent("kept", isDirectory: true)
    try? FileManager.default.createDirectory(at: kept, withIntermediateDirectories: true)
    Self.excludeFromBackup(kept)

    carrier = Away(storage: support)
    relay.carrier = carrier
    relay.gate = Gate.address
    known = relay.server
    if let known {
      var page = Page(kind: .murmur(known.id), path: "/")
      page.path = page.lastPath
      murmur = page
    } else {
      own = Page(kind: .shell, path: "/__app/")
    }
    switch look["theme"] {
    case "light": theme = .light
    case "dark": theme = .dark
    default: break
    }
    // Preserve FIFO callback ordering on the main queue (Relay dispatches both via DispatchQueue.main.async).
    relay.onServerChange = { [weak self] server in
      MainActor.assumeIsolated { self?.changed(to: server) }
    }
    relay.onForgotten = { [weak self] id in
      MainActor.assumeIsolated { self?.forgot(id) }
    }
    relay.onNetworkChange = { [weak self] in
      MainActor.assumeIsolated {
        self?.preconnect()
        self?.caughtUp()
      }
    }
    unstick()
    foreground()
  }

  // ── Which page ────────────────────────────────────────────────────────────

  private func next(_ kind: Page.Kind, _ path: String) -> Page {
    turn += 1
    return Page(kind: kind, path: path, turn: turn)
  }

  /// Brings up the app's own page: the Murmurs this device knows, and connecting to another. Murmur stays as it is
  /// underneath. A second tap finds it on its way. Asked for as it leaves, it comes back.
  func showOwn(at path: String = "/__app/") {
    if own == nil || leaving { bringOwn(path) }
  }

  private func bringOwn(_ path: String) {
    callRequested = nil
    leaving = false
    chosen = false
    if own == nil { ownUp = murmur == nil }
    let page = next(.shell, path)
    own = page
    if !ownUp {
      ownUnstickTask?.cancel()
      ownUnstickTask = Task { [weak self] in
        try? await Task.sleep(for: .seconds(5))
        guard let self, !Task.isCancelled, self.own == page, !self.ownUp else { return }
        self.shown(page)
      }
    }
  }

  /// The app's own page is done with. Back to the Murmur that was there, as it was, or on to the one just chosen.
  func leaveOwn(to path: String) {
    guard let server = relay.server, own != nil, !leaving else { return }
    if murmur?.kind != .murmur(server.id) {
      elsewhere = nil
      chosen = true
      murmur = next(.murmur(server.id), path)
    }
    // The one just chosen has been loading under this page since it was (changed(to:)), so it's usually there. If it
    // hasn't drawn yet, the launch colour covers the rest of the wait on the clock of that loading, and this page goes
    // once it's under it. The colour comes no sooner than its mark does (Self.markDelay into that wait): sooner, it
    // would be colour alone where a page just was, a blank moment. (Drawn meanwhile, this page simply gives way: shown.)
    guard let murmur, !drawn, elsewhere == nil else {
      own = nil
      if let murmur, painted { Notifier.shared.drew(murmur.kind) }
      return
    }
    leaving = true
    let due = began.addingTimeInterval(Self.markDelay).timeIntervalSinceNow
    Task {
      if due > 0 { try? await Task.sleep(for: .seconds(due)) }
      guard leaving, self.murmur == murmur else { return }
      cover(since: began)
      try? await Task.sleep(for: .milliseconds(260))
      if leaving, self.murmur == murmur { left() }
    }
  }

  /// How far into a wait the launch colour's mark starts to come in, and Murmur's own splash's (`.splash-mark` in
  /// src/styles.css): quick loads see nothing.
  static let markDelay = 0.35

  private func left() {
    leaving = false
    own = nil
  }

  // ── What's over it ────────────────────────────────────────────────────────

  /// Puts the launch colour over Murmur's page while it loads, on the clock of that wait.
  func cover(since: Date = Date()) {
    guard !covered else { return }
    coveredSince = since
    covered = true
    unstick()
  }

  /// The launch colour is never stuck: a page that never says it has drawn (it couldn't load) is shown anyway after a while.
  private func unstick() {
    unstickTask?.cancel()
    coverings += 1
    let wait = coverings
    unstickTask = Task { [weak self] in
      guard let self else { return }
      // (A Murmur that isn't answering is waited on for ten seconds before the relay says so, and what it says is a
      // screen of the app's own. Lifted sooner, the colour would leave an empty screen until then.)
      let waitingOnShell = self.own != nil && !self.leaving
      let initial: Duration = waitingOnShell ? .seconds(5) : (self.murmur != nil && !self.answered ? .seconds(11) : .seconds(5))
      try? await Task.sleep(for: initial)
      guard !Task.isCancelled, wait == self.coverings, self.covered else { return }
      // (One that has answered and is on its way, on a slow device or a slow day, is given longer: lifted now, the colour
      // would leave an empty screen where the mark was.)
      if self.answered, !waitingOnShell {
        try? await Task.sleep(for: .seconds(10))
        guard !Task.isCancelled, wait == self.coverings, self.covered else { return }
      }
      log.info("The page never said it drew: shown anyway")
      if let own = self.own, !self.leaving {
        self.shown(own)
      } else if let murmur = self.murmur {
        self.shown(murmur)
      }
      self.covered = false
    }
  }

  /// Murmur's page is about to load in its window. Says when the wait for it began: the clock its splash keeps.
  func loading(_ page: Page) -> Date {
    guard page == murmur else { return Date() }
    began = covered ? coveredSince : Date()
    return began
  }

  /// A page is on screen as far as it's going to be: it has drawn, or it never will.
  func shown(_ page: Page, painted: Bool = false) {
    switch page.kind {
    case .murmur:
      guard page == murmur else { return }
      drawn = true
      if painted { self.painted = true }
      // (Not under the app's own page, while that's up: its question about notifications waits until it's the one on
      // screen. Nor for a page shown for want of its painting: that's no page on the screen yet.)
      if leaving { left() }
      if own == nil, painted { Notifier.shared.drew(page.kind) }
      covered = false
    case .shell:
      guard page == own else { return }
      ownUp = true
      // Lift the launch cover whenever the app's own page is actively shown on top (including cold-launch deep links).
      if !leaving { covered = false }
    }
  }

  /// Murmur's page has answered: it's on its way.
  func answered(_ page: Page) {
    if page == murmur { answered = true }
  }

  /// The window is on someone else's page for a while (a sign-in in front of Murmur): nothing of Murmur's to wait for.
  func uncover() {
    if leaving { left() }
    covered = false
  }

  /// A code from a Murmur's Settings (Anywhere › Add a device), scanned with the Camera or opened from a link: the app's own
  /// page takes it from there, as if it had been pasted in. Accepts both `murmur://anywhere/...` and `murmur:anywhere/...`.
  func take(code url: URL) {
    guard url.scheme?.lowercased() == "murmur" else { return }
    let isAnywhere = url.host?.lowercased() == "anywhere"
      || (url.host == nil && url.path.lowercased().hasPrefix("anywhere/"))
    guard isAnywhere else { return }
    var page = URLComponents()
    page.path = "/__app/"
    page.queryItems = [URLQueryItem(name: "code", value: url.absoluteString)]
    bringOwn(page.string ?? "/__app/")
  }

  // Keep the page alive. It may already be on a call, even before the phone has its first report.
  @Published var callRequested: Page?

  func callAgent() {
    guard let murmur, let server = relay.server, murmur.kind == .murmur(server.id), elsewhere == nil else { return }
    leaveOwn(to: "/")
    callRequested = murmur
  }

  /// A place Murmur's page is asked to go to by itself. Each time it's asked is its own (`turn`), the same place again included.
  struct Going: Equatable {
    let path: String
    let turn: Int
  }
  /// Where Murmur's page is asked to go, until it says whether it does (`went`).
  @Published private(set) var going: Going?

  /// Opens a place in Murmur from outside it: the Home Screen's New chat, a notification, a Live Activity. The page that's
  /// there goes to it by itself, at once. Only when there's none, or it can't (`went`), is one loaded there, under the cover.
  /// - Parameter id: The Murmur it's in, when it's known: if this device no longer knows it, ignores the request instead
  ///   of opening that chat path inside a different Murmur.
  func open(_ path: String, in id: String? = nil) {
    if let id, id != relay.server?.id {
      guard relay.choose(id) else {
        log.info("Ignoring open for unknown Murmur")
        return
      }
    }
    guard let server = relay.server else { return }
    if drawn, !covered, elsewhere == nil, murmur?.kind == .murmur(server.id) {
      callRequested = nil
      leaveOwn(to: path)
      turn += 1
      going = Going(path: path, turn: turn)
    } else {
      anew(.murmur(server.id), path)
    }
    if !listening { start() }
  }

  /// Whether Murmur's page went where it was asked to. If it didn't, it's loaded anew there.
  func went(_ going: Going, _ did: Bool) {
    guard going == self.going, let murmur else { return }
    if did { self.going = nil } else { anew(murmur.kind, going.path) }
  }

  private func anew(_ kind: Page.Kind, _ path: String) {
    cover()
    elsewhere = nil
    murmur = next(kind, path)
    leaving = false
    own = nil
  }

  private func changed(to server: Server?) {
    stopPreconnecting()
    known = server
    caughtUp()
    guard let server else {
      // The last one forgotten: nothing to show but the app's own page, which is where it was forgotten.
      murmur = nil
      if own == nil { own = next(.shell, "/__app/") }
      ownUp = true
      return
    }
    // A Murmur chosen on the app's own page starts loading under it at once, so it's there, or nearly, by the time that
    // page is done with (leaveOwn).
    if own != nil, murmur?.kind != .murmur(server.id) {
      elsewhere = nil
      chosen = true
      murmur = next(.murmur(server.id), "/")
    }
  }

  /// A Murmur forgotten takes what this device kept of it along: its chats as last seen, its drafts, its sign-in, its
  /// notifications, and any Live Activities.
  private func forgot(_ id: String) {
    Notifier.shared.forget(id)
    Working.shared.forget(id)
    caughtUp()
    let page = Page(kind: .murmur(id), path: "/")
    page.forgetPlace()
    whole.remove(page.store)
    darkChrome = darkChrome.filter { $0.kind != page.kind }
    if murmur?.kind == page.kind {
      murmur = nil
      // Let go of from under the person (that Murmur removed this device: Relay.wasRemoved), not on the app's own page:
      // that page comes up in its place and says so, and any other Murmur this device knows loads under it (changed(to:)).
      if own == nil {
        leaving = false
        chosen = false
        ownUp = true
        own = next(.shell, "/__app/")
      }
    }
    let storeId = page.store
    Task { @MainActor in
      // Immediately clear all stored website data so credentials/drafts vanish even while WebKit tears down the view.
      let store = WKWebsiteDataStore(forIdentifier: storeId)
      await store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
      // Defer removing the container until SwiftUI has finished dismantling any WKWebView referencing it.
      try? await Task.sleep(for: .milliseconds(300))
      do {
        try await WKWebsiteDataStore.remove(forIdentifier: storeId)
      } catch {
        try? await Task.sleep(for: .seconds(1))
        try? await WKWebsiteDataStore.remove(forIdentifier: storeId)
      }
    }
  }

  // ── Coming and going ──────────────────────────────────────────────────────

  private var preconnecting: Task<Void, Never>?

  private func stopPreconnecting() {
    preconnecting?.cancel()
    preconnecting = nil
  }

  private func preconnect() {
    guard (!away && UIApplication.shared.applicationState != .background) || listeningIn,
      relay.online, let remote = relay.server?.remote else { return stopPreconnecting() }
    guard preconnecting == nil else { return }
    preconnecting = Task { [weak self, carrier, relay] in
      await carrier.preconnect(remote, relay: relay)
      if !Task.isCancelled { self?.preconnecting = nil }
    }
  }

  /// Murmur is in front of the person, or another of theirs now is: whatever this phone has been telling them about it has
  /// been told, and goes from the Lock Screen by itself.
  func caughtUp() {
    Notifier.shared.caughtUp()
    Working.shared.caughtUp()
  }

  /// iOS takes a suspended app's listening socket back without saying so, so the relay is never left up while the app sleeps.
  /// It stops when the app has been away a moment, and starts again here without blocking the main thread.
  func foreground() {
    away = false
    preconnect()
    bg.end()
    startError = nil
    // Notifications may have been turned on or off in Settings meanwhile.
    NotificationCenter.default.post(name: Notifier.changed, object: nil)
    start()
  }

  func start() {
    guard starting == nil else { return }
    let previousOrigin = lastOrigin
    starting = Task { @MainActor [weak self] in
      guard let self else { return }
      defer { self.starting = nil }
      do {
        try await self.relay.startAsync()
        if self.away, !self.listeningIn, !Self.held {
          self.relay.stop()
          self.listening = false
          return
        }
        let origin = self.relay.origin
        if !self.listening { log.info("Listening on \(self.relay.port, privacy: .public) at \(sinceLaunch(), privacy: .public) ms") }
        self.listening = true
        self.startError = nil
        // A different port is a different address: cover the reload and reopen the pages afresh.
        if let previousOrigin, previousOrigin != origin {
          self.cover()
          self.murmur = self.murmur.map { self.next($0.kind, self.going?.path ?? $0.lastPath) }
          self.own = self.own.map { self.next($0.kind, $0.path) }
        }
        self.lastOrigin = origin
        self.guardLoopback()
      } catch {
        log.error("Relay failed to start: \(error.localizedDescription, privacy: .public)")
        self.listening = false
        self.startError = "Couldn't open Murmur"
        self.covered = false
      }
    }
  }

  /// Has the loopback rules made for the relay's address, once per address: found ready from an earlier launch, that's a
  /// moment. Until they are loaded, no web view is shown; if WebKit fails to compile them, retry once and refuse to fail open.
  private func guardLoopback() {
    let origin = relay.origin
    guard rulesFor != origin else { return }
    rulesFor = origin
    guarded = false
    if Self.loopbackOpen {
      log.info("Loopback rules off (MURMUR_LOOPBACK_OPEN)")
      loopbackRules = nil
      guarded = true
      return
    }
    Task { [weak self] in
      guard let self else { return }
      var rules = await Loopback.prepare(relay: origin)
      if rules == nil {
        try? await Task.sleep(for: .milliseconds(200))
        guard self.rulesFor == origin else { return }
        rules = await Loopback.prepare(relay: origin)
      }
      guard self.rulesFor == origin else { return }
      guard let rules else {
        log.error("Loopback rules unavailable; refusing to open web view unprotected")
        self.rulesFor = nil
        self.loopbackRules = nil
        self.guarded = false
        self.startError = "Couldn't open Murmur"
        self.covered = false
        return
      }
      self.loopbackRules = rules
      self.startError = nil
      self.guarded = true
    }
  }

  func background() {
    callRequested = nil
    away = true
    if !listeningIn { stopPreconnecting() }
    if listeningIn || Self.held {
      log.info("On a call with the app away: the relay stays up")
      bg.end()
      return
    }
    guard !bg.hasTask else { return }
    let relay = self.relay
    let carrier = self.carrier
    let bg = self.bg
    let held = Self.held
    // A reply on its way gets a brief grace window before we cleanly shut down the relay and connections.
    let taskId = UIApplication.shared.beginBackgroundTask(withName: "murmur.relay.grace") { [weak self] in
      let finish = {
        MainActor.assumeIsolated {
          if bg.isListeningIn || held {
            log.info("On a call with the app away: the relay stays up")
          } else {
            relay.stop()
            self?.listening = false
            Task { await carrier.rest() }
          }
          // Must call endBackgroundTask synchronously before the expiration handler returns.
          bg.end()
        }
      }
      if Thread.isMainThread {
        finish()
      } else {
        DispatchQueue.main.sync(execute: finish)
      }
    }
    if taskId == .invalid {
      relay.stop()
      listening = false
      Task { await carrier.rest() }
      return
    }
    let timer = Task { @MainActor [weak self] in
      try? await Task.sleep(for: .seconds(15))
      guard let self, !Task.isCancelled, self.away else { return }
      if self.listeningIn || Self.held {
        log.info("On a call with the app away: the relay stays up")
      } else {
        self.relay.stop()
        self.listening = false
        await self.carrier.rest()
      }
      self.bg.end()
    }
    bg.begin(taskId, timer: timer)
  }
}

final class AppDelegate: NSObject, UIApplicationDelegate {
  func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    // Before launching ends, so a tap that launched the app is heard.
    MainActor.assumeIsolated {
      Notifier.shared.start()
      Live.shared.start()
      Working.shared.start()
      Wrist.shared.start()
    }
    return true
  }

  func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
    MainActor.assumeIsolated { Notifier.shared.registered(deviceToken) }
  }

  func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
    MainActor.assumeIsolated { Notifier.shared.failed(error) }
  }

  func application(_ application: UIApplication, configurationForConnecting session: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
    let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
    configuration.delegateClass = SceneDelegate.self
    return configuration
  }
}

/// The Home Screen's quick actions, both with the main agent.
final class SceneDelegate: NSObject, UIWindowSceneDelegate {
  private static func perform(_ item: UIApplicationShortcutItem) -> Bool {
    switch item.type {
    case "call-agent": Task { @MainActor in AppModel.shared.callAgent() }
    case "new-chat": Task { @MainActor in AppModel.shared.open("/new") }
    default: return false
    }
    return true
  }

  func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
    if let item = options.shortcutItem { _ = Self.perform(item) }
  }

  func windowScene(_ windowScene: UIWindowScene, performActionFor item: UIApplicationShortcutItem, completionHandler: @escaping (Bool) -> Void) {
    completionHandler(Self.perform(item))
  }
}
