# EarthMaps Explorer

A local Vue 3 climate explorer for SNAP. The initial view is a saved EarthMaps comparison. No Claude call occurs until you submit a question.

## Run on your Mac

Use Node 22.12+ or 24 and the current Claude Code CLI. The web app is not checked in (dist/ is ignored by git), so install and build it first. From the project folder run:

    npm ci
    npm run build
    npm run dev

Visit http://127.0.0.1:4173 in your browser. Stop with Control-C. Rebuild after changing anything under src/. The server binds to loopback and checks host and request origin. Keep it local.

For natural language install Claude Code per https://code.claude.com/docs/en/overview and run the following in Terminal with your authorized account.

    claude auth login
    claude auth status
    claude -p "Reply with OK"

Use the same terminal environment to launch Node. Set CLAUDE_BIN to the absolute CLI path if needed. This uses print mode, disables built-in tools, supplies an empty strict MCP config and disables session persistence. It removes ANTHROPIC_API_KEY and ANTHROPIC_AUTH_TOKEN from the child environment to favor CLI login. Your CLI account, provider configuration, plan, usage limits and organization policies apply. A Claude web login alone does not install or authenticate the CLI. No credentials are entered into Vue. Questions and current selections go to Claude. Questions also carry a compact index of the WMS layer catalog. EarthMaps receives fixed data requests. The server reads WMS capabilities from SNAP's GeoServer and Rasdaman; the browser loads map tiles directly from them. No MCP server or production changes required.

## Five-minute demo

1. Show the saved July 2030–2050 temperature comparison. Expand “Inspect A2UI messages” and point out the component list and /climate/series binding.
2. Ask “Compare Fairbanks and Anchorage July air temperature 2030 to 2050 for SSP245 and SSP585 as a chart and table.”
3. Ask “Keep SSP585 and show a map too.” Move the map year slider. Try “Add the mid-century air freezing index layer.” Layers can also be found with the search box under the map.
4. Ask “What happens to permafrost and wildfire around Fairbanks?” to get the place report. Switch tabs between places.
5. Use the CSV button. Ask for a table only and compare the new component tree.
6. For less network dependency start with PREFER_SAVED=1 node server.mjs. This uses the two saved temperature datasets whenever eligible. Other queries still need the API. Manual controls and Reset demo work without Claude.

## Architecture and scope

Claude returns a constrained view plan. climate.mjs validates it and compiles it into A2UI 1.0 createSurface, updateDataModel and updateComponents messages. src/a2ui.js validates messages with @a2ui/web_core/v1_0 and binds via its DataModel; src/App.vue renders the custom Column, TrendChart, ClimateMap, DataTable and PlaceReport catalog with the Vue components in src/components/. The catalog ID is a local identifier. This is a focused single-surface renderer with local interactions, not a general A2UI client. Downloads and period means are deterministic. Follow-ups use the previous selection, not a chat archive. Unsubmitted manual changes are also part of that selection.

The monthly CMIP6 EarthMaps endpoint supports the variables, models and scenarios shown in the controls. Choose up to three communities, three scenarios, one variable and one model over up to 61 years. Month 0 averages the 12 monthly values equally. Annual results omit incomplete years. An annual average of monthly maxima is not the year's extreme. Values are as EarthMaps returns them unless you switch units or change mode (below). Check model availability, scenario membership and missing years before scientific use. Places are communities from the EarthMaps list (https://earthmaps.io/places/communities), saved in data/places.json: all 565 in Alaska, all in the Yukon (76) and Northwest Territories (46), and the 41 northern British Columbia communities that Northern Climate Reports covers, 728 in all and all inside the CMIP6 domain (north of 49.95°N). Alaska communities are keyed by name ("Fairbanks"), the others with their territory or province ("Whitehorse, YT"), since a few names occur on both sides of the border ("Minto", "Minto, YT"). Fairbanks and Anchorage keep the approximate demo points 64.84,-147.72 and 61.22,-149.90 that the bundled responses were downloaded for. To refresh the list, run node scripts/update-places.mjs; it keeps coordinates already saved. The demo files contain the actual JSON response data for those points: 2030–2050 tas, downloaded December 17, 2026, and the 1981–2010 tas baseline (data/<place>-1981-2010.json), downloaded December 18, 2026. Live results are cached in memory until eviction or restart. Each source link identifies the request used.

