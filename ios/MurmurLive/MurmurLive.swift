// Murmur's widget extension: a call and an agent at work. An extra family changes the type of a
// widget's configuration, so choose the bundle once at launch and keep the same two activities on iOS 17.

import SwiftUI
import WidgetKit

@main
enum MurmurLive {
  static func main() {
    if #available(iOS 18, *) {
      WithSmallCards.main()
    } else {
      PhoneCards.main()
    }
  }
}

private struct PhoneCards: WidgetBundle {
  var body: some Widget {
    CallActivityWidget()
    WorkActivityWidget()
  }
}

@available(iOS 18, *)
private struct WithSmallCards: WidgetBundle {
  var body: some Widget {
    SmallCard<CallActivityWidget>()
    SmallCard<WorkActivityWidget>()
  }

  private struct SmallCard<Base: Widget>: Widget {
    var body: some WidgetConfiguration {
      Base().body.supplementalActivityFamilies([.small])
    }
  }
}
