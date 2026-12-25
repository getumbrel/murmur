// Murmur for iPhone and iPad.
//
// The app is a window onto the person's own Murmur: the same web app their
// server serves in a browser, shown in a web view at a local address that the
// relay (MurmurKit) puts it on. This file is the window. docs/IOS.md has the
// whole arrangement.

import SwiftUI

@main
struct MurmurApp: App {
  @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
  @StateObject private var model = AppModel.shared
  @Environment(\.scenePhase) private var phase

  init() {
    _ = launched
  }

  var body: some Scene {
    WindowGroup {
      Window()
        .environmentObject(model)
        .preferredColorScheme(model.scheme)
        .onOpenURL { url in
          // A tap on an agent's activity opens its chat (Working.swift); anything else is a code from a Murmur's Settings.
          // Leave the current page in place so returning to a call never reloads it.
          if url.scheme == "murmur", url.host == "call" { return }
          if let destination = Working.destination(for: url) {
            model.open(destination.place, in: destination.murmurId)
          } else {
            model.take(code: url)
          }
        }
        .onChange(of: phase) { _, phase in
          switch phase {
          case .active:
            model.foreground()
            Working.shared.foreground()
            model.caughtUp()
          case .background:
            model.background()
            Working.shared.background()
          default: break
          }
        }
    }
  }
}

/// A page moved down by a part of its height, and in nobody's way there. Its layout doesn't know: it keeps the place,
/// and the safe area, it has when it's up. (Laid out by where it is on the way, everything on it jumped as it came to rest.)
private struct Down: ViewModifier {
  var part: CGFloat

  func body(content: Content) -> some View {
    content.modifier(Shift(part: part).ignoredByLayout()).allowsHitTesting(part == 0)
  }

  private struct Shift: GeometryEffect {
    var part: CGFloat
    var animatableData: CGFloat {
      get { part }
      set { part = newValue }
    }

    func effectValue(size: CGSize) -> ProjectionTransform {
      ProjectionTransform(CGAffineTransform(translationX: 0, y: size.height * part))
    }
  }
}

/// A page fading away, and in nobody's way meanwhile.
private struct Faded: ViewModifier {
  var out: Bool

  func body(content: Content) -> some View {
    content.opacity(out ? 0 : 1).allowsHitTesting(!out)
  }
}

private struct Window: View {
  @EnvironmentObject private var model: AppModel
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    let up = model.ownUp
    let still = reduceMotion
    ZStack {
      Color("Background").ignoresSafeArea()
      // The relay sleeps in the background. Leave the pages themselves exactly as they were.
      if model.guarded && model.startError == nil {
        // Each page is a web view of its own, with storage of its own: a different Murmur is a different one.
        if let murmur = model.murmur {
          WebScreen(model: model, page: murmur)
            .id(murmur)
            .ignoresSafeArea(.container, edges: model.elsewhere != nil ? .bottom : model.whole.contains(murmur.store) ? .all : .vertical)
            .ignoresSafeArea(.keyboard)
            .safeAreaInset(edge: .top, spacing: 0) {
              if let host = model.elsewhere { ElsewhereBar(host: host, secure: model.elsewhereSecure) { model.showOwn() } }
            }
        }
        // The app's own page comes up over Murmur and goes back down, leaving Murmur where it was.
        if let own = model.own {
          WebScreen(model: model, page: own)
            .id(own)
            // Over Murmur it rises once it has drawn, and goes back down. To a Murmur just chosen on it, it gives way
            // (and is simply gone if the launch colour is over it by then). With Reduce Motion it fades in and out instead.
            .modifier(Down(part: up || still ? 0 : 1))
            .ignoresSafeArea(.container, edges: model.whole.contains(own.store) ? .all : .vertical)
            .ignoresSafeArea(.keyboard)
            .opacity(up || !still ? 1 : 0)
            .transition(.asymmetric(insertion: .identity, removal: model.murmur == nil || model.covered ? .identity : model.chosen || still ? .modifier(active: Faded(out: true), identity: Faded(out: false)) : .modifier(active: Down(part: 1), identity: Down(part: 0))))
            .zIndex(1)
        }
      } else if let title = model.startError {
        VStack(spacing: 14) {
          Image("Mark")
            .resizable()
            .frame(width: 55, height: 38)
            .opacity(0.75)
            .accessibilityHidden(true)
          Text(title)
            .font(.headline)
          Text("Something got in the way on this device. Try opening it again.")
            .font(.subheadline)
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.center)
            .frame(maxWidth: 280)
          Button("Try again") { model.foreground() }
            .buttonStyle(.borderedProminent)
            .padding(.top, 6)
        }
        .padding(24)
      }
      // The first frame is already Murmur's colour, and the page comes in over it once it has drawn.
      if model.covered {
        // (Never in the way of a tap: it's on its way out the moment there's something to tap. And it fades as one
        // layer: faded piece by piece, its colour would hide the page's mark halfway while its own mark fades.)
        Cover(since: model.coveredSince, mark: model.murmur != nil, whole: model.murmur.map { model.whole.contains($0.store) } ?? true)
          .compositingGroup().transition(.opacity).zIndex(2).allowsHitTesting(false)
      }
    }
    .animation(.easeOut(duration: 0.24), value: model.covered)
    .animation(.easeOut(duration: 0.2), value: model.elsewhere)
    .animation(.spring(response: 0.42, dampingFraction: 0.92), value: model.own)
    .animation(.spring(response: 0.42, dampingFraction: 0.92), value: model.ownUp)
  }
}

