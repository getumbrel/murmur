/**
 * Whether a touch was taken away, not lifted. A swipe for Android's Back lands on the page like any other, and moves a
 * little before Android takes it. So what a touch does, it does as the finger lifts, not as it lands, and one that's
 * taken does nothing: or going back would also close, turn or forget what was under the finger.
 */
export const taken = (e: { type: string }) => e.type === 'pointercancel'
