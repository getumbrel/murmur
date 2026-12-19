package com.umbrel.murmur

import android.app.Activity
import android.content.Intent
import android.os.Bundle

/** Only the launcher shortcut can request a call. Bring the existing window forward with no action to replay. */
class CallShortcut : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (savedInstanceState == null && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) {
      model.callRequested = model.shown.value.murmur
      model.leaveOwn()
      startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
    finish()
  }
}