Map layers come from SNAP's GeoServer (https://gs.earthmaps.io/geoserver/wms) and Rasdaman (https://zeus.snap.uaf.edu/rasdaman/ows). wms.mjs reads both GetCapabilities documents (Rasdaman's is about 140 MB, so the first build takes a few seconds and up to ~0.5 GB of memory), keeps a compact catalog in .cache/wms-catalog.json for a day, and validates each selection's layers (up to four; style, dimensions and opacity). The map uses Alaska Albers (EPSG:3338) with SNAP's alaska_osm basemap, because Rasdaman renders EPSG:3857 transposed. On Rasdaman, a named style is a preset that fixes the slice (era, model, scenario) and colour table, and dimension parameters are ignored; layers without a style render raw near-black values and are left out of the catalog, which also removes the daily cmip6_downscaled layers. Rasdaman's WMS titles are just coverage names, so the catalog build also reads each coverage's WCS DescribeCoverage metadata for a readable title and units: its ras:Title, else a single band's long_name, else the CF title. Coverages that would share a title get the part of their name that differs, for example "(BUI)" or "(patch31d)". Work-in-progress layers (GeoServer's playground workspace, and names or titles with the word "test", "testing" or "tmp") are marked Test, left out of the layer search unless "Include test and playground layers" is ticked (the choice is remembered in the browser), and left out of the layer index sent to Claude. Rasdaman legends are drawn from each style's colour table; GeoServer legends use GetLegendGraphic. The community point symbols are EarthMaps series and work separately from the layers.

Two switches above the summary change how values are shown. Both are part of the selection, so Claude can set them ("show it in Fahrenheit", "how much warmer than 1981–2010?") and every panel, the CSV and the summary agree. Units: metric, or US (°F, mph, inches); cloud cover and sea ice stay in %. A change in °F is the °C change × 9/5, without the +32. "Change from 1981–2010" subtracts each series' own 1981–2010 average from the modelled historical run (same model, month and place; at least 20 of the 30 years must be complete). The server fetches that baseline only in change mode. The model range then measures each model from its own baseline, which removes each model's overall warm or cold bias. The chart marks zero, and the stat cards show the baseline average.

With the Ensemble model, the chart shades the range across the individual CMIP6 models behind each line. EarthMaps returns every model in the same response, so this needs no extra requests. For each year, the band runs from the lowest to the highest single-model value, computed with the same month rules as the line. A year needs at least three models to get a band. The tooltip shows the range, and "Show model range" turns the shading off (the choice is remembered in the browser). The band shows how far individual models differ in a given year; it is not a confidence interval.

Each view opens with a plain-language summary (summary.mjs). All of its numbers are computed in code: for each series, the averages of the first and last quarter of the period (1 to 10 years each), the change between those averages as shown, the trend per decade (series of 10 years or more), the highest and lowest years, and the period averages. A template sentence built from these facts appears immediately. The browser then sends the summary's id to POST /summary, and the server asks Claude to reword the stored facts, with the user's question if there was one. Claude never sees anything the browser sends back. Claude's text replaces the template only if every number in it appears in the facts and it has no markdown; otherwise, or if Claude is unavailable, the template stays. A newer view stops an unfinished rewording. The wording is not checked beyond its numbers.

The play button next to the map's year slider steps through the selected years, one every 0.8 s, and stops at the end; dragging the slider pauses it. The markers, the clicked-point panel and a dashed line on the chart follow the slider year. WMS time dimensions don't fit the slider: the only GeoServer layer with one is a 2015 monthly climatology. On Zeus, time lives in the styles instead: many layers have sibling styles for different eras (for example historical 1980–2009, mid-century 2040–2069, late-century 2070–2099). The catalog marks a style as an era when it states its years, in its name ("magt1m_2040_2069") or text ("2040-2069"), and another style of the same family does too. The family is the style name without era words. That gives 12 layers. Their layer card has "Match the year slider", on by default: when the slider enters another era's years, the layer switches to that era's style. Between eras it keeps the current one. Choosing a style by hand turns following off for that layer. Styles that name an era without stating its years ("Mid-Century Summer Days") are not switched, rather than guessing their years.

