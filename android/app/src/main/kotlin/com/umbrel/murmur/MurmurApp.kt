// Murmur for Android.
//
// The app is a window onto the person's own Murmur: the same web app their
// server serves in a browser, shown in a web view at a local address that the
// relay (android/relay) puts it on. This file is the process, which owns the
// model (Model.kt) and so the relay, for as long as it lives. docs/ANDROID.md
// has the whole arrangement.

package com.umbrel.murmur

import android.app.Application
import android.content.Context
import android.os.Build
import android.os.Process
import android.os.SystemClock

/** What the app says in logcat goes under this tag: how long things took and what happened, never to whom. */
const val TAG = "Murmur"

/** How long since the process started, for logcat: a launch should have the page on screen well under a second. */
fun sinceLaunch(): Long = SystemClock.uptimeMillis() - Process.getStartUptimeMillis()

/**
 * When the app was launched, in milliseconds since 1970: when its process was asked for (Android 13 and later), else
 * when it started, as near to the tap as the app can know. It's the clock the first cover's mark rises by (Model's
 * `coveredSince`): Android's splash has been Murmur's colour since the tap.
 */
val launched: Long = System.currentTimeMillis() - SystemClock.uptimeMillis() +
  if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) Process.getStartRequestedUptimeMillis() else Process.getStartUptimeMillis()

class MurmurApp : Application() {
  lateinit var model: Model
    private set

  override fun onCreate() {
    super.onCreate()
    // (First: Google may have started the process to hand over a note, which Messages opens once Firebase has started.)
    Notifier.start(this)
    model = Model(this)
    Working.start(this)
  }

  override fun onConfigurationChanged(newConfig: android.content.res.Configuration) {
    super.onConfigurationChanged(newConfig)
    Working.refresh()
  }
}

/** Does something that may fail, where failing changes nothing (letting go of what's already gone, say). */
inline fun quietly(block: () -> Unit) {
  try {
    block()
  } catch (_: Exception) {
  }
}

/** The process's one model. */
val Context.model: Model get() = (applicationContext as MurmurApp).model
