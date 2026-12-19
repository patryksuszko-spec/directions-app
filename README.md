# Directions app

A route picker for iPhone. It checks TomTom live traffic, applies the driver's own highway, back-road and side-street rules, and opens the chosen route in Google Maps.

- `engine.js` holds the routing rules, `app.js` the screens, `sample.js` the made-up city used without a key.
- `node test.js` checks the rules.
- The TomTom key is typed into Settings on each phone and is never stored in this repository.

## Security
- No server, no accounts, no database. The key, addresses and logged drives stay in the phone's browser.
- The page may only load its own files and talk to `api.tomtom.com`. Inline code, HTML from text, and running inside another page are blocked.
- Saved settings and everything TomTom sends back are checked before use.
- No outside libraries are loaded at run time. Leaflet 1.9.4 and the Overpass font are kept in this repository.
