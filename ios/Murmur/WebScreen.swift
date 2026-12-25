// The web view the page lives in, and everything a page asks of the device
// around it: where a link goes, a sign-in in front of Murmur, the microphone,
// a file to save, a tap you can feel.

import MurmurKit
import SafariServices
import SwiftUI
import UIKit
import WebKit

struct WebScreen: UIViewRepresentable {
  @ObservedObject var model: AppModel
  let page: Page

  func makeCoordinator() -> Coordinator { Coordinator(model: model, page: page) }

  func makeUIView(context: Context) -> WKWebView {
    log.debug("Window up at \(sinceLaunch(), privacy: .public) ms")
    let relay = model.relay
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = WKWebsiteDataStore(forIdentifier: page.store)
    configuration.allowsInlineMediaPlayback = true
    // An agent's voice on a call starts by itself, as a phone call's does.
    configuration.mediaTypesRequiringUserActionForPlayback = []
    configuration.applicationNameForUserAgent = "MurmurApp/\(AppModel.version)"
    configuration.defaultWebpagePreferences.preferredContentMode = UIDevice.current.userInterfaceIdiom == .pad ? .recommended : .mobile
    configuration.userContentController.add(Bridge.Handler(context.coordinator), name: Bridge.name)
    // Nothing on another of this device's loopback ports, ever (Loopback.swift). Windows the page opens inherit these.
    if let rules = model.loopbackRules { configuration.userContentController.add(rules) }
    if case .murmur = page.kind, Notifier.shared.available {
      configuration.userContentController.addScriptMessageHandler(Bridge.Replier(context.coordinator), contentWorld: .page, name: Bridge.asking)
    }

    let web = PageView(frame: .zero, configuration: configuration)
    web.bridge = WKUserScript(source: Bridge.script(for: page, model: model, since: model.loading(page), document: context.coordinator.document), injectionTime: .atDocumentStart, forMainFrameOnly: true)
    let background = UIColor(named: "Background")
    web.isOpaque = false
    web.backgroundColor = background
    web.scrollView.backgroundColor = background
    web.underPageBackgroundColor = background
    // The page is laid out edge to edge and minds the safe areas itself, as it does on a Home Screen.
    web.scrollView.contentInsetAdjustmentBehavior = .never
    web.scrollView.bounces = false
    web.scrollView.showsVerticalScrollIndicator = false
    web.scrollView.showsHorizontalScrollIndicator = false
    web.allowsLinkPreview = false
    web.navigationDelegate = context.coordinator
    web.uiDelegate = context.coordinator
    #if DEBUG
      web.isInspectable = true
    #endif
    context.coordinator.observe(web)

    // The relay answers only to its own web view. The way in hands it the cookie that says so, new each launch.
    log.debug("Page asked for at \(sinceLaunch(), privacy: .public) ms")
    web.load(URLRequest(url: relay.entry(to: page.path)))
    return web
  }

  /// The device's text size (Settings › Display & Brightness › Text Size), as the scale the page multiplies its own by
  /// (`--device-text-scale` in src/styles.css): what iOS's own body text does at each size, 17 points being the usual.
  /// It stops at the largest of the everyday sizes, where a phone's width is as narrow as the page is designed for.
  static func textScale(for size: UIContentSizeCategory = UIApplication.shared.preferredContentSizeCategory) -> Double {
    switch size {
    case .extraSmall: 14.0 / 17
    case .small: 15.0 / 17
    case .medium: 16.0 / 17
    case .extraLarge: 19.0 / 17
    case .extraExtraLarge: 21.0 / 17
    case .extraExtraExtraLarge, .accessibilityMedium, .accessibilityLarge, .accessibilityExtraLarge, .accessibilityExtraExtraLarge, .accessibilityExtraExtraExtraLarge: 23.0 / 17
    default: 1
    }
  }

  func updateUIView(_ web: WKWebView, context: Context) {
    context.coordinator.resumeIfNeeded()
    if model.callRequested == page {
      Task { @MainActor [coordinator = context.coordinator] in coordinator.callIfReady() }
    }
    if let going = model.going {
      Task { @MainActor [coordinator = context.coordinator] in coordinator.open(going) }
    }
    // Under a dark screen the window goes dark, for the status bar's sake (AppModel.scheme). The pages keep the look
    // they had: one that follows the device would otherwise turn dark underneath and back again.
    let pinned: UIUserInterfaceStyle =
      model.scheme == .dark && model.theme != .dark
      ? (model.theme == .light ? .light : web.window?.windowScene?.screen.traitCollection.userInterfaceStyle ?? .unspecified) : .unspecified
    if web.overrideUserInterfaceStyle != pinned { web.overrideUserInterfaceStyle = pinned }
  }

  static func dismantleUIView(_ web: WKWebView, coordinator: Coordinator) {
    coordinator.gone()
    web.configuration.userContentController.removeScriptMessageHandler(forName: Bridge.name)
    web.configuration.userContentController.removeScriptMessageHandler(forName: Bridge.asking, contentWorld: .page)
  }