/// Shown over a page that isn't Murmur's: a sign-in page Murmur redirected to.
/// It says whose page this is, as a browser's address bar would, and offers the way back.
private struct ElsewhereBar: View {
  let host: String
  let secure: Bool
  let cancel: () -> Void

  var body: some View {
    ZStack {
      HStack(spacing: 5) {
        if secure { Image(systemName: "lock.fill").font(.caption2).foregroundStyle(.secondary) }
        Text(host).font(.subheadline.weight(.medium)).lineLimit(1).truncationMode(.middle)
      }
      .padding(.horizontal, 88)
      .accessibilityElement(children: .combine)
      .accessibilityLabel("Signing in at \(host)")
      HStack {
        Button("Cancel", action: cancel).font(.body)
        Spacer()
      }
      .padding(.horizontal, 16)
    }
    .frame(height: 44)
    .frame(maxWidth: .infinity)
    // A bar is a bar's height: its words grow with the device's text size only as far as it holds them.
    .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    .background(.bar)
    .overlay(alignment: .bottom) { Divider() }
  }
}

/// What's on screen until the page has drawn: Murmur's colour, and for a slow start the mark, rising in
/// where the page's own splash draws it (src/ui/splash.tsx), on the same clock and the same curve
/// (`.splash-mark` in src/styles.css), so at any moment the two are one mark and one becomes the other.
private struct Cover: View {
  /// When the wait began: the clock the mark rises by (AppModel.coveredSince).
  let since: Date
  /// A Murmur is being waited on. Before there's one it's the colour alone: the app's own page opens on the mark forming
  /// out of it, and a mark already standing there would spoil that.
  let mark: Bool
  /// The page lays itself out by the window's shape (AppModel.whole), so its splash is centred on the screen: beside a
  /// folding iPhone's camera, the other side keeps the same room (`safe-x-centred` in src/styles.css). A Murmur from
  /// before that centres it between the safe area's sides, and so does this.
  let whole: Bool
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  /// The window's fold, while a folding iPhone is part open.
  @State private var fold: Shape.Fold?
  /// The window's shape has been read with it on the screen: until then a fold may still be on its way, and a mark
  /// standing in the middle would hop to its page.
  @State private var known = false
  /// True once the mark has finished rising so the animation timeline pauses instead of ticking at 120Hz while idle.
  @State private var settled = false

  /// Quick loads see nothing: the mark starts this long into the wait.
  private static let delay = AppModel.markDelay

  private var duration: Double { reduceMotion ? 0.15 : 0.7 }

  /// How far in the mark is, from 0 to 1, at a moment: the page's own timing, to the number.
  private func risen(at moment: Date) -> Double {
    let waited = moment.timeIntervalSince(since) - Self.delay
    // (Reduced motion: no rise, just a quick fade.)
    return reduceMotion ? Curve.eased(waited / 0.15, 0, 0, 0.58, 1) : Curve.eased(waited / 0.7, 0.16, 1, 0.3, 1)
  }

  /// Where the mark stands: a touch above centre, where the eye rests. On a folding iPhone part open it stands on one
  /// page, never across the fold, where the page's own splash stands it (`.splash` in src/styles.css): like a book, in
  /// the middle of the right page, between the fold and the page's right side; like a laptop, a touch above the middle
  /// of the half that stands.
  private func spot(in screen: GeometryProxy) -> CGPoint {
    // (The fold is read in the window's own terms, which `.global` is.)
    let frame = screen.frame(in: .global)
    let centre = CGPoint(x: screen.size.width / 2, y: screen.size.height * 0.47)
    guard let fold else { return centre }
    return fold.axis == "vertical"
      ? CGPoint(x: (fold.start + fold.size + frame.maxX) / 2 - frame.minX, y: centre.y)
      : CGPoint(x: centre.x, y: fold.start * 0.47 - frame.minY)
  }

