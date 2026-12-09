// When something was added, in a line: a phone in Settings › Devices, a
// Murmur in the app's own page. Kept by itself so the app's own page, which
// is bundled into the app, carries nothing else along with it.

const day = (t: number) => new Date(t).setHours(0, 0, 0, 0)

/** "Added today", "Added yesterday", then the date ("Added 12 Oct", with the year once it's not this one). */
export function addedWords(added: number, now = Date.now()) {
  const days = Math.round((day(now) - day(added)) / 86_400_000)
  if (days <= 0) return 'Added today'
  if (days === 1) return 'Added yesterday'
  const sameYear = new Date(added).getFullYear() === new Date(now).getFullYear()
  return `Added ${new Date(added).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: sameYear ? undefined : 'numeric' })}`
}
