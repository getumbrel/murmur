// A sign-in that's open in the browser, over the app: to one of the person's
// apps (Notion, Linear), or a single sign-on to Hermes. It comes back to the
// relay, so the app has to be there for it.
//
// Android doesn't see to that by itself. From Android 15 an app is cut off from
// the network five seconds after another covers it, and the browser's tab counts
// as another; and about a minute later any app off the screen is frozen. A
// sign-in takes longer than either as soon as there's a password to look up or
// a code to wait for. So while one is open this job runs. It does nothing: an
// app with a job that needs the network is left running, and connected.
//
// Once the sign-in is back, so is the app. Its window comes forward, which
// closes the browser's page over it, and says how it went.

package com.umbrel.murmur

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.core.content.getSystemService

class SigningIn : JobService() {
  private val main = Handler(Looper.getMainLooper())

  override fun onStartJob(params: JobParameters): Boolean {
    main.postDelayed({ jobFinished(params, false) }, LONGEST_MS)
    return true
  }

  override fun onStopJob(params: JobParameters): Boolean {
    main.removeCallbacksAndMessages(null)
    return false
  }

  companion object {
    private const val ID = 1

    /** The longest a sign-in is waited for: a single sign-on's ten minutes (server/sso.ts). An app's gets five. */
    private const val LONGEST_MS = 10 * 60_000L

    private var open = false

    /**
     * Its page is about to open over the app. (Nothing says when that's closed, or only put aside for a moment, as
     * Chrome's can be. So the job goes on until the sign-in is back, or it's too late for that.)
     */
    fun begins(context: Context) {
      open = true
      val jobs = context.getSystemService<JobScheduler>() ?: return
      val job = { JobInfo.Builder(ID, ComponentName(context, SigningIn::class.java)).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY) }
      // Only an expedited one stays connected. An app may have run out of those for the day: it stays running with any other.
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && jobs.schedule(job().setExpedited(true).build()) == JobScheduler.RESULT_SUCCESS) return
      jobs.schedule(job().build())
    }

    /** It has come back. Android lets the app's window forward because the browser's page is in the same task, over it. */
    fun returns(context: Context) {
      if (!open) return
      context.startActivity(
        Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP),
      )
    }

    /** Murmur has it, or it never will. */
    fun over(context: Context) {
      open = false
      context.getSystemService<JobScheduler>()?.cancel(ID)
    }
  }
}
