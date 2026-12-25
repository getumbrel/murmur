import SwiftUI

struct CallScreen: View {
  @ObservedObject var call: Call
  @Environment(\.accessibilityReduceMotion) private var still

  private var status: (String, BuddyPose) {
    switch call.phase {
    case .connecting: ("Calling…", .idle)
    case .listening: call.muted ? ("Muted", .idle) : ("Listening", .listening)
    case .thinking: (call.detail ?? "Thinking", call.detail == nil ? .thinking : .working)
    case .speaking: (call.detail ?? "Speaking", .speaking)
    case .ended: (call.detail ?? "Call ended", call.detail == nil ? .done : .waiting)
    }
  }

  var body: some View {
    let agent = call.agent
    let accent = Oklch(0.72, 0.19, agent.hue).color
    let canSend = call.phase == .listening && !call.muted
    GeometryReader { frame in
      let notice = call.phase == .ended && call.detail != nil
      let size = min(76, max(36, frame.size.height - (call.detail == nil ? 100 : 125)))
      VStack(spacing: 0) {
        if !notice {
          Text(agent.name).font(.headline).lineLimit(1).minimumScaleFactor(0.8)
        }
        Spacer(minLength: 2)
        Button(action: call.finishTurn) {
          SnugBuddy(hue: agent.hue, seed: agent.seed, state: status.1, size: size)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .allowsHitTesting(canSend)
        .accessibilityHidden(!canSend)
        .accessibilityLabel("Send what you said")
        .animation(still ? nil : .easeOut(duration: 0.2), value: status.1)
        Spacer(minLength: 2)
        Text(call.reconnecting ? "Reconnecting…" : status.0)
          .font(call.detail == nil ? .body.weight(.medium) : .footnote.weight(.medium))
          .foregroundStyle(canSend ? accent : .primary)
          .multilineTextAlignment(.center)
          .minimumScaleFactor(0.75)
          .lineLimit(3)
          .layoutPriority(1)
          .padding(.horizontal, 4)
        Spacer(minLength: 6)
        if call.phase == .ended {
          Button("Done", action: call.done)
            .frame(maxWidth: 110)
            .opacity(notice ? 1 : 0)
            .allowsHitTesting(notice)
            .accessibilityHidden(!notice)
        } else {
          HStack(spacing: 20) {
            Button(action: call.mute) {
              Image(systemName: call.muted ? "mic.slash.fill" : "mic.fill")
                .foregroundStyle(call.muted ? .black : .white)
                .frame(width: 46, height: 46)
                .background(.white.opacity(call.muted ? 1 : 0.18), in: Circle())
            }
            .accessibilityLabel(call.muted ? "Unmute" : "Mute")
            Button { call.end() } label: {
              Image(systemName: "phone.down.fill")
                .frame(width: 46, height: 46)
                .background(.red, in: Circle())
            }
            .accessibilityLabel("End call")
          }
          .buttonStyle(.plain)
          .font(.title3)
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
  }
}
