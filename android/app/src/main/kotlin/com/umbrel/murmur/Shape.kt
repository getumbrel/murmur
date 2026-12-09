// The shape of the window, said to the page.
// The twin of ios/Murmur/Shape.swift, for what Android has.
//
// A page knows its width, its height and the safe areas (CSS's env()). On a
// phone that folds, a window has more to it than that: the fold, while the
// phone is part open. androidx.window says where it is (a FoldingFeature), and
// this passes it on, as an attribute and lengths on <html> that the page lays
// itself out by (src/styles.css, "The shape of the window"; docs/ANDROID.md).
// Android stands nothing down a side of the screen the way an iPhone Duo does,
// so there's no data-rail here, and nothing is ever over a corner.

package com.umbrel.murmur

import android.app.Activity
import android.view.View
import androidx.window.layout.FoldingFeature
import androidx.window.layout.WindowInfoTracker
import androidx.window.layout.WindowLayoutInfo
import kotlinx.coroutines.flow.Flow
import java.util.Locale

/** The fold, in the page's own CSS pixels, measured from the web view's left or top. */
data class Fold(
  /** "vertical" runs top to bottom, with a side each side of it (held like a book); "horizontal" runs across (stood like a laptop). */
  val axis: String,
  /** Where it starts, and how much it takes, the room left beside the crease included. */
  val start: Double,
  val size: Double,
) {
  companion object {
    /** Room left either side of the crease, as iOS asks for around its own: a seamless fold has no width of its own. */
    const val ROOM_DP = 12.0

    /**
     * Where a fold is in a web view, from where it is in the window: `featureStart` and `featureEnd` along the axis that
     * crosses it, in device pixels, and the web view's own start and length along that axis. Null when the web view
     * doesn't reach it. A web view's CSS pixel is a density-independent pixel.
     */
    fun of(axis: String, featureStart: Int, featureEnd: Int, viewStart: Int, viewLength: Int, density: Float): Fold? {
      val start = featureStart - viewStart
      val end = featureEnd - viewStart
      if (end < 0 || start > viewLength) return null
      return Fold(axis, start / density - ROOM_DP, (end - start) / density + 2 * ROOM_DP)
    }
  }
}

object Shape {
  /**
   * The fold the web view has across it, while the phone is part open or the fold divides the window.
   * @param pretend While developing on a phone with no fold (MainActivity's `fold` extra): "vertical" or "horizontal".
   */
  fun read(info: WindowLayoutInfo?, view: View, pretend: String? = null): Fold? {
    if (pretend != null) return pretended(pretend, view)
    val feature = info?.displayFeatures?.filterIsInstance<FoldingFeature>()?.firstOrNull {
      it.state == FoldingFeature.State.HALF_OPENED || it.isSeparating
    } ?: return null
    val at = IntArray(2)
    view.getLocationInWindow(at)
    val density = view.resources.displayMetrics.density
    val bounds = feature.bounds
    return if (feature.orientation == FoldingFeature.Orientation.VERTICAL) {
      Fold.of("vertical", bounds.left, bounds.right, at[0], view.width, density)
    } else {
      Fold.of("horizontal", bounds.top, bounds.bottom, at[1], view.height, density)
    }
  }

  /** A seamless fold, half open, across the middle of the window, as a folding phone's tracker would report it. */
  private fun pretended(axis: String, view: View): Fold? {
    val window = view.rootView
    val at = IntArray(2)
    view.getLocationInWindow(at)
    val density = view.resources.displayMetrics.density
    return when (axis) {
      "vertical" -> Fold.of(axis, window.width / 2, window.width / 2, at[0], view.width, density)
      "horizontal" -> Fold.of(axis, window.height / 2, window.height / 2, at[1], view.height, density)
      else -> null
    }
  }

  /** Sets it on the page: before its first paint when it runs as the document starts, and again each time it changes. */
  fun script(fold: Fold?): String {
    fun px(value: Double) = "'%.1fpx'".format(Locale.ROOT, value)
    return """
      (() => {
        const apply = () => {
          const html = document.documentElement
          const fold = ${fold?.let { "'${it.axis}'" } ?: "null"}
          fold === null ? delete html.dataset.fold : (html.dataset.fold = fold)
          for (const [name, value] of [['--fold-start', ${fold?.let { px(it.start) } ?: "null"}], ['--fold-size', ${fold?.let { px(it.size) } ?: "null"}]]) {
            value === null ? html.style.removeProperty(name) : html.style.setProperty(name, value)
          }
          // (Said as a resize too: what was measured in the old shape is measured again.)
          dispatchEvent(new Event('murmur:shape'))
          dispatchEvent(new Event('resize'))
        }
        if (document.documentElement) return apply()
        const waiting = new MutationObserver(() => {
          if (!document.documentElement) return
          waiting.disconnect()
          apply()
        })
        waiting.observe(document, { childList: true })
      })()
    """.trimIndent()
  }

  /** The window's layout, as it changes, for the pages in it. */
  fun layouts(activity: Activity): Flow<WindowLayoutInfo> = WindowInfoTracker.getOrCreate(activity).windowLayoutInfo(activity)
}