  @MainActor
  final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, @preconcurrency SFSafariViewControllerDelegate {
    private static let externalSchemes: Set<String> = ["mailto", "tel", "sms", "facetime", "facetime-audio"]
    private static let maxTabs = 4

    private let model: AppModel
    private let page: Page
    private var address: NSKeyValueObservation?
    private var microphone: NSKeyValueObservation?
    private var sizes: NSObjectProtocol?
    private var notifications: NSObjectProtocol?
    private(set) var document = UUID().uuidString
    private var reports: Task<Void, Never>?
    private var lastStart: Int64?
    private weak var store: WKHTTPCookieStore?
    private var cookies: CookieChanges?
    private var downloads: [WKDownload: URL] = [:]
    private var retries = 0
    private var terminations: [Date] = []
    private var needsReload = false
    private var asked: AppModel.Going?
    private var lastFrame: UIView?
    private var tabs: [Tab] = []
    /// The page on screen has said it lays itself out by the window's shape.
    private var whole = false
    /// Murmur's page is at a path under /welcome (moved(to:)).
    private var welcoming = false
    private var settled = false
    private var safari: SFSafariViewController?
    private weak var web: WKWebView?

    init(model: AppModel, page: Page) {
      self.model = model
      self.page = page
    }

    deinit {
      if let sizes { NotificationCenter.default.removeObserver(sizes) }
      if let notifications { NotificationCenter.default.removeObserver(notifications) }
    }

    private var relay: Relay { model.relay }
    private var presenter: UIViewController? {
      var top = web?.window?.rootViewController
      while let next = top?.presentedViewController { top = next }
      return top
    }

    private func origin(_ url: URL) -> String? {
      guard let scheme = url.scheme?.lowercased(), let host = url.host?.lowercased() else { return nil }
      let named = host.contains(":") ? "[\(host)]" : host
      let standard = scheme == "https" ? 443 : 80
      return url.port == nil || url.port == standard ? "\(scheme)://\(named)" : "\(scheme)://\(named):\(url.port!)"
    }

    private func isLocal(_ url: URL?) -> Bool { url.flatMap(origin) == relay.origin }

    /// Strict bridge origin check: exact web view, main frame, and exact security origin (never falling back to web.url).
    private func isOwnMessage(_ message: WKScriptMessage) -> Bool {
      guard let web, message.webView === web, message.frameInfo.isMainFrame else { return false }
      let origin = message.frameInfo.securityOrigin
      return "\(origin.protocol.lowercased())://\(origin.host.lowercased()):\(origin.port)" == relay.origin
    }

    /// Sanitizes a download filename to a single safe path component.
    static func safeFilename(_ suggested: String) -> String {
      let clean = (suggested as NSString).lastPathComponent
        .trimmingCharacters(in: .whitespacesAndNewlines)
        .replacingOccurrences(of: "\0", with: "")
      if clean.isEmpty || clean == "." || clean == ".." || clean == "/" { return "download" }
      return clean
    }

    func observe(_ web: WKWebView) {
      self.web = web
      if case .murmur = page.kind {
        NotificationCenter.default.addObserver(self, selector: #selector(leaving), name: UIApplication.willResignActiveNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(returned), name: UIApplication.didBecomeActiveNotification, object: nil)
      }
      // Whose page the window is on, kept in step however it got there.
      address = web.observe(\.url, options: [.new]) { [weak self] web, _ in
        Task { @MainActor in self?.moved(to: web.url) }
      }
      // Whether the page is listening (a call), which the app needs to know when it leaves the screen (AppModel.listeningIn).
      if case .murmur = page.kind {
        microphone = web.observe(\.microphoneCaptureState, options: [.new]) { [weak self] web, _ in
          Task { @MainActor in
            let listening = web.microphoneCaptureState != .none
            if listening { Haptics.shared.allowDuringRecording() }
            guard let self, self.model.listeningIn != listening else { return }
            log.debug("Page \(listening ? "has" : "let go of", privacy: .public) the microphone")
            self.model.listeningIn = listening
          }
        }
      }
      sizes = NotificationCenter.default.addObserver(forName: UIContentSizeCategory.didChangeNotification, object: nil, queue: .main) { [weak web] _ in
        MainActor.assumeIsolated {
          // (Said as a resize too: what was measured at the old size is measured again.)
          web?.evaluateJavaScript(Bridge.only("document.documentElement.style.setProperty('--device-text-scale', '\(String(format: "%.3f", WebScreen.textScale()))'); dispatchEvent(new Event('resize'))"))
        }
      }
      // What the device says about notifications may have changed (the app came back to the front, the question was answered):
      // Murmur's page looks again.
      if case .murmur = page.kind, Notifier.shared.available {
        notifications = NotificationCenter.default.addObserver(forName: Notifier.changed, object: nil, queue: .main) { [weak web] _ in
          MainActor.assumeIsolated { web?.evaluateJavaScript(Bridge.only("dispatchEvent(new Event('murmur:notifications'))")) }
        }
      }
      #if DEBUG
        // While developing: `notifyutil -p com.umbrel.murmur.debug.eval` in the Simulator runs the script at tmp/eval.js in
        // the app's folder on Murmur's page, and writes what it gave back to tmp/eval.out. For checks that need the page driven.
        // `com.umbrel.murmur.debug.eval.own` does the same on the app's own page, with tmp/eval-own.js (a function's body,
        // which may await and returns its answer) and tmp/eval-own.out.
        DebugEval.watch(web, own: page.kind == .shell)
      #endif
      if case .murmur(let id) = page.kind {
        let observer = CookieChanges(id)
        cookies = observer
        store = web.configuration.websiteDataStore.httpCookieStore
        store?.add(observer)
      }
    }

    private final class CookieChanges: NSObject, WKHTTPCookieStoreObserver {
      let id: String
      init(_ id: String) { self.id = id }

      func cookiesDidChange(in cookieStore: WKHTTPCookieStore) {
        Task { @MainActor [id] in _ = await Working.shared.identity(id) }
      }
    }

    // Keep the rendered view in memory for this trip away only. If WebKit loses the page,
    // it can still fill the window until the replacement has drawn its first frame.
    @objc private func leaving() {
      guard let web, isLocal(web.url), page == model.murmur, !model.covered, model.own == nil, lastFrame?.superview == nil else { return }
      lastFrame = web.snapshotView(afterScreenUpdates: false)
    }

    @objc private func returned() {
      resumeIfNeeded()
      callIfReady()
      // A termination that happened during suspension can be delivered just after activation.
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in
        guard UIApplication.shared.applicationState == .active, self?.lastFrame?.superview == nil else { return }
        self?.lastFrame = nil
      }
    }

    private func clearFrame() {
      lastFrame?.removeFromSuperview()
      lastFrame = nil
    }

    private func leave() {
      settled = false
      reports?.cancel()
      reports = nil
      Live.shared.leave(document)
      document = UUID().uuidString
      lastStart = nil
    }

    func owns(_ owner: String, _ lifetime: String, _ since: Int64) -> Bool {
      document == lifetime && page == model.murmur && page.kind == .murmur(owner) &&
        lastStart == since && relay.server?.id == owner && isLocal(web?.url)
    }

    func send(_ detail: [String: Any]) {
      guard let data = try? JSONSerialization.data(withJSONObject: detail),
        let json = String(data: data, encoding: .utf8) else { return }
      web?.evaluateJavaScript(Bridge.only("""
        if (window.murmurNative?.documentID === '\(document)')
          dispatchEvent(new CustomEvent('murmur:call', { detail: \(json) }))
        """))
    }

    // Cold launch and coming back to a running app can reach these two points in either order.
    func callIfReady() {
      guard model.callRequested == page, page == model.murmur, model.own == nil,
        UIApplication.shared.applicationState == .active, model.listening, !model.covered else { return }
      if welcoming || model.elsewhere != nil {
        model.callRequested = nil
        return
      }
      guard settled, let web, isLocal(web.url), let id = relay.server?.id, page.kind == .murmur(id) else { return }
      model.callRequested = nil
      web.evaluateJavaScript(Bridge.only("""
        if (window.murmurNative?.documentID === '\(document)' &&
            dispatchEvent(new Event('murmur:call-agent', { cancelable: true })))
          alert('Update your Murmur to call from Shortcuts.')
        """))
    }

    /// Murmur's page goes to a place by itself (`murmur:open`), if it can: not while it's loading, nor one from before it knew how.
    func open(_ going: AppModel.Going) {
      guard going != asked, page == model.murmur, let web else { return }
      asked = going
      // (A page whose process has gone fails to answer, and one that has gone quiet never does.)
      web.evaluateJavaScript(Bridge.open(going.path)) { [weak self] did, _ in self?.model.went(going, did as? Bool == true) }
      DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in self?.model.went(going, false) }
    }

