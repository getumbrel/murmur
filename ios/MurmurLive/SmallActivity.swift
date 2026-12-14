// The same Buddy on a wrist or a dashboard. One line under its name for what it's doing, with the time
// beside it where we know it. The phone keeps the controls and the title.

import SwiftUI
import WidgetKit

/// Older phones get the usual Lock Screen card. Keep the tap on both sizes.
struct ActivityCard<Card: View>: View {
  let small: SmallActivity
  @ViewBuilder let card: () -> Card

  var body: some View {
    if #available(iOS 18, *) {
      ByFamily(small: small, card: card)
    } else {
      card()
    }
  }

  @available(iOS 18, *)
  private struct ByFamily: View {
    @Environment(\.activityFamily) private var family
    let small: SmallActivity
    let card: () -> Card

    var body: some View {
      if family == .small { small } else { card() }
    }
  }
}

struct SmallActivity: View {
  @Environment(\.isLuminanceReduced) private var dim
  @Environment(\.accessibilityReduceMotion) private var still

  @Environment(\.privateCard) private var privacy
  private let personal: Bool
  private let hidden: Bool
  private let name: String
  private let word: String
  private let hue: Double
  private let seed: String
  private let pose: BuddyPose
  private let tint: Color
  private let since: Date?
  private let length: String?
  private var deadline: Date?

  init(_ call: CallLook) {
    personal = call.delivery != nil
    hidden = call.hidden
    name = call.name
    word = call.word
    hue = call.hue
    seed = call.seed
    pose = call.pose
    tint = call.tint
    since = call.over ? nil : call.since
    length = call.length
  }

  init(_ work: WorkLook) {
    personal = !work.due && work.delivery != nil
    hidden = work.hidden
    name = work.name
    hue = work.hue
    seed = work.seed
    pose = work.pose
    tint = work.tint
    since = !work.lost && work.phase == .working ? work.since : nil
    length = work.length
    deadline = work.lost || work.due || personal ? nil : work.deadline
    if personal { word = work.headline } else if work.lost {
      word = "Open Murmur to check"
    } else {
      switch work.phase {
      case .waiting: word = "Asking again"
      case .working: word = "Working"
      case .asking: word = "Asking first"
      case .done: word = "Done"
      }
    }
  }

  var body: some View {
    HStack(spacing: 6) {
      BuddyView(hue: hue, seed: seed, state: pose, size: 36, glow: !dim)
        .background {
          if !dim && pose != .offline && pose != .asleep {
            let asking = pose == .waiting
            HueLight(hue: asking ? 74 : hue, radius: asking ? 80 : 32, strength: 0.85, lightness: asking ? 0.68 : 0.58)
          }
        }
      VStack(alignment: .leading, spacing: 1) {
        Text(privacy || hidden || personal ? "Murmur" : name).font(.subheadline.weight(.semibold))
          .privacySensitive(!privacy && !hidden)
        Text((privacy || hidden) && personal ? "Open Murmur to check" : word)
          .privacySensitive(personal && !privacy && !hidden)
          .font(.caption)
          .foregroundStyle(pose == .waiting ? WorkLook.amber : Color.white.opacity(0.75))
          .contentTransition(.opacity)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      if let deadline, !privacy, !hidden {
        Countdown(deadline: deadline)
      } else if let since {
        WorkTime(since: since, size: 13, tint: tint)
          .contentTransition(.numericText(countsDown: false))
      } else if let length {
        Text(length)
          .font(.caption.weight(.semibold))
          .monospacedDigit()
          .foregroundStyle(.secondary)
      }
    }
    .padding(.horizontal, 8)
    .foregroundStyle(.white)
    .lineLimit(1)
    // Two lines must fit the height of the small card, even with the largest text on the phone.
    .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    .minimumScaleFactor(0.8)
    .opacity(dim ? 0.65 : 1)
    .accessibilityElement(children: .combine)
    .animation(.smooth(duration: 0.3), value: word)
    .transaction {
      if dim || still {
        $0.disablesAnimations = true
        $0.animation = nil
      }
    }
  }
}
