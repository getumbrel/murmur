import SwiftUI

@main
struct MurmurWatch: App {
  @WKApplicationDelegateAdaptor(Phone.self) private var phone

  var body: some Scene {
    WindowGroup { WatchScreen().environmentObject(phone) }
  }
}

private struct WatchScreen: View {
  @EnvironmentObject var phone: Phone
  @Environment(\.scenePhase) private var phase

  var body: some View {
    NavigationStack(path: Binding(get: { phone.path }, set: phone.move)) {
      screen(chat: nil)
        .navigationDestination(for: String.self) { id in screen(chat: id) }
    }
    .privacySensitive()
    .onChange(of: phase, initial: true) { _, phase in phone.visible(phase == .active) }
  }

  @ViewBuilder private func screen(chat: String?) -> some View {
    if let call = phone.call {
      CallScreen(call: call)
    } else if let issue = phone.problem {
      Notice(issue: issue)
    } else if let agent = phone.agent {
      if let chat {
        Answer(agent: agent, id: chat)
      } else {
        Home(agent: agent)
      }
    } else {
      ProgressView()
    }
  }
}

private extension WristAgent.State {
  var words: String {
    switch self {
    case .idle: "Ready"
    case .working: "Working"
    case .waiting: "Needs you"
    case .unknown: ""
    }
  }

  var pose: BuddyPose {
    switch self {
    case .idle, .unknown: .idle
    case .working: .working
    case .waiting: .waiting
    }
  }
}

private struct Home: View {
  @EnvironmentObject var phone: Phone
  let agent: WristAgent

  var body: some View {
    let accent = Oklch(0.72, 0.19, agent.hue).color
    ScrollView {
      VStack(spacing: 10) {
        HStack(spacing: 8) {
          BuddyView(hue: agent.hue, seed: agent.seed, state: agent.state.pose, size: 54)
          VStack(alignment: .leading, spacing: 1) {
            Text(agent.name).font(.headline).lineLimit(2).minimumScaleFactor(0.8)
            if agent.state != .unknown {
              Text(agent.state.words).font(.footnote).foregroundStyle(.secondary)
            }
          }
        }
        .accessibilityElement(children: .combine)
        .padding(.bottom, 2)

        Composer(agent: agent, chat: nil)
        if phone.draft.isEmpty && !agent.chats.isEmpty {
          Text("Recent chats")
            .font(.footnote.weight(.medium))
            .foregroundStyle(accent)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.leading, 8)
            .padding(.top, 4)
          ForEach(agent.chats) { chat in
            NavigationLink(value: chat.id) {
              VStack(alignment: .leading, spacing: 3) {
                Text(chat.title).font(.body.weight(.medium)).lineLimit(1)
                if chat.state == .working || chat.state == .waiting {
                  Text(chat.state.words).font(.footnote).foregroundStyle(accent)
                } else if let reply = chat.reply {
                  Text(reply).font(.footnote).foregroundStyle(.secondary).lineLimit(2)
                }
              }
              .frame(maxWidth: .infinity, alignment: .leading)
              .padding(12)
              .background(.quaternary, in: RoundedRectangle(cornerRadius: 16))
            }
            .buttonStyle(.plain)
          }
        }
      }
      .padding(.horizontal, 4)
    }
  }
}

private struct Composer: View {
  @EnvironmentObject var phone: Phone
  let agent: WristAgent
  let chat: WristAgent.Chat?

  var body: some View {
    let accent = Oklch(0.72, 0.19, agent.hue).color
    if phone.draft.isEmpty {
      HStack(spacing: 6) {
        TextFieldLink(chat == nil ? "New message" : "Reply", prompt: Text("Message \(agent.name)")) { words in
          guard phone.agent?.destination == agent.destination, phone.path.last == chat?.id else { return }
          phone.draft = words.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        .lineLimit(1)
        .minimumScaleFactor(0.72)
        .buttonStyle(.borderedProminent)
        .tint(accent)
        .foregroundStyle(.black)
        if chat == nil && agent.canCall == true {
          Button(action: phone.dial) {
            Image(systemName: "phone.fill")
              .foregroundStyle(accent)
              .frame(width: 44, height: 44)
              .background(accent.opacity(0.22), in: Circle())
          }
          .buttonStyle(.plain)
          .accessibilityLabel("Call \(agent.name)")
        }
      }
    } else {
      Text(phone.draft)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 10)
      if phone.draft.utf8.count > 4096 {
        Text("Shorten your message to send it.").font(.footnote)
      }
      Button { phone.send(in: chat) } label: {
        if phone.sending { ProgressView().accessibilityLabel("Sending") }
        else { Label("Send", systemImage: "arrow.up").foregroundStyle(.black) }
      }
      .buttonStyle(.borderedProminent)
      .tint(accent)
      .disabled(phone.sending || WristRequest.message(phone.draft) == nil)
      Button("Cancel", role: .cancel) { phone.draft = "" }
        .disabled(phone.sending)
    }
  }
}

private struct Answer: View {
  @EnvironmentObject var phone: Phone
  let agent: WristAgent
  let id: String

  var body: some View {
    let chat = agent.chats.first { $0.id == id }
    let state = chat?.state ?? .unknown
    ScrollView {
      VStack(alignment: .leading, spacing: 10) {
        HStack(spacing: 6) {
          BuddyView(hue: agent.hue, seed: agent.seed, state: state.pose, size: 32)
          Text(agent.name).font(.headline)
        }
        if let title = chat?.title {
          Text(title).font(.footnote).foregroundStyle(.secondary)
        }
        if state == .waiting {
          Text("Open Murmur on your iPhone to answer.")
        } else if let sent = phone.sent, sent.chat == id, sent.recent {
          Text("Sent")
          Text("Waiting for a reply…").font(.footnote).foregroundStyle(.secondary)
        } else if state == .working {
          Text("Working…")
        } else if phone.sent?.chat != id, let chat, let reply = chat.reply {
          if phone.draft.isEmpty || !chat.canReply {
            Text(reply)
            if reply.hasSuffix("…") {
              Text("Read more on your iPhone.").font(.footnote).foregroundStyle(.secondary)
            }
          }
          if chat.canReply { Composer(agent: agent, chat: chat) }
        } else {
          Text("Open this chat on your iPhone.")
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 8)
    }
    .navigationBarBackButtonHidden(phone.sending)
  }
}

private struct Notice: View {
  @EnvironmentObject var phone: Phone
  let issue: WristReply.Problem

  var message: String {
    switch issue {
    case .connect: "Connect Murmur on your iPhone."
    case .noVoice: "Choose a voice in Murmur on your iPhone."
    case .noAgent: "Add an agent in Murmur on your iPhone."
    case .openPhone: "Open Murmur on your iPhone, then try again."
    case .offline: "Can’t reach your iPhone."
    case .slow: "Still waiting for your iPhone."
    case .unavailable: "Can’t reach your Murmur."
    case .update: "Update Murmur to use it on your watch."
    case .changed: "Your agent changed. Check who’s here before sending."
    case .chatChanged: "This chat changed. Check it before sending."
    case .uncertain: "Didn’t hear back. Check your chats before sending again."
    }
  }

  var body: some View {
    ScrollView {
      VStack(spacing: 12) {
        BuddyView(hue: 278, seed: "default", state: issue == .offline || issue == .unavailable ? .offline : .waiting, size: 56)
        Text(message).multilineTextAlignment(.center).padding(.horizontal, 8)
        Button(issue == .uncertain ? "Check chats" : "Try again") { phone.retry() }
      }
    }
  }
}