    func releaseCapture() {
      guard let web else { return }
      web.setMicrophoneCaptureState(.none, completionHandler: nil)
      web.pauseAllMediaPlayback(completionHandler: nil)
      web.reload()
    }

    private func moved(to url: URL?) {
      // Only Murmur's page ever leaves for someone else's (a sign-in in front of it). The app's own page never does.
      guard case .murmur = page.kind, let url, url.scheme == "http" || url.scheme == "https" else { return }
      // Which chat the person is looking at, for an agent's activity whose turn ends under their eyes (Working.swift).
      Working.shared.looking = isLocal(url) ? url.path(percentEncoded: true) : nil
      if isLocal(url), page == model.murmur { page.remember(url.path(percentEncoded: true)) }
      let host = isLocal(url) ? nil : url.host
      if model.elsewhere != host {
        model.elsewhere = host
        model.elsewhereSecure = url.scheme == "https"
      }
      // Murmur's greeting and first-run steps (under /welcome) are no moment for the system's question about notifications.
      let welcome = isLocal(url) && (url.path == "/welcome" || url.path.hasPrefix("/welcome/"))
      if (welcome || host != nil), model.callRequested == page { model.callRequested = nil }
      if welcome != welcoming {
        welcoming = welcome
        Notifier.shared.hold(welcome, for: self)
      }
    }

    /// The window is going: whatever it held up isn't held up by it any more.
    func gone() {
      if let cookies { store?.remove(cookies) }
      for tab in tabs { tab.close() }
      tabs.removeAll()
      if welcoming { Notifier.shared.hold(false, for: self) }
      welcoming = false
      model.chrome(dark: false, on: page)
      if case .murmur = page.kind {
        model.listeningIn = false
        Working.shared.looking = nil
        leave()
      }
    }

    // ── What the page says ──────────────────────────────────────────────────

