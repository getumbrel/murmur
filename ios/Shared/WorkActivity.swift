// An agent at work for the person, as a Live Activity: the Dynamic Island and the Lock Screen (ios/MurmurLive draws it;
// the app starts it, keeps it right while it's in front, and tells Murmur where it can be reached: Working.swift). Both
// targets compile this file, so the two always agree on its shape.
//
// What changes on it is `WorkState` (MurmurKit's LiveWork.swift), because off the screen only Apple's push
// service can change it and iOS decodes the forwarder's payload into it itself. Everything else is fixed at the start.

import ActivityKit
import Foundation
import MurmurKit

struct WorkAttributes: ActivityAttributes {
  /// Decoded by iOS itself on a push.
  typealias ContentState = WorkState

  /// The agent: its name, its colour (an OKLCH hue) and the seed its Buddy grows from.
  var name: String
  var hue: Double
  var seed: String
  /// The chat, as the person sees it: its title, and its own path (where a tap goes).
  var title: String
  var href: String
  /// When this turn began: the time runs from here.
  var since: Date
  /// Which Murmur this chat belongs to (`Server.id`), so tapping opens the right one.
  var murmurId: String = ""
  var tag: String?
  var hermes: String?
  var ownership: String?
  var agent: String?
  var created: Date?
  var hidden: Bool?
}

extension WorkAttributes {
  /// Where a tap on the activity goes: the app, at the chat (`murmur://open?to=<the chat's path>&in=<murmur id>`, read by `Working.destination(for:)`).
  var link: URL? {
    var url = URLComponents()
    url.scheme = "murmur"
    url.host = "open"
    var items = [URLQueryItem(name: "to", value: Push.place(href) ?? "/")]
    if !murmurId.isEmpty {
      items.append(URLQueryItem(name: "in", value: murmurId))
    }
    url.queryItems = items
    return url.url
  }
}
