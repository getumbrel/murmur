// Murmur's widget extension: two Live Activities, a call with an agent and an agent at work for the person.

import SwiftUI
import WidgetKit

@main
struct MurmurLive: WidgetBundle {
  var body: some Widget {
    CallActivityWidget()
    WorkActivityWidget()
  }
}
