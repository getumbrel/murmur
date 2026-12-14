// The small family, side by side in Xcode even on a Mac with no paired watch.
// Tap the last pair to see the same two Buddies change their minds.

#if DEBUG && targetEnvironment(simulator)
  import SwiftUI
  import WidgetKit

  @available(iOS 18, *)
  struct SmallPreview: View {
    var name = "Hermes"
    @State private var index = 0
    @State private var since = Date().addingTimeInterval(-134)
    @State private var ended = Date()

    private let calls: [CallLook.Phase] = [.connecting, .listening, .thinking, .speaking, .listening, .ended]
    private let work: [WorkLook.Phase] = [.working, .asking, .done, .working]

    private func pair(_ i: Int, interactive: Bool = false) -> some View {
      let c = i % calls.count
      let w = i % work.count
      let call = CallLook(
        name: name, hue: 278, seed: "call", phase: calls[c], since: since, muted: c == 4,
        ended: c == 5 ? (interactive ? ended : since.addingTimeInterval(134)) : nil)
      let job = WorkLook(
        name: name, hue: 278, seed: "work", title: "", since: since, phase: work[w], stale: w == 3)
      return HStack(spacing: 12) {
        card(SmallActivity(call))
        card(SmallActivity(job))
          .environment(\.isLuminanceReduced, i == 4 || i == 5)
      }
    }

    private func card(_ small: SmallActivity) -> some View {
      ActivityCard(small: small) { Color.red }
        .environment(\.activityFamily, .small)
        .frame(width: 170, height: 64)
        .background(Color(white: 0.105))
        .clipShape(RoundedRectangle(cornerRadius: 22))
    }

    var body: some View {
      VStack(spacing: 14) {
        ForEach(0..<6) { i in pair(i) }
        pair(index, interactive: true)
          .onTapGesture {
            withAnimation(.smooth(duration: 0.3)) {
              index += 1
              if index % calls.count == 5 { ended = Date() }
            }
          }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(.black)
      .preferredColorScheme(.dark)
    }
  }

  #Preview {
    if #available(iOS 18, *) { SmallPreview() }
  }
#endif
