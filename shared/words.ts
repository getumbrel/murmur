/** "Juniper", "Juniper and Sage", "Juniper, Sage and Otto". */
export const inWords = (names: readonly string[]) =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '')

/** The same in a few words, however many there are: "Juniper, Sage and 3 others". */
export const fewInWords = (names: readonly string[]) =>
  names.length > 3 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} others` : inWords(names)
