// Display-only constants shared by the Vue components.

/** Index 0 is the annual mean (selection.month === 0); 1–12 are calendar months. */
export const months = [
  'Annual mean',
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

/** Series colours, in series order (place-major, then scenario). */
export const palette = [
  '#027974',
  '#c35221',
  '#604cb1',
  '#1964af',
  '#ab3672',
  '#68742e',
  '#974423',
  '#0f829d',
  '#48486a',
]

export const panelTitles = {
  TrendChart: 'Yearly comparison',
  ClimateMap: 'Community map',
  DataTable: 'Data by year',
}

/** Inclusive list of years for a selection. */
export function yearsOf(selection) {
  return Array.from({ length: selection.end - selection.start + 1 }, (_, i) => selection.start + i)
}
