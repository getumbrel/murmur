// The words in a picture and where they are, for touching what Murmur doesn't draw itself: the system's
// questions, the Lock Screen, a watch. Places are in the picture's own pixels, from its top left.
//
//   xcrun swiftc words.swift -o words && ./words picture.png
//   {"width": 1206, "height": 2622, "lines": [[{"text": "Allow", "x": 700, "y": 1500, "width": 120, "height": 40}]]}

import Foundation
import ImageIO
import Vision

guard CommandLine.arguments.count == 2,
  let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: CommandLine.arguments[1]) as CFURL, nil),
  let picture = CGImageSourceCreateImageAtIndex(source, 0, nil)
else {
  FileHandle.standardError.write(Data("words: which picture?\n".utf8))
  exit(64)
}

let (width, height) = (Double(picture.width), Double(picture.height))

/// Each line, word by word: two buttons side by side can read as one line.
func read(_ level: VNRequestTextRecognitionLevel) throws -> [[[String: Any]]] {
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = level
  request.usesLanguageCorrection = false
  try VNImageRequestHandler(cgImage: picture).perform([request])
  return (request.results ?? []).compactMap { $0.topCandidates(1).first }.map { line in
    line.string.split(separator: " ").compactMap { word in
      guard let box = try? line.boundingBox(for: word.startIndex..<word.endIndex)?.boundingBox else { return nil }
      return ["text": String(word), "x": box.minX * width, "y": (1 - box.maxY) * height, "width": box.width * width, "height": box.height * height]
    }
  }
}

// GitHub's macOS 27 machines can't run the accurate reader, only the fast one.
let lines = try (try? read(.accurate)) ?? read(.fast)
let said: [String: Any] = ["width": width, "height": height, "lines": lines]
print(String(decoding: try JSONSerialization.data(withJSONObject: said), as: UTF8.self))
