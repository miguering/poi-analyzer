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

`public/wayfarer.user.js` is a userscript that opens the app inside the Wayfarer site, in a frame over its map. It works with Tampermonkey on computers and on Firefox and Edge for Android, and with Userscripts on Safari for iPhone.

As you move around in the app, the script moves the Wayfarer map underneath to the same area, and that map requests its POIs as usual. The script makes no map requests of its own: it listens to the responses and passes them on. The map underneath is a fixed size, 1200 px on phones and 1700 px on computers, so that whole L14 cells fit in it, and it only moves when the view leaves what it has loaded. It never signs in for you: without a session it steps aside, and it does the same whenever Wayfarer shows a dialog.

Browsers may block or wipe the storage of a framed site, so `src/storage.ts` keeps the data through the script, in an IndexedDB database of the Wayfarer site. The first time it is opened from the app's own tab, the favourites and POIs saved there are copied over.

The Scopely terms forbid extracting its content and automating its site, so the account may be sanctioned. The map hook relies on how the site is built today and may stop working without notice.

An L14 cell is only treated as reviewed if it has been seen whole and up close in Wayfarer, or if you mark it by hand. Otherwise the app does not claim that a cell is free.

Cells can also be marked by hand, and JSON, GeoJSON and CSV files can be imported.

## Favourites and drafts

Candidates marked as favourites form a route that can be sorted, opened in Google Maps, sent to a phone by link or QR code and exported as KML for My Maps. The link carries the route after the hash, which never reaches a server.

A draft can be saved in Wayfarer from each place. The app asks the same script, which makes two requests to Wayfarer with the user's session: create and save. It takes one click per draft and never submits the nomination. The script reads the `XSRF-TOKEN` cookie and only returns it to Wayfarer. If Wayfarer asks for a captcha, it stops. On the submit pages it also helps the page itself: if the precise location Wayfarer asks for does not arrive, it hands over the last real or approximate one from the browser. The Scopely terms forbid automating its site and the account could be suspended. The drafts interface is not public and may change without notice.

## Limits

- The rules for cells and Power Spots are community observations, not official rules.
- The Voyager (CARTO) and Satellite (Esri) layers use keys with a monthly quota. The Esri one expires after a year at most and must be renewed.
- The IGN aerial imagery only covers Spain.
- Data is not synced between devices: the file has to be exported and imported. The route can be sent with a link.

## Data

© OpenStreetMap contributors (ODbL). Basemap by OpenFreeMap and OpenMapTiles. Voyager by CARTO. Satellite by Esri. PNOA aerial imagery by IGN.
