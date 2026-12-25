/** "Juniper", "Juniper and Sage", "Juniper, Sage and Otto". */
export const inWords = (names: readonly string[]) =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '')
