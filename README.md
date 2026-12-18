# EarthMaps Explorer

A local Vue 3 climate explorer for SNAP. The initial view is a saved EarthMaps comparison. No Claude call occurs until you submit a question.

## Run on your Mac

Use Node 22.12+ or 24 and the current Claude Code CLI. The built web app is included. From the unpacked folder run:

    node server.mjs

Visit http://127.0.0.1:4173 in your browser. Stop with Control-C. No npm install is needed to run this build. The server uses the Node standard library only. It binds to loopback and checks host and request origin. Keep it local.

For natural language install Claude Code per https://code.claude.com/docs/en/overview and run the following in Terminal with your authorized account.

    claude auth login
    claude auth status
    claude -p "Reply with OK"

Use the same terminal environment to launch Node. Set CLAUDE_BIN to the absolute CLI path if needed. This uses print mode, disables built-in tools, supplies an empty strict MCP config and disables session persistence. It removes ANTHROPIC_API_KEY and ANTHROPIC_AUTH_TOKEN from the child environment to favor CLI login. Your CLI account, provider configuration, plan, usage limits and organization policies apply. A Claude web login alone does not install or authenticate the CLI. No credentials are entered into Vue. Questions and current selections go to Claude. EarthMaps and Zeus receive fixed data requests. Stadia Maps (OpenMapTiles/OpenStreetMap) supplies the basemap, keyless on localhost only. No MCP server or production changes required.

## Five-minute demo

1. Show the saved July 2030–2050 temperature comparison. Expand “Inspect A2UI messages” and point out the component list and /climate/series binding.
2. Ask “Compare Fairbanks and Anchorage July air temperature 2030 to 2050 for SSP245 and SSP585 as a chart and table.”
3. Ask “Keep SSP585 and show a map too.” Move the map year slider. Try “Add a Zeus daily precipitation overlay for July 2050.” The separate raster can also be enabled manually.
4. Use the CSV button. Ask for a table only and compare the new component tree.
5. For less network dependency start with PREFER_SAVED=1 node server.mjs. This uses the two saved temperature datasets whenever eligible. Other queries still need the API. Manual controls and Reset demo work without Claude.

## Architecture and scope

Claude returns a constrained view plan. climate.mjs validates it and compiles it into A2UI 1.0 createSurface, updateDataModel and updateComponents messages. src/a2ui.js validates messages with @a2ui/web_core/v1_0 and binds via its DataModel; src/App.vue renders the custom Column, TrendChart, ClimateMap and DataTable catalog with the Vue components in src/components/. The catalog ID is a local identifier. This is a focused single-surface renderer with local interactions, not a general A2UI client. Downloads and period means are deterministic. Follow-ups use the previous selection, not a chat archive. Unsubmitted manual changes are also part of that selection.

The monthly CMIP6 EarthMaps endpoint supports the variables, models and scenarios shown in the controls. Choose up to three communities, three scenarios, one variable and one model over up to 61 years. Month 0 averages the 12 monthly values equally. Annual results omit incomplete years. An annual average of monthly maxima is not the year's extreme. No unit transformations beyond the EarthMaps response. Check model availability, scenario membership and missing years before scientific use. Places are a saved Alaska subset keyed by name, with approximate demo points at 64.84,-147.72 and 61.22,-149.90. The demo files contain the actual JSON response data for those points, 2030–2050 tas, downloaded December 17, 2026. Live results are cached in memory until eviction or restart. Each source link identifies the request used.

The optional Zeus WMS overlay is a distinct downscaled 7ModelAvg precipitation raster on day one of the chosen month (July in annual mode). Its scenario selector uses the selected scenarios. It uses the server default style, with no calibrated legend. Do not interpret colors quantitatively. The client requests a fixed EPSG:3857 image via raster.mjs. Layer names and time coordinates were checked against partial GetCapabilities output, but GetMap timed out during development. Verify image, reprojection and default styling from your network before presenting. If the server requires a published style or native CRS, adapt raster.mjs and the corresponding map bounds. The point symbols are EarthMaps series and work separately.

Sources: https://earthmaps.io/cmip6/ and https://earthmaps.io/places/ and https://earthmaps.io/cmip6_downscaled/ (SNAP, University of Alaska Fairbanks, CC BY 4.0 unless otherwise specified). Raster service https://zeus.snap.uaf.edu/rasdaman/ows . Fallback Alaska outline from https://github.com/PublicaMundi/MappingAPI/blob/master/data/geojson/us-states.json . Basemap © Stadia Maps © OpenMapTiles © OpenStreetMap contributors (https://stadiamaps.com/). CARTO's basemaps were dropped because they now require an API key.

## Develop

    npm ci
    npm test
    npm run build
    npm start
    npm run format   # Prettier, configured in .prettierrc.json

Project layout:

    server.mjs        Local HTTP server: /ask (Claude + EarthMaps), /raster, static dist/
    climate.mjs       Shared rules: options, validate(), series(), A2UI messages()
    raster.mjs        Zeus WMS overlay proxy
    test.mjs          node:test unit tests
    data/             Places, Alaska outline, bundled EarthMaps responses
    src/main.js       Front-end entry
    src/App.vue       Page layout, request/response handling, CSV export
    src/a2ui.js       Validates and unpacks the server's A2UI messages
    src/constants.js  Month names, palette, panel titles
    src/components/   TrendChart, ClimateMap, DataTable, ManualControls
    src/style.css     Styles

Rebuild after frontend or climate module changes. For details see https://a2ui.org/ and https://code.claude.com/docs/en/cli-reference . The code uses the locally authenticated CLI, not a hosted multiuser API. No production deployment or public authentication is included.