    func received(_ message: WKScriptMessage) {
      // Only Murmur's own page, in the window itself, has the bridge.
      guard isOwnMessage(message),
        let body = message.body as? [String: Any], let type = body["type"] as? String
      else { return }
      switch type {
      case "ready":
        log.debug("Page drew at \(sinceLaunch(), privacy: .public) ms")
        clearFrame()
        // A Murmur from before it knew a window's shape keeps to the safe area's sides, as a page in Safari does.
        if !whole { model.whole.remove(page.store) }
        model.shown(page, painted: true)
      case "whole":
        whole = true
        model.whole.insert(page.store)
        // A Murmur that knows this app says when it has settled: it isn't asked for want of that (Notifications.swift).
        if case .murmur = page.kind { Notifier.shared.knows() }
      case "look":
        // Murmur's own page says how it looks. The app's own page was told, and doesn't say.
        guard case .murmur = page.kind, let look = body["value"] as? [String: String] else { break }
        model.look = look
      case "haptic":
        // A tap you can feel, by what it means (Haptics.swift).
        Haptics.shared.play(body["kind"] as? String ?? "")
      case "call", "callResult", "working":
        guard case .murmur(let id) = page.kind, model.murmur == page, relay.server?.id == id,
          let lifetime = body["document"] as? String, lifetime == document else { break }
        let now = body["now"]
        if type == "callResult" {
          Live.shared.result(now, from: self)
          break
        }
        if type == "call", let report = now as? [String: Any], let start = report["since"] as? Int64 {
          lastStart = start
        }
        let previous = reports
        let generation = relay.generation(id)
        reports = Task { [weak self] in
          await previous?.value
          guard !Task.isCancelled, let owner = await Working.shared.identity(id),
            let self, self.document == lifetime, self.page == self.model.murmur,
            self.relay.server?.id == id, owner.generation == generation else { return }
          if type == "call" { Live.shared.page(now, from: self, owner: owner) }
          else { Working.shared.page(now, owner: owner, lifetime: lifetime) }
        }
      case "searching":
        (web as? PageView)?.searching = body["value"] as? Bool == true
      case "chrome":
        // A screen that's dark whatever the theme (the scanner): the status bar is as for a dark screen while it's up.
        model.chrome(dark: body["value"] as? String == "dark", on: page)
      case "settled":
        // Murmur itself is on the screen, past its loading mark and its welcome: the moment for the device's questions.
        guard case .murmur = page.kind, body["document"] as? String == document else { break }
        settled = true
        callIfReady()
        Notifier.shared.settled()
      case "settings":
        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
      case "update":
        // The App Store's page for this app, where it's updated.
        if let url = Bridge.store { UIApplication.shared.open(url) }
      case "rate":
        // The App Store's own question, or its page when the question doesn't come (Review.swift). The page is told either way.
        guard case .murmur = page.kind, Bridge.store != nil, let web = message.webView, let scene = web.window?.windowScene else { break }
        Review.ask(in: scene) { [weak web] in
          web?.evaluateJavaScript(Bridge.only("dispatchEvent(new Event('murmur:rate'))"))
        }
      default:
        break
      }
    }

    /// What the page asks and waits on (the bridge's `notifications`): its promise resolves to the answer.
    func asked(_ message: WKScriptMessage) async -> (Any?, String?) {
      guard case .murmur(let id) = page.kind, isOwnMessage(message),
        let body = message.body as? [String: Any], body["type"] as? String == "notifications", let call = body["call"] as? String
      else { return (nil, "Not Murmur's own page") }
      return (await Notifier.shared.answer(call, key: body["key"] as? String, for: id), nil)
    }

    // ── Where a page may go ─────────────────────────────────────────────────

    func webView(_ web: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
      guard let url = action.request.url else { return decisionHandler(.cancel) }
      // Another of this device's loopback ports, in any frame: never (Loopback.swift), before anything else.
      if !AppModel.loopbackOpen, !Loopback.allowed(url, relay: relay.origin) {
        log.info("Refused a page at another loopback address")
        return decisionHandler(.cancel)
      }
      if action.shouldPerformDownload { return decisionHandler(.download) }
      // A frame inside the page (something an agent made) goes where it likes.
      guard action.targetFrame?.isMainFrame == true else { return decisionHandler(.allow) }

      guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else {
        let raw = url.scheme?.lowercased() ?? ""
        if ["about", "blob", "data"].contains(raw) { return decisionHandler(.allow) }
        // Only explicit user-tapped links with allowlisted communication schemes may leave to another app.
        if action.navigationType == .linkActivated, Self.externalSchemes.contains(raw) {
          UIApplication.shared.open(url)
        }
        return decisionHandler(.cancel)
      }
      let rest = url.path + (url.query.map { "?\($0)" } ?? "") + (url.fragment.map { "#\($0)" } ?? "")

      if isLocal(url) {
        // The way in (Relay.entry) belongs to whichever page is being opened.
        if url.path == "/__app/enter" {
          began(web)
          return decisionHandler(.allow)
        }
        // The app's own page and the person's Murmur each have a web view of their own. Going from one to the other swaps them.
        let own = url.path == "/__app" || url.path.hasPrefix("/__app/")
        switch (page.kind, own) {
        case (.murmur, true):
          model.showOwn(at: rest)
          return decisionHandler(.cancel)
        case (.shell, false) where relay.server != nil:
          model.leaveOwn(to: rest)
          return decisionHandler(.cancel)
        default:
          // (A place further down the page it's on is no new page.)
          let within = action.navigationType != .reload && url.fragment != nil && web.url.map { $0.path == url.path && $0.query == url.query } == true
          if !within { began(web) }
          return decisionHandler(.allow)
        }
      }

      // A link someone tapped leaves the app's window; a page sending them on (a sign-in on its way through) stays in it.
      if action.navigationType == .linkActivated {
        open(url)
        return decisionHandler(.cancel)
      }
      decisionHandler(.allow)
    }

    /// Murmur's page is about to load here: the first time, again, or sent on by itself. It's told when the wait for it
    /// began, so its own splash carries on from the mark the app has been drawing over it (MurmurApp's Cover).
    private func began(_ web: WKWebView) {
      guard case .murmur = page.kind, let web = web as? PageView else { return }
      leave()
      web.bridge = WKUserScript(source: Bridge.script(for: page, model: model, since: model.loading(page), document: document), injectionTime: .atDocumentStart, forMainFrameOnly: true)
    }

