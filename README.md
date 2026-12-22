# POI Analyzer

Web map to find Wayspot candidates and see in which cells PokéStops and gyms fit. It works on phones and computers, anywhere in the world.

- Draws the level 14 and 17 S2 cells. Those missing three or fewer POIs for another gym stand out in amber, and in red if only one is missing.
- Looks for candidates in OpenStreetMap only in the visible area, and keeps them in the browser for 14 days.
- Sorts them into good, possible, doubtful and not eligible, with the reason. Doubtful ones are not hidden.
- Moves to not eligible whatever is on the grounds of a school for minors, using the school areas in OpenStreetMap. Schools mapped only as a point have no area, so what surrounds them has to be checked by eye.
- Crosses the candidates with the existing POIs and tells how many are missing for the next gym (2, 6 and 20 stops and gyms per L14 cell).

## Development

```bash
npm install
npm run dev
npm test
npm run build
```

It is a static site with no server of its own: TypeScript, Vite and MapLibre GL.

## Map keys

`VITE_CARTO_KEY` and `VITE_ESRI_KEY` are set at build time, from the repository secrets `CARTO_KEY` and `ESRI_KEY`. They reach the browser, so they must be restricted to the app's domain. Without its key, a layer does not appear.

## Languages

Code, URLs and stored values are in English. Texts are written in English with `t('...')` and their Spanish translation goes in `src/es.ts`. The tests fail if any is missing. `src/legacy.ts` keeps old links and data, which had Spanish names, working.

## Existing POIs

PokéStops and gyms come from the public Pokémon GO map, without an account, a script or a server of ours: the browser asks for the area on screen (`src/game.ts`). Areas are level 12 S2 cells, one request each, at most 12 per view, and they are not asked for again for a day. If the map rejects the requests, the app stops and says so. The approach comes from [campfire-map](https://github.com/topi314/campfire-map) (Apache 2.0). That interface is not documented and may change without notice.

The game rules on what counts. What only Wayfarer knows is kept, to avoid proposing it again, but does not count as a stop or gym.

### Optional: Power Spots and Wayspots outside the game

`public/wayfarer.user.js` is a userscript for Tampermonkey (computers, and Firefox and Edge on Android) or Userscripts (Safari on iPhone). The app tells it which area is on screen, and it asks Wayfarer for the POIs of that area with the same address the Wayfarer map uses. The browser adds the user's session by itself, so there are no cookies to copy, no server in between, and neither the app nor the script sees the session.

Areas are level 12 S2 cells, at most 12 per view, one request at a time with a pause, and they are not asked for again for a day. It is off until the user turns it on. If Wayfarer answers with a sign-in page, a captcha or a rejection, it stops and says so; it does not retry by itself. If the browser does not add the session from the app's page, a Wayfarer tab opened by the user makes the same requests and closes itself.

On the Wayfarer site the script does nothing in tabs that were not opened from the app, so it does not get in the way of other tools. The Scopely terms forbid extracting its content and automating its site, so the account may be sanctioned.

An L14 cell is only treated as reviewed if it has been loaded whole, or if you mark it by hand. Otherwise the app does not claim that a cell is free.

Cells can also be marked by hand, and JSON, GeoJSON and CSV files can be imported.

## Favourites and drafts

Candidates marked as favourites form a route that can be sorted, opened in Google Maps, sent to a phone by link or QR code and exported as KML for My Maps. The link carries the route after the hash, which never reaches a server.

A draft can be saved in Wayfarer from each place. The app asks the same script, which makes two requests to Wayfarer with the user's session: create and save. It takes one click per draft and never submits the nomination. The script reads the `XSRF-TOKEN` cookie and only returns it to Wayfarer. If Wayfarer asks for a captcha, it stops. On the submit pages it also helps the page itself: if the precise location Wayfarer asks for does not arrive, it hands over the last real or approximate one from the browser. The Scopely terms forbid automating its site and the account could be suspended. The drafts interface is not public and may change without notice.

Chrome on Android and Safari without extensions cannot run the script on their own. There the app offers a bookmark: a short `javascript:` address that loads the same `wayfarer.user.js` when the user runs it on the Wayfarer page. The app opens Wayfarer with the title and location after the hash, and each run saves that one draft.

## Limits

- The rules for cells and Power Spots are community observations, not official rules.
- The Voyager (CARTO) and Satellite (Esri) layers use keys with a monthly quota. The Esri one expires after a year at most and must be renewed.
- The IGN aerial imagery only covers Spain.
- Data is not synced between devices: the file has to be exported and imported. The route can be sent with a link.

## Data

© OpenStreetMap contributors (ODbL). Basemap by OpenFreeMap and OpenMapTiles. Voyager by CARTO. Satellite by Esri. PNOA aerial imagery by IGN.
