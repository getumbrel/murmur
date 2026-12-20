import AVFoundation

// Start once, in front. watchOS can't start another recording with the
// wrist down. Drop input at the tap between turns and while muted.
final class CallAudio: NSObject, AVAudioPlayerDelegate {
  private let engine = AVAudioEngine()
  private var player: AVAudioPlayer?
  private let lock = NSLock()
  private var input: (([Float]) -> Void)?
  private var finished: ((Bool) -> Void)?
  private var tapped = false
  private var observers: [NSObjectProtocol] = []

  func listen(_ receive: (([Float]) -> Void)?) {
    lock.withLock { input = receive }
  }

  func start(interrupted: @escaping () -> Void) throws {
    let session = AVAudioSession.sharedInstance()
    var options: AVAudioSession.CategoryOptions = []
    if #available(watchOS 11, *) { options.insert(.allowBluetoothHFP) }
    try session.setCategory(.playAndRecord, mode: .default, options: options)
    try? session.setAllowHapticsAndSystemSoundsDuringRecording(true)
    try session.setActive(true)
    let node = engine.inputNode
    let format = node.outputFormat(forBus: 0)
    guard format.sampleRate > 0, format.channelCount > 0,
      let mono = AVAudioFormat(standardFormatWithSampleRate: 16_000, channels: 1),
      let converter = AVAudioConverter(from: format, to: mono)
    else { throw Failure.noAudio }
    node.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
      guard let self, let receive = lock.withLock({ self.input }) else { return }
      let frames = ceil(Double(buffer.frameLength) * mono.sampleRate / format.sampleRate)
      guard let output = AVAudioPCMBuffer(pcmFormat: mono, frameCapacity: AVAudioFrameCount(frames)) else { return }
      var supplied = false
      let status = converter.convert(to: output, error: nil) { _, status in
        if supplied { status.pointee = .noDataNow; return nil }
        supplied = true
        status.pointee = .haveData
        return buffer
      }
      guard status != .error, let samples = output.floatChannelData else { return interrupted() }
      receive(Array(UnsafeBufferPointer(start: samples[0], count: Int(output.frameLength))))
    }
    tapped = true
    try engine.start()
    let center = NotificationCenter.default
    observers = [
      center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: .main) { _ in interrupted() },
      center.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { _ in interrupted() },
    ]
  }

  func play(_ data: Data, finished: @escaping (Bool) -> Void) throws {
    let voice = try AVAudioPlayer(data: data)
    guard voice.duration > 0, voice.duration <= 90 else { throw Failure.noAudio }
    self.finished = finished
    player = voice
    voice.delegate = self
    guard voice.play() else { throw Failure.noAudio }
  }

  func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
    complete(player, flag)
  }

  func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
    complete(player, false)
  }

  private func complete(_ voice: AVAudioPlayer, _ ok: Bool) {
    guard voice === player else { return }
    player = nil
    let callback = finished
    finished = nil
    callback?(ok)
  }

  func stop() {
    listen(nil)
    for observer in observers { NotificationCenter.default.removeObserver(observer) }
    observers = []
    player?.stop()
    player = nil
    finished = nil
    if tapped { engine.inputNode.removeTap(onBus: 0); tapped = false }
    engine.stop()
    try? AVAudioSession.sharedInstance().setActive(false)
  }

  private enum Failure: Error { case noAudio }
}
