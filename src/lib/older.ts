// What the oldest browsers Murmur opens in don't have yet (`build.target` in vite.config.ts), filled in before anything
// asks for it. The first import of every page of Murmur's, so the rest is written as if every browser had them.
// older.test.ts says when something else needs to be here.

URL.canParse ??= (url, base) => {
  try {
    return !!new URL(url, base)
  } catch {
    return false
  }
}

AbortSignal.any ??= (signals: Iterable<AbortSignal>) => {
  const any = new AbortController()
  for (const signal of signals) {
    if (signal.aborted) {
      any.abort(signal.reason)
      break
    }
    signal.addEventListener('abort', () => any.abort(signal.reason), { signal: any.signal })
  }
  return any.signal
}

// Chrome before 119 (which can't take a colour from another either) refuses a style that falls back to nothing for a
// property registered without a value: `var(--tw-ring-inset,)`. That's how Tailwind writes outlines, blurs, frosted glass
// and swipes, so it drew none of them. There those properties aren't registered but have no value on every element, as
// Tailwind has them in browsers that can't register any.
if (!CSS.supports('color', 'rgb(from red r g b)')) {
  for (const sheet of document.styleSheets) {
    // (One that isn't Murmur's, such as a browser extension's, can't be read.)
    if (!sheet.href?.startsWith(location.origin)) continue
    const bare: string[] = []
    for (let i = sheet.cssRules.length - 1; i >= 0; i--) {
      const rule = sheet.cssRules[i] as CSSPropertyRule
      if (rule.initialValue !== null) continue
      bare.push(`${rule.name}: initial`)
      sheet.deleteRule(i)
    }
    if (bare.length) sheet.insertRule(`@layer properties { *, ::before, ::after, ::backdrop { ${bare.join('; ')} } }`)
  }
}

export {}
