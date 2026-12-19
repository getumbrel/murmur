import SwiftUI
import WidgetKit

private struct Mark: TimelineProvider {
  struct Entry: TimelineEntry {
    let date = Date()
  }

  func placeholder(in context: Context) -> Entry { Entry() }
  func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) { completion(Entry()) }
  func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
    completion(Timeline(entries: [Entry()], policy: .never))
  }
}

@main
struct MurmurComplication: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "Murmur", provider: Mark()) { _ in
      Image("Mark")
        .resizable()
        .scaledToFit()
        .accessibilityLabel("Open Murmur")
        .containerBackground(.clear, for: .widget)
    }
    .configurationDisplayName("Murmur")
    .description("Message your agent.")
    .supportedFamilies([.accessoryCircular])
    .contentMarginsDisabled()
  }
}
