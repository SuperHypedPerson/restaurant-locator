# Restaurant Locator

A mobile-friendly web app that finds restaurants near a point you choose, with budget, cuisine and distance filters. Each restaurant has a detail page with an overview, reviews, a menu extracted from the restaurant's website, rating sources, and a combined star rating.

The front end is plain HTML, CSS and JavaScript. A small Node server (no dependencies) serves the app and handles the parts that need server-side work: the menu lookup and Tripadvisor requests.

## Run it

Requires Node 18 or newer.

```bash
# optional: enable Tripadvisor ratings and reviews
export TRIPADVISOR_API_KEY=your-key

node server/server.mjs
# open http://localhost:8080
```

Without the server, the app still works with OpenStreetMap and (if you add one in the browser) Google. Menus and Tripadvisor show a "needs the server" message. A static host such as GitHub Pages can serve the front end on its own, but then menus and Tripadvisor are off.

## How to use it

1. Type an address or area and press **Search**, press **📍 Near me**, or tap the map to pin a spot.
2. Adjust **Distance**, **Max budget** and **Sort by**, and tap cuisine chips to filter.
3. Tap a card or map marker to open the detail page. The menu loads from the restaurant's website.

## Data sources

| Source | Needs | What it gives | Where the key lives |
| --- | --- | --- | --- |
| OpenStreetMap (Overpass API, Nominatim for addresses) | Nothing | Names, cuisines, addresses, hours, phone, website | n/a |
| Tripadvisor Content API | `TRIPADVISOR_API_KEY` and a Tripadvisor developer account | Rating, review count, price level, cuisines, five recent reviews | Server environment variable |
| Google Places API (New) | A Google Cloud key and billing enabled | Rating, review count, price level, reviews | Browser `localStorage`, entered under **⚙ Sources** |
| Restaurant website (menu) | Nothing | Menu items with prices, grouped by the page's headings | n/a (fetched by the server) |

**Tripadvisor** is the second review source. It covers Singapore well and returns ratings for most restaurants. It needs a free Content API key from the Tripadvisor developer portal. Check the current quota and terms there before you go live: the app makes about 25 calls per uncached search (one search, then details and reviews for up to 12 places). Results are cached on the server for one hour. The app shows "Tripadvisor" attribution and links to each listing, as its terms require. Confirm the display rules before publishing.

Ratings are combined as a **review-count-weighted average** across every source that rated the place. Places that appear in more than one source are merged when their names match and they are within about 150 m. So a restaurant missing from Google Maps can still appear from OpenStreetMap or Tripadvisor.

The **Google key** is stored only in the visitor's browser. Restrict it in Google Cloud to your site's referrer and to the Places API. The **Tripadvisor key** stays on the server and is never sent to the browser.

## Menus

`GET /api/menu?url=<website>` fetches the restaurant's homepage, follows up to two links that look like menu pages on the same site, and pulls out lines with prices (S$, $, €, £, RM, US$). The nearest `<h1>`–`<h6>` heading above a price becomes its section.

- The server refuses non-http(s) URLs and private or local addresses, checks every redirect, and reads at most 2 MB per page.
- Results are cached for one hour.
- Extraction is heuristic. Menus that load with JavaScript, or are PDFs or images, will not be found. The page says so and lists which pages were checked. Prices should be confirmed with the restaurant.

## Known gaps

- **Google adapter not run live.** It follows the Places API (New) documentation. It needs a real key to confirm.
- **Tripadvisor adapter not run live.** It follows the Content API documentation and was tested against a mock API. It needs a real key to confirm, and the response fields should be checked against the current docs.
- **Menu extraction is heuristic.** It works on static HTML with prices next to item names. JavaScript-rendered and image menus are not covered.
- **Foursquare, Yelp and others** are not included. Yelp's coverage of Singapore is limited.
- Many OpenStreetMap places have no price or rating, so the budget filter keeps them only when **Include places with unknown prices** is ticked.

## Files

- `index.html`: page structure and dialogs
- `styles.css`: colours and layout
- `js/providers.js`: data sources, merging, rating calculation and client calls to the server
- `js/app.js`: search, filters, map, list, detail page and menu display
- `server/server.mjs`: static file server, menu extraction and Tripadvisor proxy
