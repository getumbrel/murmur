package com.umbrel.murmur

import android.app.Activity
import android.content.Intent
import android.os.Bundle

/**
 * The launcher's two shortcuts (res/xml/shortcuts.xml), and the only way to ask for a call. Android clears the task a
 * shortcut opens. This one is a task of its own, and brings Murmur's window forward as it is, with no action to replay.
 */
class Shortcut : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (savedInstanceState == null && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) {
      if (intent.action == "com.umbrel.murmur.NEW_CHAT") model.open("/new") else model.callAgent()
      startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
    finish()
  }
}
