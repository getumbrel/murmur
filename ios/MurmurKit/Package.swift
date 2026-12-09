// swift-tools-version: 6.0
import PackageDescription

// Everything in Murmur for iPhone that isn't a view: the relay that puts the
// person's own Murmur on a local address, the copy of the app it keeps for
// when that Murmur can't be reached, and finding a Murmur to connect to.
// No dependencies, and it builds for macOS too, so `swift test` and
// `swift run murmur-relay` exercise it without a simulator (docs/IOS.md).
let package = Package(
  name: "MurmurKit",
  platforms: [.iOS(.v17), .macOS(.v14)],
  products: [.library(name: "MurmurKit", targets: ["MurmurKit"])],
  targets: [
    .target(name: "MurmurKit", swiftSettings: [.swiftLanguageMode(.v5)]),
    .executableTarget(name: "murmur-relay", dependencies: ["MurmurKit"], swiftSettings: [.swiftLanguageMode(.v5)]),
    .testTarget(name: "MurmurKitTests", dependencies: ["MurmurKit"], swiftSettings: [.swiftLanguageMode(.v5)]),
  ]
)
