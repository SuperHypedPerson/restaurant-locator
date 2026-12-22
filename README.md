# Restaurant Locator

A mobile-friendly web app that finds restaurants near a point you choose, with a budget filter, cuisine filter, and distance filter. Each restaurant has a detail page with an overview, reviews, sources, and a combined star rating.

It is plain HTML, CSS and JavaScript with no build step.

## Run it

Serve the folder with any static server, because the browser blocks some features on `file://`:

```bash
python3 -m http.server 8080
# then open http://localhost:8080
```

Or deploy it to GitHub Pages, Netlify, or Vercel as a static site.

## How to use it

1. Type an address or area and press **Search**, press **📍 Near me**, or tap the map to pin a spot.
2. Adjust **Distance**, **Max budget**, and **Sort by**, and tap cuisine chips to filter.
3. Tap a card or map marker to open the detail page.

## Data sources

| Source | Needs a key | What it gives |
| --- | --- | --- |
| OpenStreetMap (Overpass API, Nominatim for addresses) | No | Names, cuisines, addresses, opening hours, phone, website, price tag where mapped |
| Google Places API (New) | Yes, add it under **⚙ Sources** | Star rating, review count, price level, written reviews, editorial summary |

Ratings are combined as a **review-count-weighted average** across every source that rated the place. Places that appear in more than one source are merged when their names match and they are within about 150 m, so a restaurant missing from Google Maps can still appear from OpenStreetMap, and the reverse.

The Google key is stored only in the visitor's browser (`localStorage`). Because this is a browser app, **restrict the key** in Google Cloud to your site's HTTP referrer and to the Places API only.

## Known gaps

- **Menus and prices from menus are not implemented yet.** Neither OpenStreetMap nor the Google Places API publishes full menus. Extracting them needs a server-side scraper of each restaurant's website, because browsers cannot read other sites (CORS). The detail page has a placeholder ready for menu items (`{ section, item, price }`).
- **The Google adapter has not been run against the live API** in the build environment. It follows the Places API (New) documentation and needs a real key to confirm. The OpenStreetMap path and the merge logic are tested with mocked responses.
- **Reviews** come only from Google right now. Other review sources (e.g. Foursquare, Tripadvisor) can be added as new adapters in `js/providers.js`; their terms of use should be checked first.
- Many OpenStreetMap places have no price or rating, so the budget filter keeps them only when **Include places with unknown prices** is ticked.

## Files

- `index.html`: page structure and dialogs
- `styles.css`: colours and layout
- `js/providers.js`: data sources, merging, and rating calculation
- `js/app.js`: search, filters, map, list, and detail page
