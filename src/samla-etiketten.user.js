// ==UserScript==
// @name         SAMLA-Etiketten für Homebox
// @namespace    https://github.com/pafei/homebox-addon
// @version      1.0.0
// @description  Druckt Etiketten für Lagerplätze mit dem Namen Box_<Nr>_<Grösse>.
// @match        http://localhost:7745/*
// @grant        none
// @noframes
// @run-at       document-idle
// ==/UserScript==

// Die eigene Homebox-Adresse in Tampermonkey unter "Einstellungen → Benutzer-Matches"
// eintragen (siehe README). So bleibt sie bei Updates erhalten.

(function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // Logik ohne Browser (in test/ geprüft)
  // ---------------------------------------------------------------------------

  const PROFILES = {
    XS: { litres: 5, short: [120, 75], long: [180, 75] },
    S: { litres: 11, short: [180, 80], long: [240, 80] },
    M: { litres: 22, short: [180, 120], long: [240, 120] },
    L: { litres: 45, short: [240, 140], long: [270, 140] },
    XL: { litres: 65, short: [240, 170], long: [270, 170] },
  };

  // Alle Längen in mm. A4 quer mit 10 mm Seitenrand.
  const PAGE = { width: 277, height: 190 };
  const MARK = { length: 2.5, offset: 0.8 };
  const BLEED = MARK.length + MARK.offset; // Platz für die Schnittzeichen um das Etikett
  const GAP = 2;
  const RULER_HEIGHT = 10;
  const LIMITS = { minWidth: 80, maxWidth: 270, minHeight: 55, maxHeight: 170 };
  const MAX_COPIES = 4;

  function parseBoxName(name) {
    const match = /^Box_(\d+)_(XS|S|M|L|XL)$/i.exec(String(name).trim());
    if (!match) return null;
    return { nr: Number(match[1]), size: match[2].toUpperCase() };
  }

  /** Lagerplätze, die dem Namensschema folgen, nach Nummer sortiert. */
  function toBoxes(locations) {
    return locations
      .map((location) => {
        const parsed = parseBoxName(location.name);
        if (!parsed) return null;
        return {
          id: location.id,
          name: location.name.trim(),
          description: (location.description || '').trim(),
          ...parsed,
        };
      })
      .filter(Boolean)
      .sort((a, b) => a.nr - b.nr || a.name.localeCompare(b.name));
  }

  function clamp(value, min, max, fallback) {
    const number = Math.round(Number(value));
    if (value === '' || value === null || !Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, number));
  }

  /** Masse einer Grösse: Standardwerte, überlagert mit gespeicherten Anpassungen. */
  function dimensions(size, side, overrides) {
    const [width, height] = PROFILES[size][side];
    const custom = overrides?.[size]?.[side] || [];
    return [
      clamp(custom[0], LIMITS.minWidth, LIMITS.maxWidth, width),
      clamp(custom[1], LIMITS.minHeight, LIMITS.maxHeight, height),
    ];
  }

  function isCompact(height) {
    return height <= 80;
  }

  /** Anzahl Bildkacheln; richtet sich nach dem niedrigeren der beiden Etiketten. */
  function tileLimit(size, overrides) {
    const height = Math.min(dimensions(size, 'short', overrides)[1], dimensions(size, 'long', overrides)[1]);
    return isCompact(height) ? 3 : 4;
  }

  /**
   * Die Gegenstände, deren Bild auf das Etikett kommt. Ohne eigene Auswahl
   * (picks === null) sind es die ersten mit Foto.
   */
  function selectTiles(items, picks, limit) {
    const withPhoto = items.filter((item) => item.imageId || item.thumbnailId);
    if (!Array.isArray(picks)) return withPhoto.slice(0, limit);
    const byId = new Map(withPhoto.map((item) => [item.id, item]));
    return picks
      .map((id) => byId.get(id))
      .filter(Boolean)
      .slice(0, limit);
  }

  /** Ein Eintrag je zu druckendem Etikett, in der Reihenfolge der Boxnummern. */
  function expandLabels(boxes, queue, overrides) {
    const labels = [];
    for (const box of boxes) {
      const entry = queue[box.id];
      if (!entry) continue;
      for (const side of ['short', 'long']) {
        const [width, height] = dimensions(box.size, side, overrides);
        for (let i = 0; i < entry[side]; i++) labels.push({ box, side, width, height });
      }
    }
    return labels;
  }

  /** Stapelt Etiketten untereinander: jedes kommt auf die erste Seite mit genug Platz. */
  function paginate(labels, withRuler) {
    const available = PAGE.height - (withRuler ? RULER_HEIGHT : 0);
    const pages = [];
    for (const label of labels) {
      const needed = label.height + 2 * BLEED;
      let page = pages.find((p) => p.used + GAP + needed <= available);
      if (page) {
        page.used += GAP + needed;
      } else {
        page = { used: needed, labels: [] };
        pages.push(page);
      }
      page.labels.push(label);
    }
    return pages.map((page) => page.labels);
  }

  /** Liest den gespeicherten Zustand und verwirft alles, was nicht passt. */
  function normalizeState(raw) {
    const state = { queue: {}, dimensions: {}, ruler: false };
    if (!raw || typeof raw !== 'object') return state;
    for (const [id, entry] of Object.entries(raw.queue || {})) {
      if (!entry || typeof entry !== 'object') continue;
      state.queue[id] = {
        short: clamp(entry.short, 0, MAX_COPIES, 1),
        long: clamp(entry.long, 0, MAX_COPIES, 1),
        picks: Array.isArray(entry.picks) ? entry.picks.filter((p) => typeof p === 'string') : null,
      };
    }
    if (raw.dimensions && typeof raw.dimensions === 'object') state.dimensions = raw.dimensions;
    state.ruler = raw.ruler === true;
    return state;
  }

  function escapeHtml(text) {
    return String(text).replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
  }

  // ---------------------------------------------------------------------------
  // Druckdokument (Design B, Bildkatalog)
  // ---------------------------------------------------------------------------

  const PRINT_CSS = `
    * { box-sizing: border-box; }
    body { margin: 0; font-family: Arial, sans-serif; color: #111; background: white; }
    .page { width: ${PAGE.width}mm; height: ${PAGE.height}mm; overflow: hidden; display: flex;
            flex-direction: column; align-items: center; gap: ${GAP}mm; break-after: page; }
    .page:last-child { break-after: auto; }
    .label-wrap { position: relative; padding: ${BLEED}mm; flex-shrink: 0; }
    .mark { position: absolute; background: #666; }
    .mark.h { width: ${MARK.length}mm; height: .2mm; }
    .mark.v { width: .2mm; height: ${MARK.length}mm; }
    .label { padding: 4mm; display: flex; flex-direction: column; gap: 2mm; overflow: hidden; }
    .head { display: flex; justify-content: space-between; gap: 4mm; flex-shrink: 0; min-height: 26mm; }
    .identity { min-width: 0; flex: 1; }
    .eyebrow { font-size: 8pt; letter-spacing: .7pt; font-weight: bold; color: #174e75; }
    .name { font-weight: 800; font-size: 25pt; line-height: 1.05; margin-top: 1mm; overflow-wrap: anywhere; }
    .path { font-size: 9pt; margin-top: 2mm; line-height: 1.15; overflow-wrap: anywhere; }
    .qr { width: 26mm; height: 26mm; flex: 0 0 26mm; }
    .description { font-weight: bold; font-size: 12pt; line-height: 1.15; color: #174e75; flex-shrink: 0;
                   white-space: pre-line; overflow: hidden; display: -webkit-box;
                   -webkit-box-orient: vertical; -webkit-line-clamp: 3; }
    .film { flex: 1; min-height: 0; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr));
            grid-template-rows: minmax(0, 1fr); gap: 2mm; }
    .tile { min-height: 0; display: flex; flex-direction: column; border: .2mm solid #b5c5d1; overflow: hidden; }
    .image { flex: 1; min-height: 0; position: relative; background: #f0f5f8; }
    .image img { position: absolute; top: 1mm; left: 1mm; width: calc(100% - 2mm);
                 height: calc(100% - 2mm); object-fit: contain; }
    .caption { font-size: 8pt; padding: 1mm; line-height: 1.1; white-space: nowrap; overflow: hidden;
               text-overflow: ellipsis; }
    .foot { font-size: 7pt; color: #555; text-align: right; flex-shrink: 0; margin-top: auto; }
    .compact .name { font-size: 22pt; }
    .compact .path { font-size: 8pt; margin-top: 1mm; }
    .compact .head { min-height: 0; }
    .compact .qr { width: 22mm; height: 22mm; flex-basis: 22mm; }
    .compact .description { font-size: 10pt; -webkit-line-clamp: 2; }
    .compact .film { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .compact .caption { font-size: 7pt; }
    .compact .foot { font-size: 6pt; }
    .ruler-box { align-self: flex-start; margin-top: auto; font-size: 8pt; color: #555; }
    .ruler { width: 50mm; height: 2mm; border: .3mm solid #333; border-bottom: 0; margin-top: 1mm; }
    @page { size: A4 landscape; margin: 10mm; }
    @media screen {
      html { zoom: .6; background: #d9dee5; }
      body { background: transparent; padding: 12mm 0; }
      .page { background: white; margin: 0 auto 24mm; box-shadow: 0 0 0 10mm white; }
    }
    * { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
  `;

  function marksHtml(width, height) {
    const marks = [];
    for (const x of [0, width]) {
      for (const y of [0, height]) {
        const outX = x === 0 ? 0 : BLEED + width + MARK.offset;
        const outY = y === 0 ? 0 : BLEED + height + MARK.offset;
        // Waagrecht und senkrecht je auf der Schnittkante, ausserhalb des Etiketts.
        marks.push(`<i class="mark h" style="left:${outX}mm;top:${BLEED + y - 0.1}mm"></i>`);
        marks.push(`<i class="mark v" style="left:${BLEED + x - 0.1}mm;top:${outY}mm"></i>`);
      }
    }
    return marks.join('');
  }

  /**
   * label: { box, width, height }, data: { path: string[], qr: url,
   * tiles: [{ name, image: url }], more: number }
   */
  function labelHtml(label, data) {
    const { box, width, height } = label;
    const tiles = data.tiles
      .slice(0, isCompact(height) ? 3 : 4)
      .map(
        (tile) =>
          `<div class="tile"><div class="image"><img src="${escapeHtml(tile.image)}" alt=""></div>` +
          `<div class="caption">${escapeHtml(tile.name)}</div></div>`,
      )
      .join('');
    return `<div class="label-wrap">${marksHtml(width, height)}
      <article class="label${isCompact(height) ? ' compact' : ''}" style="width:${width}mm;height:${height}mm">
        <div class="head">
          <div class="identity">
            <div class="eyebrow">BOX · ${box.size} · ${PROFILES[box.size].litres} L</div>
            <div class="name">${escapeHtml(box.name)}</div>
            <div class="path">${data.path.map(escapeHtml).join(' → ')}</div>
          </div>
          <img class="qr" src="${escapeHtml(data.qr)}" alt="QR-Code">
        </div>
        ${box.description ? `<div class="description">${escapeHtml(box.description)}</div>` : ''}
        ${tiles ? `<div class="film">${tiles}</div>` : ''}
        ${data.more > 0 ? `<div class="foot">+ ${data.more} weitere</div>` : ''}
      </article>
    </div>`;
  }

  function documentHtml(pages, dataByBox, withRuler) {
    const ruler = withRuler
      ? '<div class="ruler-box">Kontrolllinie: genau 50 mm bei Druck mit 100 %.<div class="ruler"></div></div>'
      : '';
    const body = pages
      .map(
        (labels) =>
          `<section class="page">${labels.map((l) => labelHtml(l, dataByBox.get(l.box.id))).join('')}${ruler}</section>`,
      )
      .join('');
    return `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>Etiketten</title><style>${PRINT_CSS}</style></head><body>${body}</body></html>`;
  }

  const core = {
    PROFILES,
    PAGE,
    BLEED,
    parseBoxName,
    toBoxes,
    dimensions,
    tileLimit,
    selectTiles,
    expandLabels,
    paginate,
    normalizeState,
    escapeHtml,
    documentHtml,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = core;
    return;
  }

  // ---------------------------------------------------------------------------
  // Homebox-API (gleiche Herkunft: Cookies von Homebox und Cloudflare Access gehen mit)
  // ---------------------------------------------------------------------------

  /** Die in Homebox gewählte Sammlung, damit wir dieselben Daten sehen wie die Oberfläche. */
  function collectionId() {
    try {
      return JSON.parse(localStorage.getItem('homebox/preferences/location'))?.collectionId || null;
    } catch {
      return null;
    }
  }

  async function request(path) {
    const tenant = collectionId();
    let response;
    try {
      response = await fetch(`/api/v1${path}`, {
        credentials: 'same-origin',
        headers: tenant ? { 'X-Tenant': tenant } : {},
      });
    } catch {
      throw new Error('Homebox ist nicht erreichbar. Seite neu laden (Anmeldung bei Cloudflare abgelaufen?).');
    }
    if (response.status === 401) throw new Error('Bitte zuerst in Homebox anmelden.');
    if (!response.ok) throw new Error(`Homebox antwortet mit Fehler ${response.status} (${path.split('?')[0]}).`);
    return response;
  }

  const getJson = async (path) => (await request(path)).json();

  /** Bilder als data:-URL, damit sie beim Drucken sicher geladen sind. */
  async function getDataUrl(path) {
    const blob = await (await request(path)).blob();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  /** Merkt sich Anfragen, solange der Dialog offen ist; Fehlschläge werden wiederholt. */
  function createRepository() {
    const cache = new Map();
    const cached = (key, load) => {
      if (!cache.has(key)) {
        cache.set(
          key,
          load().catch((error) => {
            cache.delete(key);
            throw error;
          }),
        );
      }
      return cache.get(key);
    };
    return {
      boxes: async () => toBoxes((await getJson('/entities?isLocation=true')).items),
      // parentIds liefert nur, was direkt in der Box liegt; Inhalte von Taschen gehören zur Tasche.
      items: (boxId) =>
        cached(`items:${boxId}`, async () =>
          (await getJson(`/entities?isLocation=false&orderBy=name&parentIds=${boxId}`)).items,
        ),
      path: (boxId) =>
        cached(`path:${boxId}`, async () =>
          (await getJson(`/entities/${boxId}/path`)).filter((p) => p.id !== boxId).map((p) => p.name),
        ),
      image: (item) => {
        const attachment = item.thumbnailId || item.imageId;
        return cached(`image:${attachment}`, () => getDataUrl(`/entities/${item.id}/attachments/${attachment}`));
      },
      qr: (boxId) =>
        cached(`qr:${boxId}`, () =>
          getDataUrl(`/qrcode?data=${encodeURIComponent(`${location.origin}/location/${boxId}`)}`),
        ),
    };
  }

  // ---------------------------------------------------------------------------
  // Oberfläche
  // ---------------------------------------------------------------------------

  const STORAGE_KEY = 'samla-etiketten';

  function loadState() {
    try {
      return normalizeState(JSON.parse(localStorage.getItem(STORAGE_KEY)));
    } catch {
      return normalizeState(null);
    }
  }

  const saveState = (state) => localStorage.setItem(STORAGE_KEY, JSON.stringify(state));

  const addToQueue = (state, boxId) => {
    state.queue[boxId] ||= { short: 1, long: 1, picks: null };
  };

  const UI_CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; font-family: Arial, sans-serif; }
    button, input { font: inherit; }
    button { border: 1px solid #174e75; border-radius: 6px; background: white; color: #174e75;
             padding: 6px 10px; cursor: pointer; }
    button.primary { background: #174e75; color: white; }
    button:disabled { opacity: .5; cursor: default; }
    .launcher { position: fixed; right: 20px; bottom: 20px; z-index: 2147483000; display: flex; gap: 8px;
                font-size: 14px; }
    .launcher button { box-shadow: 0 2px 10px #0004; }
    .overlay { position: fixed; inset: 0; z-index: 2147483001; background: #eef1f5; color: #17202a;
               display: grid; grid-template-columns: 420px 1fr; grid-template-rows: auto 1fr;
               font-size: 13px; pointer-events: auto; }
    header { grid-column: 1 / 3; display: flex; align-items: center; gap: 12px; padding: 10px 16px;
             background: white; border-bottom: 1px solid #ccd4dd; }
    h1 { font-size: 18px; margin: 0; }
    h2 { font-size: 14px; margin: 18px 0 8px; }
    .status { flex: 1; color: #526172; }
    .status.error { color: #a51d1d; font-weight: bold; }
    aside { overflow: auto; padding: 0 16px 24px; border-right: 1px solid #ccd4dd; background: white; }
    iframe { width: 100%; height: 100%; border: 0; }
    .row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .search { width: 100%; padding: 7px; margin-bottom: 8px; }
    .boxes { max-height: 220px; overflow: auto; border: 1px solid #ccd4dd; border-radius: 6px; }
    .boxes label { display: flex; gap: 8px; padding: 5px 8px; cursor: pointer; }
    .boxes label:hover { background: #f0f5f8; }
    .boxes span { white-space: nowrap; }
    .boxes span:last-child { overflow: hidden; text-overflow: ellipsis; color: #526172; }
    .entry { border: 1px solid #ccd4dd; border-radius: 6px; padding: 8px; margin-bottom: 8px; }
    .entry strong { flex: 1; font-size: 14px; }
    input[type="number"] { width: 52px; padding: 3px; }
    .pictures { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; margin-top: 8px; }
    .pictures button { padding: 3px; display: flex; flex-direction: column; font-size: 11px;
                       border-width: 2px; border-color: #ccd4dd; color: #17202a; overflow: hidden; }
    .pictures button.selected { border-color: #174e75; background: #d8e8f4; }
    .pictures img { width: 100%; height: 64px; object-fit: contain; }
    .pictures span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; width: 100%; }
    table { border-collapse: collapse; }
    td, th { padding: 2px 4px; text-align: left; }
    summary { cursor: pointer; font-weight: bold; margin-top: 18px; }
  `;

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    Object.assign(node, props);
    node.append(...children.filter((c) => c !== null && c !== undefined));
    return node;
  }

  function openDialog(root, onClose) {
    const repository = createRepository();
    const state = loadState();
    let boxes = [];
    let renderRun = 0;
    let renderTimer;
    const openPickers = new Set();

    const status = el('span', { className: 'status' });
    const printButton = el('button', { className: 'primary', textContent: 'Drucken', disabled: true });
    const closeButton = el('button', { textContent: 'Schliessen' });
    const search = el('input', { className: 'search', type: 'search', placeholder: 'Boxen filtern …' });
    const boxList = el('div', { className: 'boxes' });
    const queueList = el('div');
    const preview = el('iframe', { title: 'Druckvorschau' });
    const sizeTable = el('table');

    const showError = (error) => {
      console.error('[SAMLA-Etiketten]', error);
      status.textContent = error.message;
      status.className = 'status error';
    };
    const showStatus = (text) => {
      status.textContent = text;
      status.className = 'status';
    };

    const queuedBoxes = () => boxes.filter((box) => state.queue[box.id]);

    function changed({ lists = true } = {}) {
      saveState(state);
      if (lists) {
        renderBoxList();
        renderQueue();
      }
      schedulePreview();
    }

    function renderBoxList() {
      const term = search.value.trim().toLowerCase();
      const visible = boxes.filter((box) => `${box.name} ${box.description}`.toLowerCase().includes(term));
      const scroll = boxList.scrollTop;
      boxList.replaceChildren(
        ...visible.map((box) => {
          const check = el('input', { type: 'checkbox', checked: Boolean(state.queue[box.id]) });
          check.onchange = () => {
            if (check.checked) addToQueue(state, box.id);
            else delete state.queue[box.id];
            changed();
          };
          return el('label', {}, check, el('span', { textContent: box.name }), el('span', { textContent: box.description }));
        }),
      );
      boxList.scrollTop = scroll;
    }

    function copiesInput(box, side, text) {
      const input = el('input', { type: 'number', min: 0, max: MAX_COPIES, value: state.queue[box.id][side] });
      input.onchange = () => {
        state.queue[box.id][side] = clamp(input.value, 0, MAX_COPIES, 1);
        input.value = state.queue[box.id][side];
        changed({ lists: false });
      };
      return el('label', {}, `${text} `, input);
    }

    async function renderPictures(box, container) {
      try {
        const items = await repository.items(box.id);
        const entry = state.queue[box.id];
        if (!entry) return;
        const limit = tileLimit(box.size, state.dimensions);
        const selected = selectTiles(items, entry.picks, limit).map((item) => item.id);
        const candidates = items.filter((item) => item.imageId || item.thumbnailId);
        if (!candidates.length) {
          container.replaceChildren('Keine Fotos in dieser Box.');
          return;
        }
        const tiles = await Promise.all(
          candidates.map(async (item) => {
            const button = el(
              'button',
              { title: item.name, className: selected.includes(item.id) ? 'selected' : '' },
              el('img', { src: await repository.image(item), alt: '' }),
              el('span', { textContent: item.name }),
            );
            button.onclick = () => {
              if (selected.includes(item.id)) entry.picks = selected.filter((id) => id !== item.id);
              else if (selected.length < limit) entry.picks = [...selected, item.id];
              else return showStatus(`Höchstens ${limit} Bilder. Zuerst eines abwählen.`);
              changed(); // baut auch die offene Bildauswahl neu auf
            };
            return button;
          }),
        );
        container.replaceChildren(...tiles);
      } catch (error) {
        showError(error);
      }
    }

    function renderQueue() {
      const entries = queuedBoxes().map((box) => {
        const pictures = el('div', { className: 'pictures' });
        const toggle = el('button', { textContent: 'Bilder wählen' });
        const auto = el('button', { textContent: 'Automatisch' });
        const remove = el('button', { textContent: '✕', title: 'Aus der Druckliste entfernen' });
        toggle.onclick = () => {
          if (openPickers.delete(box.id)) pictures.replaceChildren();
          else {
            openPickers.add(box.id);
            renderPictures(box, pictures);
          }
        };
        auto.onclick = () => {
          state.queue[box.id].picks = null;
          changed();
        };
        remove.onclick = () => {
          delete state.queue[box.id];
          changed();
        };
        if (openPickers.has(box.id)) renderPictures(box, pictures);
        return el(
          'div',
          { className: 'entry' },
          el('div', { className: 'row' }, el('strong', { textContent: box.name }), remove),
          el(
            'div',
            { className: 'row' },
            copiesInput(box, 'short', 'kurz'),
            copiesInput(box, 'long', 'lang'),
            toggle,
            state.queue[box.id].picks ? auto : null,
          ),
          pictures,
        );
      });
      queueList.replaceChildren(...(entries.length ? entries : ['Noch keine Box ausgewählt.']));
    }

    function renderSizeTable() {
      const header = el(
        'tr',
        {},
        ...['', 'kurz B × H', 'lang B × H'].map((text) => el('th', { textContent: text })),
      );
      const rows = Object.keys(PROFILES).map((size) => {
        const cells = ['short', 'long'].map((side) => {
          const current = dimensions(size, side, state.dimensions);
          const inputs = current.map((value, index) => {
            const input = el('input', { type: 'number', value });
            input.onchange = () => {
              const next = [...dimensions(size, side, state.dimensions)];
              next[index] = input.value;
              state.dimensions[size] = { ...state.dimensions[size], [side]: next };
              state.dimensions[size][side] = dimensions(size, side, state.dimensions);
              input.value = state.dimensions[size][side][index];
              changed();
            };
            return input;
          });
          return el('td', {}, inputs[0], ' × ', inputs[1]);
        });
        return el('tr', {}, el('th', { textContent: size }), ...cells);
      });
      sizeTable.replaceChildren(header, ...rows);
    }

    async function labelData(box) {
      const [items, path, qr] = await Promise.all([repository.items(box.id), repository.path(box.id), repository.qr(box.id)]);
      const chosen = selectTiles(items, state.queue[box.id].picks, tileLimit(box.size, state.dimensions));
      const tiles = await Promise.all(
        chosen.map(async (item) => ({ name: item.name, image: await repository.image(item) })),
      );
      return { path, qr, tiles, more: items.length - tiles.length };
    }

    function schedulePreview() {
      printButton.disabled = true;
      renderRun++;
      clearTimeout(renderTimer);
      renderTimer = setTimeout(renderPreview, 150);
    }

    async function renderPreview() {
      const run = ++renderRun;
      try {
        const labels = expandLabels(boxes, state.queue, state.dimensions);
        showStatus(labels.length ? 'Etiketten werden erstellt …' : 'Keine Etiketten in der Druckliste.');
        const unique = [...new Set(labels.map((label) => label.box))];
        const data = new Map();
        // Nacheinander, damit eine lange Liste den Server nicht überrollt.
        for (const box of unique) {
          data.set(box.id, await labelData(box));
          if (run !== renderRun) return;
        }
        const pages = paginate(labels, state.ruler);
        preview.onload = () => {
          if (run !== renderRun || !labels.length) return;
          printButton.disabled = false;
          showStatus(
            `${labels.length} Etikett(en) auf ${pages.length} Seite(n). Druck: A4 quer, 100 %, ohne Kopf- und Fusszeilen.`,
          );
        };
        preview.srcdoc = documentHtml(pages, data, state.ruler);
      } catch (error) {
        if (run === renderRun) showError(error);
      }
    }

    const addAll = el('button', { textContent: 'Alle angezeigten wählen' });
    addAll.onclick = () => {
      const term = search.value.trim().toLowerCase();
      boxes
        .filter((box) => `${box.name} ${box.description}`.toLowerCase().includes(term))
        .forEach((box) => addToQueue(state, box.id));
      changed();
    };
    const clear = el('button', { textContent: 'Druckliste leeren' });
    clear.onclick = () => {
      state.queue = {};
      openPickers.clear();
      changed();
    };
    const ruler = el('input', { type: 'checkbox', checked: state.ruler });
    ruler.onchange = () => {
      state.ruler = ruler.checked;
      changed({ lists: false });
    };
    const resetSizes = el('button', { textContent: 'Standardmasse' });
    resetSizes.onclick = () => {
      state.dimensions = {};
      renderSizeTable();
      changed();
    };

    const overlay = el(
      'div',
      { className: 'overlay' },
      el('header', {}, el('h1', { textContent: 'Etiketten' }), status, printButton, closeButton),
      el(
        'aside',
        {},
        el('h2', { textContent: 'Boxen' }),
        search,
        boxList,
        el('div', { className: 'row' }, addAll, clear),
        el('h2', { textContent: 'Druckliste' }),
        queueList,
        el(
          'details',
          {},
          el('summary', { textContent: 'Masse und Optionen' }),
          el('p', { textContent: 'Etikettenmasse in mm je Boxgrösse:' }),
          sizeTable,
          resetSizes,
          el('p', {}, el('label', {}, ruler, ' Kontrolllinie (50 mm) auf jede Seite drucken')),
        ),
      ),
      preview,
    );

    search.oninput = renderBoxList;
    printButton.onclick = () => {
      preview.contentWindow.focus();
      preview.contentWindow.print();
    };
    closeButton.onclick = () => {
      renderRun++;
      clearTimeout(renderTimer);
      overlay.remove();
      onClose();
    };
    root.append(overlay);

    showStatus('Boxen werden geladen …');
    repository
      .boxes()
      .then((result) => {
        boxes = result;
        renderBoxList();
        renderQueue();
        renderSizeTable();
        if (!boxes.length) {
          showError(new Error('Keine Lagerplätze mit dem Namen Box_<Nr>_<XS|S|M|L|XL> gefunden.'));
          return;
        }
        schedulePreview();
      })
      .catch(showError);
  }

  function start() {
    const host = el('div', { id: 'samla-etiketten' });
    const root = host.attachShadow({ mode: 'open' });
    // Tastendrücke im Dialog dürfen keine Tastenkürzel von Homebox auslösen.
    for (const type of ['keydown', 'keyup', 'keypress']) host.addEventListener(type, (e) => e.stopPropagation());

    const open = el('button', { className: 'primary', textContent: 'Etiketten' });
    const add = el('button', { textContent: '+ Druckliste', hidden: true });
    const launcher = el('div', { className: 'launcher' }, add, open);
    root.append(el('style', { textContent: UI_CSS }), launcher);
    document.body.append(host);

    open.onclick = () => {
      launcher.style.display = 'none';
      openDialog(root, () => {
        launcher.style.display = '';
        shownPath = null;
      });
    };

    // Homebox ist eine Single-Page-App: auf Seitenwechsel achten und auf Box-Seiten
    // den Knopf zum Vormerken anbieten.
    let shownPath = null;
    async function update() {
      if (location.pathname === shownPath) return;
      const path = (shownPath = location.pathname);
      add.hidden = true;
      const match = /^\/location\/([0-9a-f-]{36})\/?$/i.exec(path);
      if (!match) return;
      try {
        const entity = await getJson(`/entities/${match[1]}`);
        if (path !== location.pathname || !parseBoxName(entity.name)) return;
        const label = () => (loadState().queue[entity.id] ? '✓ In der Druckliste' : '+ Druckliste');
        add.textContent = label();
        add.onclick = () => {
          const state = loadState();
          addToQueue(state, entity.id);
          saveState(state);
          add.textContent = label();
        };
        add.hidden = false;
      } catch (error) {
        console.warn('[SAMLA-Etiketten]', error);
      }
    }
    setInterval(update, 500);
    update();
  }

  start();
})();
