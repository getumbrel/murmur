// An agent at work's Live Activity: the activity's attributes and its one word handed to the views in WorkViews.swift, in
// each of the places iOS shows it. A tap anywhere on it opens the app at the chat.

import ActivityKit
import SwiftUI
import MurmurKit
import WidgetKit

struct WorkActivityWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: WorkAttributes.self) { context in
      let look = WorkLook(context)
      Group {
        if context.state.state != .gone {
          ActivityCard(small: SmallActivity(look)) { WorkCard(look: look, expanded: false) }
        }
      }
      .activityBackgroundTint(activityGlass)
      .activitySystemActionForegroundColor(.white)
      .widgetURL(context.attributes.link)
    } dynamicIsland: { context in
      let look = WorkLook(context)
      return DynamicIsland {
        // Keep the full header together below the camera. Only the bottom grows.
        DynamicIslandExpandedRegion(.center) {
          if context.state.state != .gone { WorkCard(look: look, expanded: true, part: .header) }
        }
        DynamicIslandExpandedRegion(.bottom) {
          if context.state.state != .gone { WorkCard(look: look, expanded: true, part: .actions) }
        }
      } compactLeading: {
        if context.state.state != .gone { CompactWorkBuddy(look: look) }
      } compactTrailing: {
        if context.state.state != .gone { WorkTrailing(look: look) }
      } minimal: {
        if context.state.state != .gone { MinimalWorkBuddy(look: look) }
      }
      .contentMargins(.horizontal, 16, for: .expanded)
      .contentMargins(.bottom, 20, for: .expanded)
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
      case .waiting: .waiting
      case .done, .gone: .done
      }
    var current = LiveHistory.current(a.murmurId, stamp: a.ownership)
    var key = current ? LiveKeys.shared?.read(a.ownership ?? "") : nil
    #if DEBUG && targetEnvironment(simulator)
      if a.ownership == "sample" { current = true; key = Data(0..<32) }
    #endif
    let state = context.state.opened(with: key)
    let claimed = state.decision.map { LiveHistory.contains(a.ownership ?? "", $0) } ?? false
    let valid = current && LiveHistory.permits(context.activityID, state: state)
    let due = valid && phase == .waiting && (state.deadline ?? .distantFuture) <= Date()
    let stale = !valid || context.isStale || state.expired(at: Date()) || due
    let receipt = state.waitReceipt ?? state.local?.ask?.receipt
    let press: LivePress = phase == .waiting ? .cancel : .allow
    let allowed = !claimed && !stale && a.tag != nil && a.hermes != nil && a.ownership != nil &&
      press.matches(state, detail: state.local, receipt: receipt ?? "", now: Date())
    self.init(name: a.name, hue: a.hue, seed: a.seed, title: a.title, since: state.since, phase: phase,
      stale: stale, activity: context.activityID, link: a.link, detail: stale ? nil : state.local,
      delivery: stale && state.delivery == .telling ? .stale : state.delivery, deadline: state.deadline,
      receipt: receipt, ended: state.ended, canAct: allowed, hidden: !current || a.hidden == true,
      due: due, feedbackWords: stale ? nil : state.feedbackWords)
  }
}
