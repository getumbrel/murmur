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
      if data.starts(with: Data("bplist".utf8)) {
        guard data.count <= WristCall.limit, let request = try? PropertyListDecoder().decode(WristRequest.self, from: data),
          case .call = request else { return replyHandler(Data()) }
        replyHandler(WristCall.message(await answer(request)) ?? Data())
      } else {
        guard let request = try? JSONDecoder().decode(WristRequest.self, from: data) else {
          return replyHandler((try? JSONEncoder().encode(WristReply.problem(.update))) ?? Data())
        }
        replyHandler((try? JSONEncoder().encode(await answer(request))) ?? Data())
      }
    }
  }

  @MainActor
  private func answer(_ request: WristRequest) async -> WristReply {
    let relay = AppModel.shared.relay
    guard let id = relay.server?.id else { return .problem(.connect) }
    guard let owner = await Working.shared.identity(id) else { return .problem(.openPhone) }
    let reply = await relay.wrist(request, for: id, owner: owner.stamp, cookies: owner.cookie, generation: owner.generation)
    switch reply {
    case .home, .call:
      guard Working.shared.current(owner), relay.server?.id == id else { return .problem(.changed) }
    case .sent, .problem: break
    }
    return reply
  }
}