The place report (report.mjs, POST /report) adds four other EarthMaps datasets for each place in the comparison, one tab per place, each with a short computed summary, a table and its source link. Permafrost: extent and ground ice (Jorgenson et al. 2008), top-of-permafrost temperature (Obu et al. 2018), and GIPL 2.0 5-model projections averaged over 2021–2050, 2041–2070 and 2071–2100; depth to permafrost and talik thickness are averaged over the years that still have permafrost (permafrost base above 0) and say how many those are. Wildfire: ALFRESCO's chance of burning in a year, averaged over the point's HUC-12 watershed, with the return interval it implies, plus land cover and recorded fires at the point from /fire. Hydrology: annual precipitation, runoff, evapotranspiration and snowmelt and the year's peak snow water equivalent, each the mean of 10 models' decades; a year with a missing month is left out. Spruce beetles: the climate's protection against outbreaks (high, minimal or none) for low and medium snowpack, as the level most of the 4 models agree on; a tie shows as "mixed". These datasets come from CMIP5 runs, so they use RCP 4.5 and 8.5 and don't follow the variable, scenario, model or years above; only the units switch applies. Each section is a separate request (POST /report with the place, units and section name), so a section appears as soon as its data arrives and a failed one can be retried alone. Sections are fetched only when their tab is shown, are cached in the browser and on the server, and need the network (nothing is bundled for them). A dataset without data at a point (EarthMaps answers 404, or NaN outside a model's domain) says so instead of showing a table.

The place bar under the view's title shows the places being compared. × removes one and the search box adds one; either rebuilds the view. The search (places.mjs) matches as you type, ignoring case, accents and punctuation, and also matches alternative names from the EarthMaps list, often a name in an Alaska Native or First Nations language, or a former name such as Barrow for Utqiaġvik. The same matching applies to the places Claude names: "barrow", "Whitehorse" or "Behchoko" become the listed community, and a name that matches no community, or more than one, is reported as not in the list. The search in "Adjust data and views manually" adds to the selection until you press Apply.

Clicking the map explores that point (point.mjs, POST /point): the selected variable's yearly CMIP6 series from the EarthMaps point API for the grid cell containing the point, the nearest community, and each active layer's value. GeoServer values come from WMS GetFeatureInfo. Zeus has no GetFeatureInfo, so the server runs the style's own WCPS expression (the one that draws the map) sliced at the point through WCS ProcessCoverages; the 20 Zeus styles without a WCPS expression show no point value. Point values are re-read when layers or styles change. "Add this point to the comparison" adds the clicked point as a place, stored in the selection as a "lat,lon" string with 4 decimals (for example "64.6830,-148.5380") and shown as "64.683°N 148.538°W". Points count toward the three-place limit, and Claude keeps them in follow-ups.

Sources: https://earthmaps.io/cmip6/ and https://earthmaps.io/places/ and https://earthmaps.io/cmip6_downscaled/, and for the place report https://earthmaps.io/permafrost/ , https://earthmaps.io/alfresco/ , https://earthmaps.io/fire/ , https://earthmaps.io/hydrology/ and https://earthmaps.io/beetles/ (SNAP, University of Alaska Fairbanks, CC BY 4.0 unless otherwise specified). WMS services https://gs.earthmaps.io/geoserver/wms and https://zeus.snap.uaf.edu/rasdaman/ows . Fallback Alaska outline from https://github.com/PublicaMundi/MappingAPI/blob/master/data/geojson/us-states.json . Basemap © OpenStreetMap contributors, via SNAP's GeoServer (atlas_mapproxy:alaska_osm).

## Develop

    npm ci
    npm test
    npm run build
    npm run dev
    npm run format   # Prettier, configured in .prettierrc.json

Project layout:

    server.mjs        Local HTTP server: /ask (Claude + EarthMaps), /point, /summary, /report, /wms/catalog, static dist/
    climate.mjs       Shared rules: options, validate(), series(), A2UI messages()
    wms.mjs           WMS layer catalog (GeoServer + Rasdaman), era styles and layer validation
    point.mjs         Values at a clicked point (EarthMaps, GetFeatureInfo, WCPS)
    places.mjs        Community search: name matching, alternative names, resolving Claude's place names
    summary.mjs       Plain-language summary: computed facts, template text, checks on Claude's wording
    report.mjs        Place report: permafrost, wildfire, hydrology and spruce beetle sections
    test.mjs          node:test unit tests
    data/             Places and their other names, Alaska outline, bundled EarthMaps responses
    scripts/          update-places.mjs: rebuilds the place list from EarthMaps
    src/main.js       Front-end entry
    src/App.vue       Page layout, request/response handling, CSV export
    src/a2ui.js       Validates and unpacks the server's A2UI messages
    src/constants.js  Month names, palette, panel titles
    src/wms.js        Loads the catalog in the browser, builds Leaflet WMS layers
    src/eras.js       Picks the era style matching the map's year slider
    src/map/alaska.js EPSG:3338 CRS (Proj4Leaflet) and basemap
    src/components/   TrendChart, ClimateMap, PointPanel, LayerPanel, DataTable, PlaceReport, PlaceSearch, ManualControls
    src/style.css     Styles

Rebuild after frontend or climate module changes. For details see https://a2ui.org/ and https://code.claude.com/docs/en/cli-reference . The code uses the locally authenticated CLI, not a hosted multiuser API. No production deployment or public authentication is included.
