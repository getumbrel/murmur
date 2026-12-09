// What the window is showing, and the relay behind it.

import CryptoKit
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
      drawn = false
      painted = false
      answered = false
      began = Date()
    }
  }
  /// The app's own page, while it's up: before there's a Murmur, or over it, opened from Murmur's Settings.
  @Published private(set) var own: Page?
  /// Over Murmur, the app's own page rises once it has drawn, not before: a page coming up empty is a blank moment.
  @Published private(set) var ownUp = true
  /// The Murmur under the app's own page is one just chosen there: the page gives way to it, where from over a Murmur
  /// that was already open it goes back down.
  @Published private(set) var chosen = false
  /// The relay is up: there's an address to open.
  @Published private(set) var listening = false
  /// The launch colour is still over the page, until the page has drawn.
  @Published private(set) var covered = true {
    didSet {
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
  /// Counts up when Murmur's page should be loaded again where it is.
  @Published private(set) var again = 0
  /// The rules that keep every web view off this device's other loopback ports (Loopback.swift) are ready for the relay's
  /// address: no web view is made before they are.
  @Published private(set) var guarded = false
  private(set) var loopbackRules: WKContentRuleList?
  private var rulesFor: String?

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

  private var task: UIBackgroundTaskIdentifier = .invalid
  /// The app is off the screen.
  private var away = false
  private var known: Server?
  private var turn = 0

  private init() {
    let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Murmur", isDirectory: true)
    let device = UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone"
    relay = Relay(
      app: .init(platform: "ios", device: device, version: Self.version),
      shell: Bundle.main.url(forResource: "Shell", withExtension: nil),
      storage: support
    )
    carrier = Away(storage: support)
    relay.carrier = carrier
    relay.gate = Gate.address
    known = relay.server
    if let known {
      murmur = Page(kind: .murmur(known.id), path: "/")
    } else {
      own = Page(kind: .shell, path: "/__app/")
    }
    switch look["theme"] {
    case "light": theme = .light
    case "dark": theme = .dark
    default: break
    }
    relay.onServerChange = { [weak self] server in
      Task { @MainActor in self?.changed(to: server) }
    }
    relay.onForgotten = { [weak self] id in
      Task { @MainActor in self?.forgot(id) }
    }
    unstick()
    foreground()
  }

  // ── Which page ────────────────────────────────────────────────────────────

  private func next(_ kind: Page.Kind, _ path: String) -> Page {
    turn += 1
    return Page(kind: kind, path: path, turn: turn)
  }

  /// Brings up the app's own page: the Murmurs this device knows, and connecting to another. Murmur stays as it is underneath.
  func showOwn(at path: String = "/__app/") {
    leaving = false
    chosen = false
    if own == nil { ownUp = murmur == nil }
    own = next(.shell, path)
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
    coverings += 1
    let wait = coverings
    Task {
      // (A Murmur that isn't answering is waited on for ten seconds before the relay says so, and what it says is a
      // screen of the app's own. Lifted sooner, the colour would leave an empty screen until then.)
      try? await Task.sleep(for: .seconds(murmur != nil && !answered ? 11 : 5))
      // (One that has answered and is on its way, on a slow device or a slow day, is given longer: lifted now, the colour
      // would leave an empty screen where the mark was.)
      if answered { try? await Task.sleep(for: .seconds(10)) }
      guard wait == coverings, covered else { return }
      log.info("The page never said it drew: shown anyway")
      if let murmur { shown(murmur) } else if let own { shown(own) }
      covered = false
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
      // (Over Murmur, the launch colour isn't this page's to lift.)
      if murmur == nil { covered = false }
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
  /// page takes it from there, as if it had been pasted in.
  func take(code url: URL) {
    guard url.scheme?.lowercased() == "murmur", url.host?.lowercased() == "anywhere" else { return }
    var page = URLComponents()
    page.path = "/__app/"
    page.queryItems = [URLQueryItem(name: "code", value: url.absoluteString)]
    showOwn(at: page.string ?? "/__app/")
  }

  /// Opens a place in Murmur from outside it: the Home Screen's New chat, a notification.
  /// - Parameter id: The Murmur it's in, when it's known (a notification's): if this device knows it, that's the one opened.
  func open(_ path: String, in id: String? = nil) {
    if let id, id != relay.server?.id { relay.choose(id) }
    guard let server = relay.server else { return }
    cover()
    elsewhere = nil
    murmur = next(.murmur(server.id), path)
    leaving = false
    own = nil
  }

  private func changed(to server: Server?) {
    known = server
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
  /// notifications. (Opening another of the Murmurs this device knows takes nothing from the one that was open.)
  private func forgot(_ id: String) {
    Notifier.shared.forget(id)
    let page = Page(kind: .murmur(id), path: "/")
    whole.remove(page.store)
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
    Task { try? await WKWebsiteDataStore.remove(forIdentifier: page.store) }
  }

  // ── Coming and going ──────────────────────────────────────────────────────

  /// iOS takes a suspended app's listening socket back without saying so, so the relay is never left up while the app sleeps.
  /// It stops when the app has been away a moment, and starts again here. Murmur's page redials by itself.
  func foreground() {
    away = false
    if task != .invalid {
      UIApplication.shared.endBackgroundTask(task)
      task = .invalid
    }
    let origin = listening ? relay.origin : nil
    do {
      try relay.start()
      if !listening { log.info("Listening on \(self.relay.port, privacy: .public) at \(sinceLaunch(), privacy: .public) ms") }
      listening = true
      // A different port is a different address: the pages there are opened afresh.
      if let origin, origin != relay.origin {
        murmur = murmur.map { next($0.kind, $0.path) }
        own = own.map { next($0.kind, $0.path) }
      }
      guardLoopback()
    } catch {
      listening = false
    }
    // Notifications may have been turned on or off in Settings meanwhile.
    NotificationCenter.default.post(name: Notifier.changed, object: nil)
  }

  /// Has the loopback rules made for the relay's address, once per address: found ready from an earlier launch, that's a
  /// moment, and the relay coming up takes longer anyway. Until then no web view is shown, so none loads without them.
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
    Task {
      let rules = await Loopback.prepare(relay: origin)
      guard rulesFor == origin else { return }
      loopbackRules = rules
      // (Should WebKit ever refuse them, the pages still open, and each navigation is still checked.)
      guarded = true
    }
  }

  func background() {
    away = true
    guard task == .invalid else { return }
    // A reply on its way gets the moments iOS allows to finish arriving.
    task = UIApplication.shared.beginBackgroundTask { [weak self] in
      Task { @MainActor in
        guard let self, self.task != .invalid else { return }
        // (Not in the middle of a call: iOS lets an app that's listening run on, and the relay is what the call travels by.)
        if self.listeningIn || Self.held {
          log.info("On a call with the app away: the relay stays up")
        } else {
          self.relay.stop()
          self.carrier.rest()
        }
        UIApplication.shared.endBackgroundTask(self.task)
        self.task = .invalid
      }
    }
  }
}

final class AppDelegate: NSObject, UIApplicationDelegate {
  func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    // Before launching ends, so a tap that launched the app is heard.
    MainActor.assumeIsolated {
      Notifier.shared.start()
      Live.shared.start()
      Working.shared.start()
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

/// The Home Screen's quick action: New chat, with the main agent (as the web app's manifest offers it).
final class SceneDelegate: NSObject, UIWindowSceneDelegate {
  private static func perform(_ item: UIApplicationShortcutItem) -> Bool {
    guard item.type == "new-chat" else { return false }
    Task { @MainActor in AppModel.shared.open("/new") }
    return true
  }

  func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
    if let item = options.shortcutItem { _ = Self.perform(item) }
  }

  func windowScene(_ windowScene: UIWindowScene, performActionFor item: UIApplicationShortcutItem, completionHandler: @escaping (Bool) -> Void) {
    completionHandler(Self.perform(item))
  }
}