    func webView(_ web: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
      let attached = ((response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition") ?? "").lowercased().hasPrefix("attachment")
      decisionHandler(response.isForMainFrame && (attached || !response.canShowMIMEType) ? .download : .allow)
    }

    /// A new tab or window. There are none here: what it's sent to opens over the app, in Safari's own view.
    /// The page still gets a window to hold (a sign-in is often opened empty at the tap and sent on its way a moment later,
    /// and the page that opened it asks whether it's still there), so it's a web view nobody sees, kept until that view is closed.
    func webView(_ web: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
      if let url = action.request.url, let scheme = url.scheme?.lowercased(), !["http", "https", "about"].contains(scheme) {
        if action.navigationType == .linkActivated, Self.externalSchemes.contains(scheme) {
          UIApplication.shared.open(url)
        }
        return nil
      }
      while tabs.count >= Self.maxTabs {
        tabs.removeFirst().close()
      }
      // Where it's going comes to the window itself next, as its first navigation, and opens from there (Tab).
      let tab = Tab(configuration: configuration) { [weak self] url in self?.open(url) }
      tabs.append(tab)
      return tab.web
    }

    func webViewDidClose(_ web: WKWebView) {
      if let index = tabs.firstIndex(where: { $0.web === web }) {
        tabs.remove(at: index).close()
      }
    }

    private func open(_ url: URL) {
      guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
        let host = url.host, !host.isEmpty
      else { return }
      let show = { [weak self] in
        guard let self, let presenter = self.presenter,
          presenter.presentedViewController == nil,
          !presenter.isBeingDismissed,
          !presenter.isBeingPresented
        else { return }
        let view = SFSafariViewController(url: url)
        view.dismissButtonStyle = .done
        view.delegate = self
        self.safari = view
        presenter.present(view, animated: true)
      }
      // One view at a time: a window sent on to its next page takes the place of the one that's up, once that has gone.
      if let safari, safari.presentingViewController != nil {
        self.safari = nil
        safari.dismiss(animated: false, completion: show)
      } else {
        show()
      }
    }

    /// Closed by the person: the windows the page was holding are gone too, which is how the page knows.
    func safariViewControllerDidFinish(_ controller: SFSafariViewController) {
      safari = nil
      for tab in tabs { tab.close() }
      tabs.removeAll()
    }

    func webView(_ web: WKWebView, didCommit navigation: WKNavigation!) {
      log.debug("Page answered at \(sinceLaunch(), privacy: .public) ms")
      whole = false
      model.answered(page)
    }

    func webView(_ web: WKWebView, didFinish navigation: WKNavigation!) {
      log.debug("Page loaded at \(sinceLaunch(), privacy: .public) ms")
      // Entry always redirects. If a slow launch outlived the way in, try once with a fresh one.
      if retries == 0, isLocal(web.url), web.url?.path == "/__app/enter" {
        retries += 1
        web.load(URLRequest(url: relay.entry(to: page.lastPath)))
        return
      }
      retries = 0
      // A page that isn't Murmur's app at all (it has no #root: something else answered, or an error did) never says it
      // has drawn: a moment after loading is the next best thing. Murmur's own says so itself, when it has painted, and
      // loading is well before that on a slow day: lifting the colour then would show the page still empty.
      // Someone else's page (a sign-in in front of Murmur) is there once it has loaded: the colour lifts then, not when
      // the window set off for it.
      if !isLocal(web.url) {
        clearFrame()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in self?.model.uncover() }
        return
      }
      web.evaluateJavaScript("!!document.getElementById('root')") { [weak self] root, _ in
        guard (root as? Bool) != true else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) {
          MainActor.assumeIsolated {
            guard let self else { return }
            self.clearFrame()
            self.model.shown(self.page)
          }
        }
      }
    }

