// Asking for a rating (the bridge's `rate`): the App Store's own question, the stars that come up over the app. Murmur's
// page decides when (src/features/whats-new/rate.ts: after the news, read to the end, and never twice once the person
// chose to rate). The App Store decides whether the question comes up at all: it keeps count, and is quiet for someone
// who has rated already. Nothing says which it chose, so the app watches for what a question does (the app steps back
// as it comes up), and when nothing has happened by `Review.wait` it opens Murmur's page in the App Store, on its
// review, instead: the person pressed Rate Murmur, and something has to come of it.

import StoreKit
import UIKit

@MainActor
enum Review {
  /// How long the App Store's question may take to come up. It's up well inside a second when it comes.
  static let wait: TimeInterval = 2

  /// Where a review of this app is written: its page in the App Store, opened on the review.
  static let page: URL? = Bridge.store.flatMap { URL(string: $0.absoluteString + "?action=write-review") }

  private static var asking = false

  /// Puts the question in `scene`. `done` is called once: as the question comes up, or as the App Store is opened in its place.
  static func ask(in scene: UIWindowScene, done: @escaping @MainActor () -> Void) {
    guard !asking else { return }
    asking = true
    var watching: [NSObjectProtocol] = []
    var finished = false
    let finish: @MainActor (Bool) -> Void = { shown in
      guard !finished else { return }
      finished = true
      asking = false
      watching.forEach(NotificationCenter.default.removeObserver)
      if !shown, let page { UIApplication.shared.open(page) }
      done()
    }
    // The question is the system's, over the app: a window of the system's appears in the app's own scene, or
    // (as other systems do it) the app steps back for it.
    let center = NotificationCenter.default
    watching.append(center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { _ in
      MainActor.assumeIsolated { finish(true) }
    })
    watching.append(center.addObserver(forName: UIWindow.didBecomeVisibleNotification, object: nil, queue: .main) { note in
      // (Only a window in this scene: a keyboard's or another scene's says nothing about the question.)
      MainActor.assumeIsolated { if (note.object as? UIWindow)?.windowScene === scene { finish(true) } }
    })
    AppStore.requestReview(in: scene)
    DispatchQueue.main.asyncAfter(deadline: .now() + wait) { finish(false) }
  }
}
