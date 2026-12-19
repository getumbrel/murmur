// Answer only a live request from the paired watch. There's no outbox or copy of a sign-in there.
import MurmurKit
import WatchConnectivity

final class Wrist: NSObject, WCSessionDelegate {
  static let shared = Wrist()

  func start() {
    guard WCSession.isSupported() else { return }
    WCSession.default.delegate = self
    WCSession.default.activate()
  }

  func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {}
  func sessionDidBecomeInactive(_ session: WCSession) {}
  func sessionDidDeactivate(_ session: WCSession) { session.activate() }

  func session(_ session: WCSession, didReceiveMessageData data: Data, replyHandler: @escaping (Data) -> Void) {
    Task { @MainActor in
      let reply = await answer(data)
      replyHandler((try? JSONEncoder().encode(reply)) ?? Data())
    }
  }

  @MainActor
  private func answer(_ data: Data) async -> WristReply {
    guard let request = try? JSONDecoder().decode(WristRequest.self, from: data) else { return .problem(.update) }
    let relay = AppModel.shared.relay
    guard let id = relay.server?.id else { return .problem(.connect) }
    guard let owner = await Working.shared.identity(id) else { return .problem(.openPhone) }
    let reply = await relay.wrist(request, for: id, owner: owner.stamp, cookies: owner.cookie, generation: owner.generation)
    if case .home = reply, !Working.shared.current(owner) || relay.server?.id != id { return .problem(.changed) }
    return reply
  }
}
