// A debug build only: notifications without Google, from adb, to work on what the app does with a note.
//
//   adb shell am broadcast -n com.umbrel.murmur/.DebugNotes -a com.umbrel.murmur.debug.SUBSCRIBE --es key <Murmur's push key>
//     makes (or finds) this device's keys for the Murmur that's open, for that push key, and answers {k, p256dh, auth}:
//     what Murmur's server encrypts a note for (`encrypt` in server/web-push.ts).
//   adb shell am broadcast -n com.umbrel.murmur/.DebugNotes -a com.umbrel.murmur.debug.NOTE --es k <key id> --es m <note>
//     hands the app the data Google would (push/fcm.ts: `m`, the note as Murmur's server sent it, base64url; `k`, which
//     keys), to the very code a message from Google goes to (Notifier.show, as Messages does).
//
// Only the shell can send these (the receiver asks for DUMP, which only it has).

package com.umbrel.murmur

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import org.json.JSONObject
import kotlin.concurrent.thread

class DebugNotes : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val pending = goAsync()
    thread(name = "Murmur debug notes") {
      try {
        when (intent.action) {
          "com.umbrel.murmur.debug.SUBSCRIBE" -> {
            val murmur = context.model.relay.server?.id
            if (murmur == null) {
              pending.resultData = "no Murmur open"
              return@thread
            }
            val (id, keys) = Notifier.subscriptions.subscription(murmur, intent.getStringExtra("key") ?: return@thread,
              Notifier.binding(murmur) ?: return@thread)
            pending.resultData = JSONObject().put("k", id).put("p256dh", keys.p256dh).put("auth", keys.auth).toString()
          }
          "com.umbrel.murmur.debug.NOTE" -> {
            val data = listOf("k", "m").mapNotNull { name -> intent.getStringExtra(name)?.let { name to it } }.toMap()
            Notifier.show(context, data)
            pending.resultData = "shown"
          }
        }
      } finally {
        pending.finish()
      }
    }
  }
}
