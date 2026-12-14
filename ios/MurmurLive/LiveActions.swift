// The phone's two cards use the same fit decision. Keep the words and both answers in a single
// candidate, so there is no intermediate layout in which an answer belongs to a shortened line.

import AppIntents
import MurmurKit
import SwiftUI

extension EnvironmentValues {
  var privateCard: Bool { redactionReasons.contains(.privacy) }
}

// The Lock Screen draws both parts together. In the island the system gives
// the header its own region below the camera and the actions the bottom edge.
enum CardPart { case both, header, actions }

struct CardLayout<Header: View, Actions: View>: View {
  @Environment(\.dynamicTypeSize) private var size
  let part: CardPart
  var call = false
  let offer: CommandFit?
  @ViewBuilder let header: (Bool) -> Header
  @ViewBuilder let actions: (Bool) -> Actions

  var body: some View {
    ViewThatFits(in: .horizontal) {
      // Keep the same header subtree even as a question arrives or leaves.
      stack(offer != nil && size <= .xxxLarge)
        .frame(minWidth: offer?.width, idealWidth: offer?.width ?? 260)
      stack(false)
    }
    .padding(.horizontal, part == .both ? 16 : 6)
    .padding(.vertical, part == .both ? 12 : 0)
  }

  private func stack(_ fits: Bool) -> some View {
    VStack(spacing: 0) {
      if part != .actions { header(fits) }
      if part != .header {
        actions(fits)
          .padding(.top, part == .both ? 8 : (call ? 4 : 0))
          .padding(.bottom, part == .both ? 4 : 0)
          .transition(.asymmetric(
            insertion: .opacity.combined(with: .offset(y: -4)).animation(.easeOut(duration: 0.1).delay(0.1)),
            removal: .opacity.animation(.easeIn(duration: 0.1))))
      }
    }
    .frame(maxWidth: .infinity, alignment: .topLeading)
  }
}

extension View {
  // The system merges two separate opacity transitions into a crossfade.
  // Replace lettering in a single frame, including during a panel resize.
  func replaceLine(_ line: some Hashable) -> some View {
    contentTransition(.identity)
      .transition(.identity)
      .animation(nil, value: line)
      .transaction { transaction in
        transaction.animation = nil
        transaction.disablesAnimations = true
      }
  }
}

struct CommandLineText: View {
  let words: String
  let expanded: Bool

  var body: some View {
    ViewThatFits(in: .horizontal) {
      Text(verbatim: words).fixedSize()
      Text(verbatim: LiveAsk.commandLines(words).joined(separator: "\n")).fixedSize()
    }
    .accessibilityLabel(Text(verbatim: words))
    .replaceLine(words)
    .font(.system(size: expanded ? 13 : 14, design: .monospaced))
    .foregroundStyle(.white.opacity(0.78))
    .privacySensitive()
  }
}

struct Answers: View {
  let activity: String
  let receipt: String

  var body: some View {
    HStack(spacing: 10) {
      LiveButton("Don’t allow", .deny, activity, receipt)
      LiveButton("Allow", .allow, activity, receipt, primary: WorkLook.amber)
    }
  }
}

struct Feedback: View {
  let name: String
  let failed: Bool
  let tint: Color
  let link: URL?

  var body: some View {
    let line = failed ? "Couldn’t reach \(name)" : "Telling \(name)…"
    HStack(spacing: 10) {
      Text(verbatim: line)
        .font(.system(size: 15, weight: .medium))
        .lineLimit(2)
        .foregroundStyle(.white)
        .privacySensitive()
        .replaceLine(line)
      if failed {
        Spacer(minLength: 0)
        OpenLink(url: link, tint: tint)
      }
    }
    .frame(maxWidth: .infinity, minHeight: 44, maxHeight: 44)
  }
}

struct Headline: View {
  let name: String
  let action: String
  let expanded: Bool

  var body: some View {
    ViewThatFits(in: .horizontal) {
      Text(action.isEmpty ? name : "\(name) \(action)").fixedSize()
      HStack(spacing: 4) {
        Text(name)
        if !action.isEmpty { Text(action).layoutPriority(1) }
      }
    }
    .font(.system(size: expanded ? 15 : 17, weight: .semibold))
    .foregroundStyle(.white)
    .lineLimit(action.isEmpty ? 2 : 1)
    .minimumScaleFactor(0.82)
    .replaceLine(name + action)
  }
}

struct LiveButton: View {
  let label: String
  let intent: AnswerIntent
  let primary: Color?

  init(_ label: String, _ press: LivePress, _ activity: String, _ receipt: String, primary: Color? = nil) {
    self.label = label
    self.intent = AnswerIntent(press, activity: activity, receipt: receipt)
    self.primary = primary
  }

  var body: some View {
    Button(intent: intent) {
      CapsuleLabel(label: label, primary: primary, wide: true)
    }
    .buttonStyle(.plain)
  }
}

struct OpenLink: View {
  let url: URL?
  let tint: Color
  var wide = false

  var body: some View {
    if let url {
      Link(destination: url) { CapsuleLabel(label: "Open", primary: tint, wide: wide) }
        .buttonStyle(.plain)
    } else {
      Link(destination: URL(string: "murmur://call")!) {
        CapsuleLabel(label: "Open", primary: tint, wide: wide)
      }
      .buttonStyle(.plain)
    }
  }
}

private struct CapsuleLabel: View {
  let label: String
  let primary: Color?
  let wide: Bool

  var body: some View {
    Text(label)
      .font(.system(size: 16, weight: .semibold))
      .foregroundStyle(primary == nil ? .white : Oklch(0.2, 0.03, 70).color)
      .lineLimit(1)
      .padding(.horizontal, wide ? 8 : 16)
      .frame(maxWidth: wide ? .infinity : nil)
      .frame(height: wide ? 44 : 36)
      .background(Capsule().fill(primary ?? .white.opacity(0.16)))
      .contentShape(Capsule())
  }
}

struct LiveMotion: ViewModifier {
  @Environment(\.isLuminanceReduced) private var dim
  @Environment(\.accessibilityReduceMotion) private var still
  let pose: BuddyPose

  func body(content: Content) -> some View {
    content
      .opacity(dim ? 0.65 : 1)
      .animation(.smooth(duration: 0.3), value: pose)
      .transaction {
        if dim || still {
          $0.disablesAnimations = true
          $0.animation = nil
        }
      }
  }
}