    func webView(_ web: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
      // The relay may be a beat behind the window on the way back from the background.
      guard (error as NSError).code != NSURLErrorCancelled else { return }
      guard web.url == nil || isLocal(web.url), retries < 5 else { return clearFrame() }
      retries += 1
      let address = web.url.flatMap { $0.path == "/__app/enter" ? nil : $0 } ?? relay.entry(to: page.lastPath)
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.3 * Double(retries)) { [weak web] in
        web?.load(URLRequest(url: address))
      }
    }

    /// iOS ended the page's process while the app was away. The page opens again where it was,
    /// bounded so a crashing page doesn't reload forever.
    func webViewWebContentProcessDidTerminate(_ web: WKWebView) {
      if case .murmur = page.kind {
        model.listeningIn = false
        Working.shared.looking = nil
        leave()
      }
      let now = Date()
      terminations = terminations.filter { now.timeIntervalSince($0) < 30 }
      guard terminations.count < 3 else {
        log.error("Web content process terminated repeatedly; stopping automatic reload")
        clearFrame()
        model.uncover()
        return
      }
      terminations.append(now)
      if let frame = lastFrame, model.elsewhere == nil {
        frame.frame = web.bounds
        frame.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        frame.isUserInteractionEnabled = false
        web.addSubview(frame)
      }
      let delay = terminations.count == 1 ? 0.0 : Double(terminations.count - 1)
      DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
        self?.needsReload = true
        self?.resumeIfNeeded()
      }
    }

    // The page may have gone while its relay was asleep. Wait for the same address to be listening again.
    func resumeIfNeeded() {
      guard needsReload, model.listening, UIApplication.shared.applicationState == .active, let web else { return }
      needsReload = false
      if let url = web.url, !isLocal(url) {
        web.reload()
      } else if let url = web.url, url.path != "/__app/enter" {
        web.load(URLRequest(url: url))
      } else {
        web.load(URLRequest(url: relay.entry(to: page.lastPath)))
      }
    }

    // ── What the page asks for ──────────────────────────────────────────────

    func webView(_ web: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
      // Only from the window's own page at the relay's address, and iOS has asked the person: once is enough. Murmur's
      // page has the microphone (a call, a message spoken); the app's own page has the camera (scanning a code). Neither
      // has the other's.
      let here = "\(origin.protocol.lowercased())://\(origin.host.lowercased()):\(origin.port)" == relay.origin && frame.isMainFrame
      let what = type == .microphone ? "microphone" : type == .camera ? "camera" : "camera and microphone"
      let granted: Bool
      switch (page.kind, type) {
      case (.murmur, .microphone), (.shell, .camera): granted = here
      default: granted = false
      }
      let whose = page.kind == .shell ? "The app's own page" : "Murmur's page"
      log.debug("\(whose, privacy: .public) asked for the \(what, privacy: .public): \(granted ? "granted" : "refused", privacy: .public)")
      decisionHandler(granted ? .grant : .deny)
    }

    private func alertTitle(for frame: WKFrameInfo) -> String? {
      let host = frame.securityOrigin.host
      return host.isEmpty ? nil : host
    }

    func webView(_ web: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
      let alert = UIAlertController(title: alertTitle(for: frame), message: message, preferredStyle: .alert)
      alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
      present(alert, else: completionHandler)
    }

    func webView(_ web: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
      let alert = UIAlertController(title: alertTitle(for: frame), message: message, preferredStyle: .alert)
      alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
      alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
      present(alert) { completionHandler(false) }
    }

    private func present(_ alert: UIAlertController, else fallback: () -> Void) {
      guard let presenter,
        presenter.presentedViewController == nil,
        !presenter.isBeingDismissed,
        !presenter.isBeingPresented
      else { return fallback() }
      presenter.present(alert, animated: true)
    }

    // ── A file to save ──────────────────────────────────────────────────────

    func webView(_ web: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
      download.delegate = self
    }

    func webView(_ web: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
      download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
      let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
      try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      let file = folder.appendingPathComponent(Self.safeFilename(suggestedFilename))
      downloads[download] = file
      completionHandler(file)
    }

    func downloadDidFinish(_ download: WKDownload) {
      guard let file = downloads.removeValue(forKey: download) else { return }
      let cleanup = { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
      guard let presenter,
        presenter.presentedViewController == nil,
        !presenter.isBeingDismissed,
        !presenter.isBeingPresented,
        let web
      else {
        cleanup()
        return
      }
      // The share sheet: Save to Files, AirDrop, another app.
      let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
      sheet.popoverPresentationController?.sourceView = web
      sheet.popoverPresentationController?.sourceRect = CGRect(x: web.bounds.midX, y: web.bounds.maxY - 80, width: 1, height: 1)
      sheet.completionWithItemsHandler = { _, _, _, _ in cleanup() }
      presenter.present(sheet, animated: true)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
      if let file = downloads.removeValue(forKey: download) { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
    }
  }
}

// ── The bridge ──────────────────────────────────────────────────────────────

/// `window.murmurNative`: all the page can ask of the app (src/lib/native.ts is the page's side).
/// It only ever grows, and the page feature-detects each part, since the app and a person's Murmur update on their own schedules.
enum Bridge {
  /// Where this app is updated: its page in the App Store, once it has one (Info.plist's MurmurAppStoreID, the number in
  /// its address there). Without it the page is never offered a way to an update.
  static let store: URL? = {
    guard let id = Bundle.main.object(forInfoDictionaryKey: "MurmurAppStoreID") as? String, !id.isEmpty, id.allSatisfy(\.isNumber) else { return nil }
    return URL(string: "itms-apps://apps.apple.com/app/id\(id)")
  }()

  static let name = "murmur"
  /// The part of the bridge that answers: a call's promise resolves to what the app says.
  static let asking = "murmurAsk"

  private static func quoted(_ value: String?) -> String {
    guard let value, let data = try? JSONSerialization.data(withJSONObject: [value]), let text = String(data: data, encoding: .utf8) else { return "undefined" }
    return String(text.dropFirst().dropLast())
  }

  /// A script that runs on Murmur's page (or the app's own) alone, never on a page from elsewhere that the window is on for a while.
  @MainActor
  static func only(_ script: String) -> String {
    "if (location.origin === \(quoted(AppModel.shared.relay.origin))) { \(script) }"
  }

  /// A place for Murmur's page to go to by itself. True when it does: only a page that knows how takes the event.
  @MainActor
  static func open(_ path: String) -> String {
    only("!dispatchEvent(new CustomEvent('murmur:open', { detail: \(quoted(path)), cancelable: true }))")
  }

