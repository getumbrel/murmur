// The call's Live Activity: the activity's state handed to the views in CallViews.swift, in each of the places iOS shows it.

import ActivityKit
import AppIntents
import MurmurKit
import SwiftUI
import WidgetKit

struct CallActivityWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: CallAttributes.self) { context in
      let look = CallLook(context)
      ActivityCard(small: SmallActivity(look)) {
        CallCard(look: look, expanded: false, press: { CallPress(kind: $0, target: look.activity) })
      }
      .activityBackgroundTint(activityGlass)
      .activitySystemActionForegroundColor(.white)
    } dynamicIsland: { context in
      let look = CallLook(context)
      return DynamicIsland {
        // Keep the full header together below the camera. Only the bottom grows.
        DynamicIslandExpandedRegion(.center) {
          CallCard(look: look, expanded: true, part: .header, press: { CallPress(kind: $0, target: look.activity) })
        }
        DynamicIslandExpandedRegion(.bottom) {
          CallCard(look: look, expanded: true, part: .actions, press: { CallPress(kind: $0, target: look.activity) })
        }
      } compactLeading: {
        CompactBuddy(look: look)
      } compactTrailing: {
        CompactTime(look: look)
      } minimal: {
        MinimalBuddy(look: look)
      }
      .contentMargins(.horizontal, 16, for: .expanded)
      .contentMargins(.bottom, 20, for: .expanded)
      .contentMargins(.leading, 8, for: .compactLeading)
      .contentMargins(.trailing, 12, for: .compactTrailing)
      .keylineTint(look.asking ? WorkLook.amber : look.tint)
    }
  }
}

extension CallLook {
  init(_ context: ActivityViewContext<CallAttributes>) {
    let state = context.state
    let phase: Phase =
      switch state.phase {
      case .connecting: .connecting
      case .listening: .listening
      case .thinking: .thinking
      case .speaking: .speaking
      case .ended: .ended
      }
    var current = LiveHistory.current(context.attributes.owner ?? "", stamp: context.attributes.ownership)
    #if DEBUG && targetEnvironment(simulator)
      if context.attributes.owner == "sample" { current = true }
    #endif
    let alive = state.aliveUntil.map { $0 > Date() } ?? (!context.isStale || state.delivery == .telling)
    let expired = state.expired || (context.isStale && alive)
    self.init(
      name: context.attributes.name, hue: context.attributes.hue, seed: context.attributes.seed, phase: phase,
      since: state.since, muted: state.muted, ended: state.ended, stale: !current || !alive,
      activity: context.attributes.target(context.activityID), doing: state.doing, saying: state.saying, ask: expired ? nil : state.ask,
      delivery: expired ? .stale : state.delivery,
      canAct: current && alive && !expired && state.offered != nil, hidden: !current || state.hidden == true, awaitingDetail: !expired && state.asking == true)
  }
}

/// A button on the activity: each runs its App Intent in the app.
struct CallPress: View {
  let kind: CallButtonKind

  let target: String

  var body: some View {
    switch kind {
    case .mute(true):
      Button(intent: UnmuteCallIntent(target)) { MuteFace(muted: true) }.buttonStyle(.plain)
    case .mute(false):
      Button(intent: MuteCallIntent(target)) { MuteFace(muted: false) }.buttonStyle(.plain)
    case .end(let wide):
      Button(intent: EndCallIntent(target)) { EndFace(wide: wide) }.buttonStyle(.plain)
    }
  }
}
