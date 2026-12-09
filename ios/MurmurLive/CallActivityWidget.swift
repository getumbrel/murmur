// The call's Live Activity: the activity's state handed to the views in CallViews.swift, in each of the places iOS shows it.

import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

struct CallActivityWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: CallAttributes.self) { context in
      LockScreenCall(look: CallLook(context), press: CallPress.init)
        .activityBackgroundTint(LockScreenCall<CallPress>.glass)
        .activitySystemActionForegroundColor(.white)
    } dynamicIsland: { context in
      let look = CallLook(context)
      return DynamicIsland {
        // All of it under the camera, as Apple's own expanded activities lay out a row that long.
        DynamicIslandExpandedRegion(.bottom) {
          ExpandedCall(look: look, press: CallPress.init)
        }
      } compactLeading: {
        CompactBuddy(look: look)
      } compactTrailing: {
        CompactTime(look: look)
      } minimal: {
        MinimalBuddy(look: look)
      }
      .contentMargins(.horizontal, 16, for: .expanded)
      .contentMargins(.bottom, 16, for: .expanded)
      .contentMargins(.leading, 8, for: .compactLeading)
      .contentMargins(.trailing, 12, for: .compactTrailing)
      .keylineTint(look.tint)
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
    self.init(
      name: context.attributes.name, hue: context.attributes.hue, seed: context.attributes.seed, phase: phase,
      since: state.since, muted: state.muted, ended: state.ended, stale: context.isStale)
  }
}

/// A button on the activity: each runs its App Intent in the app.
struct CallPress: View {
  let kind: CallButtonKind

  init(_ kind: CallButtonKind) {
    self.kind = kind
  }

  var body: some View {
    switch kind {
    case .mute(let muted):
      Button(intent: MuteCallIntent(muted: !muted)) { MuteFace(muted: muted) }
        .buttonStyle(.plain)
    case .end(let wide):
      Button(intent: EndCallIntent()) { EndFace(wide: wide) }
        .buttonStyle(.plain)
    }
  }
}
