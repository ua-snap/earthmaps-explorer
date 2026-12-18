// Rebuilds data/places.json and data/place-names.json from the EarthMaps
// community list (https://earthmaps.io/places/communities).
//
//   node scripts/update-places.mjs
//
// Kept: every Alaska, Yukon and Northwest Territories community, plus the
// northern British Columbia communities Northern Climate Reports covers (tag
// "ncr"). All are inside the CMIP6 domain (north of 49.95°N).
//
// Keys: Alaska communities keep their plain name ("Fairbanks"); the others get
// their province or territory ("Whitehorse, YT"), so names shared across the
// border stay distinct ("Minto" and "Minto, YT").
//
// Coordinates already in data/places.json are kept, so the bundled demo
// responses (data/Fairbanks*.json, data/Anchorage*.json) still match their points.

import { readFileSync, writeFileSync } from 'node:fs'

const SOURCE = 'https://earthmaps.io/places/communities'
const REGIONS = { Alaska: '', Yukon: 'YT', 'Northwest Territories': 'NT', 'British Columbia': 'BC' }
const wanted = (c) =>
  Object.hasOwn(REGIONS, c.region) && (c.region !== 'British Columbia' || c.tags.split(',').includes('ncr'))

const response = await fetch(SOURCE, { signal: AbortSignal.timeout(60_000) })
if (!response.ok) throw Error(`${SOURCE} returned HTTP ${response.status}`)
const communities = (await response.json()).filter(wanted)

const previous = JSON.parse(readFileSync('data/places.json'))
const places = {}
const names = {}
for (const c of communities) {
  const key = REGIONS[c.region] ? `${c.name}, ${REGIONS[c.region]}` : c.name
  if (Object.hasOwn(places, key)) throw Error(`Two communities would share the key "${key}"`)
  places[key] = previous[key] || [c.latitude, c.longitude]
  const alt = c.alt_name
    .split(' / ')
    .map((name) => name.trim())
    .filter(Boolean)
  names[key] = alt.length ? { region: c.region, alt } : { region: c.region }
}

const sorted = (object) => Object.fromEntries(Object.entries(object).sort(([a], [b]) => a.localeCompare(b, 'en')))
writeFileSync('data/places.json', JSON.stringify(sorted(places)) + '\n')
writeFileSync('data/place-names.json', JSON.stringify(sorted(names)) + '\n')

const lost = Object.keys(previous).filter((key) => !Object.hasOwn(places, key))
const counts = Object.groupBy(Object.values(names), (n) => n.region)
console.log(
  `${Object.keys(places).length} places:`,
  Object.entries(counts)
    .map(([region, list]) => `${region} ${list.length}`)
    .join(', '),
)
if (lost.length) console.warn('No longer in the EarthMaps list:', lost.join(', '))
