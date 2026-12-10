// A call goes on when the app leaves the screen, as a phone call does.
//
// While the page has the microphone, this service runs in the foreground
// with the microphone as its reason, under a quiet notification. That's what
// lets the process, its microphone and the agent's voice carry on with the
// app away: Android stops a background app's recording unless a service like
// this one was started while the app was on screen (which listening always
// begins as), and keeps a process with one from being frozen or ended. From
// Android 17, an app targeting it also has its background playback silenced
// without one (developer.android.com/about/versions/17/changes/bg-audio:
// a foreground service started while visible is what's needed). It asks
// nothing of the page, and stops the moment the page lets the microphone go.
//
// A page can take the microphone and let it go again within moments (a call
// hung up while the permission was asked). Android ends the whole app if a
// service started this way is stopped before it has gone into the
// foreground, so it always goes into the foreground first, and stops itself,
// once it has, if it's no longer wanted. Nothing else ever stops it.

package com.umbrel.murmur

import android.Manifest
import android.annotation.SuppressLint
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.content.getSystemService

class CallService : Service() {
  /** The latest start this service has taken: stopping by it leaves a start that's still on its way to go ahead. */
  private var latest = 0
  /** Whether `startForeground` succeeded for this service instance. */
  private var foregrounded = false

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    running = this
  }

  override fun onDestroy() {
    foregrounded = false
    if (running === this) running = null
    super.onDestroy()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    latest = startId
    // Back to the app, where the call is.
    val back = PendingIntent.getActivity(
      this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE,
    )
    val notification = NotificationCompat.Builder(this, CHANNEL)
      .setSmallIcon(R.drawable.ic_listening)
      .setContentTitle(getString(R.string.listening))
      .setContentIntent(back)
      .setOngoing(true)
      .setSilent(true)
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      .build()
    try {
      // (The microphone as a reason is Android 11's; before it, a foreground service needs none.)
      val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else 0
      ServiceCompat.startForeground(this, ID, notification, type)
      foregrounded = true
    } catch (e: Exception) {
      Log.w(TAG, "Couldn’t keep the call going off screen: ${e.javaClass.simpleName}")
      stopSelf(startId)
      return START_NOT_STICKY
    }
    // The page let the microphone go while this was on its way.
    if (!wanted) finish()
    return START_NOT_STICKY
  }

  /** Out of the foreground, notification and all, and stopped: unless another start is already on its way. */
  private fun finish() {
    if (!foregrounded) return
    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
    foregrounded = false
    stopSelfResult(latest)
  }

  companion object {
    private const val CHANNEL = "calls"
    private const val ID = 1

    /** The page has the microphone. Only the main thread reads or writes it. */
    private var wanted = false

    /** The service while it's there, which only the main thread sets (and lets go of in onDestroy). */
    @SuppressLint("StaticFieldLeak")
    private var running: CallService? = null

    val isRunning: Boolean get() = running != null

    fun start(context: Context, inForeground: Boolean = true) {
      if (!inForeground) return
      if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) return
      wanted = true
      channel(context)
      try {
        ContextCompat.startForegroundService(context, Intent(context, CallService::class.java))
      } catch (e: Exception) {
        wanted = false
        Log.w(TAG, "Couldn’t start keeping the call: ${e.javaClass.simpleName}")
      }
    }

    /** The page let the microphone go. The service stops itself: now if it's in the foreground already, else as soon as it is. */
    fun stop() {
      wanted = false
      running?.finish()
    }

    /** "Calls", quiet: it says the microphone is on, and nothing more. */
    private fun channel(context: Context) {
      val manager = context.getSystemService<NotificationManager>() ?: return
      if (manager.getNotificationChannel(CHANNEL) != null) return
      manager.createNotificationChannel(
        NotificationChannel(CHANNEL, context.getString(R.string.calls), NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) },
      )
    }
  }
}
