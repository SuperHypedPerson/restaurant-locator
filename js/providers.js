/*
 * Data providers. Each provider returns plain restaurant records; mergeSources()
 * then combines records that describe the same place, so a place's rating
 * is a review-count-weighted average across every source that rated it.
 *
 * Restaurant record:
 * {
 *   name, lat, lon, address, phone, website, hours, cuisines: [],
 *   priceLevel: 1..4 | null,            // 1 = cheap, 4 = very expensive
 *   overview: string | '',
 *   sources: [{ name, rating, count, url }],  // rating: 0..5 | null
 *   reviews: [{ author, rating, text, time, source }],
 *   menu: [{ section, item, price }]    // not supplied by any current provider
 * }
 */
(function (global) {
  'use strict';

  const OSM_OVERPASS = 'https://overpass-api.de/api/interpreter';
  const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
  const GOOGLE_NEARBY = 'https://places.googleapis.com/v1/places:searchNearby';

  const KEY_STORAGE = 'rl.googlePlacesKey';

  function getGoogleKey() {
    try { return localStorage.getItem(KEY_STORAGE) || ''; } catch (e) { return ''; }
  }
  function setGoogleKey(k) {
    try {
      if (k) localStorage.setItem(KEY_STORAGE, k); else localStorage.removeItem(KEY_STORAGE);
    } catch (e) { /* storage blocked */ }
  }

  function haversineKm(lat1, lon1, lat2, lon2) {
    const R = 6371, toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1), dLon = toRad(lon2 - lon1);
    const a = Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }

  function normName(s) {
    return (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  }

  // ---------- Geocoding (OpenStreetMap Nominatim, free) ----------
  async function geocode(query) {
    const url = `${NOMINATIM}?format=json&limit=1&q=${encodeURIComponent(query)}`;
    const res = await fetch(url, { headers: { 'Accept-Language': 'en' } });
    if (!res.ok) throw new Error('Address lookup failed (' + res.status + ')');
    const data = await res.json();
    if (!data.length) return null;
    return { lat: parseFloat(data[0].lat), lon: parseFloat(data[0].lon), label: data[0].display_name };
  }

  // ---------- OpenStreetMap restaurants (free, no key) ----------
  const PRICE_FROM_OSM = { '$': 1, '$$': 2, '$$$': 3, '$$$$': 4 };

  async function fetchOsm(center, radiusKm) {
    const r = Math.round(radiusKm * 1000);
    const query = `[out:json][timeout:25];
(
  node["amenity"~"^(restaurant|cafe|fast_food|food_court)$"](around:${r},${center.lat},${center.lon});
  way["amenity"~"^(restaurant|cafe|fast_food|food_court)$"](around:${r},${center.lat},${center.lon});
);
out center tags;`;
    const res = await fetch(OSM_OVERPASS, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'data=' + encodeURIComponent(query),
    });
    if (!res.ok) throw new Error('OpenStreetMap request failed (' + res.status + ')');
    const json = await res.json();
    const out = [];
    for (const el of json.elements || []) {
      const t = el.tags || {};
      if (!t.name) continue;
      const lat = el.lat ?? el.center?.lat, lon = el.lon ?? el.center?.lon;
      if (lat == null || lon == null) continue;
      const addrParts = [t['addr:housenumber'], t['addr:street'], t['addr:postcode']].filter(Boolean);
      const cuisines = (t.cuisine || '').split(';').map((c) => c.trim().replace(/_/g, ' ')).filter(Boolean);
      out.push({
        name: t.name,
        lat, lon,
        address: addrParts.join(' ') || t['addr:full'] || '',
        phone: t.phone || t['contact:phone'] || '',
        website: t.website || t['contact:website'] || '',
        hours: t.opening_hours || '',
        cuisines: cuisines.length ? cuisines : (t.amenity === 'cafe' ? ['Cafe'] : []),
        priceLevel: PRICE_FROM_OSM[t.price] ?? null,
        overview: t.description || '',
        sources: [{ name: 'OpenStreetMap', rating: null, count: 0, url: 'https://www.openstreetmap.org/' + el.type + '/' + el.id }],
        reviews: [],
        menu: [],
      });
    }
    return out;
  }

  // ---------- Google Places API (New), optional, needs a key ----------
  // Note: field names follow the Places API (New) documentation. This adapter
  // has not been run against the live API from this environment; it needs a key to test.
  const PRICE_FROM_GOOGLE = {
    PRICE_LEVEL_FREE: 1, PRICE_LEVEL_INEXPENSIVE: 1, PRICE_LEVEL_MODERATE: 2,
    PRICE_LEVEL_EXPENSIVE: 3, PRICE_LEVEL_VERY_EXPENSIVE: 4,
  };

  async function fetchGoogle(center, radiusKm, key) {
    const body = {
      includedTypes: ['restaurant', 'cafe', 'bakery', 'meal_takeaway'],
      maxResultCount: 20,
      locationRestriction: { circle: { center: { latitude: center.lat, longitude: center.lon }, radius: Math.min(radiusKm * 1000, 50000) } },
    };
    const fields = [
      'places.displayName', 'places.location', 'places.formattedAddress', 'places.nationalPhoneNumber',
      'places.websiteUri', 'places.rating', 'places.userRatingCount', 'places.priceLevel', 'places.types',
      'places.editorialSummary', 'places.reviews', 'places.regularOpeningHours', 'places.googleMapsUri',
    ].join(',');
    const res = await fetch(GOOGLE_NEARBY, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': key,
        'X-Goog-FieldMask': fields,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error('Google Places request failed (' + res.status + ')');
    const json = await res.json();
    return (json.places || []).map((p) => ({
      name: p.displayName?.text || '',
      lat: p.location?.latitude, lon: p.location?.longitude,
      address: p.formattedAddress || '',
      phone: p.nationalPhoneNumber || '',
      website: p.websiteUri || '',
      hours: (p.regularOpeningHours?.weekdayDescriptions || []).join('; '),
      cuisines: (p.types || []).filter((t) => t.endsWith('_restaurant')).map((t) => t.replace(/_restaurant$/, '').replace(/_/g, ' ')),
      priceLevel: PRICE_FROM_GOOGLE[p.priceLevel] ?? null,
      overview: p.editorialSummary?.text || '',
      sources: [{ name: 'Google', rating: p.rating ?? null, count: p.userRatingCount || 0, url: p.googleMapsUri || '' }],
      reviews: (p.reviews || []).map((r) => ({
        author: r.authorAttribution?.displayName || 'Google user',
        rating: r.rating ?? null,
        text: r.text?.text || '',
        time: r.publishTime || '',
        source: 'Google',
      })),
      menu: [],
    })).filter((r) => r.name && r.lat != null);
  }

  // ---------- Tripadvisor & menus, via the app server (keys stay on the server) ----------
  // Returns null when the server has no Tripadvisor key or is not running (e.g. a static host).
  async function fetchTripadvisor(center, radiusKm) {
    const url = `${RL.apiBase}/api/tripadvisor/search?lat=${center.lat}&lon=${center.lon}&radius=${radiusKm}`;
    let res;
    try { res = await fetch(url); } catch (e) { return null; }
    if (res.status === 503 || res.status === 404) return null;
    if (!res.ok) throw new Error('Tripadvisor request failed (' + res.status + ')');
    const json = await res.json();
    return json.restaurants || [];
  }

  // Returns { available, found, items, message }.
  async function fetchMenu(website) {
    if (!website) return { available: true, found: false, items: [], message: 'No website is on record for this place, so its menu cannot be checked.' };
    try {
      const res = await fetch(`${RL.apiBase}/api/menu?url=${encodeURIComponent(website)}`);
      if (res.status === 404 || res.status === 502 || res.status === 0) throw new Error('no server');
      return await res.json();
    } catch (e) {
      return { available: false, found: false, items: [], message: 'Menu lookup needs the app server (node server/server.mjs). It is not reachable from this page.' };
    }
  }

  // ---------- Merge records that describe the same place ----------
  function samePlace(a, b) {
    const d = haversineKm(a.lat, a.lon, b.lat, b.lon) * 1000;
    if (d > 150) return false;
    const na = normName(a.name), nb = normName(b.name);
    return na === nb || (na.length > 3 && nb.length > 3 && (na.includes(nb) || nb.includes(na)));
  }

  function mergeSources(lists) {
    const merged = [];
    for (const list of lists) {
      for (const rec of list) {
        const hit = merged.find((m) => samePlace(m, rec));
        if (!hit) { merged.push(structuredClone(rec)); continue; }
        hit.sources.push(...rec.sources);
        hit.reviews.push(...rec.reviews);
        hit.menu.push(...rec.menu);
        const seenC = new Map();
        for (const c of [...hit.cuisines, ...rec.cuisines]) {
          if (!seenC.has(c.toLowerCase())) seenC.set(c.toLowerCase(), c);
        }
        hit.cuisines = [...seenC.values()];
        hit.priceLevel = hit.priceLevel ?? rec.priceLevel;
        hit.address = hit.address || rec.address;
        hit.phone = hit.phone || rec.phone;
        hit.website = hit.website || rec.website;
        hit.hours = hit.hours || rec.hours;
        hit.overview = hit.overview || rec.overview;
      }
    }
    for (const r of merged) {
      r.reviews.sort((a, b) => (b.time || '').localeCompare(a.time || ''));
      r.id = slug(r.name + '-' + r.lat.toFixed(4) + '-' + r.lon.toFixed(4));
    }
    return merged;
  }
  function slug(s) { return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); }

  // Review-count weighted average across all sources that rated the place.
  function combinedRating(r) {
    let total = 0, weight = 0;
    for (const s of r.sources) {
      if (s.rating != null && s.count > 0) { total += s.rating * s.count; weight += s.count; }
    }
    if (!weight) return { rating: null, count: 0 };
    return { rating: total / weight, count: weight };
  }

  global.RL = {
    apiBase: '', // same origin as the app; set to the server URL if the app is hosted elsewhere
    haversineKm, geocode, fetchOsm, fetchGoogle, fetchTripadvisor, fetchMenu, mergeSources, combinedRating,
    getGoogleKey, setGoogleKey,
  };
})(window);
