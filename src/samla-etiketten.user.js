// ==UserScript==
// @name         SAMLA-Etiketten für Homebox
// @namespace    https://github.com/pafei/homebox-addon
// @version      1.8.0
// @description  Druckt Etiketten für Boxen (Box_<Nr>_<Grösse>) und Artikel, mit Vorschau beim Bearbeiten einer Box.
// @match        https://homebox.partnerstudio.ch/*
// @grant        none
// @noframes
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  // Bei jeder Änderung am Skript beides anpassen, VERSION gleich wie @version oben.
  const VERSION = '1.8.0';
  const STAND = '13.12.2026 18:58';

  // ---------------------------------------------------------------------------
  // Logik ohne Browser (in test/ geprüft)
  // ---------------------------------------------------------------------------

  const PROFILES = {
    XS: { litres: 5, short: [120, 75], long: [180, 75] },
    S: { litres: 11, short: [180, 80], long: [240, 80] },
    M: { litres: 22, single: [180, 210], images: 3 }, // ein Format für alle Seiten, siehe singleLabelHtml
    // column: Breite der Bildspalte; so bleiben über 40 % der Fläche für die Beschriftung.
    L: { litres: 45, single: [297, 210], column: 100, images: 2 }, // ganzes Blatt, kein Schnitt
    XL: { litres: 65, single: [270, 210], column: 90, images: 2 },
  };

  // Alle Längen in mm. A4 quer mit 10 mm Seitenrand.
  const PAGE = { width: 277, height: 190 };
  const MARK = { length: 2.5, offset: 0.8 };
  const BLEED = MARK.length + MARK.offset; // Platz für die Schnittzeichen um das Etikett
  const GAP = 2;
  const RULER_HEIGHT = 10;
  const LIMITS = { minWidth: 80, maxWidth: 270, minHeight: 55, maxHeight: 170 };
  const MAX_COPIES = 4;

  // Einzelformat: A4 quer ohne Seitenrand, oben links angelegt, damit nur ein Schnitt nötig ist.
  const SHEET = { width: 297, height: 210 };
  const SINGLE_LIMITS = { minWidth: 160, maxWidth: 297, minHeight: 180, maxHeight: 210 };
  const SINGLE_COPIES = 2;

  // Artikel: zwei A5-Hälften je A4-Blatt, ohne Seitenrand, damit der Schnitt genau in der Mitte liegt.
  const ITEM_FORMATS = {
    portrait: { title: 'A5 hoch (A4 quer, halbieren)', paper: 'A4 quer', css: 'landscape', page: [297, 210] },
    landscape: { title: 'A5 quer (A4 hoch, halbieren)', paper: 'A4 hoch', css: 'portrait', page: [210, 297] },
  };

  function parseBoxName(name) {
    const match = /^Box_(\d+)_(XS|S|M|L|XL)$/i.exec(String(name).trim());
    if (!match) return null;
    return { nr: Number(match[1]), size: match[2].toUpperCase() };
  }

  /** Die Etikettenseiten einer Grösse: entweder ein Einzelformat oder kurz und lang. */
  const sidesOf = (size) => (PROFILES[size].single ? ['single'] : ['short', 'long']);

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
    const limits = side === 'single' ? SINGLE_LIMITS : LIMITS;
    return [
      clamp(custom[0], limits.minWidth, limits.maxWidth, width),
      clamp(custom[1], limits.minHeight, limits.maxHeight, height),
    ];
  }

  function isCompact(height) {
    return height <= 80;
  }

  /** Anzahl Bildkacheln; richtet sich nach dem niedrigeren der beiden Etiketten. */
  function tileLimit(size, overrides) {
    if (PROFILES[size].single) return PROFILES[size].images;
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

  /**
   * Ein Bild im Querformat oder bis zu max im Hochformat. Das erste Bild entscheidet; weitere kommen
   * nur dazu, wenn auch sie nicht breiter als hoch sind.
   */
  function chooseImages(images, max) {
    const [first] = images;
    if (!first) return [];
    const upright = (image) => image.height >= image.width;
    return upright(first) ? images.filter(upright).slice(0, max) : [first];
  }

  /**
   * Wählbare Bilder fürs Einzelformat: zuerst die Fotos am Lagerplatz, dann die Gegenstände mit Foto.
   * entityId ist der Eintrag, an dem das Foto hängt.
   */
  function singleCandidates(boxId, photos, items) {
    const own = photos.map((photo, i) => ({
      id: photo.id,
      name: `Lagerplatz ${i + 1}`,
      entityId: boxId,
      imageId: photo.id,
      thumbnailId: photo.thumbnailId,
      own: true,
    }));
    return [...own, ...selectTiles(items, null, Infinity).map((item) => ({ ...item, entityId: item.id }))];
  }

  /** Ein Eintrag je zu druckendem Etikett, in der Reihenfolge der Boxnummern. */
  function expandLabels(boxes, queue, overrides) {
    const labels = [];
    for (const box of boxes) {
      const entry = queue[box.id];
      if (!entry) continue;
      for (const side of sidesOf(box.size)) {
        const [width, height] = dimensions(box.size, side, overrides);
        const copies = side === 'single' ? (entry.count ?? SINGLE_COPIES) : entry[side];
        for (let i = 0; i < copies; i++) labels.push({ box, side, width, height });
      }
    }
    return labels;
  }

  /**
   * Von jeder Grösse jedes Format einmal mit Platzhaltern, zum Anprobieren an den
   * Boxen. Die Texte sind absichtlich lang, damit sich zeigt, ob echte Inhalte noch Platz haben.
   */
  function testLabels(overrides) {
    const sides = { short: 'kurz', long: 'lang' };
    const placeholder = (width, height) =>
      'data:image/svg+xml,' +
      encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">` +
          `<path d="M1 1H${width - 1}V${height - 1}H1ZM1 1L${width - 1} ${height - 1}M${width - 1} 1L1 ${height - 1}" ` +
          'fill="none" stroke="#8aa0b0"/></svg>',
      );
    const image = placeholder(40, 30);
    const path = ['Liegenschaft Musterweg', 'Keller', 'Regal B, Tablar 3'];
    const labels = [];
    const data = new Map();
    for (const size of Object.keys(PROFILES)) {
      for (const side of sidesOf(size)) {
        const [width, height] = dimensions(size, side, overrides);
        if (side === 'single') {
          const box = {
            id: `test-${size}`,
            name: `Box_888_${size}`,
            size,
            description:
              '# Winterkleider\n\n## Skisocken, Handschuhe und Mützen\n\n' +
              `TESTDRUCK ${size}: ${width} × ${height} mm`,
          };
          labels.push({ box, side, width, height });
          data.set(box.id, { path, images: Array(PROFILES[size].images).fill(placeholder(30, 40)) });
          continue;
        }
        const box = {
          id: `test-${size}-${side}`,
          name: `Box_88_${size}`,
          size,
          description:
            `TESTDRUCK ${size} ${sides[side]}: ${width} × ${height} mm\n` +
            'Platzhalter für die Beschreibung: Winterkleider, Skisocken, Handschuhe und Mützen',
        };
        labels.push({ box, side, width, height });
        data.set(box.id, {
          path,
          tiles: Array.from({ length: tileLimit(size, overrides) }, (_, i) => ({
            name: `Gegenstand ${i + 1} mit langem Namen`,
            image,
          })),
          more: 12,
        });
      }
    }
    return { labels, data };
  }

  /** Stapelt Etiketten untereinander: jedes kommt auf die erste Seite mit genug Platz. */
  function paginate(labels, withRuler) {
    const available = PAGE.height - (withRuler ? RULER_HEIGHT : 0);
    const pages = [];
    for (const label of labels) {
      if (label.side === 'single') {
        pages.push({ used: Infinity, labels: [label] });
        continue;
      }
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

  /** Das Hauptfoto eines Artikels, sonst das erste Foto; null ohne Foto. */
  function photoOf(entity) {
    if (entity.imageId) return { id: entity.imageId, thumbnailId: entity.thumbnailId || null };
    const photo = (entity.attachments || []).find((a) => a.type === 'photo');
    return photo ? { id: photo.id, thumbnailId: photo.thumbnail?.id || null } : null;
  }

  /** Alle Fotos, die an einem Eintrag selbst hängen, das Hauptfoto zuerst. */
  function photosOf(entity) {
    return (entity.attachments || [])
      .filter((a) => a.type === 'photo')
      .sort((a, b) => Number(Boolean(b.primary)) - Number(Boolean(a.primary)))
      .map((a) => ({ id: a.id, thumbnailId: a.thumbnail?.id || null }));
  }

  /** Je Exemplar ein Eintrag, zwei Einträge je Blatt, in der Reihenfolge der Druckliste. */
  function paginateItems(queue) {
    const halves = Object.entries(queue).flatMap(([id, copies]) => Array(copies).fill(id));
    const pages = [];
    for (let i = 0; i < halves.length; i += 2) pages.push(halves.slice(i, i + 2));
    return pages;
  }

  /** Liest den gespeicherten Zustand und verwirft alles, was nicht passt. */
  function normalizeState(raw) {
    const state = { queue: {}, dimensions: {}, ruler: false, items: {}, itemFormat: 'portrait', mode: 'boxes' };
    if (!raw || typeof raw !== 'object') return state;
    for (const [id, entry] of Object.entries(raw.queue || {})) {
      if (!entry || typeof entry !== 'object') continue;
      state.queue[id] = {
        short: clamp(entry.short, 0, MAX_COPIES, 1),
        long: clamp(entry.long, 0, MAX_COPIES, 1),
        count: clamp(entry.count, 0, MAX_COPIES, SINGLE_COPIES),
        picks: Array.isArray(entry.picks) ? entry.picks.filter((p) => typeof p === 'string') : null,
      };
    }
    if (raw.dimensions && typeof raw.dimensions === 'object') state.dimensions = raw.dimensions;
    state.ruler = raw.ruler === true;
    for (const [id, copies] of Object.entries(raw.items || {})) {
      state.items[id] = clamp(copies, 1, MAX_COPIES, 1);
    }
    if (Object.hasOwn(ITEM_FORMATS, raw.itemFormat)) state.itemFormat = raw.itemFormat;
    if (raw.mode === 'items') state.mode = 'items';
    return state;
  }

  function escapeHtml(text) {
    return String(text).replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
  }

  // ---------------------------------------------------------------------------
  // Markdown der Beschreibung (der Teil, der auf einem Etikett Sinn ergibt)
  // ---------------------------------------------------------------------------

  /** Auszeichnungen innerhalb einer Zeile; liefert maskiertes HTML. */
  function inlineMarkdown(text) {
    const escaped = [];
    let html = escapeHtml(
      String(text)
        .replace(/\\([\\`*_{}\[\]()#+\-.!~>|])/g, (_, c) => `\u0000${escaped.push(c) - 1}\u0000`)
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/`([^`]*)`/g, '$1'),
    );
    // Unterstriche nur an Wortgrenzen, damit Namen wie Box_88_M bleiben.
    html = html
      .replace(/\*\*(?=\S)(.*?\S)\*\*/g, '<strong>$1</strong>')
      .replace(/(?<![\p{L}\p{N}_])__(?=\S)(.*?\S)__(?![\p{L}\p{N}_])/gu, '<strong>$1</strong>')
      .replace(/\*(?=[^\s*])(.*?[^\s*])\*/g, '<em>$1</em>')
      .replace(/(?<![\p{L}\p{N}_])_(?=[^\s_])(.*?[^\s_])_(?![\p{L}\p{N}_])/gu, '<em>$1</em>')
      .replace(/~~(?=\S)(.*?\S)~~/g, '<s>$1</s>');
    return html.replace(/\u0000(\d+)\u0000/g, (_, i) => escapeHtml(escaped[i]));
  }

  /** Zerlegt in Überschriften, Absätze und Listen. Wie in Homebox trennt erst eine Leerzeile. */
  function markdownBlocks(text) {
    const blocks = [];
    let open = null;
    for (const raw of String(text).split(/\r?\n/)) {
      const line = raw.replace(/^\s*(>\s?)+/, '').trim();
      const heading = /^(#{1,6})(?:\s+(.*?))?(?:\s+#+)?$/.exec(line);
      const item = /^(?:([-*+])|(\d{1,9})[.)])\s+(.*)$/.exec(line);
      if (!line) {
        open = null;
      } else if (open?.type === 'p' && /^(=+|-+)$/.test(line)) {
        open.type = line[0] === '=' ? 'h1' : 'h2';
        open = null;
      } else if (/^([-*_])(\s*\1){2,}$/.test(line)) {
        open = null;
      } else if (heading) {
        if (heading[2]) blocks.push({ type: `h${heading[1].length}`, lines: [heading[2]] });
        open = null;
      } else if (item) {
        const type = item[2] ? 'ol' : 'ul';
        if (open?.type !== type) blocks.push((open = { type, start: Number(item[2] || 1), lines: [] }));
        open.lines.push(item[3]);
      } else if (open?.type === 'ul' || open?.type === 'ol') {
        open.lines[open.lines.length - 1] += ` ${line}`;
      } else {
        // Zwei Leerzeichen oder ein Backslash am Zeilenende erzwingen einen Umbruch.
        const hardBreak = / {2,}$|\\$/.test(raw);
        if (!open) blocks.push((open = { type: 'p', lines: [] }));
        open.lines.push(hardBreak ? `${line.replace(/\\$/, '')}\n` : line);
      }
    }
    return blocks;
  }

  const paragraphHtml = (lines) => lines.map(inlineMarkdown).join(' ').replace(/\n ?/g, '<br>');

  /** Ohne jede Überschrift wird der erste Absatz zum Titel, damit die Box erkennbar bleibt. */
  function markdownHtml(text) {
    const blocks = markdownBlocks(text);
    if (blocks[0]?.type === 'p' && !blocks.some((block) => /^h/.test(block.type))) blocks[0].type = 'h1';
    return blocks
      .map(({ type, lines, start }) => {
        if (type !== 'ul' && type !== 'ol') return `<${type}>${paragraphHtml(lines)}</${type}>`;
        const from = type === 'ol' && start !== 1 ? ` start="${start}"` : '';
        return `<${type}${from}>${lines.map((l) => `<li>${inlineMarkdown(l)}</li>`).join('')}</${type}>`;
      })
      .join('');
  }

  /** Dieselbe Beschreibung ohne Auszeichnungen, für die Etiketten ohne Markdown und die Boxliste. */
  function plainText(text) {
    const entities = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };
    return markdownBlocks(text)
      .flatMap(({ type, lines }) =>
        type === 'ul' || type === 'ol' ? lines.map((l) => `• ${l}`) : [lines.join(' ').replace(/\n ?/g, '\n')],
      )
      .map((line) =>
        inlineMarkdown(line)
          .replace(/<[^>]+>/g, '')
          .replace(/&(amp|lt|gt|quot|#39);/g, (_, name) => entities[name]),
      )
      .join('\n')
      .trim();
  }

  // ---------------------------------------------------------------------------
  // Hinweise zur Beschreibung beim Bearbeiten einer Box
  // ---------------------------------------------------------------------------

  /** Zeilen, die ein Etikett ohne Einzelformat von der Beschreibung zeigt. */
  const descriptionLines = (height) => (isCompact(height) ? 2 : 3);

  /**
   * Was beim Druck dieser Beschreibung zu beachten ist. measured stammt aus der Vorschau:
   * { cut: passt nicht, size: verkleinerte Schrift in pt, lines: gedruckte Zeilen }.
   * short ist der Minitext der ersten Warnung, ohne Warnung null.
   */
  function descriptionHints(text, size, measured = {}) {
    const single = Boolean(PROFILES[size].single);
    const warnings = [];
    const infos = [];
    if (measured.cut) {
      warnings.push(
        single
          ? [
              'Text wird abgeschnitten',
              'Da der Text sehr lang ist, passt er auch in der kleinsten Schrift nicht und wird unten abgeschnitten. ' +
                'Kürze die Beschreibung.',
            ]
          : [
              `Nur ${measured.lines} Zeilen werden gedruckt`,
              `Da der Text länger als ${measured.lines} Zeilen ist, fehlt der Rest auf dem Etikett. ` +
                'Schreibe das Wichtigste an den Anfang.',
            ],
      );
    }
    const blocks = markdownBlocks(text);
    const automaticTitle = blocks[0]?.type === 'p' && !blocks.some((block) => /^h/.test(block.type));
    // Zeilen ohne Leerzeile dazwischen (und ohne erzwungenen Umbruch) verschmelzen zum Titel.
    if (single && automaticTitle && blocks[0].lines.slice(0, -1).some((line) => !line.endsWith('\n'))) {
      const what = blocks.length === 1 ? 'der ganze Text' : `die ersten ${blocks[0].lines.length} Zeilen zusammen`;
      const verb = blocks.length === 1 ? 'bildet' : 'bilden';
      warnings.push([
        'Leerzeile nach dem Titel einfügen',
        `Da aktuell nach der ersten Zeile keine Leerzeile folgt, ${verb} ${what} einen grossen Titel. ` +
          'Trenne den Titel mit einer Leerzeile vom Rest oder markiere ihn mit #.',
      ]);
    }
    if (/<\/?[a-z][^>]*>|!\[[^\]]*\]\(|^\s*(```|~~~|\|)/im.test(text)) {
      warnings.push([
        'Teile werden nicht so gedruckt',
        'Da die Beschreibung HTML, eine Tabelle, einen Codeblock oder ein Bild enthält, sieht das Etikett anders ' +
          'aus als Homebox: Bilder fehlen, der Rest erscheint als Text.',
      ]);
    }
    if (!String(text).trim()) infos.push('Da die Beschreibung leer ist, hat das Etikett keine Beschriftung.');
    if (!measured.cut && measured.size) {
      infos.push(`Da der Text lang ist, wird die Schrift auf ${measured.size} pt verkleinert.`);
    }
    return {
      level: warnings.length ? 'warn' : 'info',
      short: warnings[0]?.[0] ?? null,
      messages: [...warnings.map(([, message]) => message), ...infos],
    };
  }

  // ---------------------------------------------------------------------------
  // Druckdokument (Design B, Bildkatalog)
  // ---------------------------------------------------------------------------

  const PRINT_CSS = `
    * { box-sizing: border-box; }
    body { margin: 0; font-family: Arial, sans-serif; color: #111; background: white; }
    /* Der Seitenrand steckt in .page, weil das Einzelformat bis an den Blattrand reicht. */
    .page { width: ${SHEET.width}mm; padding: 10mm 10mm 0; position: relative; overflow: hidden; display: flex;
            flex-direction: column; align-items: center; gap: ${GAP}mm; break-after: page; }
    .page.solo { display: block; height: ${SHEET.height - 0.5}mm; padding: 0; }
    .page:last-child { break-after: auto; }
    .label-wrap { position: relative; padding: ${BLEED}mm; flex-shrink: 0; }
    .mark { position: absolute; background: #666; }
    /* Innen bleiben die Striche auf dem Etikett, darum dezent. */
    .mark.inner { background: #bbb; }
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
    .solo .ruler-box { position: absolute; right: 8mm; bottom: 10mm; width: 56mm; }
    /* Einzelformat: Kopf 36 mm, Bilder 66 mm, dazwischen die Beschriftung (bei 210 mm Höhe 92 mm). */
    .label.single { padding: 5mm; gap: 3mm; }
    .single .head { height: 36mm; min-height: 36mm; align-items: center; overflow: hidden; }
    .number { font-size: 130pt; font-weight: bold; line-height: 36mm; flex-shrink: 0; }
    .single .name { font-size: 14pt; }
    .single .qr { width: 30mm; height: 30mm; flex-basis: 30mm; }
    .text { flex: 1; min-height: 0; overflow: hidden; border-top: .3mm solid #b5c5d1; padding-top: 2mm;
            font-size: 24pt; line-height: 1.15; }
    .text.wrap { overflow-wrap: anywhere; }
    .text > * { margin: 0; }
    .text > * + * { margin-top: .35em; }
    .text h1 { font-size: 2.333em; line-height: 1.05; }
    .text h2 { font-size: 1.667em; line-height: 1.1; }
    .text h3 { font-size: 1.25em; }
    .text h4, .text h5, .text h6 { font-size: 1em; }
    .text ul, .text ol { padding-left: 1.2em; }
    .photos { display: flex; gap: 4mm; flex-shrink: 0; }
    .photos img { flex: 1; min-width: 0; height: 100%; object-fit: contain; }
    /* L und XL: Kopf über die ganze Breite, darunter Beschriftung links und Bildspalte rechts. */
    .label.wide { display: grid; padding: 8mm; gap: 3mm 5mm; grid-template-columns: minmax(0, 1fr) var(--column);
                  grid-template-rows: 44mm minmax(0, 1fr); }
    .wide .head { grid-column: 1 / -1; height: 44mm; min-height: 44mm; }
    /* Höchstens 160pt: grössere Ziffern ragen oben aus dem 44 mm hohen Kopf und werden abgeschnitten. */
    .wide .number { font-size: 160pt; line-height: 44mm; }
    .wide .eyebrow { font-size: 9pt; }
    .wide .name { font-size: 16pt; }
    .wide .path { font-size: 11pt; }
    .wide .qr { width: 36mm; height: 36mm; flex-basis: 36mm; }
    .wide .text { font-size: 28pt; }
    .wide .text.full { grid-column: 1 / -1; }
    .wide .photos { flex-direction: column; min-height: 0; gap: 3mm; }
    .wide .photos img { flex: 1 1 0; width: 100%; height: 0; min-height: 0; }
    .cutmark { position: absolute; background: #666; }
    .cutmark.v { width: .2mm; height: 5mm; }
    .cutmark.h { width: 5mm; height: .2mm; }
    .ruler { width: 50mm; height: 2mm; border: .3mm solid #333; border-bottom: 0; margin-top: 1mm; }
    @page { size: A4 landscape; margin: 0; }
    @media screen {
      html { zoom: .6; background: #d9dee5; }
      body { background: transparent; padding: 12mm 0; }
      /* Feste Höhe nur in der Vorschau: beim Drucken erzeugt sie in Firefox ein zweites Blatt. */
      .page, .page.solo { height: ${SHEET.height}mm; background: white; margin: 0 auto 12mm; }
    }
    * { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
  `;

  function marksHtml(width, height) {
    const marks = [];
    for (const x of [0, width]) {
      for (const y of [0, height]) {
        const outX = x === 0 ? 0 : BLEED + width + MARK.offset;
        const outY = y === 0 ? 0 : BLEED + height + MARK.offset;
        // Innen gespiegelt: diese Striche bleiben, wenn der Rand daneben schon abgeschnitten ist.
        const inX = BLEED + (x === 0 ? MARK.offset : width - MARK.offset - MARK.length);
        const inY = BLEED + (y === 0 ? MARK.offset : height - MARK.offset - MARK.length);
        // Waagrecht und senkrecht je auf der Schnittkante.
        for (const [left, tone] of [[outX, ''], [inX, ' inner']]) {
          marks.push(`<i class="mark h${tone}" style="left:${left}mm;top:${BLEED + y - 0.1}mm"></i>`);
        }
        for (const [top, tone] of [[outY, ''], [inY, ' inner']]) {
          marks.push(`<i class="mark v${tone}" style="left:${BLEED + x - 0.1}mm;top:${top}mm"></i>`);
        }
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
    const description = plainText(box.description);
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
        ${description ? `<div class="description">${escapeHtml(description)}</div>` : ''}
        ${tiles ? `<div class="film">${tiles}</div>` : ''}
        ${data.more > 0 ? `<div class="foot">+ ${data.more} weitere</div>` : ''}
      </article>
    </div>`;
  }

  /** Schnittzeichen dort, wo geschnitten wird; der Blattrand ist schon der Etikettenrand. */
  function singleMarksHtml(width, height) {
    const mark = (direction, left, top) => `<i class="cutmark ${direction}" style="left:${left}mm;top:${top}mm"></i>`;
    const marks = [];
    if (width < SHEET.width) marks.push(mark('v', width - 0.1, 4), mark('v', width - 0.1, SHEET.height - 9));
    if (height < SHEET.height) marks.push(mark('h', 4, height - 0.1), mark('h', width - 9, height - 0.1));
    return marks.join('');
  }

  /**
   * Grosse Boxnummer, Beschriftung aus der Beschreibung und ein bis zwei Bilder.
   * data: { path: string[], qr: url, images: url[] }
   */
  function singleLabelHtml(label, data) {
    const { box, width, height } = label;
    const number = box.name.split('_')[1];
    const text = markdownHtml(box.description);
    const { column } = PROFILES[box.size];
    const photos = data.images.map((src) => `<img src="${escapeHtml(src)}" alt="">`).join('');
    return `${singleMarksHtml(width, height)}
      <article class="label single${column ? ' wide' : ''}" data-box="${escapeHtml(box.name)}"
               style="width:${width}mm;height:${height}mm${column ? `;--column:${column}mm` : ''}">
        <div class="head">
          <div class="number">${escapeHtml(number)}</div>
          <div class="identity">
            <div class="eyebrow">BOX · ${box.size} · ${PROFILES[box.size].litres} L</div>
            <div class="name">${escapeHtml(box.name)}</div>
            <div class="path">${data.path.map(escapeHtml).join(' → ')}</div>
          </div>
          <img class="qr" src="${escapeHtml(data.qr)}" alt="QR-Code">
        </div>
        <div class="text${photos ? '' : ' full'}">${text}</div>
        ${photos ? `<div class="photos"${column ? '' : ` style="height:${Math.round((height * 660) / 210) / 10}mm"`}>${photos}</div>` : ''}
      </article>`;
  }

  /** Verkleinert die Beschriftung, bis sie Platz hat; liefert einen Warnhinweis, wenn das nicht reicht. */
  function fitTexts(doc) {
    const cut = new Set();
    for (const text of doc.querySelectorAll('.label.single .text')) {
      const overflows = () => text.scrollHeight > text.clientHeight + 1 || text.scrollWidth > text.clientWidth + 1;
      const base = text.closest('.label').classList.contains('wide') ? 28 : 24; // wie im Stylesheet
      for (let size = base - 1; size >= 14 && overflows(); size--) text.style.fontSize = `${size}pt`;
      // Erst wenn auch die kleinste Schrift nicht reicht, lange Wörter trennen.
      if (text.scrollWidth > text.clientWidth + 1) text.classList.add('wrap');
      if (overflows()) cut.add(text.closest('.label').dataset.box);
    }
    return cut.size ? `Achtung: Beschriftung gekürzt bei ${[...cut].join(', ')}.` : '';
  }

  function documentHtml(pages, dataByBox, withRuler) {
    const ruler = withRuler
      ? '<div class="ruler-box">Kontrolllinie: genau 50 mm bei Druck mit 100 %.<div class="ruler"></div></div>'
      : '';
    const body = pages
      .map((labels) => {
        const solo = labels[0].side === 'single';
        const render = solo ? singleLabelHtml : labelHtml;
        const content = labels.map((l) => render(l, dataByBox.get(l.box.id))).join('');
        // Neben einem sehr breiten Einzeletikett hat die Kontrolllinie keinen Platz.
        const line = solo && labels[0].width > 230 ? '' : ruler;
        return `<section class="page${solo ? ' solo' : ''}">${content}${line}</section>`;
      })
      .join('');
    return `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>Etiketten</title><style>${PRINT_CSS}</style></head><body>${body}</body></html>`;
  }

  /** Ein einzelnes Etikett ohne Blatt und Schnittzeichen, in Originalgrösse. */
  function previewHtml(label, data) {
    const body = label.side === 'single' ? singleLabelHtml(label, data) : labelHtml(label, data);
    const css = `html { zoom: 1 !important; background: white !important; overflow: hidden; } body { padding: 0 !important; }
      .label-wrap { padding: 0; } .mark, .cutmark { display: none; }`;
    return `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${PRINT_CSS}${css}</style></head><body>${body}</body></html>`;
  }

  /**
   * Das Beschreibungsfeld auf der Bearbeiten-Seite: das erste beschriftete Textfeld (vor den Notizen).
   * Homebox setzt die Kennung der Beschriftung auf ein div um das textarea, nicht auf das textarea selbst.
   */
  function findDescriptionField(doc) {
    for (const label of doc.querySelectorAll('label[for]')) {
      const target = doc.getElementById(label.htmlFor);
      const textarea = target?.tagName === 'TEXTAREA' ? target : target?.querySelector('textarea');
      if (textarea) return textarea;
    }
    return null;
  }

  const itemCss = ({ css, page: [width, height] }) => `
    * { box-sizing: border-box; }
    body { margin: 0; font-family: Arial, sans-serif; color: #111; background: white; }
    /* Etwas niedriger als das Blatt, damit Rundung keine Leerseite erzeugt. */
    .page { width: ${width}mm; height: ${height - 0.5}mm; position: relative; overflow: hidden; break-after: page; }
    .page:last-child { break-after: auto; }
    .half { position: absolute; padding: 10mm; display: flex; gap: 5mm; overflow: hidden; }
    .photo { position: relative; min-width: 0; min-height: 0; }
    .photo img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; }
    .photo.empty { background: #f0f5f8; display: flex; align-items: center; justify-content: center; color: #667; }
    .info { display: flex; gap: 4mm; min-width: 0; min-height: 0; }
    .item-text { flex: 1; min-width: 0; min-height: 0; overflow: hidden; display: flex; flex-direction: column; gap: 3mm; }
    .item-name { font-size: 22pt; font-weight: 800; line-height: 1.05; overflow-wrap: anywhere; }
    .item-description { font-size: 15pt; line-height: 1.2; white-space: pre-line; overflow-wrap: anywhere; }
    .tags { display: flex; flex-wrap: wrap; gap: 1.5mm; }
    .tag { font-size: 11pt; line-height: 1; padding: 1.5mm 2.5mm; border: .6mm solid #174e75; border-radius: 4mm; }
    .qr { width: 24mm; height: 24mm; flex: 0 0 24mm; align-self: flex-end; }
    /* A5 hoch: Bild oben, Text darunter */
    .portrait .half { top: 0; width: ${width / 2}mm; height: ${height}mm; flex-direction: column; }
    .portrait .half + .half { left: ${width / 2}mm; }
    .portrait .photo { flex: 1 1 0; }
    .portrait .info { flex: 0 0 auto; max-height: 80mm; }
    /* A5 quer: Bild links, Text rechts */
    .landscape .half { left: 0; width: ${width}mm; height: ${height / 2}mm; }
    .landscape .half + .half { top: ${height / 2}mm; }
    .landscape .photo { flex: 0 0 112mm; }
    .landscape .info { flex: 1; flex-direction: column; }
    /* Schnittzeichen in der Blattmitte, ausserhalb des nicht bedruckbaren Rands */
    .cutmark { position: absolute; background: #666; }
    .portrait .cutmark { left: ${width / 2 - 0.1}mm; width: .2mm; height: 5mm; top: 4mm; }
    .portrait .cutmark + .cutmark { top: ${height - 9}mm; }
    .landscape .cutmark { top: ${height / 2 - 0.1}mm; height: .2mm; width: 5mm; left: 4mm; }
    .landscape .cutmark + .cutmark { left: ${width - 9}mm; }
    @page { size: A4 ${css}; margin: 0; }
    @media screen {
      html { zoom: .6; background: #d9dee5; }
      body { background: transparent; padding: 12mm 0; }
      .page { background: white; margin: 0 auto 12mm; }
    }
    * { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
  `;

  /** item: { name, description, tags: [{ name, color }], image: url|null, qr: url } */
  function itemHtml(item) {
    const tags = item.tags
      .map((tag) => {
        // Nur Hex-Farben übernehmen, alles andere könnte das Stylesheet verändern.
        const color = /^#[0-9a-f]{3,8}$/i.test(tag.color) ? ` style="border-color:${tag.color}"` : '';
        return `<span class="tag"${color}>${escapeHtml(tag.name)}</span>`;
      })
      .join('');
    const photo = item.image
      ? `<div class="photo"><img src="${escapeHtml(item.image)}" alt=""></div>`
      : '<div class="photo empty">Kein Foto</div>';
    return `<article class="half">${photo}
      <div class="info">
        <div class="item-text">
          <div class="item-name">${escapeHtml(item.name)}</div>
          ${tags ? `<div class="tags">${tags}</div>` : ''}
          ${item.description ? `<div class="item-description">${escapeHtml(item.description)}</div>` : ''}
        </div>
        <img class="qr" src="${escapeHtml(item.qr)}" alt="QR-Code">
      </div>
    </article>`;
  }

  function itemDocumentHtml(pages, dataById, format) {
    const body = pages
      .map(
        (ids) =>
          `<section class="page"><i class="cutmark"></i><i class="cutmark"></i>${ids.map((id) => itemHtml(dataById.get(id))).join('')}</section>`,
      )
      .join('');
    return `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>Artikel</title><style>${itemCss(ITEM_FORMATS[format])}</style></head><body class="${format}">${body}</body></html>`;
  }

  const core = {
    VERSION,
    STAND,
    ITEM_FORMATS,
    photoOf,
    paginateItems,
    itemDocumentHtml,
    PROFILES,
    PAGE,
    BLEED,
    parseBoxName,
    toBoxes,
    dimensions,
    tileLimit,
    selectTiles,
    chooseImages,
    photosOf,
    singleCandidates,
    markdownHtml,
    plainText,
    fitTexts,
    descriptionHints,
    findDescriptionField,
    previewHtml,
    sidesOf,
    expandLabels,
    testLabels,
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
    if (!response.ok) {
      const error = new Error(`Homebox antwortet mit Fehler ${response.status} (${path.split('?')[0]}).`);
      error.status = response.status;
      throw error;
    }
    return response;
  }

  const getJson = async (path) => (await request(path)).json();

  const toDataUrl = (blob) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });

  /** Bilder als data:-URL, damit sie beim Drucken sicher geladen sind. */
  const getDataUrl = async (path) => toDataUrl(await (await request(path)).blob());

  /** Verkleinert ein Originalfoto auf Druckauflösung und dreht es gemäss EXIF. */
  async function downscale(blob, maxEdge = 1800) {
    const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const context = canvas.getContext('2d');
    context.fillStyle = 'white';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    return canvas.toDataURL('image/jpeg', 0.9);
  }

  async function measure(src) {
    const image = new Image();
    image.src = src;
    await image.decode();
    return { src, width: image.naturalWidth, height: image.naturalHeight };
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
        return cached(`image:${attachment}`, () =>
          getDataUrl(`/entities/${item.entityId || item.id}/attachments/${attachment}`),
        );
      },
      qr: (pagePath) =>
        cached(`qr:${pagePath}`, () =>
          getDataUrl(`/qrcode?data=${encodeURIComponent(`${location.origin}${pagePath}`)}`),
        ),
      search: (term) =>
        getJson(`/entities?isLocation=false&orderBy=name&page=1&pageSize=50&q=${encodeURIComponent(term)}`),
      entity: (id) => cached(`entity:${id}`, () => getJson(`/entities/${id}`)),
      photo: (itemId, photo) =>
        cached(`photo:${photo.id}`, async () => {
          const blob = await (await request(`/entities/${itemId}/attachments/${photo.id}`)).blob();
          try {
            return await downscale(blob);
          } catch (error) {
            // Formate, die der Browser nicht lesen kann (z. B. HEIC): Vorschaubild nehmen.
            if (!photo.thumbnailId) throw error;
            return getDataUrl(`/entities/${itemId}/attachments/${photo.thumbnailId}`);
          }
        }),
    };
  }

  /**
   * Bilder fürs Einzelformat. Eine eigene Auswahl wird vollständig gedruckt; ohne Auswahl gelten die
   * Fotos am Lagerplatz, sonst die ersten Gegenstände, bei M als ein Querformat oder bis zu drei Hochformate.
   */
  async function singleSelection(repository, box, picks) {
    const [entity, items] = await Promise.all([repository.entity(box.id), repository.items(box.id)]);
    const candidates = singleCandidates(box.id, photosOf(entity), items);
    const { column, images: max } = PROFILES[box.size];
    const load = async (candidate) => {
      const photo = { id: candidate.imageId || candidate.thumbnailId, thumbnailId: candidate.thumbnailId || null };
      return { candidate, ...(await measure(await repository.photo(candidate.entityId, photo))) };
    };
    let chosen = [];
    if (picks) {
      chosen = await Promise.all(selectTiles(candidates, picks, max).map(load));
    } else {
      const own = candidates.filter((candidate) => candidate.own);
      const pool = own.length ? own : candidates;
      // In der Bildspalte haben zwei Bilder jeder Ausrichtung Platz.
      if (column) {
        return { candidates, chosen: await Promise.all(pool.slice(0, max).map(load)) };
      }
      const loaded = [];
      // Einige mehr ansehen, falls nach einem Hochformat erst später weitere folgen.
      for (const candidate of pool.slice(0, 2 * max)) {
        loaded.push(await load(candidate));
        chosen = chooseImages(loaded, max);
        if (chosen.length === max || chosen[0].width > chosen[0].height) break;
      }
    }
    return { candidates, chosen };
  }

  /** Alles, was labelHtml bzw. singleLabelHtml zu einer Box brauchen. */
  async function labelData(repository, box, picks, overrides) {
    const [path, qr] = await Promise.all([repository.path(box.id), repository.qr(`/location/${box.id}`)]);
    if (PROFILES[box.size].single) {
      const { chosen } = await singleSelection(repository, box, picks);
      return { path, qr, images: chosen.map((image) => image.src) };
    }
    const items = await repository.items(box.id);
    const chosen = selectTiles(items, picks, tileLimit(box.size, overrides));
    const tiles = await Promise.all(
      chosen.map(async (item) => ({ name: item.name, image: await repository.image(item) })),
    );
    return { path, qr, tiles, more: items.length - tiles.length };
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
    state.queue[boxId] ||= { short: 1, long: 1, count: SINGLE_COPIES, picks: null };
  };
  const addItem = (state, itemId) => {
    state.items[itemId] ||= 1;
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
    select { font: inherit; padding: 5px; width: 100%; }
    nav { display: flex; gap: 4px; }
    nav button.selected { background: #174e75; color: white; }
    .hint { color: #526172; margin: 6px 0; }
  `;

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    Object.assign(node, props);
    node.append(...children.filter((c) => c !== null && c !== undefined));
    return node;
  }

  /*
   * Ein Bereich (Boxen oder Artikel) liefert:
   *   element          Inhalt der Seitenleiste
   *   load()           lädt die Daten beim ersten Anzeigen
   *   refresh()        zeichnet die Listen neu
   *   build(isStale)   { html, summary } fürs Drucken, null wenn nichts zu drucken ist
   *   fit(document)    optionale Nacharbeit an der Vorschau, liefert einen Warnhinweis
   */
  function createBoxPanel({ repository, state, changed, showStatus, showError }) {
    let boxes = [];
    const openPickers = new Set();
    const search = el('input', { className: 'search', type: 'search', placeholder: 'Boxen filtern …' });
    const boxList = el('div', { className: 'boxes' });
    const queueList = el('div');
    const sizeTable = el('table');
    const queuedBoxes = () => boxes.filter((box) => state.queue[box.id]);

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
          return el('label', {}, check, el('span', { textContent: box.name }), el('span', { textContent: plainText(box.description) }));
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
        const single = PROFILES[box.size].single
          ? await singleSelection(repository, box, state.queue[box.id]?.picks)
          : null;
        const items = single ? [] : await repository.items(box.id);
        const entry = state.queue[box.id];
        if (!entry) return;
        const limit = tileLimit(box.size, state.dimensions);
        const selected = single
          ? single.chosen.map((image) => image.candidate.id)
          : selectTiles(items, entry.picks, limit).map((item) => item.id);
        const candidates = single ? single.candidates : items.filter((item) => item.imageId || item.thumbnailId);
        if (!candidates.length) {
          container.replaceChildren(single ? 'Keine Fotos am Lagerplatz oder in der Box.' : 'Keine Fotos in dieser Box.');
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
            ...(PROFILES[box.size].single
              ? [copiesInput(box, 'count', 'Anzahl')]
              : [copiesInput(box, 'short', 'kurz'), copiesInput(box, 'long', 'lang')]),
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
        const cells = sidesOf(size).map((side) => {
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
          return el('td', { colSpan: side === 'single' ? 2 : 1 }, inputs[0], ' × ', inputs[1]);
        });
        return el('tr', {}, el('th', { textContent: size }), ...cells);
      });
      sizeTable.replaceChildren(header, ...rows);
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
    // Bewusst nicht gespeichert: nach dem Schliessen gilt wieder die Druckliste.
    const testPrint = el('input', { type: 'checkbox' });
    testPrint.onchange = () => changed({ lists: false });

    async function buildTest() {
      const { labels, data } = testLabels(state.dimensions);
      // Gleich lang wie die Adresse einer Box, damit sich die Lesbarkeit des QR-Codes prüfen lässt.
      const qr = await repository.qr('/location/00000000-0000-0000-0000-000000000000');
      for (const entry of data.values()) entry.qr = qr;
      const pages = paginate(labels, true);
      return {
        html: documentHtml(pages, data, true),
        summary: `Testdruck: ${labels.length} Etiketten auf ${pages.length} Seiten. Druck: A4 quer, 100 %, ohne Kopf- und Fusszeilen.`,
      };
    }

    const resetSizes = el('button', { textContent: 'Standardmasse' });
    resetSizes.onclick = () => {
      state.dimensions = {};
      renderSizeTable();
      changed();
    };

    search.oninput = renderBoxList;

    const element = el(
      'div',
      {},
      el('h2', { textContent: 'Boxen' }),
      search,
      boxList,
      el('div', { className: 'row' }, addAll, clear),
      el('h2', { textContent: 'Druckliste' }),
      queueList,
      el('p', {}, el('label', {}, testPrint, ' Testdruck: alle Grössen mit Platzhaltern')),
      el(
        'details',
        {},
        el('summary', { textContent: 'Masse und Optionen' }),
        el('p', { textContent: 'Etikettenmasse in mm je Boxgrösse:' }),
        sizeTable,
        resetSizes,
        el('p', {}, el('label', {}, ruler, ' Kontrolllinie (50 mm) auf jede Seite drucken')),
      ),
    );

    function refresh() {
      renderBoxList();
      renderQueue();
    }

    return {
      element,
      refresh,
      async load() {
        boxes = await repository.boxes();
        refresh();
        renderSizeTable();
        if (!boxes.length) throw new Error('Keine Lagerplätze mit dem Namen Box_<Nr>_<XS|S|M|L|XL> gefunden.');
      },
      async build(isStale) {
        if (testPrint.checked) return buildTest();
        const labels = expandLabels(boxes, state.queue, state.dimensions);
        if (!labels.length) return null;
        const data = new Map();
        // Nacheinander, damit eine lange Liste den Server nicht überrollt.
        for (const box of new Set(labels.map((label) => label.box))) {
          data.set(box.id, await labelData(repository, box, state.queue[box.id].picks, state.dimensions));
          if (isStale()) return null;
        }
        const pages = paginate(labels, state.ruler);
        return {
          html: documentHtml(pages, data, state.ruler),
          summary: `${labels.length} Etikett(en) auf ${pages.length} Seite(n). Druck: A4 quer, 100 %, ohne Kopf- und Fusszeilen.`,
        };
      },
      fit: fitTexts,
    };
  }

  function createItemPanel({ repository, state, changed, showError }) {
    let searchRun = 0;
    let searchTimer;
    let queueRun = 0;
    const search = el('input', { className: 'search', type: 'search', placeholder: 'Artikel suchen …' });
    const results = el('div', { className: 'boxes' });
    const hint = el('div', { className: 'hint' });
    const queueList = el('div');
    const format = el(
      'select',
      {},
      ...Object.entries(ITEM_FORMATS).map(([value, f]) => el('option', { value, textContent: f.title })),
    );
    format.value = state.itemFormat;
    format.onchange = () => {
      state.itemFormat = format.value;
      changed({ lists: false });
    };
    let found = [];

    function renderResults() {
      const scroll = results.scrollTop;
      results.replaceChildren(
        ...found.map((item) => {
          const check = el('input', { type: 'checkbox', checked: Boolean(state.items[item.id]) });
          check.onchange = () => {
            if (check.checked) addItem(state, item.id);
            else delete state.items[item.id];
            changed();
          };
          return el(
            'label',
            {},
            check,
            el('span', { textContent: item.name }),
            el('span', { textContent: item.parent?.name || '' }),
          );
        }),
      );
      results.scrollTop = scroll;
    }

    async function runSearch() {
      const run = ++searchRun;
      try {
        const response = await repository.search(search.value.trim());
        if (run !== searchRun) return;
        found = response.items;
        renderResults();
        const more = response.total - found.length;
        hint.textContent = !found.length ? 'Nichts gefunden.' : more > 0 ? `${more} weitere, Suche verfeinern.` : '';
      } catch (error) {
        showError(error);
      }
    }

    async function renderQueue() {
      const run = ++queueRun;
      const entries = await Promise.all(
        Object.keys(state.items).map(async (id) => {
          // Auch gelöschte Artikel müssen sich entfernen lassen.
          const name = await repository.entity(id).then(
            (entity) => entity.name,
            () => 'Nicht gefunden (gelöscht oder andere Sammlung)',
          );
          const copies = el('input', { type: 'number', min: 1, max: MAX_COPIES, value: state.items[id] });
          copies.onchange = () => {
            state.items[id] = clamp(copies.value, 1, MAX_COPIES, 1);
            copies.value = state.items[id];
            changed({ lists: false });
          };
          const remove = el('button', { textContent: '✕', title: 'Aus der Druckliste entfernen' });
          remove.onclick = () => {
            delete state.items[id];
            changed();
          };
          return el(
            'div',
            { className: 'entry row' },
            el('strong', { textContent: name }),
            el('label', {}, 'Anzahl ', copies),
            remove,
          );
        }),
      );
      if (run !== queueRun) return;
      queueList.replaceChildren(...(entries.length ? entries : ['Noch kein Artikel ausgewählt.']));
    }

    search.oninput = () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(runSearch, 300);
    };
    const clear = el('button', { textContent: 'Druckliste leeren' });
    clear.onclick = () => {
      state.items = {};
      changed();
    };

    async function itemData(id) {
      const entity = await repository.entity(id);
      const photo = photoOf(entity);
      const [image, qr] = await Promise.all([
        photo ? repository.photo(id, photo) : null,
        repository.qr(`/item/${id}`),
      ]);
      return {
        name: entity.name,
        description: (entity.description || '').trim(),
        tags: entity.tags || [],
        image,
        qr,
      };
    }

    function refresh() {
      renderResults();
      renderQueue();
    }

    return {
      element: el(
        'div',
        {},
        el('h2', { textContent: 'Artikel' }),
        search,
        results,
        hint,
        el('h2', { textContent: 'Druckliste' }),
        queueList,
        clear,
        el('h2', { textContent: 'Format' }),
        format,
      ),
      refresh,
      async load() {
        renderQueue();
        await runSearch();
      },
      async build(isStale) {
        const data = new Map();
        const printable = {};
        let missing = 0;
        for (const [id, copies] of Object.entries(state.items)) {
          try {
            data.set(id, await itemData(id));
            printable[id] = copies;
          } catch (error) {
            if (error.status !== 404) throw error;
            missing++;
          }
          if (isStale()) return null;
        }
        const pages = paginateItems(printable);
        if (!pages.length) return null;
        const count = pages.flat().length;
        const { paper } = ITEM_FORMATS[state.itemFormat];
        return {
          html: itemDocumentHtml(pages, data, state.itemFormat),
          summary:
            `${count} Artikel auf ${pages.length} Blatt. Druck: ${paper}, 100 %.` +
            (missing ? ` ${missing} nicht gefunden.` : ''),
        };
      },
      /** Verkleinert die Beschreibung, bis der Text auf die A5-Hälfte passt. */
      fit(doc) {
        let cut = 0;
        for (const text of doc.querySelectorAll('.item-text')) {
          const description = text.querySelector('.item-description');
          const overflows = () => text.scrollHeight > text.clientHeight + 1;
          for (let size = 14; description && size >= 8 && overflows(); size--) description.style.fontSize = `${size}pt`;
          if (overflows()) cut++;
        }
        return cut ? `Achtung: Bei ${cut} Etikett(en) ist der Text abgeschnitten.` : '';
      },
    };
  }

  function openDialog(root, mode, onClose) {
    const repository = createRepository();
    const state = loadState();
    if (mode) state.mode = mode;
    let renderRun = 0;
    let renderTimer;

    const status = el('span', { className: 'status' });
    const printButton = el('button', { className: 'primary', textContent: 'Drucken', disabled: true });
    const closeButton = el('button', { textContent: 'Schliessen' });
    const preview = el('iframe', { title: 'Druckvorschau' });
    const aside = el('aside');

    const showError = (error) => {
      console.error('[SAMLA-Etiketten]', error);
      status.textContent = error.message;
      status.className = 'status error';
    };
    const showStatus = (text) => {
      status.textContent = text;
      status.className = 'status';
    };

    function changed({ lists = true } = {}) {
      saveState(state);
      if (lists) panels[state.mode].refresh();
      schedulePreview();
    }

    const context = { repository, state, changed, showStatus, showError };
    const panels = { boxes: createBoxPanel(context), items: createItemPanel(context) };
    const loaded = {};
    const tabs = Object.fromEntries(
      [['boxes', 'Boxen'], ['items', 'Artikel']].map(([key, text]) => {
        const tab = el('button', { textContent: text });
        tab.onclick = () => show(key);
        return [key, tab];
      }),
    );

    function schedulePreview() {
      printButton.disabled = true;
      renderRun++;
      clearTimeout(renderTimer);
      renderTimer = setTimeout(renderPreview, 150);
    }

    async function renderPreview() {
      const run = ++renderRun;
      const isStale = () => run !== renderRun;
      const panel = panels[state.mode];
      try {
        showStatus('Etiketten werden erstellt …');
        const result = await panel.build(isStale);
        if (isStale()) return;
        preview.onload = () => {
          if (isStale() || !result) return;
          const warning = panel.fit?.(preview.contentDocument) || '';
          printButton.disabled = false;
          showStatus(`${result.summary} ${warning}`);
        };
        preview.srcdoc = result ? result.html : '';
        if (!result) showStatus('Keine Etiketten in der Druckliste.');
      } catch (error) {
        if (!isStale()) showError(error);
      }
    }

    async function show(key) {
      state.mode = key;
      saveState(state);
      for (const [name, tab] of Object.entries(tabs)) tab.className = name === key ? 'selected' : '';
      aside.replaceChildren(panels[key].element);
      printButton.disabled = true;
      renderRun++;
      clearTimeout(renderTimer);
      preview.srcdoc = '';
      showStatus('Wird geladen …');
      try {
        if (loaded[key]) panels[key].refresh();
        else {
          await panels[key].load();
          loaded[key] = true;
        }
        if (state.mode === key) schedulePreview();
      } catch (error) {
        if (state.mode === key) showError(error);
      }
    }

    const overlay = el(
      'div',
      { className: 'overlay' },
      el(
        'header',
        {},
        el('h1', { textContent: 'Etiketten' }),
        el('small', { textContent: `Version ${VERSION} · ${STAND}` }),
        el('nav', {}, ...Object.values(tabs)),
        status,
        printButton,
        closeButton,
      ),
      aside,
      preview,
    );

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
    show(state.mode);
  }

  const HINT_CSS = `
    :host { display: block; margin-top: 6px; font-size: 13px; }
    * { box-sizing: border-box; }
    /* Feste Farben mit eigenem Grund, damit die Schaltfläche auch im dunklen Design lesbar bleibt. */
    button { display: inline-flex; align-items: center; gap: 6px; border: 1px solid; border-radius: 6px;
             padding: 5px 10px; font: inherit; text-align: left; cursor: pointer; }
    button.info { color: #174e75; background: #eef4f9; border-color: #9bb8cf; }
    button.warn { color: #92400e; background: #fef3c7; border-color: #d97706; font-weight: bold; }
    button:hover { filter: brightness(.95); }
    button .icon { font-size: 16px; line-height: 1; }
    .panel { border: 1px solid #8886; border-radius: 6px; padding: 8px 12px; margin-top: 4px; }
    .panel p, .panel ul { margin: 0 0 8px; }
    .panel ul { padding-left: 18px; list-style: disc; }
    h4 { margin: 0 0 4px; font-size: 13px; }
    .small { opacity: .7; font-size: 12px; }
    /* Zugeklappt nur unsichtbar: ohne Layout liesse sich nicht messen, ob der Text passt. */
    .preview { position: relative; overflow: hidden; background: white; border: 1px solid #ccd4dd; }
    .closed .panel { visibility: hidden; height: 0; overflow: hidden; margin: 0; padding-top: 0; padding-bottom: 0;
                     border: 0; }
    iframe { position: absolute; top: 0; left: 0; border: 0; transform-origin: 0 0; }
  `;

  const PX_PER_MM = 96 / 25.4;
  const EMPTY_IMAGE = 'data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=';

  /**
   * Zeigt unter der Beschreibung einer Box, wie sie gedruckt wird. Liest die Felder von Homebox nur;
   * findet sich das Feld nicht, passiert nichts. tick() läuft regelmässig, weil Homebox die Seite
   * jederzeit neu aufbauen kann.
   */
  function createEditHint() {
    let current = null; // { id, textarea, nameInput, entity, repository, host, ... }
    let loading = false;
    let rejected = null; // nicht bei jedem Durchlauf erneut nachfragen

    const remove = () => {
      current?.host.remove();
      current = null;
    };

    /** Der Name steht im letzten Textfeld vor der Beschreibung. */
    const findNameInput = (textarea) =>
      [...document.querySelectorAll('input[type="text"], input:not([type])')]
        .filter((input) => input.compareDocumentPosition(textarea) & Node.DOCUMENT_POSITION_FOLLOWING)
        .pop();

    async function attach(id, textarea) {
      const entity = await getJson(`/entities/${id}`);
      // Stimmt der Inhalt nicht, ist es nicht das Beschreibungsfeld. Ein textarea liefert nur \n.
      const stored = (entity.description || '').replace(/\r\n?/g, '\n');
      if (textarea.value.trim() !== stored.trim()) {
        rejected = textarea;
        console.warn('[SAMLA-Etiketten] Beschreibungsfeld nicht erkannt, kein Hinweis.');
        return;
      }
      const nameInput = findNameInput(textarea);
      const host = el('div', { id: 'samla-hinweis' });
      const root = host.attachShadow({ mode: 'open' });
      for (const type of ['keydown', 'keyup', 'keypress']) {
        // Ctrl+S und Co. sollen weiter bei Homebox ankommen.
        host.addEventListener(type, (e) => e.ctrlKey || e.metaKey || e.stopPropagation());
      }
      const toggle = el('button', { type: 'button' });
      const messages = el('ul');
      // Überschriften trennen, was die aktuelle Eingabe betrifft, von der allgemeinen Anleitung.
      const currentBox = el('div', {}, el('h4', { textContent: 'Zu deiner aktuellen Eingabe' }), messages);
      const help = el('p');
      const note = el('p', { className: 'small' });
      const frame = el('iframe', { title: 'Vorschau des Etiketts' });
      const preview = el('div', { className: 'preview' }, frame);
      const box = el('div', { className: 'closed' }, toggle, el('div', { className: 'panel' }, currentBox, el('h4', { textContent: 'So wird gedruckt' }), help, preview, note));
      root.append(el('style', { textContent: HINT_CSS }), box);
      const hint = {
        id, textarea, entity, host, toggle, messages, current: currentBox, help, note, frame, preview,
        nameInput: nameInput?.value.trim() === entity.name.trim() ? nameInput : null,
        repository: createRepository(),
        open: false,
        seen: null,
        rendered: null,
        run: 0,
      };
      toggle.onclick = () => {
        hint.open = !hint.open;
        box.className = hint.open ? '' : 'closed';
        hint.rendered = null; // offen mit echten Bildern neu zeichnen
        tick();
      };
      remove();
      current = hint;
    }

    async function render(hint, name, text) {
      const run = ++hint.run;
      const parsed = parseBoxName(name);
      hint.host.hidden = !parsed;
      if (!parsed) return;
      const state = loadState();
      const entry = state.queue[hint.id];
      const picks = entry?.picks ?? null;
      const side = sidesOf(parsed.size)[0];
      const [width, height] = dimensions(parsed.size, side, state.dimensions);
      const box = { id: hint.id, name: name.trim(), description: text.trim(), ...parsed };
      let data;
      let failed = false;
      try {
        if (hint.open) data = await labelData(hint.repository, box, picks, state.dimensions);
      } catch (error) {
        console.warn('[SAMLA-Etiketten]', error);
        failed = true;
      }
      // Zum Messen genügen Platzhalter; für die Texthöhe zählt nur, ob es Bilder gibt.
      if (!data) {
        let images = [];
        if (side === 'single') {
          const items = await hint.repository.items(hint.id).catch(() => []);
          const candidates = singleCandidates(hint.id, photosOf(hint.entity), items);
          if (selectTiles(candidates, picks, PROFILES[box.size].images).length) images = [EMPTY_IMAGE];
        }
        data = { path: [], qr: EMPTY_IMAGE, images, tiles: [], more: 0 };
      }
      if (run !== hint.run) return;

      const show = (measured) => {
        const result = descriptionHints(text, box.size, measured);
        const icon = result.level === 'warn' ? '⚠' : 'ⓘ';
        // Beschriftung und Pfeil zeigen, dass sich die Schaltfläche aufklappen lässt.
        hint.toggle.replaceChildren(
          el('span', { className: 'icon', textContent: icon }),
          el('span', { textContent: `${result.short ? `${result.short} · ` : ''}Vorschau ${hint.open ? '▴' : '▾'}` }),
        );
        hint.toggle.className = result.level;
        hint.toggle.title = hint.open ? 'Vorschau schliessen' : 'So wird die Beschreibung auf dem Etikett gedruckt';
        hint.toggle.setAttribute('aria-expanded', String(hint.open));
        hint.messages.replaceChildren(...result.messages.map((message) => el('li', { textContent: message })));
        hint.current.hidden = !result.messages.length;
      };
      hint.help.textContent =
        side === 'single'
          ? 'Die Beschreibung ist die grosse Beschriftung auf dem Etikett. #, ## und ### sind Titel; ohne Titel ' +
            'wird der erste Absatz zum Titel. Ein neuer Absatz beginnt nach einer Leerzeile. Listen, **fett** und ' +
            '*kursiv* funktionieren.'
          : `Auf dem Etikett ${box.size} stehen höchstens ${descriptionLines(height)} Zeilen als einfacher Text.`;
      hint.note.textContent =
        'Vorschau mit dem noch nicht gespeicherten Text.' + (failed ? ' Bilder liessen sich nicht laden.' : '');

      const fullWidth = width * PX_PER_MM;
      const scale = Math.min(0.6, (hint.textarea.clientWidth - 26) / fullWidth || 0.6);
      Object.assign(hint.frame.style, { width: `${width}mm`, height: `${height}mm`, transform: `scale(${scale})` });
      Object.assign(hint.preview.style, {
        width: `${fullWidth * scale + 2}px`,
        height: `${height * PX_PER_MM * scale + 2}px`,
      });
      hint.frame.onload = () => {
        if (run !== hint.run) return;
        const doc = hint.frame.contentDocument;
        const cut = Boolean(fitTexts(doc));
        const description = doc.querySelector('.description');
        show({
          cut: cut || Boolean(description && description.scrollHeight > description.clientHeight + 1),
          size: parseFloat(doc.querySelector('.text')?.style.fontSize) || null,
          lines: descriptionLines(height),
        });
      };
      show();
      hint.frame.srcdoc = previewHtml({ box, side, width, height }, data);
    }

    async function tick() {
      const id = /^\/location\/([0-9a-f-]{36})\/edit\/?$/i.exec(location.pathname)?.[1];
      if (!id) return remove();
      if (loading) return;
      const textarea = findDescriptionField(document);
      if (!textarea || textarea === rejected) return;
      if (current?.id !== id || current.textarea !== textarea) {
        remove();
        loading = true;
        try {
          await attach(id, textarea);
        } catch (error) {
          console.warn('[SAMLA-Etiketten]', error);
        } finally {
          loading = false;
        }
        if (!current) return;
      }
      const hint = current;
      // Direkt hinter das Eingabefeld, auch nachdem Homebox dort neu gezeichnet hat.
      if (!hint.host.isConnected) textarea.parentElement.after(hint.host);
      const name = hint.nameInput?.isConnected ? hint.nameInput.value : hint.entity.name;
      const key = `${name}\n${textarea.value}`;
      // Erst zeichnen, wenn sich zwischen zwei Durchläufen nichts mehr geändert hat.
      const settled = hint.seen === key || hint.rendered === null;
      hint.seen = key;
      if (!settled || hint.rendered === key) return;
      hint.rendered = key;
      await render(hint, name, textarea.value);
    }

    return { tick };
  }

  function start() {
    // Vom Server eingebunden und zusätzlich in Tampermonkey: nur einmal starten.
    if (document.getElementById('samla-etiketten')) return;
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
      const mode = location.pathname.startsWith('/item/')
        ? 'items'
        : location.pathname.startsWith('/location/')
          ? 'boxes'
          : null;
      openDialog(root, mode, () => {
        launcher.style.display = '';
        shownPath = null;
      });
    };

    // Homebox ist eine Single-Page-App: auf Seitenwechsel achten und auf Box- und
    // Artikelseiten den Knopf zum Vormerken anbieten.
    let shownPath = null;
    async function update() {
      if (location.pathname === shownPath) return;
      const path = (shownPath = location.pathname);
      add.hidden = true;
      const match = /^\/(location|item)\/([0-9a-f-]{36})\/?$/i.exec(path);
      if (!match) return;
      try {
        const entity = await getJson(`/entities/${match[2]}`);
        if (path !== location.pathname) return;
        // Taschen und andere Lagerplätze sind keine Artikel.
        const isItem = !entity.entityType?.isLocation;
        if (!isItem && !parseBoxName(entity.name)) return;
        const queued = () => (isItem ? loadState().items : loadState().queue)[entity.id];
        const label = () => (queued() ? '✓ In der Druckliste' : '+ Druckliste');
        add.textContent = label();
        add.onclick = () => {
          const state = loadState();
          (isItem ? addItem : addToQueue)(state, entity.id);
          saveState(state);
          add.textContent = label();
        };
        add.hidden = false;
      } catch (error) {
        console.warn('[SAMLA-Etiketten]', error);
      }
    }
    const editHint = createEditHint();
    setInterval(() => {
      update();
      editHint.tick().catch((error) => console.warn('[SAMLA-Etiketten]', error));
    }, 500);
    update();
  }

  start();
})();
