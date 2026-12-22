(function () {
  'use strict';

  const RADIUS_KM = 5;               // how far we fetch; the distance slider filters inside this
  const BUDGET_LABEL = ['Any', '$', '$$', '$$$', '$$$$'];

  const $ = (sel) => document.querySelector(sel);
  const el = (tag, attrs = {}, children = []) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v);
    }
    for (const c of [].concat(children)) if (c) n.append(c);
    return n;
  };

  const state = {
    center: null,          // { lat, lon, label }
    fetched: null,         // center the cached data was fetched for
    all: [],               // merged restaurants for the fetched center
    cuisines: new Set(),   // active cuisine filters (empty = all)
    errors: [],
    markers: [],
  };

  // ---------- Map ----------
  const map = L.map('map', { zoomControl: true }).setView([1.3521, 103.8198], 13);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap contributors',
  }).addTo(map);
  const centerIcon = L.divIcon({ className: 'center-pin', html: '<span>📍</span>', iconSize: [28, 28], iconAnchor: [14, 28] });
  let centerMarker = null;
  const mapLayer = L.layerGroup().addTo(map);

  map.on('click', (e) => {
    setCenter({ lat: e.latlng.lat, lon: e.latlng.lng, label: 'Pinned spot' });
    loadRestaurants(true);
  });

  function setCenter(c) {
    state.center = c;
    if (centerMarker) centerMarker.remove();
    centerMarker = L.marker([c.lat, c.lon], { icon: centerIcon, title: 'Your search point' }).addTo(map);
    $('#locHint').textContent = 'Searching around: ' + c.label;
    map.setView([c.lat, c.lon], 15);
  }

  // ---------- Filters ----------
  const distEl = $('#distance'), budgetEl = $('#budget');
  distEl.max = RADIUS_KM;
  function syncLabels() {
    $('#distVal').textContent = Number(distEl.value).toFixed(1) + ' km';
    $('#budgetVal').textContent = BUDGET_LABEL[budgetEl.value];
  }
  distEl.addEventListener('input', () => { syncLabels(); render(); });
  budgetEl.addEventListener('input', () => { syncLabels(); render(); });
  $('#includeUnknown').addEventListener('change', render);
  $('#sort').addEventListener('change', render);
  syncLabels();

  // ---------- Search ----------
  $('#searchForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = $('#placeInput').value.trim();
    if (!q) return;
    setStatus('Finding that place…');
    try {
      const hit = await RL.geocode(q);
      if (!hit) return setStatus('No match for “' + q + '”. Try a more specific address.', 'warn');
      setCenter({ lat: hit.lat, lon: hit.lon, label: hit.label.split(',').slice(0, 2).join(',') });
      loadRestaurants(true);
    } catch (err) { setStatus(err.message, 'warn'); }
  });

  $('#locateBtn').addEventListener('click', () => {
    if (!navigator.geolocation) return setStatus('Location is not available in this browser.', 'warn');
    setStatus('Getting your location…');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setCenter({ lat: pos.coords.latitude, lon: pos.coords.longitude, label: 'your location' });
        loadRestaurants(true);
      },
      () => setStatus('Location permission was denied. Type an address instead.', 'warn'),
      { enableHighAccuracy: false, timeout: 12000 }
    );
  });

  // ---------- Loading ----------
  let loadToken = 0;
  async function loadRestaurants(force) {
    if (!state.center) return;
    const c = state.center;
    if (!force && state.fetched && state.fetched.lat === c.lat && state.fetched.lon === c.lon) return render();

    const token = ++loadToken;
    state.errors = [];
    state.noTripadvisor = false;
    setStatus('Searching restaurants from several sources…');
    const lists = [];

    const osmP = RL.fetchOsm(c, RADIUS_KM).then((l) => lists.push(l)).catch((err) => state.errors.push(err.message));
    const key = RL.getGoogleKey();
    const gP = key
      ? RL.fetchGoogle(c, RADIUS_KM, key).then((l) => lists.push(l)).catch((err) => state.errors.push(err.message))
      : Promise.resolve();
    const taP = RL.fetchTripadvisor(c, RADIUS_KM)
      .then((l) => { if (l) lists.push(l); else state.noTripadvisor = true; })
      .catch((err) => state.errors.push(err.message));
    await Promise.all([osmP, gP, taP]);
    if (token !== loadToken) return; // a newer search has started

    state.all = RL.mergeSources(lists);
    state.fetched = { lat: c.lat, lon: c.lon };
    render();
  }

  // ---------- Filtering & rendering ----------
  function visible() {
    const c = state.center;
    const maxKm = Number(distEl.value);
    const maxBudget = Number(budgetEl.value);
    const includeUnknown = $('#includeUnknown').checked;
    const sort = $('#sort').value;

    let list = state.all.map((r) => {
      const combined = RL.combinedRating(r);
      return { r, km: RL.haversineKm(c.lat, c.lon, r.lat, r.lon), rating: combined.rating, count: combined.count };
    });
    list = list.filter(({ r, km }) => {
      if (km > maxKm) return false;
      if (maxBudget > 0) {
        if (r.priceLevel == null) { if (!includeUnknown) return false; }
        else if (r.priceLevel > maxBudget) return false;
      }
      if (state.cuisines.size && !r.cuisines.some((c) => state.cuisines.has(c))) return false;
      return true;
    });
    const cmp = {
      rating: (a, b) => (b.rating ?? -1) - (a.rating ?? -1) || b.count - a.count,
      distance: (a, b) => a.km - b.km,
      reviews: (a, b) => b.count - a.count,
    }[sort];
    return list.sort(cmp);
  }

  function renderCuisines() {
    const counts = new Map();
    for (const r of state.all) for (const c of r.cuisines) counts.set(c, (counts.get(c) || 0) + 1);
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14);
    const box = $('#cuisineChips');
    box.replaceChildren();
    if (!top.length) return;
    for (const [name, n] of top) {
      const on = state.cuisines.has(name);
      box.append(el('button', {
        type: 'button', class: 'chip' + (on ? ' on' : ''), 'aria-pressed': String(on),
        onclick: () => { on ? state.cuisines.delete(name) : state.cuisines.add(name); render(); },
      }, [el('span', { text: name }), el('em', { text: String(n) })]));
    }
  }

  function render() {
    if (!$('#detailView').hidden) return;
    renderCuisines();
    const list = visible();
    const ul = $('#results');
    ul.replaceChildren();

    mapLayer.clearLayers();
    for (const { r, rating } of list) {
      const m = L.circleMarker([r.lat, r.lon], {
        radius: 9, weight: 3, color: '#fff', fillColor: rating >= 4 ? '#21c17a' : rating >= 3 ? '#ffb020' : '#ff5e7e', fillOpacity: 1,
      }).bindTooltip(r.name);
      m.on('click', () => { location.hash = '#/place/' + r.id; });
      m.addTo(mapLayer);
    }

    if (!state.center) return setStatus('Search a place, use “Near me”, or tap the map to begin.');
    if (!state.fetched) return;
    const parts = [list.length + ' of ' + state.all.length + ' places match'];
    if (!RL.getGoogleKey()) parts.push('Google ratings need a key (see Sources)');
    if (state.noTripadvisor) parts.push('Tripadvisor is off on this server');
    if (state.errors.length) parts.push('some sources failed: ' + state.errors.join('; '));
    setStatus(parts.join(' · '), state.errors.length ? 'warn' : '');

    if (!list.length && state.all.length) {
      ul.append(el('li', { class: 'empty', text: 'Nothing matches these filters. Try a larger distance or budget.' }));
    }
    for (const { r, km, rating, count } of list) {
      ul.append(restaurantCard(r, km, rating, count));
    }
  }

  function restaurantCard(r, km, rating, count) {
    const stars = rating == null ? el('span', { class: 'muted', text: 'No rating yet' })
      : el('span', { class: 'stars', text: '★ ' + rating.toFixed(1) + ' (' + count.toLocaleString() + ')' });
    const price = r.priceLevel ? el('span', { class: 'price', text: BUDGET_LABEL[r.priceLevel] }) : null;
    const tags = el('div', { class: 'tags' }, r.cuisines.slice(0, 3).map((c, i) =>
      el('span', { class: 'tag t' + (i % 4), text: c })));
    return el('li', { class: 'card', onclick: () => { location.hash = '#/place/' + r.id; } }, [
      el('div', { class: 'card-top' }, [
        el('h3', { text: r.name }),
        price,
      ]),
      el('div', { class: 'card-meta' }, [stars, el('span', { class: 'dist', text: km.toFixed(1) + ' km away' })]),
      tags,
      r.address ? el('p', { class: 'muted small', text: r.address }) : null,
      el('div', { class: 'srcs' }, r.sources.map((s) => el('span', { class: 'src', text: s.name }))),
    ]);
  }

  function setStatus(text, kind) {
    const s = $('#status');
    s.textContent = text;
    s.className = 'status' + (kind ? ' ' + kind : '');
  }

  // ---------- Detail page ----------
  function showList() {
    $('#detailView').hidden = true;
    $('#listView').hidden = false;
    setTimeout(() => map.invalidateSize(), 50);
    render();
  }

  function showDetail(id) {
    const r = state.all.find((x) => x.id === id);
    const view = $('#detailView');
    $('#listView').hidden = true;
    view.hidden = false;
    view.replaceChildren();
    if (!r) {
      view.append(el('div', { class: 'panel' }, [
        el('p', { text: 'That place is not in the current results. Go back and search again.' }),
        el('a', { class: 'btn primary', href: '#/', text: '← Back to search' }),
      ]));
      return;
    }
    const c = RL.combinedRating(r);
    const km = state.center ? RL.haversineKm(state.center.lat, state.center.lon, r.lat, r.lon) : null;

    const hero = el('header', { class: 'hero' }, [
      el('a', { class: 'btn ghost light', href: '#/', text: '← Back' }),
      el('h2', { text: r.name }),
      el('div', { class: 'hero-meta' }, [
        c.rating != null
          ? el('span', { class: 'big-rating', text: '★ ' + c.rating.toFixed(1) })
          : el('span', { class: 'big-rating muted-light', text: 'Not rated yet' }),
        el('span', { text: c.count ? 'from ' + c.count.toLocaleString() + ' reviews across ' + r.sources.filter((s) => s.count).length + ' source(s)' : 'Add a Google key to see ratings' }),
        r.priceLevel ? el('span', { class: 'price light', text: BUDGET_LABEL[r.priceLevel] }) : null,
        km != null ? el('span', { text: km.toFixed(1) + ' km from your search point' }) : null,
      ]),
    ]);

    const sourceRows = r.sources.map((s) => el('li', {}, [
      el('strong', { text: s.name }),
      el('span', { text: s.rating != null ? ' ★ ' + s.rating.toFixed(1) + ' · ' + s.count.toLocaleString() + ' reviews' : ' · listing only' }),
      s.url ? el('a', { href: s.url, target: '_blank', rel: 'noopener', text: ' view ↗' }) : null,
    ]));

    const reviews = r.reviews.length
      ? r.reviews.slice(0, 20).map((rv) => el('article', { class: 'review' }, [
          el('div', { class: 'review-head' }, [
            el('strong', { text: rv.author }),
            rv.rating != null ? el('span', { class: 'stars', text: '★ ' + rv.rating }) : null,
            el('span', { class: 'muted small', text: rv.source }),
          ]),
          el('p', { text: rv.text || '(rating only)' }),
        ]))
      : [el('p', { class: 'muted', text: 'No written reviews available yet. They come from the Google Places source when a key is set.' })];

    const menuBody = el('div', { class: 'menu-body' }, [el('p', { class: 'muted', text: 'Looking for the menu on the restaurant website…' })]);
    const menuBlock = el('section', { class: 'panel' }, [el('h3', { text: 'Menu & prices' }), menuBody]);
    loadMenuInto(menuBody, r);

    const facts = el('dl', { class: 'facts' }, [
      r.cuisines.length ? [el('dt', { text: 'Cuisine' }), el('dd', { text: r.cuisines.join(', ') })] : null,
      r.address ? [el('dt', { text: 'Address' }), el('dd', { text: r.address })] : null,
      r.hours ? [el('dt', { text: 'Hours' }), el('dd', { text: r.hours })] : null,
      r.phone ? [el('dt', { text: 'Phone' }), el('dd', {}, [el('a', { href: 'tel:' + r.phone.replace(/\s/g, ''), text: r.phone })])] : null,
      r.website ? [el('dt', { text: 'Website' }), el('dd', {}, [el('a', { href: r.website, target: '_blank', rel: 'noopener', text: r.website })])] : null,
    ].flat().filter(Boolean));

    const directions = el('a', {
      class: 'btn primary',
      target: '_blank', rel: 'noopener',
      href: 'https://www.google.com/maps/dir/?api=1&destination=' + r.lat + ',' + r.lon,
      text: 'Get directions',
    });

    view.append(
      hero,
      el('div', { class: 'detail-grid' }, [
        el('div', { class: 'stack' }, [
          el('section', { class: 'panel' }, [
            el('h3', { text: 'Overview' }),
            el('p', { text: r.overview || 'No description is published for this place yet.' }),
            facts,
            directions,
          ]),
          menuBlock,
          el('section', { class: 'panel' }, [el('h3', { text: 'Reviews' }), ...reviews]),
        ]),
        el('div', { class: 'stack' }, [
          el('section', { class: 'panel' }, [
            el('h3', { text: 'Rating sources' }),
            el('ul', { class: 'sources' }, sourceRows),
            el('p', { class: 'muted small', text: 'Overall rating is the review-weighted average of the sources above.' }),
          ]),
          el('section', { class: 'panel map-small' }, [el('div', { id: 'miniMap' })]),
        ]),
      ])
    );

    setTimeout(() => {
      const mini = L.map('miniMap', { zoomControl: false, attributionControl: false }).setView([r.lat, r.lon], 16);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png').addTo(mini);
      L.marker([r.lat, r.lon]).addTo(mini);
    }, 30);
  }

  async function loadMenuInto(box, r) {
    const data = await RL.fetchMenu(r.website);
    if (!box.isConnected) return; // user has navigated away
    box.replaceChildren();
    if (data.found && data.items.length) {
      const bySection = new Map();
      for (const it of data.items) {
        if (!bySection.has(it.section)) bySection.set(it.section, []);
        bySection.get(it.section).push(it);
      }
      for (const [section, items] of bySection) {
        box.append(el('h4', { class: 'menu-section', text: section }));
        box.append(el('ul', { class: 'menu' }, items.map((m) => el('li', {}, [
          el('span', { text: m.item }), el('span', { class: 'price', text: m.price }),
        ]))));
      }
      box.append(el('p', { class: 'muted small', text: data.message }));
    } else {
      box.append(el('p', { class: 'muted', text: data.message || 'No menu found.' }));
    }
    if (data.checked && data.checked.length) {
      box.append(el('p', { class: 'muted small', text: 'Pages checked: ' + data.checked.join(', ') }));
    }
  }

  // ---------- Routing ----------
  function route() {
    const m = location.hash.match(/^#\/place\/(.+)$/);
    if (m) showDetail(decodeURIComponent(m[1]));
    else showList();
  }
  window.addEventListener('hashchange', route);

  // ---------- Sources dialog ----------
  const dlg = $('#settingsDialog');
  $('#settingsBtn').addEventListener('click', () => {
    $('#googleKey').value = RL.getGoogleKey();
    dlg.showModal();
  });
  $('#saveKey').addEventListener('click', (e) => {
    e.preventDefault();
    RL.setGoogleKey($('#googleKey').value.trim());
    dlg.close();
    if (state.center) loadRestaurants(true);
  });

  route();
})();