  /// Runs before the page's own scripts, on Murmur's page (or the app's own) alone.
  @MainActor
  static func script(for page: Page, model: AppModel, since: Date, document: String) -> String {
    let relay = model.relay
    var address: String?
    var covered = ""
    var look: [String: String] = [:]
    var notifications = ""
    var call = ""
    var working = ""
    var camera = ""
    var settled = ""
    var rate = ""
    switch page.kind {
    case .murmur:
      // A rating can be asked for (Review.swift) once the app has a page in the App Store to fall back on.
      if Bridge.store != nil { rate = "rate: () => post({ type: 'rate' })," }
      // The clock the launch colour's mark rises by, which the page's own splash keeps (src/ui/splash.tsx).
      covered = "coveredSince: \(Int(since.timeIntervalSince1970 * 1000)),"
      // The call in the Dynamic Island and on the Lock Screen (Live.swift).
      call = """
        call: (now) => post({ type: 'call', document: documentID, now: now ? JSON.parse(JSON.stringify(now)) : null }),
        callResult: (now) => post({ type: 'callResult', document: documentID, now: JSON.parse(JSON.stringify(now)) }),
        """
      // Murmur itself is on the screen (Notifications.swift asks then).
      settled = "settled: () => post({ type: 'settled', document: documentID }),"
      // An agent at work there too (Working.swift): only in a build with a forwarder, since off the screen only a push moves it.
      if Working.shared.available {
        working = "working: (now) => post({ type: 'working', document: documentID, now: Array.isArray(now) ? JSON.parse(JSON.stringify(now)) : null }),"
      }
      // Only in a build with a forwarder to sign up at: without it the page offers nothing, as in an older app.
      if Notifier.shared.available {
        notifications = """
          notifications: Object.freeze({
            permission: () => ask({ type: 'notifications', call: 'permission' }),
            request: () => ask({ type: 'notifications', call: 'request' }),
            subscribe: (key) => ask({ type: 'notifications', call: 'subscribe', key: String(key) }),
          }),
          """
      }
      // Where its person opens it in a browser, as Murmur itself said when it let this device in. Nothing when it couldn't say.
      address = relay.server?.address
    case .shell:
      // The app's own page has storage of its own, so it's told how Murmur looks.
      look = model.look
      // It may use the camera, to scan the code a Murmur shows (Info.plist says why; the permission callback grants it).
      camera = "camera: true,"
    }
    return """
    (() => {
      if (location.origin !== \(quoted(relay.origin))) return
      const documentID = \(quoted(document))
      const post = (message) => { try { window.webkit.messageHandlers.\(name).postMessage(message) } catch {} }
      const ask = (message) => window.webkit.messageHandlers.\(asking).postMessage(message)
      Object.defineProperty(window, 'murmurNative', {
        value: Object.freeze({
          platform: 'ios', documentID,
          version: \(quoted(AppModel.version)),
          haptic: (kind) => post({ type: 'haptic', kind: String(kind) }),
          openSettings: () => post({ type: 'settings' }),
          \(Bridge.store == nil ? "" : "update: () => post({ type: 'update' }),")
          \(rate)
          whole: () => post({ type: 'whole' }),
          address: \(quoted(address)),
          \(covered)
          \(call)
          \(settled)
          \(working)
          \(camera)
          anywhere: Object.freeze({ id: \(quoted(model.carrier.id)) }),
          \(notifications)
        }),
      })
      // A Murmur from before it knew this app takes it for one opened from the Home Screen, which is how it should behave.
      try { Object.defineProperty(navigator, 'standalone', { value: true }) } catch {}

      // Remember which keyboard came up, even if the field goes away as the phone unfolds.
      let searching = false
      addEventListener('focusin', (event) => {
        const next = event.target instanceof HTMLInputElement && event.target.hasAttribute('data-chat-search')
        if (next === searching) return
        searching = next
        post({ type: 'searching', value: next })
      })

      // <html data-native="ios"> and the device's text size before the first paint. Then how the page looks, as it changes
      // (Settings › Appearance): the status bar and the keyboard are the page's colour too, and the app's own page matches.
      const told = { theme: \(quoted(look["theme"])), textSize: \(quoted(look["textSize"])) }
      const look = () => post({ type: 'look', value: { theme: document.documentElement.dataset.theme || 'system', textSize: document.documentElement.dataset.textSize || 'default' } })
      const start = () => {
        const html = document.documentElement
        html.dataset.native = 'ios'
        html.style.setProperty('--device-text-scale', '\(String(format: "%.3f", WebScreen.textScale()))')
        if (told.theme === 'light' || told.theme === 'dark') html.dataset.theme = told.theme
        if (told.textSize && told.textSize !== 'default') html.dataset.textSize = told.textSize
        look()
        new MutationObserver(look).observe(html, { attributes: true, attributeFilter: ['data-theme', 'data-text-size'] })
        // A screen that's dark whatever the theme (the scanner) says so with data-chrome="dark", and the status bar follows.
        // (Said once at the start too: a page loaded afresh has none, whatever the one before it had.)
        let chromeNow
        const chrome = () => {
          const now = html.dataset.chrome || null
          if (now === chromeNow) return
          chromeNow = now
          post({ type: 'chrome', value: now })
        }
        chrome()
        new MutationObserver(chrome).observe(html, { attributes: true, attributeFilter: ['data-chrome'] })
      }
      if (document.documentElement) start()
      else {
        const waiting = new MutationObserver(() => {
          if (!document.documentElement) return
          waiting.disconnect()
          start()
        })
        waiting.observe(document, { childList: true })
      }

      // A screen of an app isn't a document to pinch and zoom. Its words follow the device's text size instead (WebScreen.textScale).
      addEventListener('DOMContentLoaded', () => {
        const viewport = document.querySelector('meta[name="viewport"]')
        if (viewport && !/user-scalable/.test(viewport.content)) viewport.content += ', user-scalable=no'
      })

      // The page has drawn its first screen: the launch colour can lift. Something in #root isn't yet something on the
      // screen: WebKit holds a new page back until it has enough to show, and a loading screen that's one small mark is
      // not enough for a while. So it's the page's first paint of anything real that says so (a mark, some words), and a
      // page whose WebKit doesn't tell is taken at its word once it's in #root. (One that never paints is shown anyway,
      // after a few seconds: AppModel.unstick.)
      const drawn = () => (document.getElementById('root')?.childElementCount ?? 0) > 0
      let mounted = false
      let painted = false
      let said = false
      const ready = () => {
        if (!mounted || !painted || said) return
        said = true
        requestAnimationFrame(() => requestAnimationFrame(() => post({ type: 'ready' })))
      }
      try {
        if (!PerformanceObserver.supportedEntryTypes.includes('paint')) throw new Error('no paint timing')
        new PerformanceObserver((list, observer) => {
          if (!list.getEntries().some((entry) => entry.name === 'first-contentful-paint')) return
          observer.disconnect()
          painted = true
          ready()
        }).observe({ type: 'paint', buffered: true })
      } catch {
        painted = true
      }
      addEventListener('DOMContentLoaded', () => {
        const look = () => {
          if (!drawn()) return false
          mounted = true
          ready()
          return true
        }
        if (look()) return
        const waiting = new MutationObserver(() => {
          if (look()) waiting.disconnect()
        })
        waiting.observe(document.body, { childList: true, subtree: true })
      })
    })()
    """
  }