  var body: some View {
    TimelineView(.animation(paused: !mark || (known && settled))) { clock in
      let risen = mark && known ? (settled ? 1 : risen(at: clock.date)) : 0
      GeometryReader { screen in
        Image("Mark")
          .resizable()
          .frame(width: 69, height: 48)
          .opacity(risen)
          .scaleEffect(reduceMotion ? 1 : 0.94 + 0.06 * risen)
          .offset(y: reduceMotion ? 0 : 8 * (1 - risen))
          .position(spot(in: screen))
          .accessibilityHidden(true)
      }
    }
    // (Centred where the page's own is: on the screen, clear of a folding iPhone's camera by as much on the other side; or,
    // for a Murmur from before that, between the safe area's sides.)
    .ignoresSafeArea(.container, edges: whole ? .all : .vertical)
    .background(Color("Background").ignoresSafeArea())
    .background(FoldReader(fold: $fold, known: $known).ignoresSafeArea())
    .accessibilityElement()
    .accessibilityLabel("Loading Murmur")
    .task {
      // (Never without its mark for want of being told: by the time the mark is due, the shape is taken as read.)
      try? await Task.sleep(for: .seconds(AppModel.markDelay * 0.85))
      known = true
    }
    .task(id: since) {
      settled = false
      guard mark else { return }
      let remaining = since.addingTimeInterval(Self.delay + duration + 0.05).timeIntervalSinceNow
      if remaining > 0 { try? await Task.sleep(for: .seconds(remaining)) }
      if !Task.isCancelled { settled = true }
    }
  }
}

/// Where the window's fold is (Shape.read), for something that stands clear of it. It fills the window, so what it reads
/// is in the window's own terms. It's known once read with the window's scene active: before that iOS hasn't said.
private struct FoldReader: UIViewRepresentable {
  @Binding var fold: Shape.Fold?
  @Binding var known: Bool

  func makeUIView(context: Context) -> Reader {
    let reader = Reader()
    reader.isUserInteractionEnabled = false
    return reader
  }

  func updateUIView(_ reader: Reader, context: Context) {
    let fold = $fold, known = $known
    reader.read = { now, active in
      if fold.wrappedValue != now { fold.wrappedValue = now }
      if active, !known.wrappedValue { known.wrappedValue = true }
    }
    reader.setNeedsLayout()
  }

  final class Reader: UIView {
    var read: ((Shape.Fold?, Bool) -> Void)?
    private var watching: NSObjectProtocol?

    deinit {
      if let watching { NotificationCenter.default.removeObserver(watching) }
    }

    private func look() {
      guard window != nil else { return }
      let now = Shape.read(self).fold
      let active = window?.windowScene?.activationState == .foregroundActive
      DispatchQueue.main.async { [weak self] in self?.read?(now, active) }
    }

    // (UIKit lays it out again as the fold comes, goes or moves, as it does for a size.)
    override func layoutSubviews() {
      super.layoutSubviews()
      look()
    }

    // It looks as it joins a window, whose scene may be active already with no layout to come, and as that scene
    // becomes active, which is when iOS says where a fold is.
    override func didMoveToWindow() {
      super.didMoveToWindow()
      if let watching { NotificationCenter.default.removeObserver(watching) }
      watching = window?.windowScene.map { scene in
        NotificationCenter.default.addObserver(forName: UIScene.didActivateNotification, object: scene, queue: .main) { [weak self] _ in
          MainActor.assumeIsolated { self?.look() }
        }
      }
      look()
    }
  }
}

/// CSS's cubic-bezier(x1, y1, x2, y2), for motion that has to match the page's to the number.
enum Curve {
  static func eased(_ time: Double, _ x1: Double, _ y1: Double, _ x2: Double, _ y2: Double) -> Double {
    guard time > 0 else { return 0 }
    guard time < 1 else { return 1 }
    func along(_ t: Double, _ a: Double, _ b: Double) -> Double { ((1 - 3 * b + 3 * a) * t + (3 * b - 6 * a)) * t * t + 3 * a * t }
    func slope(_ t: Double, _ a: Double, _ b: Double) -> Double { 3 * (1 - 3 * b + 3 * a) * t * t + 2 * (3 * b - 6 * a) * t + 3 * a }
    // The curve's own time for this time: Newton's method, then halving where the curve is too flat for it.
    var t = time
    for _ in 0..<8 {
      let off = along(t, x1, x2) - time
      let steep = slope(t, x1, x2)
      if abs(off) < 1e-5 { return along(t, y1, y2) }
      if abs(steep) < 1e-6 { break }
      t -= off / steep
    }
    var low = 0.0, high = 1.0
    t = time
    for _ in 0..<32 {
      let x = along(t, x1, x2)
      if abs(x - time) < 1e-5 { break }
      if x < time { low = t } else { high = t }
      t = (low + high) / 2
    }
    return along(t, y1, y2)
  }
}
