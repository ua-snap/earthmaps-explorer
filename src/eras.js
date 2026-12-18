// Era styles: a Zeus layer can come with sibling styles for different periods
// (e.g. 1980–2009, 2040–2069, 2070–2099; see wms.mjs eraStyles). The map
// switches between them as its year slider moves. No browser dependencies,
// so the tests can import this.

/**
 * For a layer shown with an era style (see wms.mjs eraStyles), the style of
 * the same family whose years include `year`: the current one if it does, a
 * sibling if one does, otherwise null (keep the current style).
 */
export function eraStyleFor(entry, styleName, year) {
  const current = entry?.styles.find((style) => style.name === styleName)
  if (!current?.era) return null
  const covers = (style) => style.era.years[0] <= year && year <= style.era.years[1]
  if (covers(current)) return current.name
  return entry.styles.find((style) => style.era?.family === current.era.family && covers(style))?.name ?? null
}