  /// Passes on what the page asks and waits on, the same way.
  final class Replier: NSObject, WKScriptMessageHandlerWithReply {
    private weak var coordinator: WebScreen.Coordinator?

    init(_ coordinator: WebScreen.Coordinator) {
      self.coordinator = coordinator
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
      MainActor.assumeIsolated {
        guard let coordinator else { return replyHandler(nil, "Gone") }
        Task { @MainActor in
          let (answer, error) = await coordinator.asked(message)
          replyHandler(answer, error)
        }
      }
    }
  }

  /// Passes the page's messages on without the web view holding on to its coordinator.
  final class Handler: NSObject, WKScriptMessageHandler {
    private weak var coordinator: WebScreen.Coordinator?

    init(_ coordinator: WebScreen.Coordinator) {
      self.coordinator = coordinator
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
      MainActor.assumeIsolated { coordinator?.received(message) }
    }
  }
}

// ── A window the page opened ────────────────────────────────────────────────

/// A window the page holds and nobody sees: wherever it's sent goes to Safari's own view over the app instead.
@MainActor
final class Tab: NSObject, WKNavigationDelegate {
  let web: WKWebView
  private let open: (URL) -> Void

  init(configuration: WKWebViewConfiguration, open: @escaping (URL) -> Void) {
    web = WKWebView(frame: .zero, configuration: configuration)
    self.open = open
    super.init()
    web.navigationDelegate = self
  }

  func close() {
    web.stopLoading()
    web.navigationDelegate = nil
  }

  func webView(_ web: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    guard let url = action.request.url else { return decisionHandler(.cancel) }
    // Only the empty about:blank page it starts as, or http(s) destinations opened in Safari's view.
    if url.absoluteString.lowercased() == "about:blank" {
      return decisionHandler(.allow)
    }
    guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
      let host = url.host, !host.isEmpty
    else {
      return decisionHandler(.cancel)
    }
    // Nor from here to another of this device's loopback ports (Loopback.swift).
    if !AppModel.loopbackOpen, !Loopback.allowed(url, relay: AppModel.shared.relay.origin) { return decisionHandler(.cancel) }
    open(url)
    decisionHandler(.cancel)
  }
}

#if DEBUG
  /// See `observe(_:)`.
  @MainActor
  enum DebugEval {
    private static weak var web: WKWebView?
    private static weak var ownWeb: WKWebView?
    private static var watching = false
    private static var watchingOwn = false

    static func watch(_ web: WKWebView, own: Bool = false) {
      if own { ownWeb = web } else { self.web = web }
      guard !(own ? watchingOwn : watching) else { return }
      if own { watchingOwn = true } else { watching = true }
      if own {
        CFNotificationCenterAddObserver(
          CFNotificationCenterGetDarwinNotifyCenter(), nil,
          { _, _, _, _, _ in Task { @MainActor in DebugEval.runOwn() } },
          "com.umbrel.murmur.debug.eval.own" as CFString, nil, .deliverImmediately)
      } else {
        CFNotificationCenterAddObserver(
          CFNotificationCenterGetDarwinNotifyCenter(), nil,
          { _, _, _, _, _ in Task { @MainActor in DebugEval.run() } },
          "com.umbrel.murmur.debug.eval" as CFString, nil, .deliverImmediately)
      }
    }

    private static func run() {
      let folder = FileManager.default.temporaryDirectory
      guard let web, let script = try? String(contentsOf: folder.appendingPathComponent("eval.js"), encoding: .utf8) else { return }
      web.evaluateJavaScript(script) { result, error in
        let said = error.map { "error: \($0)" } ?? String(describing: result ?? "undefined")
        try? said.write(to: folder.appendingPathComponent("eval.out"), atomically: true, encoding: .utf8)
      }
    }

    private static func runOwn() {
      let folder = FileManager.default.temporaryDirectory
      guard let ownWeb, let script = try? String(contentsOf: folder.appendingPathComponent("eval-own.js"), encoding: .utf8) else { return }
      ownWeb.callAsyncJavaScript(script, arguments: [:], in: nil, in: .page) { result in
        let said: String
        switch result {
        case .success(let value): said = String(describing: value)
        case .failure(let error): said = "error: \(error)"
        }
        try? said.write(to: folder.appendingPathComponent("eval-own.out"), atomically: true, encoding: .utf8)
      }
    }
  }
#endif
