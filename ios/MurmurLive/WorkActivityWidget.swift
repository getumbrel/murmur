// An agent at work's Live Activity: the activity's attributes and its one word handed to the views in WorkViews.swift, in
// each of the places iOS shows it. A tap anywhere on it opens the app at the chat.

import ActivityKit
import SwiftUI
import WidgetKit

struct WorkActivityWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: WorkAttributes.self) { context in
      LockScreenWork(look: WorkLook(context))
        .activityBackgroundTint(LockScreenCall<EmptyView>.glass)
        .activitySystemActionForegroundColor(.white)
        .widgetURL(context.attributes.link)
    } dynamicIsland: { context in
      let look = WorkLook(context)
      return DynamicIsland {
        // All of it under the camera, as the call's.
        DynamicIslandExpandedRegion(.bottom) {
          ExpandedWork(look: look)
        }
      } compactLeading: {
        CompactWorkBuddy(look: look)
      } compactTrailing: {
        WorkTrailing(look: look)
      } minimal: {
        MinimalWorkBuddy(look: look)
      }
      .contentMargins(.horizontal, 16, for: .expanded)
      .contentMargins(.bottom, 16, for: .expanded)
      .contentMargins(.leading, 8, for: .compactLeading)
      .contentMargins(.trailing, 12, for: .compactTrailing)
      .keylineTint(look.keyline)
      .widgetURL(context.attributes.link)
    }
  }
}

extension WorkLook {
  init(_ context: ActivityViewContext<WorkAttributes>) {
    let a = context.attributes
    let phase: Phase =
      switch context.state.state {
      case .working: .working
      case .asking: .asking
      case .done: .done
      }
    self.init(name: a.name, hue: a.hue, seed: a.seed, title: a.title, since: a.since, phase: phase, stale: context.isStale)
  }
}
