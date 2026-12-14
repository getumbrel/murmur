// A page that really takes the microphone and never replies to Hang Up. No network,
// no saved address and no audio leaves this web view. Only adb can launch it.

package com.umbrel.murmur

import android.annotation.SuppressLint
import android.app.Activity
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebView

class DebugCall : Activity() {
  private var view: WebView? = null

  @SuppressLint("SetJavaScriptEnabled")
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val web = WebView(this)
    view = web
    setContentView(web)
    web.settings.javaScriptEnabled = true
    web.webChromeClient = object : WebChromeClient() {
      override fun onPermissionRequest(request: PermissionRequest) {
        if (request.origin.host == "example.invalid" && view === web)
          request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
        else request.deny()
      }
    }
    web.addJavascriptInterface(this, "sample")
    web.loadDataWithBaseURL("https://example.invalid/", """
      <meta name="viewport" content="width=device-width">
      <script>
        navigator.mediaDevices.getUserMedia({audio:true}).then(stream => {
          window.keep = stream
          document.body.textContent = 'Listening'
          sample.listening()
        })
      </script>
    """, "text/html", "UTF-8", null)
  }

  @JavascriptInterface
  fun listening() = runOnUiThread {
    if (view == null) return@runOnUiThread
    CallService.capture(this, "example", Notifier.generation("example")) { close() }
    val agent = Agent("default", "Hermes", 278.0, "default")
    val now = System.currentTimeMillis()
    val ask = if (intent.getBooleanExtra("asking", false)) Question(digest("example", now.toString()), "pwd", true) else null
    val target = Target("home", "murmur:chat:example", "/chat/default/example")
    val call = Call(agent, if (ask != null) "thinking" else "listening", now, false, null, ask, target, now, ask?.key?.questionMark())
    CallService.changed(this, "example", call) { _, _, _ -> }
    CallService.start(this)
  }

  private fun close() {
    val web = view ?: return
    view = null
    (web.parent as? android.view.ViewGroup)?.removeView(web)
    web.destroy()
    finish()
  }

  override fun onDestroy() {
    CallService.left(this)
    close()
    super.onDestroy()
  }
}
