// ==UserScript==
// @name         SAMLA-Etiketten für Homebox
// @namespace    https://github.com/pafei/homebox-addon
// @version      1.18.0
// @description  Druckt Etiketten für Boxen (Box_<Nr>_<Grösse>) und Artikel, mit Vorschau beim Bearbeiten einer Box.
// @match        https://homebox.partnerstudio.ch/*
// @grant        none
// @noframes
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  // Bei jeder Änderung am Skript beides anpassen, VERSION gleich wie @version oben.
  const VERSION = '1.18.0';
  const STAND = '01.01.2027 00:37';

  // ---------------------------------------------------------------------------
  // Logik ohne Browser (in test/ geprüft)
  // ---------------------------------------------------------------------------

  /*
   * Je Grösse ein Format für alle Seiten (single) oder eines für die kurze und eines für die lange.
   * layout: low    Nummer links, Beschriftung daneben (side: Breite der Nummernspalte)
   *         tall   Kopf, Beschriftung, Bilder untereinander
   *         column Kopf, darunter Beschriftung und rechts eine Bildspalte (column: deren Breite)
   */
  const PROFILES = {
    XS: { litres: 5, layout: 'low', single: [148, 85], side: 56, images: 1 }, // vier je Blatt
    S: { litres: 11, layout: 'low', short: [180, 85], long: [240, 85], side: 76, images: 1 },
    M: { litres: 22, layout: 'tall', single: [180, 210], images: 3 },
    // Die Bildspalten lassen über 40 % der Fläche für die Beschriftung.
    L: { litres: 45, layout: 'column', single: [297, 210], column: 100, images: 2 }, // ganzes Blatt, kein Schnitt
    XL: { litres: 65, layout: 'column', single: [270, 210], column: 90, images: 2 },
    XXL: { litres: 130, layout: 'column', single: [297, 210], column: 100, images: 2 }, // wie L
  };

  // Schriftgrösse der Beschriftung in pt: normal und kleinstmöglich.
  const TEXT_SIZES = { low: [16, 10], tall: [24, 14], column: [28, 14] };

  // Alle Längen in mm. A4 quer ohne Seitenrand: die Etiketten liegen am Blattrand, das spart Schnitte.
  const SHEET = { width: 297, height: 210 };
  const LIMITS = { minWidth: 100, maxWidth: 297, minHeight: 60, maxHeight: 210 };
  const MAX_COPIES = 4;
  const SINGLE_COPIES = 2;

  // Artikel: zwei A5-Hälften je A4-Blatt, ohne Seitenrand, damit der Schnitt genau in der Mitte liegt.
  const ITEM_FORMATS = {
    portrait: { title: 'A5 hoch (A4 quer, halbieren)', paper: 'A4 quer', css: 'landscape', page: [297, 210] },
    landscape: { title: 'A5 quer (A4 hoch, halbieren)', paper: 'A4 hoch', css: 'portrait', page: [210, 297] },
  };

  function parseBoxName(name) {
    const match = /^Box_(\d+)_(XS|S|M|L|XL|XXL)$/i.exec(String(name).trim());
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
    return [
      clamp(custom[0], LIMITS.minWidth, LIMITS.maxWidth, width),
      clamp(custom[1], LIMITS.minHeight, LIMITS.maxHeight, height),
    ];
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
   * Die Bilder ohne eigene Auswahl, aus den Kandidaten in ihrer Reihenfolge.
   * low: eines, lieber im Querformat. tall: ein Querformat oder bis zu max im Hochformat, das erste
   * Bild entscheidet. column: die ersten bis zu max.
   */
  function chooseImages(images, layout, max) {
    const [first] = images;
    if (!first) return [];
    const wide = (image) => image.width > image.height;
    if (layout === 'low') return [images.find(wide) ?? first];
    if (layout === 'column') return images.slice(0, max);
    return wide(first) ? [first] : images.filter((image) => !wide(image)).slice(0, max);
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
    const sides = { single: '', short: ' kurz', long: ' lang' };
    const placeholder = (width, height) =>
      'data:image/svg+xml,' +
      encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">` +
          `<path d="M1 1H${width - 1}V${height - 1}H1ZM1 1L${width - 1} ${height - 1}M${width - 1} 1L1 ${height - 1}" ` +
          'fill="none" stroke="#8aa0b0"/></svg>',
      );
    const path = ['Liegenschaft Musterweg', 'Keller', 'Regal B, Tablar 3'];
    const labels = [];
    const data = new Map();
    for (const [size, { layout, images }] of Object.entries(PROFILES)) {
      const image = layout === 'low' ? placeholder(40, 30) : placeholder(30, 40);
      for (const side of sidesOf(size)) {
        const [width, height] = dimensions(size, side, overrides);
        const box = {
          id: `test-${size}-${side}`,
          name: `Box_888_${size}`,
          size,
          description:
            '# Winterkleider\n\nSkisocken, Handschuhe und Mützen\n\n' +
            `TESTDRUCK ${size}${sides[side]}: ${width} × ${height} mm`,
        };
        labels.push({ box, side, width, height });
        data.set(box.id, { path, images: Array(images).fill(image) });
      }
    }
    return { labels, data };
  }

  /**
   * Verteilt die Etiketten auf Blätter und gibt jedem seine Lage (x, y). Hohe bekommen ein eigenes
   * Blatt. Niedrige füllen eine Zeile am oberen und eine am unteren Blattrand, je von links.
   */
  function paginate(labels) {
    const pages = [];
    for (const label of labels) {
      if (label.height > SHEET.height / 2) {
        pages.push({ rows: [], labels: [{ ...label, x: 0, y: 0 }] });
        continue;
      }
      const fits = (used) => used + label.width <= SHEET.width;
      let page = pages.find((p) => p.rows.some(fits));
      if (!page) pages.push((page = { rows: [0, 0], labels: [] }));
      const row = page.rows.findIndex(fits);
      page.labels.push({ ...label, x: page.rows[row], y: row ? SHEET.height - label.height : 0 });
      page.rows[row] += label.width;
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
    const state = {
      queue: {}, dimensions: {}, ruler: false, items: {}, itemFormat: 'portrait', mode: 'boxes',
      // from: die Lagerplatz-Seite, von der die Auswahl zuletzt vorbelegt wurde.
      overview: { places: [], from: null, columns: 5, sub: true, names: false, breaks: false },
    };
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
    if (raw.mode === 'items' || raw.mode === 'overview') state.mode = raw.mode;
    const overview = raw.overview || {};
    if (Array.isArray(overview.places)) state.overview.places = overview.places.filter((id) => typeof id === 'string');
    if (typeof overview.from === 'string') state.overview.from = overview.from;
    state.overview.breaks = overview.breaks === true;
    if (OVERVIEW_COLUMNS.includes(overview.columns)) state.overview.columns = overview.columns;
    if (typeof overview.sub === 'boolean') state.overview.sub = overview.sub;
    state.overview.names = overview.names === true;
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

  /**
   * Was beim Druck dieser Beschreibung zu beachten ist. measured stammt aus der Vorschau:
   * { cut: passt nicht, size: verkleinerte Schrift in pt, noImage: kein Platz für das Bild }.
   * short ist der Minitext der ersten Warnung, ohne Warnung null.
   */
  function descriptionHints(text, measured = {}) {
    const warnings = [];
    const infos = [];
    if (measured.cut) {
      warnings.push([
        'Text wird abgeschnitten',
        'Da der Text sehr lang ist, passt er auch in der kleinsten Schrift nicht und wird unten abgeschnitten. ' +
          'Kürze die Beschreibung.',
      ]);
    }
    const blocks = markdownBlocks(text);
    const automaticTitle = blocks[0]?.type === 'p' && !blocks.some((block) => /^h/.test(block.type));
    // Zeilen ohne Leerzeile dazwischen (und ohne erzwungenen Umbruch) verschmelzen zum Titel.
    if (automaticTitle && blocks[0].lines.slice(0, -1).some((line) => !line.endsWith('\n'))) {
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
    if (measured.noImage) infos.push('Da der Text den Platz braucht, wird auf diesem Etikett kein Bild gedruckt.');
    return {
      level: warnings.length ? 'warn' : 'info',
      short: warnings[0]?.[0] ?? null,
      messages: [...warnings.map(([, message]) => message), ...infos],
    };
  }

  // ---------------------------------------------------------------------------
  // Logo von PartnerStudio
  // ---------------------------------------------------------------------------

  // Aus partnerstudio_logo_all_hell_transparent.svg (Pfade), auf eine Nachkommastelle gerundet.
  const LOGO_PATH = 'M419.2 94.2L419.8 94.5L420.3 94.8L420.7 95.3L430.6 111.6L470 111.6L470.6 111.7L471.2 111.9L471.7 112.3L472 112.8L472.3 113.3L472.4 114L472.4 210L472.3 210.6L472.1 211.2L471.7 211.7L471.2 212.1L470.6 212.3L470 212.4L406.1 212.4L406.6 212.2L407.4 211.9L408.2 211.5L408.9 211.1L409.7 210.8L410.4 210.3L411.1 209.9L411.9 209.5L412.6 209.1L413.3 208.7L414 208.2L414.7 207.7L415.4 207.3L416.1 206.8L416.7 206.3L417.4 205.8L418 205.3L418.7 204.7L419.3 204.2L419.9 203.7L420.5 203.1L421.1 202.5L421.7 202L422.3 201.4L422.8 200.8L423.4 200.2L423.9 199.6L424.4 199L425 198.3L425.5 197.7L425.9 197.1L426.4 196.4L426.9 195.8L427.3 195.1L427.8 194.4L427.8 194.3L454.3 194.3L454.3 129.7L421.8 129.7L421.2 129.6L420.6 129.3L420.2 129L419.8 128.5L409.8 112.2L366.6 112.2L356.7 128.5L356.3 129L355.8 129.4L355.2 129.6L354.6 129.7L339.8 129.7L339.2 129.6L338.6 129.3L338.1 129L337.7 128.5L337.5 127.9L337.4 127.3L337.4 114L337.5 113.4L337.7 112.8L338.1 112.3L338.6 111.9L339.1 111.7L339.8 111.6L345.8 111.6L355.8 95.3L356.2 94.8L356.7 94.5L357.2 94.2L357.8 94.2L418.6 94.2ZM385.7 133L386.2 133L386.7 133L387.2 133L387.7 133.1L388.2 133.1L388.7 133.1L389.1 133.2L389.6 133.2L390.1 133.2L390.6 133.3L391.1 133.3L391.6 133.4L392 133.4L392.5 133.5L393 133.6L393.4 133.6L393.9 133.7L394.4 133.8L394.9 133.9L395.3 134L395.8 134.1L396.2 134.2L396.7 134.3L397.2 134.4L397.6 134.5L398.1 134.6L398.5 134.7L399 134.8L399.4 135L399.9 135.1L400.3 135.2L400.8 135.4L401.2 135.5L401.6 135.7L402.1 135.8L402.5 136L402.9 136.2L403.4 136.3L403.8 136.5L404.2 136.7L404.7 136.8L405.1 137L405.5 137.2L405.9 137.4L406.4 137.6L406.8 137.8L407.2 138L407.6 138.2L408 138.4L408.4 138.7L408.8 138.9L409.2 139.1L409.6 139.3L410 139.6L410.4 139.8L410.8 140L411.2 140.3L411.6 140.5L411.9 140.8L412.3 141L412.7 141.3L413 141.5L413.4 141.8L413.8 142.1L414.1 142.3L414.4 142.6L414.8 142.9L415.1 143.2L415.5 143.4L415.8 143.7L416.1 144L416.5 144.3L416.8 144.6L417.1 144.9L417.4 145.2L417.7 145.5L418.1 145.8L418.4 146.2L418.6 146.5L418.9 146.8L419.2 147.1L419.5 147.4L419.8 147.8L420.1 148.1L420.4 148.4L420.7 148.8L420.9 149.1L421.2 149.5L421.5 149.8L421.7 150.2L422 150.5L422.2 150.9L422.5 151.3L422.7 151.6L423 152L423.2 152.4L423.4 152.8L423.7 153.1L423.9 153.5L424.1 153.9L424.3 154.3L424.5 154.7L424.7 155.1L424.9 155.4L425.1 155.8L425.3 156.2L425.5 156.6L425.7 157L425.9 157.4L426 157.8L426.2 158.2L426.3 158.6L426.5 159.1L426.6 159.5L426.8 159.9L426.9 160.3L427.1 160.7L427.2 161.1L427.3 161.5L427.4 162L427.5 162.4L427.6 162.8L427.7 163.2L427.8 163.7L427.9 164.1L428 164.5L428.1 165L428.2 165.4L428.2 165.9L428.3 166.3L428.4 166.7L428.4 167.2L428.5 167.6L428.5 168.1L428.6 168.5L428.6 169L428.6 169.4L428.7 169.9L428.7 170.4L428.7 170.8L428.7 171.3L428.7 171.8L428.7 172.2L428.7 172.7L428.7 173.2L428.7 173.6L428.7 174.1L428.7 174.5L428.6 175L428.6 175.4L428.6 175.9L428.5 176.4L428.5 176.8L428.4 177.3L428.4 177.7L428.3 178.2L428.2 178.6L428.2 179L428.1 179.5L428 179.9L427.9 180.3L427.8 180.8L427.7 181.2L427.6 181.6L427.5 182.1L427.4 182.5L427.3 182.9L427.2 183.3L427 183.8L426.9 184.2L426.8 184.6L426.6 185L426.5 185.4L426.3 185.8L426.1 186.2L426 186.6L425.8 187L425.6 187.4L425.5 187.8L425.3 188.2L425.1 188.6L424.9 189L424.7 189.4L424.5 189.8L424.3 190.2L424.1 190.6L423.8 191L423.6 191.4L423.4 191.7L423.1 192.1L422.9 192.5L422.7 192.9L422.4 193.2L422.2 193.6L421.9 194L421.6 194.3L421.4 194.7L421.1 195L420.9 195.4L420.6 195.7L420.3 196.1L420 196.4L419.7 196.8L419.4 197.1L419.2 197.4L418.9 197.7L418.6 198.1L418.3 198.4L418 198.7L417.6 199L417.3 199.3L417 199.6L416.7 199.9L416.4 200.2L416.1 200.5L415.7 200.8L415.4 201.1L415.1 201.4L414.7 201.7L414.4 201.9L414 202.2L413.7 202.5L413.3 202.7L412.9 203L412.6 203.3L412.2 203.5L411.9 203.8L411.5 204L411.1 204.3L410.7 204.5L410.3 204.8L409.9 205L409.6 205.2L409.2 205.4L408.8 205.7L408.4 205.9L408 206.1L407.6 206.3L407.1 206.5L406.7 206.7L406.3 206.9L405.9 207.1L405.5 207.3L405.1 207.5L404.6 207.7L404.2 207.9L403.8 208.1L403.3 208.2L402.9 208.4L402.5 208.6L402 208.7L401.6 208.9L401.2 209L400.7 209.2L400.3 209.3L399.8 209.5L399.4 209.6L398.9 209.7L398.5 209.8L398.1 210L397.6 210.1L397.1 210.2L396.7 210.3L396.2 210.4L395.8 210.5L395.3 210.6L394.9 210.7L394.4 210.8L393.9 210.8L393.4 210.9L393 211L392.5 211.1L392 211.1L391.6 211.2L391.1 211.2L390.6 211.3L390.1 211.3L389.6 211.4L389.1 211.4L388.7 211.4L388.2 211.5L387.7 211.5L387.2 211.5L386.7 211.5L386.2 211.5L385.7 211.5L385.2 211.6L384.7 211.5L384.2 211.5L383.7 211.5L383.2 211.5L382.7 211.5L382.2 211.5L381.8 211.4L381.3 211.4L380.8 211.4L380.3 211.3L379.8 211.3L379.4 211.2L378.9 211.2L378.4 211.1L377.9 211.1L377.4 211L377 210.9L376.5 210.8L376.1 210.8L375.6 210.7L375.1 210.6L374.6 210.5L374.2 210.4L373.7 210.3L373.3 210.2L372.8 210.1L372.4 210L371.9 209.8L371.5 209.7L371 209.6L370.6 209.5L370.1 209.3L369.7 209.2L369.2 209L368.8 208.9L368.4 208.7L367.9 208.6L367.5 208.4L367.1 208.2L366.6 208.1L366.2 207.9L365.8 207.7L365.3 207.5L364.9 207.3L364.5 207.1L364.1 206.9L363.7 206.7L363.2 206.5L362.8 206.3L362.4 206.1L362 205.9L361.6 205.7L361.2 205.4L360.8 205.2L360.4 205L360 204.8L359.6 204.5L359.2 204.3L358.9 204L358.5 203.8L358.1 203.5L357.8 203.3L357.4 203L357 202.7L356.7 202.5L356.3 202.2L356 201.9L355.6 201.7L355.3 201.4L354.9 201.1L354.6 200.8L354.3 200.5L353.9 200.2L353.6 199.9L353.3 199.6L353 199.3L352.6 199L352.3 198.7L352 198.4L351.7 198.1L351.4 197.7L351.1 197.4L350.8 197.1L350.6 196.8L350.3 196.4L350 196.1L349.7 195.7L349.4 195.4L349.1 195L348.9 194.7L348.6 194.3L348.4 194L348.1 193.6L347.8 193.2L347.6 192.9L347.4 192.5L347.1 192.1L346.9 191.7L346.6 191.4L346.4 191L346.2 190.6L346 190.2L345.8 189.8L345.6 189.4L345.3 189L345.1 188.6L344.9 188.2L344.8 187.8L344.6 187.4L344.4 187.1L344.2 186.6L344.1 186.2L343.9 185.8L343.8 185.4L343.6 185L343.5 184.6L343.3 184.2L343.2 183.8L343.1 183.3L342.9 182.9L342.8 182.5L342.7 182.1L342.6 181.6L342.5 181.2L342.4 180.8L342.3 180.3L342.2 179.9L342.1 179.5L342 179L341.9 178.6L341.9 178.2L341.8 177.7L341.8 177.3L341.7 176.8L341.7 176.4L341.6 175.9L341.6 175.5L341.6 175L341.5 174.5L341.5 174.1L341.5 173.6L341.5 173.2L341.5 172.7L341.4 172.2L341.5 171.8L341.5 171.3L341.5 170.8L341.5 170.4L341.5 169.9L341.6 169.4L341.6 169L341.6 168.5L341.7 168.1L341.7 167.6L341.8 167.2L341.8 166.7L341.9 166.3L341.9 165.8L342 165.4L342.1 165L342.2 164.5L342.3 164.1L342.4 163.7L342.5 163.2L342.6 162.8L342.7 162.4L342.8 162L342.9 161.5L343.1 161.1L343.2 160.7L343.3 160.3L343.5 159.9L343.6 159.5L343.8 159.1L343.9 158.6L344.1 158.2L344.2 157.8L344.4 157.4L344.6 157L344.8 156.6L345 156.2L345.1 155.8L345.3 155.4L345.6 155.1L345.8 154.7L346 154.3L346.2 153.9L346.4 153.5L346.6 153.1L346.9 152.8L347.1 152.4L347.4 152L347.6 151.6L347.8 151.3L348.1 150.9L348.4 150.5L348.6 150.2L348.9 149.8L349.1 149.5L349.4 149.1L349.7 148.8L350 148.4L350.3 148.1L350.6 147.8L350.8 147.4L351.1 147.1L351.4 146.8L351.7 146.5L352 146.2L352.3 145.8L352.6 145.5L353 145.2L353.3 144.9L353.6 144.6L353.9 144.3L354.3 144L354.6 143.7L354.9 143.4L355.3 143.2L355.6 142.9L356 142.6L356.3 142.3L356.7 142.1L357 141.8L357.4 141.5L357.8 141.3L358.1 141L358.5 140.8L358.9 140.5L359.2 140.3L359.6 140L360 139.8L360.4 139.6L360.8 139.3L361.2 139.1L361.6 138.9L362 138.7L362.4 138.4L362.8 138.2L363.2 138L363.7 137.8L364.1 137.6L364.5 137.4L364.9 137.2L365.3 137L365.8 136.8L366.2 136.7L366.6 136.5L367.1 136.3L367.5 136.2L367.9 136L368.4 135.8L368.8 135.7L369.2 135.5L369.7 135.4L370.1 135.2L370.6 135.1L371 135L371.5 134.8L371.9 134.7L372.4 134.6L372.8 134.5L373.3 134.4L373.7 134.3L374.2 134.2L374.6 134.1L375.1 134L375.6 133.9L376.1 133.8L376.5 133.7L377 133.6L377.4 133.6L377.9 133.5L378.4 133.4L378.9 133.4L379.4 133.3L379.8 133.3L380.3 133.2L380.8 133.2L381.3 133.2L381.8 133.1L382.2 133.1L382.7 133.1L383.2 133L383.7 133L384.2 133L384.7 133L385.2 133ZM384.8 150.6L384.4 150.7L384 150.7L383.6 150.7L383.6 150.7L383.2 150.7L382.8 150.7L382.4 150.8L382 150.8L381.6 150.8L381.6 150.8L381.2 150.9L380.8 150.9L380.4 151L380.1 151.1L379.7 151.1L379.7 151.1L379.3 151.2L379 151.3L378.6 151.4L378.3 151.5L377.9 151.6L377.6 151.7L377.2 151.8L376.9 151.9L376.5 152L376.2 152.1L375.9 152.2L375.6 152.3L375.2 152.5L374.9 152.6L374.6 152.8L374.3 152.9L374 153.1L373.7 153.2L373.4 153.4L373.1 153.6L372.8 153.7L372.5 153.9L372.2 154.1L371.9 154.3L371.6 154.5L371.4 154.7L371.1 154.9L370.8 155.1L370.6 155.3L370.3 155.5L370 155.8L369.8 156L369.5 156.2L369.3 156.4L369 156.7L368.8 156.9L368.6 157.2L368.3 157.4L368.1 157.7L367.9 158L367.7 158.2L367.7 158.2L367.5 158.5L367.5 158.5L367.3 158.8L367.1 159.1L366.9 159.3L366.7 159.6L366.5 159.9L366.3 160.2L366.1 160.5L366 160.8L365.8 161.1L365.7 161.4L365.5 161.7L365.4 162L365.2 162.3L365.1 162.6L364.9 163L364.8 163.3L364.8 163.3L364.7 163.6L364.6 163.9L364.6 163.9L364.5 164.3L364.5 164.3L364.4 164.6L364.3 165L364.2 165.3L364.1 165.7L364 166L364 166L363.9 166.4L363.9 166.8L363.8 167.1L363.7 167.5L363.7 167.5L363.6 167.9L363.6 168.2L363.6 168.2L363.6 168.6L363.5 169L363.5 169.4L363.5 169.4L363.4 169.8L363.4 170.2L363.4 170.6L363.4 170.6L363.4 171L363.4 171.4L363.3 171.8L363.3 172.2L363.3 172.6L363.4 173L363.4 173.4L363.4 173.8L363.4 173.8L363.4 174.2L363.4 174.6L363.5 175L363.5 175L363.5 175.4L363.6 175.8L363.6 176.2L363.6 176.5L363.6 176.5L363.7 176.9L363.7 176.9L363.8 177.3L363.9 177.7L363.9 178L364 178.4L364.1 178.7L364.2 179.1L364.3 179.4L364.4 179.8L364.5 180.1L364.6 180.4L364.7 180.8L364.7 180.8L364.8 181.1L364.8 181.1L364.9 181.4L365.1 181.8L365.2 182.1L365.4 182.4L365.5 182.7L365.7 183L365.8 183.3L366 183.6L366.1 183.9L366.3 184.2L366.5 184.5L366.7 184.8L366.9 185.1L367.1 185.3L367.2 185.6L367.5 185.9L367.7 186.2L367.9 186.4L368.1 186.7L368.3 186.9L368.6 187.2L368.8 187.4L369 187.7L369.3 187.9L369.5 188.2L369.8 188.4L370 188.7L370.3 188.9L370.6 189.1L370.8 189.3L371.1 189.5L371.4 189.7L371.6 189.9L371.9 190.1L372.2 190.3L372.5 190.5L372.8 190.7L373.1 190.9L373.4 191L373.7 191.2L374 191.4L374.3 191.5L374.6 191.7L374.6 191.7L374.9 191.8L374.9 191.8L375.2 191.9L375.6 192.1L375.9 192.2L376.2 192.3L376.5 192.5L376.9 192.6L376.9 192.6L377.2 192.7L377.6 192.8L377.9 192.9L377.9 192.9L378.3 193L378.6 193.1L378.6 193.1L379 193.2L379 193.2L379.3 193.2L379.7 193.3L380.1 193.4L380.4 193.4L380.8 193.5L381.2 193.6L381.2 193.6L381.6 193.6L382 193.7L382.4 193.7L382.8 193.7L383.2 193.8L383.6 193.8L383.6 193.8L384 193.8L384.4 193.8L384.8 193.8L385.2 193.8L385.6 193.8L386 193.8L386.4 193.8L386.9 193.8L386.9 193.8L387.2 193.8L387.6 193.7L388 193.7L388 193.7L388.4 193.6L388.8 193.6L389.2 193.6L389.6 193.5L389.9 193.4L389.9 193.4L390.3 193.4L390.7 193.3L391 193.2L391.4 193.2L391.8 193.1L392.1 193L392.4 192.9L392.8 192.8L393.1 192.7L393.5 192.6L393.8 192.4L394.1 192.3L394.5 192.2L394.8 192.1L395.1 191.9L395.4 191.8L395.4 191.8L395.7 191.6L396.1 191.5L396.4 191.3L396.4 191.3L396.6 191.2L397 191L397.2 190.8L397.6 190.7L397.8 190.5L398.1 190.3L398.4 190.1L398.7 189.9L399 189.7L399.2 189.5L399.5 189.3L399.8 189.1L400 188.8L400.3 188.6L400.5 188.4L400.8 188.1L401.1 187.9L401.3 187.6L401.5 187.4L401.8 187.1L402 186.9L402.2 186.6L402.4 186.3L402.6 186.1L402.9 185.8L403.1 185.5L403.3 185.3L403.4 185L403.4 185L403.6 184.7L403.8 184.4L404 184.1L404.2 183.8L404.3 183.5L404.5 183.2L404.6 182.9L404.8 182.6L404.9 182.3L404.9 182.3L405.1 182L405.2 181.7L405.4 181.3L405.5 181L405.6 180.7L405.7 180.4L405.8 180L405.9 179.7L406 179.3L406.1 179L406.2 178.7L406.3 178.3L406.3 178.3L406.4 178L406.5 177.6L406.5 177.2L406.6 176.9L406.7 176.5L406.7 176.1L406.8 175.8L406.8 175.4L406.9 175L406.9 175L406.9 174.6L406.9 174.2L406.9 173.8L406.9 173.8L406.9 173.4L407 173L407 172.6L407 172.2L407 171.8L407 171.4L406.9 171L406.9 170.6L406.9 170.6L406.9 170.2L406.9 169.8L406.9 169.4L406.9 169.4L406.8 169L406.8 168.7L406.7 168.3L406.7 167.9L406.7 167.9L406.6 167.5L406.6 167.5L406.5 167.2L406.5 166.8L406.4 166.4L406.3 166.1L406.2 165.7L406.1 165.4L406 165L405.9 164.7L405.8 164.3L405.7 164L405.6 163.7L405.5 163.3L405.4 163L405.2 162.7L405.1 162.4L404.9 162.1L404.9 162.1L404.8 161.8L404.6 161.4L404.5 161.1L404.3 160.8L404.2 160.5L404 160.2L403.8 160L403.6 159.7L403.6 159.7L403.4 159.4L403.2 159.1L403.1 158.8L402.9 158.6L402.6 158.3L402.4 158L402.2 157.8L402 157.5L401.8 157.2L401.5 157L401.3 156.7L401 156.5L400.8 156.3L400.6 156L400.3 155.8L400 155.6L399.8 155.3L399.5 155.1L399.2 154.9L399 154.7L398.7 154.5L398.4 154.3L398.1 154.1L398.1 154.1L397.8 153.9L397.6 153.8L397.2 153.6L397 153.4L396.7 153.2L396.4 153.1L396.1 152.9L395.7 152.8L395.4 152.6L395.1 152.5L394.8 152.4L394.5 152.2L394.1 152.1L393.8 152L393.5 151.9L393.1 151.8L392.8 151.7L392.4 151.6L392.1 151.5L391.8 151.4L391.4 151.3L391 151.2L390.7 151.1L390.3 151.1L390.3 151.1L389.9 151L389.6 150.9L389.2 150.9L389.2 150.9L388.8 150.8L388.4 150.8L388 150.8L388 150.8L387.6 150.7L387.2 150.7L386.9 150.7L386.9 150.7L386.4 150.7L386 150.7L385.6 150.6L385.2 150.6ZM173.9 179.9L173.9 180.2L173.9 180.4L173.9 180.7L173.9 181L173.9 181L173.9 181.2L173.9 181.5L173.9 181.5L174 181.8L174 181.8L174 182L174 182.3L174.1 182.5L174.1 182.5L174.1 182.8L174.1 183L174.2 183.3L174.2 183.3L174.2 183.5L174.3 183.7L174.3 184L174.4 184.2L174.4 184.4L174.5 184.7L174.6 184.9L174.6 184.9L174.6 185.1L174.7 185.3L174.8 185.5L174.8 185.8L174.9 186L174.9 186L175 186.2L175.1 186.4L175.2 186.6L175.3 186.8L175.4 187L175.5 187.2L175.5 187.2L175.6 187.3L175.6 187.3L175.7 187.5L175.8 187.7L175.9 187.9L175.9 187.9L176.1 188.1L176.2 188.3L176.3 188.4L176.4 188.6L176.6 188.8L176.7 188.9L176.8 189.1L177 189.3L177.1 189.4L177.3 189.6L177.4 189.7L177.6 189.9L177.7 190L177.9 190.2L178.1 190.3L178.2 190.5L178.4 190.6L178.6 190.7L178.6 190.7L178.7 190.9L178.9 191L178.9 191L179.1 191.1L179.1 191.1L179.3 191.2L179.5 191.4L179.7 191.5L179.9 191.6L180.1 191.7L180.3 191.8L180.5 191.9L180.7 192L180.9 192.1L181.1 192.2L181.3 192.3L181.6 192.4L181.6 192.4L181.8 192.5L182 192.5L182.2 192.6L182.2 192.6L182.5 192.7L182.7 192.8L182.7 192.8L182.9 192.8L183.2 192.9L183.4 193L183.7 193L184 193.1L184.2 193.1L184.5 193.2L184.7 193.2L185 193.3L185.3 193.3L185.6 193.4L185.6 193.4L185.8 193.4L186.1 193.4L186.4 193.5L186.7 193.5L186.7 193.5L187 193.5L187.3 193.5L187.6 193.6L187.6 193.6L187.9 193.6L188.2 193.6L188.5 193.6L188.8 193.6L189.1 193.6L189.4 193.6L189.7 193.6L190 193.6L190.3 193.6L190.7 193.6L190.7 193.6L190.9 193.5L191.2 193.5L191.5 193.5L191.5 193.5L191.8 193.5L191.8 193.5L192.1 193.4L192.4 193.4L192.7 193.4L192.7 193.4L193 193.3L193.2 193.3L193.5 193.2L193.8 193.2L194 193.1L194.3 193.1L194.3 193.1L194.5 193L194.8 193L195.1 192.9L195.3 192.8L195.3 192.8L195.5 192.8L195.8 192.7L196 192.6L196.3 192.5L196.5 192.5L196.7 192.4L196.7 192.4L196.9 192.3L196.9 192.3L197.2 192.2L197.4 192.1L197.6 192L197.8 191.9L198 191.8L198.2 191.7L198.4 191.6L198.6 191.5L198.8 191.4L199 191.2L199.2 191.1L199.4 191L199.6 190.9L199.8 190.7L199.9 190.6L200.1 190.5L200.3 190.3L200.5 190.2L200.6 190L200.8 189.9L201 189.7L201.1 189.6L201.3 189.4L201.4 189.3L201.6 189.1L201.7 188.9L201.8 188.8L201.8 188.8L202 188.6L202.1 188.4L202.2 188.3L202.4 188.1L202.5 187.9L202.6 187.7L202.7 187.5L202.8 187.3L202.9 187.2L203 187L203.1 186.8L203.2 186.6L203.3 186.4L203.4 186.2L203.5 185.9L203.5 185.9L203.6 185.7L203.7 185.5L203.8 185.3L203.8 185.1L203.9 184.9L204 184.7L204 184.4L204.1 184.2L204.2 184L204.2 183.7L204.2 183.5L204.3 183.3L204.3 183L204.4 182.8L204.4 182.5L204.4 182.3L204.5 182L204.5 181.8L204.5 181.5L204.6 181.2L204.6 181L204.6 181L204.6 180.7L204.6 180.4L204.6 180.2L204.6 179.9L204.6 134.1L227.4 134.1L227.4 179.8L227.4 180.2L227.4 180.6L227.4 181.1L227.4 181.5L227.4 181.9L227.3 182.3L227.3 182.7L227.3 183.1L227.2 183.5L227.2 183.9L227.2 184.3L227.1 184.7L227.1 185.1L227 185.5L226.9 185.9L226.8 186.3L226.8 186.7L226.7 187.1L226.6 187.4L226.5 187.8L226.4 188.2L226.3 188.6L226.2 188.9L226.1 189.3L226 189.6L225.9 190L225.8 190.4L225.7 190.7L225.5 191.1L225.4 191.4L225.3 191.8L225.1 192.1L225 192.4L224.8 192.8L224.7 193.1L224.5 193.4L224.3 193.8L224.2 194.1L224 194.4L223.8 194.8L223.6 195.1L223.4 195.4L223.2 195.7L223.1 196L222.8 196.3L222.6 196.6L222.4 196.9L222.2 197.2L222 197.5L221.8 197.8L221.6 198.1L221.3 198.4L221.1 198.7L220.8 198.9L220.6 199.2L220.4 199.5L220.1 199.8L219.9 200L219.6 200.3L219.4 200.6L219.1 200.8L218.9 201.1L218.6 201.3L218.3 201.6L218.1 201.8L217.8 202.1L217.5 202.3L217.2 202.5L217 202.8L216.7 203L216.4 203.2L216.1 203.5L215.8 203.7L215.5 203.9L215.2 204.1L214.9 204.3L214.6 204.5L214.3 204.8L214 204.9L213.7 205.2L213.3 205.3L213 205.6L212.7 205.7L212.4 205.9L212.1 206.1L211.7 206.3L211.4 206.5L211 206.7L210.7 206.8L210.4 207L210 207.2L209.7 207.3L209.3 207.5L208.9 207.6L208.6 207.8L208.2 207.9L207.8 208.1L207.5 208.2L207.1 208.4L206.8 208.5L206.4 208.7L206 208.8L205.6 208.9L205.2 209.1L204.9 209.2L204.5 209.3L204.1 209.4L203.7 209.5L203.3 209.6L202.9 209.7L202.6 209.8L202.2 209.9L201.8 210.1L201.4 210.1L201 210.2L200.6 210.3L200.2 210.4L199.8 210.5L199.4 210.6L199 210.7L198.6 210.7L198.2 210.8L197.7 210.9L197.3 210.9L196.9 211L196.5 211L196.1 211.1L195.7 211.2L195.2 211.2L194.8 211.2L194.4 211.3L194 211.3L193.5 211.4L193.1 211.4L192.7 211.4L192.2 211.4L191.8 211.5L191.4 211.5L190.9 211.5L190.5 211.5L190.1 211.5L189.6 211.5L189.2 211.5L188.7 211.6L188.3 211.5L187.8 211.5L187.4 211.5L186.9 211.5L186.5 211.5L186.1 211.5L185.6 211.5L185.2 211.4L184.8 211.4L184.3 211.4L183.9 211.4L183.5 211.3L183.1 211.3L182.7 211.2L182.2 211.2L181.8 211.2L181.4 211.1L181 211.1L180.6 211L180.2 210.9L179.8 210.9L179.4 210.8L178.9 210.7L178.6 210.7L178.2 210.6L177.8 210.5L177.4 210.4L177 210.3L176.6 210.2L176.2 210.2L175.8 210.1L175.4 210L175 209.9L174.6 209.8L174.3 209.7L173.9 209.6L173.5 209.4L173.1 209.3L172.8 209.2L172.4 209.1L172 209L171.7 208.8L171.3 208.7L170.9 208.6L170.6 208.4L170.2 208.3L169.8 208.2L169.5 208L169.1 207.8L168.8 207.7L168.4 207.5L168.1 207.4L167.8 207.2L167.4 207.1L167.1 206.9L166.8 206.7L166.4 206.5L166.1 206.4L165.8 206.2L165.4 206L165.1 205.8L164.8 205.6L164.5 205.4L164.2 205.2L163.9 205L163.6 204.8L163.3 204.6L163 204.4L162.7 204.2L162.4 204L162.1 203.8L161.8 203.5L161.6 203.3L161.3 203.1L161 202.8L160.8 202.6L160.5 202.4L160.2 202.1L160 201.9L159.7 201.7L159.4 201.4L159.2 201.1L158.9 200.9L158.7 200.6L158.5 200.4L158.2 200.1L158 199.8L157.8 199.6L157.5 199.3L157.3 199L157.1 198.7L156.8 198.4L156.6 198.1L156.4 197.8L156.2 197.6L156 197.3L155.8 197L155.6 196.7L155.4 196.3L155.2 196L155 195.7L154.8 195.4L154.7 195.1L154.5 194.8L154.3 194.4L154.2 194.1L154 193.8L153.8 193.5L153.7 193.1L153.5 192.8L153.4 192.5L153.2 192.1L153.1 191.8L153 191.4L152.8 191.1L152.7 190.7L152.6 190.4L152.5 190L152.4 189.7L152.3 189.3L152.2 188.9L152.1 188.6L152 188.2L151.9 187.8L151.8 187.4L151.7 187.1L151.7 186.7L151.6 186.3L151.5 185.9L151.5 185.5L151.4 185.1L151.4 184.7L151.3 184.3L151.3 183.9L151.2 183.5L151.2 183.1L151.2 182.7L151.1 182.3L151.1 181.9L151.1 181.5L151.1 181.1L151.1 180.6L151.1 180.2L151.1 179.8L151.1 134.1L173.9 134.1ZM46.6 133L47.2 133L47.7 133L48.3 133.1L48.9 133.1L49.4 133.1L50 133.1L50.5 133.2L51.1 133.2L51.6 133.3L52.1 133.3L52.7 133.4L53.2 133.4L53.7 133.5L54.2 133.6L54.8 133.7L55.3 133.8L55.8 133.9L56.3 134L56.8 134.1L57.2 134.2L57.7 134.3L58.2 134.4L58.7 134.5L59.2 134.7L59.6 134.8L60.1 134.9L60.5 135.1L61 135.2L61.4 135.4L61.9 135.5L62.3 135.7L62.8 135.9L63.2 136.1L63.6 136.2L64 136.4L64.4 136.6L64.8 136.8L65.3 137L65.7 137.2L66 137.4L66.5 137.7L66.8 137.9L67.2 138.1L67.6 138.3L68 138.6L68.3 138.8L68.7 139.1L69 139.3L69.4 139.6L69.8 139.9L70.1 140.1L70.4 140.4L70.7 140.7L71.1 141L71.4 141.2L71.7 141.5L72 141.8L72.2 142.1L72.5 142.4L72.8 142.7L73.1 143.1L73.3 143.4L73.6 143.7L73.8 144L74.1 144.3L74.3 144.7L74.5 145L74.8 145.3L75 145.7L75.2 146.1L75.4 146.4L75.6 146.8L75.7 147.1L75.9 147.5L76.1 147.8L76.2 148.2L76.4 148.6L76.6 149L76.7 149.4L76.8 149.8L77 150.2L77.1 150.6L77.2 151L77.3 151.4L77.4 151.8L77.5 152.2L77.6 152.6L77.7 153L77.7 153.5L77.8 153.9L77.8 154.3L77.9 154.8L77.9 155.2L78 155.7L78 156.6L55 156.6L54.9 156L54.9 155.9L54.9 155.7L54.9 155.7L54.9 155.6L54.8 155.4L54.8 155.3L54.8 155.2L54.8 155.2L54.8 155L54.8 154.9L54.7 154.8L54.7 154.6L54.7 154.5L54.7 154.5L54.6 154.4L54.6 154.4L54.6 154.2L54.6 154.2L54.5 154.1L54.5 154.1L54.5 154L54.5 154L54.5 153.9L54.4 153.8L54.4 153.6L54.4 153.6L54.3 153.5L54.3 153.4L54.2 153.3L54.1 153.2L54.1 153.1L54 152.9L54 152.8L53.9 152.7L53.8 152.6L53.8 152.5L53.7 152.4L53.6 152.3L53.6 152.2L53.5 152.1L53.4 152L53.3 151.9L53.2 151.8L53.2 151.7L53.1 151.6L53 151.5L52.9 151.4L52.8 151.3L52.7 151.2L52.6 151.1L52.5 151.1L52.4 151L52.3 150.9L52.2 150.8L52.1 150.7L52 150.6L51.9 150.5L51.8 150.5L51.6 150.4L51.5 150.3L51.4 150.2L51.3 150.2L51.2 150.1L51 150L50.9 150L50.8 149.9L50.7 149.8L50.6 149.8L50.4 149.7L50.3 149.7L50.2 149.6L50 149.5L49.9 149.5L49.8 149.4L49.6 149.4L49.5 149.3L49.4 149.3L49.2 149.2L49.2 149.2L49.1 149.2L49.1 149.2L48.9 149.2L48.8 149.1L48.6 149.1L48.5 149L48.4 149L48.2 149L48.1 148.9L47.9 148.9L47.9 148.9L47.8 148.9L47.6 148.9L47.6 148.9L47.4 148.8L47.3 148.8L47.3 148.8L47.1 148.8L47 148.8L46.8 148.8L46.6 148.8L46.6 148.8L46.5 148.7L46.3 148.7L46.1 148.7L46.1 148.7L46 148.7L45.8 148.7L45.6 148.7L45.5 148.7L45.3 148.7L45.1 148.7L45 148.7L44.8 148.7L44.7 148.7L44.5 148.7L44.5 148.7L44.4 148.7L44.3 148.7L44.1 148.7L44.1 148.7L44 148.8L44 148.8L43.8 148.8L43.8 148.8L43.7 148.8L43.6 148.8L43.6 148.8L43.4 148.8L43.3 148.8L43.2 148.9L43 148.9L42.9 148.9L42.8 148.9L42.8 148.9L42.7 149L42.5 149L42.4 149L42.3 149.1L42.2 149.1L42 149.1L41.9 149.2L41.9 149.2L41.8 149.2L41.7 149.2L41.6 149.3L41.5 149.3L41.4 149.3L41.4 149.3L41.2 149.4L41.2 149.4L41.1 149.4L41 149.5L40.9 149.5L40.8 149.6L40.7 149.7L40.6 149.7L40.5 149.8L40.4 149.8L40.3 149.9L40.2 149.9L40.1 150L40 150.1L39.9 150.1L39.8 150.2L39.7 150.2L39.7 150.2L39.6 150.3L39.6 150.3L39.5 150.4L39.5 150.4L39.4 150.5L39.3 150.6L39.2 150.7L39.1 150.7L39 150.8L39 150.9L38.9 151L38.8 151.1L38.8 151.1L38.7 151.2L38.6 151.3L38.6 151.4L38.5 151.5L38.4 151.6L38.4 151.6L38.3 151.7L38.3 151.8L38.2 151.9L38.2 152L38.1 152.1L38.1 152.2L38 152.3L38 152.4L38 152.4L37.9 152.5L37.9 152.6L37.9 152.7L37.8 152.8L37.8 152.9L37.7 153L37.7 153.1L37.7 153.2L37.7 153.2L37.6 153.3L37.6 153.4L37.6 153.4L37.6 153.6L37.6 153.6L37.6 153.7L37.6 153.8L37.5 153.9L37.5 154L37.5 154.1L37.5 154.3L37.5 154.4L37.5 154.5L37.5 154.6L37.5 154.8L37.5 154.8L37.5 154.9L37.5 155L37.4 155.2L37.5 155.3L37.5 155.4L37.5 155.4L37.5 155.6L37.5 155.6L37.5 155.7L37.5 155.8L37.5 156L37.5 156.1L37.5 156.2L37.6 156.4L37.6 156.4L37.6 156.5L37.6 156.6L37.6 156.6L37.7 156.8L37.7 156.9L37.7 157L37.8 157.1L37.8 157.2L37.9 157.4L37.9 157.5L38 157.6L38.1 157.7L38.1 157.8L38.2 157.9L38.2 158.1L38.3 158.2L38.4 158.3L38.5 158.4L38.6 158.5L38.6 158.6L38.7 158.7L38.8 158.8L38.9 158.9L39 159L39.1 159.1L39.2 159.2L39.3 159.3L39.5 159.4L39.5 159.4L39.6 159.5L39.7 159.6L39.8 159.7L39.9 159.8L40 159.9L40.2 160L40.2 160L40.3 160.1L40.3 160.1L40.5 160.2L40.6 160.2L40.7 160.3L40.9 160.4L41 160.5L41.2 160.6L41.4 160.7L41.5 160.7L41.7 160.8L41.9 160.9L42.1 161L42.2 161.1L42.4 161.2L42.6 161.3L42.8 161.3L43 161.4L43.2 161.5L43.4 161.6L43.6 161.7L43.8 161.8L44 161.9L44.3 162L44.3 162L44.5 162.1L44.7 162.2L44.7 162.1L45 162.2L45 162.2L45.2 162.3L45.7 162.5L45.9 162.6L46.2 162.7L46.4 162.8L46.7 162.9L46.9 163L47.2 163.1L47.5 163.2L47.7 163.2L48 163.3L48.3 163.4L48.3 163.4L48.6 163.5L48.6 163.5L48.9 163.6L49.2 163.7L49.5 163.8L50.1 164L50.4 164.1L50.7 164.2L50.7 164.2L51 164.3L51.3 164.4L51.3 164.4L51.6 164.5L51.6 164.5L52 164.6L52 164.6L52.3 164.7L52.6 164.8L52.6 164.8L53 164.9L53.3 165L53.6 165.1L54 165.2L54.3 165.3L54.6 165.4L55 165.5L55.3 165.6L55.6 165.7L55.9 165.8L56.2 165.9L56.6 166L56.9 166.1L57.2 166.2L57.5 166.3L57.8 166.4L58.1 166.5L58.4 166.6L58.7 166.7L59 166.8L59.3 166.9L59.5 167L59.8 167.1L60.1 167.2L60.4 167.3L60.7 167.4L60.9 167.5L61.2 167.6L61.5 167.7L61.7 167.8L62 167.9L62.3 168L62.5 168.1L62.8 168.2L63 168.3L63.3 168.4L63.5 168.5L63.8 168.6L64 168.7L64.2 168.8L64.5 168.9L64.7 169L65 169.1L65.2 169.2L65.4 169.3L65.6 169.4L65.8 169.5L66.1 169.6L66.3 169.7L66.5 169.8L66.7 169.8L66.9 169.9L67.1 170.1L67.3 170.2L67.6 170.3L67.8 170.4L68 170.5L68.2 170.6L68.4 170.7L68.6 170.8L68.8 170.9L69 171.1L69.2 171.2L69.4 171.3L69.6 171.4L69.8 171.6L70 171.7L70.2 171.8L70.4 171.9L70.5 172.1L70.7 172.2L70.9 172.3L71.1 172.5L71.3 172.6L71.5 172.8L71.7 172.9L72 173.2L72.2 173.4L72.4 173.5L72.6 173.7L72.8 173.8L72.9 174L73.1 174.1L73.5 174.5L73.6 174.6L74 174.9L74.1 175.1L74.3 175.3L74.5 175.5L74.6 175.6L74.8 175.8L74.9 176L75.1 176.2L75.3 176.4L75.4 176.6L75.6 176.7L75.7 176.9L75.9 177.1L76 177.3L76.2 177.5L76.3 177.7L76.4 177.9L76.6 178.1L76.7 178.3L76.8 178.5L76.9 178.8L77 179L77.2 179.2L77.3 179.4L77.4 179.6L77.5 179.8L77.6 180.1L77.7 180.3L77.8 180.5L77.9 180.8L78 181L78 181.2L78.1 181.4L78.2 181.7L78.3 181.9L78.4 182.2L78.4 182.4L78.5 182.7L78.5 182.9L78.6 183.2L78.7 183.4L78.7 183.7L78.8 183.9L78.8 184.2L78.8 184.5L78.9 184.7L78.9 185L79 185.3L79 185.5L79 185.8L79 186.1L79 186.4L79.1 186.6L79.1 186.9L79.1 187.2L79.1 187.5L79.1 187.8L79.1 188.1L79.1 188.3L79.1 188.6L79.1 188.9L79 189.1L79 189.4L79 189.7L79 189.9L79 190.2L78.9 190.5L78.9 190.7L78.8 191L78.8 191.3L78.8 191.5L78.7 191.8L78.7 192.1L78.6 192.3L78.6 192.6L78.5 192.8L78.4 193.1L78.4 193.3L78.3 193.6L78.2 193.8L78.2 194.1L78.1 194.3L78 194.6L77.9 194.8L77.8 195.1L77.7 195.3L77.6 195.6L77.5 195.8L77.4 196.1L77.3 196.3L77.2 196.5L77.1 196.8L77 197L76.9 197.3L76.7 197.5L76.6 197.7L76.5 198L76.4 198.2L76.2 198.4L76.1 198.7L75.9 198.9L75.8 199.1L75.7 199.3L75.5 199.6L75.3 199.8L75.2 200L75 200.2L74.9 200.5L74.7 200.7L74.5 200.9L74.4 201.1L74.2 201.3L74 201.5L73.8 201.8L73.6 202L73.5 202.2L73.3 202.4L73.1 202.6L72.9 202.8L72.7 203L72.5 203.2L72.3 203.3L72.1 203.5L71.9 203.7L71.7 203.9L71.4 204.1L71.2 204.3L71 204.5L70.8 204.7L70.5 204.8L70.3 205L70.1 205.2L69.8 205.3L69.6 205.5L69.4 205.7L69.1 205.8L68.9 206L68.6 206.2L68.4 206.3L68.1 206.5L67.9 206.7L67.6 206.8L67.3 207L67.1 207.1L66.8 207.3L66.5 207.4L66.2 207.6L66 207.7L65.7 207.8L65.4 208L65.1 208.1L64.8 208.2L64.5 208.4L64.2 208.5L64 208.6L63.6 208.8L63.4 208.9L63 209L62.7 209.1L62.4 209.2L62.1 209.3L61.8 209.5L61.5 209.6L61.2 209.7L60.9 209.8L60.5 209.9L60.2 210L59.9 210.1L59.5 210.1L59.2 210.2L58.9 210.3L58.6 210.4L58.2 210.5L57.9 210.5L57.5 210.6L57.2 210.7L56.9 210.8L56.5 210.8L56.2 210.9L55.8 210.9L55.5 211L55.1 211.1L54.7 211.1L54.4 211.2L54 211.2L53.6 211.2L53.3 211.3L52.9 211.3L52.5 211.3L52.2 211.4L51.8 211.4L51.4 211.4L51 211.5L50.6 211.5L50.3 211.5L49.9 211.5L49.5 211.5L49.1 211.5L48.7 211.5L48.3 211.5L47.9 211.6L47.5 211.5L47.1 211.5L46.8 211.5L46.4 211.5L46 211.5L45.6 211.5L45.2 211.5L44.9 211.5L44.5 211.4L44.1 211.4L43.8 211.4L43.4 211.4L42.6 211.3L42.3 211.3L41.9 211.2L41.6 211.2L41.2 211.2L40.9 211.1L40.5 211.1L40.1 211L39.8 211L39.4 210.9L39.1 210.9L38.7 210.8L38.4 210.8L38 210.7L37.7 210.6L37.4 210.6L37 210.5L36.7 210.4L36.4 210.3L36 210.3L35.7 210.2L35.4 210.1L35 210L34.7 209.9L34.4 209.8L34 209.8L33.7 209.7L33.4 209.6L33.1 209.5L32.8 209.4L32.5 209.2L32.1 209.2L31.8 209L31.5 208.9L31.2 208.8L30.9 208.7L30.6 208.6L30.3 208.5L30 208.3L29.7 208.2L29.4 208.1L29.1 208L28.8 207.8L28.5 207.7L28.2 207.6L28 207.4L27.7 207.3L27.4 207.1L27.1 207L26.9 206.8L26.6 206.7L26.3 206.6L26.1 206.4L25.8 206.2L25.5 206.1L25.3 205.9L25 205.8L24.8 205.6L24.5 205.4L24.3 205.2L24 205.1L23.8 204.9L23.6 204.7L23.3 204.6L23.1 204.4L22.9 204.2L22.6 204L22.4 203.8L22.2 203.6L21.9 203.4L21.7 203.2L21.5 203L21.3 202.8L21.1 202.6L20.9 202.4L20.7 202.2L20.5 202L20.3 201.8L20.1 201.6L19.9 201.4L19.7 201.1L19.5 200.9L19.3 200.7L19.1 200.5L18.9 200.2L18.8 200L18.6 199.8L18.4 199.5L18.3 199.3L18.1 199.1L17.9 198.8L17.8 198.6L17.6 198.3L17.5 198.1L17.3 197.8L17.2 197.6L17.1 197.3L16.9 197.1L16.8 196.8L16.7 196.6L16.6 196.3L16.4 196.1L16.3 195.8L16.2 195.5L16.1 195.3L16 195L15.9 194.7L15.8 194.5L15.7 194.2L15.6 193.9L15.5 193.6L15.4 193.3L15.4 193.1L15.3 192.8L15.2 192.5L15.2 192.2L15.1 191.9L15 191.6L15 191.3L14.9 191L14.9 190.8L14.8 190.4L14.8 190.2L14.8 189.8L14.7 189.5L14.7 189.2L14.7 188.9L14.6 188.6L14.6 188.3L14.6 188L14.6 187.2L37.3 187.2L37.3 187.8L37.4 187.9L37.4 188.1L37.4 188.1L37.4 188.3L37.4 188.3L37.4 188.4L37.5 188.6L37.5 188.6L37.5 188.8L37.5 188.9L37.6 189.1L37.6 189.2L37.6 189.4L37.7 189.5L37.7 189.7L37.8 189.8L37.8 190L37.8 190L37.9 190.1L37.9 190.2L37.9 190.2L38 190.5L38.1 190.7L38.1 190.8L38.2 190.9L38.3 191.1L38.3 191.2L38.4 191.3L38.5 191.4L38.5 191.6L38.6 191.7L38.7 191.8L38.7 191.9L38.8 192L38.8 192L38.9 192.1L38.9 192.1L39 192.2L39.1 192.4L39.1 192.5L39.2 192.6L39.3 192.7L39.4 192.8L39.5 192.9L39.6 193L39.7 193.1L39.7 193.1L39.8 193.2L39.9 193.3L40 193.4L40.1 193.5L40.2 193.6L40.3 193.7L40.4 193.7L40.5 193.8L40.6 193.9L40.7 194L40.8 194.1L41 194.2L41.1 194.2L41.2 194.3L41.2 194.3L41.3 194.4L41.4 194.5L41.6 194.5L41.7 194.6L41.8 194.7L41.9 194.7L42.1 194.8L42.2 194.9L42.3 194.9L42.5 195L42.6 195L42.7 195.1L42.9 195.1L43 195.2L43.1 195.2L43.3 195.3L43.4 195.3L43.4 195.3L43.6 195.4L43.6 195.4L43.7 195.4L43.9 195.4L43.9 195.4L44 195.5L44 195.5L44.2 195.5L44.3 195.6L44.5 195.6L44.6 195.6L44.8 195.7L44.9 195.7L45.1 195.7L45.1 195.7L45.3 195.7L45.4 195.8L45.6 195.8L45.8 195.8L45.9 195.8L45.9 195.8L46.1 195.8L46.3 195.8L46.4 195.8L46.6 195.8L46.6 195.8L46.8 195.8L47 195.9L47.1 195.9L47.3 195.9L47.5 195.9L47.7 195.9L47.9 195.8L48 195.8L48.2 195.8L48.2 195.8L48.4 195.8L48.6 195.8L48.8 195.8L48.9 195.8L49.1 195.8L49.3 195.8L49.4 195.8L49.6 195.7L49.8 195.7L49.9 195.7L49.9 195.7L50.1 195.7L50.2 195.6L50.4 195.6L50.4 195.6L50.5 195.6L50.7 195.5L50.9 195.5L51 195.5L51.1 195.4L51.1 195.4L51.3 195.4L51.4 195.4L51.6 195.3L51.7 195.3L51.9 195.2L52 195.2L52.1 195.2L52.3 195.1L52.4 195.1L52.5 195L52.6 194.9L52.8 194.9L52.9 194.8L53 194.8L53.1 194.7L53.3 194.7L53.4 194.6L53.5 194.5L53.6 194.5L53.7 194.4L53.8 194.3L54 194.3L54 194.2L54.2 194.1L54.2 194.1L54.3 194.1L54.3 194.1L54.4 194L54.5 193.9L54.6 193.8L54.7 193.8L54.8 193.7L54.9 193.6L54.9 193.5L55 193.4L55.1 193.3L55.2 193.3L55.3 193.2L55.3 193.1L55.4 193L55.5 192.9L55.6 192.8L55.6 192.7L55.7 192.6L55.8 192.5L55.8 192.4L55.9 192.3L56 192.2L56 192.2L56 192.1L56 192.1L56.1 192L56.1 192L56.2 191.9L56.2 191.9L56.2 191.8L56.2 191.7L56.3 191.6L56.3 191.6L56.3 191.4L56.3 191.4L56.4 191.3L56.4 191.2L56.4 191.1L56.5 191L56.5 190.9L56.5 190.9L56.5 190.8L56.6 190.7L56.6 190.6L56.6 190.4L56.6 190.3L56.6 190.3L56.6 190.2L56.7 190.1L56.7 189.9L56.7 189.8L56.7 189.8L56.7 189.7L56.7 189.7L56.7 189.6L56.7 189.4L56.7 189.3L56.7 189.2L56.7 189.1L56.7 189L56.7 188.8L56.7 188.7L56.7 188.6L56.7 188.5L56.7 188.4L56.7 188.4L56.7 188.3L56.6 188.2L56.6 188.2L56.6 188.1L56.6 188.1L56.6 188L56.6 188L56.6 187.9L56.6 187.8L56.5 187.7L56.5 187.6L56.5 187.5L56.5 187.4L56.5 187.4L56.4 187.3L56.4 187.2L56.4 187.2L56.4 187.1L56.3 187.1L56.3 187L56.3 186.9L56.2 186.8L56.2 186.7L56.1 186.6L56.1 186.5L56.1 186.4L56.1 186.4L56 186.4L56 186.3L55.9 186.2L55.9 186.1L55.8 186L55.7 185.9L55.7 185.9L55.6 185.8L55.6 185.7L55.5 185.6L55.4 185.5L55.4 185.5L55.3 185.4L55.2 185.3L55.1 185.2L55.1 185.2L55 185.1L54.9 185L54.8 184.9L54.8 184.9L54.7 184.8L54.6 184.7L54.5 184.7L54.3 184.5L54.2 184.4L54.2 184.4L54.1 184.3L54 184.2L53.8 184.1L53.7 184L53.6 183.9L53.5 183.9L53.4 183.8L53.3 183.8L53.2 183.7L53 183.6L52.8 183.4L52.6 183.3L52.5 183.2L52.4 183.2L52.2 183.1L52 182.9L51.7 182.8L51.6 182.8L51.5 182.7L51.4 182.7L51.3 182.6L51.2 182.5L51.1 182.5L50.8 182.4L50.7 182.3L50.6 182.3L50.5 182.2L50.4 182.2L50.4 182.2L50.1 182.1L50.1 182.1L50 182L49.9 182L49.7 181.9L49.6 181.9L49.5 181.8L49.4 181.8L49.2 181.7L49.1 181.7L49 181.6L48.8 181.6L48.7 181.5L48.5 181.5L48.4 181.4L48.2 181.4L48.1 181.3L48.1 181.3L47.9 181.3L47.8 181.2L47.6 181.2L47.4 181.1L47.3 181.1L47.1 181L46.9 180.9L46.8 180.9L46.6 180.8L46.4 180.8L46.2 180.7L46.1 180.7L45.9 180.6L45.7 180.6L45.5 180.5L45.3 180.4L45.1 180.4L44.9 180.3L44.9 180.3L44.7 180.3L44.5 180.2L44.5 180.2L44.4 180.2L44.1 180.1L43.9 180L43.7 180L43.7 180L43.5 179.9L43.5 179.9L43.3 179.8L43.3 179.8L43.1 179.8L42.9 179.7L42.9 179.7L42.7 179.7L42.5 179.6L42.2 179.6L42 179.5L41.8 179.4L41.8 179.4L41.5 179.4L41.3 179.3L41.1 179.2L40.7 179.1L40.4 179.1L40.1 178.9L39.7 178.9L39.4 178.8L39.1 178.7L38.8 178.6L38.4 178.5L38.1 178.4L37.8 178.3L37.5 178.2L37.2 178.1L36.9 178L36.6 177.9L36.3 177.8L36 177.7L35.7 177.6L35.4 177.5L35.1 177.4L34.8 177.3L34.5 177.2L33.9 177.1L33.6 177L33.4 176.9L33.1 176.8L32.8 176.7L32.5 176.6L32.3 176.5L32 176.4L31.8 176.3L31.5 176.2L31.2 176.1L31 176L30.7 175.9L30.5 175.8L30.2 175.7L30 175.6L29.8 175.5L29.5 175.4L29.3 175.3L29.1 175.2L28.8 175.2L28.6 175.1L28.4 175L28.1 174.9L27.9 174.8L27.7 174.7L27.5 174.6L27.3 174.5L27.1 174.4L26.8 174.3L26.6 174.2L26.4 174.1L26.2 174L26 173.8L25.8 173.7L25.6 173.6L25.4 173.5L25.2 173.4L25 173.3L24.8 173.2L24.6 173L24.4 172.9L24.2 172.8L24 172.6L23.8 172.5L23.6 172.4L23.4 172.2L23.2 172.1L23 172L22.8 171.8L22.6 171.7L22.4 171.5L22.2 171.4L22.1 171.2L21.9 171.1L21.7 170.9L21.5 170.8L21.4 170.6L21.2 170.5L21 170.3L20.8 170.1L20.6 170L20.5 169.8L20.3 169.7L20.1 169.5L20 169.3L19.8 169.1L19.6 169L19.5 168.8L19.3 168.6L19.1 168.4L19 168.2L18.8 168.1L18.7 167.9L18.5 167.7L18.4 167.5L18.2 167.3L18.1 167.1L17.9 166.9L17.8 166.7L17.6 166.5L17.5 166.3L17.4 166.1L17.2 165.8L17.1 165.6L17 165.4L16.9 165.2L16.8 165L16.6 164.7L16.5 164.5L16.4 164.3L16.3 164.1L16.2 163.8L16.1 163.6L16 163.3L15.9 163.1L15.9 162.9L15.8 162.6L15.7 162.4L15.6 162.1L15.6 161.9L15.5 161.6L15.4 161.3L15.4 161.1L15.3 160.8L15.3 160.6L15.2 160.3L15.2 160L15.1 159.8L15.1 159.5L15 159.2L15 158.9L15 158.7L14.9 158.4L14.9 158.1L14.9 157.8L14.9 157.5L14.9 157.2L14.8 156.9L14.8 156.6L14.8 156.3L14.8 156L14.8 155.6L14.8 155.1L14.9 154.7L14.9 154.3L14.9 153.8L15 153.4L15 153L15.1 152.6L15.1 152.1L15.2 151.7L15.3 151.3L15.4 150.9L15.5 150.5L15.6 150.1L15.7 149.7L15.8 149.3L15.9 149L16.1 148.6L16.2 148.2L16.4 147.8L16.5 147.5L16.7 147.1L16.8 146.7L17 146.4L17.2 146L17.4 145.7L17.6 145.3L17.8 145L18 144.7L18.2 144.3L18.5 144L18.7 143.7L19 143.4L19.2 143.1L19.5 142.7L19.7 142.4L20 142.1L20.3 141.8L20.6 141.5L20.9 141.2L21.2 141L21.5 140.7L21.8 140.4L22.2 140.1L22.5 139.9L22.8 139.6L23.2 139.3L23.5 139.1L23.9 138.8L24.3 138.6L24.6 138.3L25 138.1L25.4 137.9L25.8 137.7L26.2 137.4L26.6 137.2L27 137L27.4 136.8L27.8 136.6L28.2 136.4L28.6 136.2L29 136.1L29.5 135.9L29.9 135.7L30.3 135.5L30.8 135.4L31.2 135.2L31.7 135.1L32.1 134.9L32.6 134.8L33 134.7L33.5 134.5L34 134.4L34.4 134.3L34.9 134.2L35.4 134.1L35.9 134L36.4 133.9L36.9 133.8L37.4 133.7L37.9 133.6L38.4 133.5L38.9 133.4L39.4 133.4L40 133.3L40.5 133.3L41 133.2L41.5 133.2L42.1 133.1L42.6 133.1L43.2 133.1L43.7 133.1L44.3 133L44.9 133L45.4 133L46 133ZM336.3 210.8L314.9 210.8L314.9 134.1L336.3 134.1ZM265.6 134.1L266.2 134.1L266.8 134.1L267.3 134.1L267.9 134.1L268.4 134.2L268.9 134.2L269.5 134.2L270 134.2L270.5 134.3L271.1 134.3L271.6 134.4L272.1 134.4L272.6 134.5L273.1 134.6L273.6 134.6L274.2 134.7L274.7 134.8L275.2 134.8L275.7 134.9L276.2 135L276.7 135.1L277.2 135.2L277.7 135.3L278.1 135.4L278.6 135.5L279.1 135.6L279.6 135.7L280.1 135.8L280.5 136L281 136.1L281.5 136.2L281.9 136.3L282.4 136.5L282.9 136.6L283.3 136.8L283.8 136.9L284.2 137.1L284.7 137.2L285.1 137.4L285.6 137.6L286 137.8L286.4 137.9L286.9 138.1L287.3 138.3L287.7 138.5L288.1 138.7L288.6 138.9L289 139.1L289.4 139.3L289.8 139.5L290.2 139.7L290.6 139.9L291 140.1L291.4 140.4L291.8 140.6L292.2 140.8L292.6 141.1L292.9 141.3L293.3 141.5L293.7 141.8L294.1 142L294.4 142.3L294.8 142.5L295.1 142.8L295.5 143L295.8 143.3L296.2 143.6L296.5 143.8L296.8 144.1L297.2 144.4L297.5 144.7L297.8 144.9L298.1 145.2L298.4 145.5L298.8 145.8L299.1 146.1L299.4 146.4L299.7 146.7L300 147L300.3 147.3L300.6 147.6L300.8 148L301.1 148.3L301.4 148.6L301.7 148.9L301.9 149.3L302.2 149.6L302.4 149.9L302.7 150.3L303 150.6L303.2 151L303.4 151.3L303.7 151.7L303.9 152L304.2 152.4L304.4 152.8L304.6 153.1L304.8 153.5L305.1 153.8L305.3 154.2L305.5 154.6L305.7 155L305.9 155.4L306 155.7L306.2 156.1L306.4 156.5L306.6 156.9L306.8 157.3L306.9 157.7L307.1 158.1L307.2 158.5L307.4 158.9L307.5 159.3L307.7 159.7L307.8 160.1L307.9 160.5L308.1 160.9L308.2 161.3L308.3 161.8L308.4 162.2L308.5 162.6L308.6 163L308.7 163.4L308.8 163.9L308.9 164.3L309 164.7L309.1 165.2L309.1 165.6L309.2 166L309.3 166.5L309.4 166.9L309.4 167.4L309.4 167.8L309.5 168.3L309.5 168.7L309.6 169.2L309.6 169.6L309.6 170.1L309.6 170.6L309.7 171L309.7 171.5L309.7 172L309.7 172.4L309.7 172.9L309.7 173.4L309.7 173.8L309.6 174.3L309.6 174.8L309.6 175.2L309.6 175.7L309.5 176.1L309.5 176.6L309.4 177L309.4 177.5L309.4 177.9L309.3 178.3L309.2 178.8L309.1 179.2L309.1 179.7L309 180.1L308.9 180.5L308.8 180.9L308.7 181.4L308.6 181.8L308.5 182.2L308.4 182.6L308.3 183.1L308.2 183.5L308.1 183.9L307.9 184.3L307.8 184.7L307.7 185.1L307.5 185.5L307.4 185.9L307.2 186.3L307.1 186.7L306.9 187.1L306.8 187.5L306.6 187.9L306.4 188.3L306.2 188.7L306 189.1L305.9 189.4L305.7 189.8L305.5 190.2L305.3 190.6L305.1 191L304.8 191.3L304.6 191.7L304.4 192.1L304.2 192.4L303.9 192.8L303.7 193.2L303.5 193.5L303.2 193.9L303 194.2L302.7 194.6L302.4 194.9L302.2 195.2L301.9 195.6L301.7 195.9L301.4 196.2L301.1 196.6L300.8 196.9L300.6 197.2L300.3 197.5L300 197.8L299.7 198.2L299.4 198.4L299.1 198.8L298.8 199.1L298.4 199.3L298.1 199.6L297.8 199.9L297.5 200.2L297.1 200.5L296.8 200.8L296.5 201L296.1 201.3L295.8 201.6L295.4 201.8L295.1 202.1L294.7 202.4L294.4 202.6L294 202.9L293.6 203.1L293.3 203.3L292.9 203.6L292.5 203.8L292.1 204.1L291.8 204.3L291.4 204.5L291 204.7L290.6 204.9L290.1 205.2L289.8 205.4L289.3 205.6L288.9 205.8L288.5 206L288.1 206.2L287.6 206.4L287.2 206.6L286.8 206.8L286.4 206.9L285.9 207.1L285.5 207.3L285 207.5L284.6 207.6L284.1 207.8L283.7 207.9L283.2 208.1L282.8 208.2L282.3 208.4L281.9 208.5L281.4 208.7L280.9 208.8L280.5 208.9L280 209L279.5 209.2L279 209.3L278.6 209.4L278.1 209.5L277.6 209.6L277.1 209.7L276.6 209.8L276.1 209.9L275.6 210L275.1 210L274.6 210.1L274.1 210.2L273.6 210.3L273.1 210.3L272.6 210.4L272.1 210.4L271.5 210.5L271 210.5L270.5 210.6L270 210.6L269.4 210.7L268.9 210.7L268.4 210.7L267.8 210.7L267.3 210.8L266.7 210.8L266.2 210.8L265.6 210.8L265.1 210.8L233.1 210.8L233.1 134.1L265.1 134.1ZM146.9 149.8L124.6 149.8L124.6 210.8L103.2 210.8L103.2 149.8L80.8 149.8L80.8 134.1L146.9 134.1ZM254.5 150.7L254.5 193.9L263.8 193.9L264.2 193.9L264.7 193.9L265.2 193.9L265.7 193.9L265.7 193.9L266.1 193.9L266.6 193.8L267 193.8L267.5 193.8L267.9 193.7L268.4 193.7L268.8 193.6L269.2 193.6L269.6 193.5L270.1 193.4L270.1 193.4L270.5 193.4L270.9 193.3L270.9 193.3L271.3 193.2L271.7 193.1L272.1 193L272.5 192.9L272.9 192.8L273.2 192.7L273.6 192.6L274 192.5L274.4 192.4L274.7 192.3L275.1 192.1L275.4 192L275.4 192L275.8 191.9L276.1 191.7L276.5 191.6L276.8 191.4L277.1 191.3L277.5 191.1L277.8 190.9L278.1 190.8L278.4 190.6L278.7 190.4L279.1 190.2L279.4 190L279.6 189.8L279.9 189.6L280.2 189.4L280.5 189.2L280.8 189L281.1 188.8L281.3 188.5L281.6 188.3L281.9 188.1L282.1 187.8L282.4 187.6L282.6 187.3L282.8 187.1L283.1 186.8L283.3 186.6L283.5 186.3L283.8 186.1L283.9 185.8L284.2 185.5L284.4 185.2L284.6 184.9L284.8 184.7L284.9 184.4L285.1 184.1L285.3 183.8L285.3 183.8L285.4 183.5L285.6 183.2L285.8 182.8L285.9 182.5L286.1 182.2L286.2 181.9L286.3 181.6L286.5 181.2L286.6 180.9L286.6 180.9L286.7 180.6L286.8 180.2L286.9 179.9L287 179.5L287.1 179.2L287.2 178.8L287.2 178.8L287.3 178.4L287.4 178.1L287.5 177.7L287.5 177.3L287.6 176.9L287.6 176.5L287.7 176.1L287.8 175.8L287.8 175.3L287.8 175.3L287.8 174.9L287.9 174.5L287.9 174.1L287.9 174.1L287.9 173.7L287.9 173.3L287.9 172.9L287.9 172.4L287.9 172L287.9 171.6L287.9 171.2L287.9 170.8L287.9 170.8L287.9 170.3L287.8 169.9L287.8 169.5L287.8 169.5L287.8 169.1L287.7 168.7L287.6 168.3L287.6 167.9L287.5 167.6L287.5 167.2L287.4 166.8L287.3 166.4L287.2 166.1L287.2 166.1L287.1 165.7L287 165.3L286.9 165L286.9 165L286.8 164.7L286.7 164.3L286.7 164.3L286.6 164L286.5 163.6L286.3 163.3L286.2 162.9L286.1 162.6L285.9 162.3L285.8 162L285.6 161.7L285.4 161.4L285.3 161.1L285.1 160.8L284.9 160.5L284.7 160.2L284.6 159.9L284.4 159.6L284.2 159.3L283.9 159L283.7 158.8L283.5 158.5L283.3 158.2L283.1 157.9L282.9 157.7L282.6 157.4L282.4 157.2L282.1 156.9L281.9 156.7L281.6 156.5L281.3 156.2L281.1 156L280.8 155.8L280.5 155.6L280.2 155.3L279.9 155.1L279.6 154.9L279.3 154.7L279 154.5L278.7 154.3L278.4 154.2L278.1 154L277.8 153.8L277.5 153.6L277.1 153.4L276.8 153.3L276.5 153.1L276.1 153L275.8 152.8L275.4 152.7L275.1 152.6L274.7 152.4L274.4 152.3L274 152.2L273.6 152.1L273.2 151.9L272.9 151.8L272.5 151.7L272.1 151.7L271.7 151.6L271.3 151.5L270.9 151.4L270.5 151.3L270.1 151.2L269.6 151.2L269.2 151.1L268.8 151.1L268.3 151L267.9 150.9L267.5 150.9L267.5 150.9L267 150.9L266.6 150.8L266.1 150.8L265.7 150.8L265.7 150.8L265.2 150.8L264.7 150.8L264.2 150.8L263.8 150.7ZM299.2 69.8L299.6 69.8L299.9 69.9L300.3 69.9L300.6 69.9L301 69.9L301.3 69.9L301.6 70L302 70L302.3 70L302.6 70.1L303 70.1L303.3 70.1L303.6 70.2L303.9 70.2L304.2 70.3L304.6 70.4L304.9 70.4L305.2 70.5L305.5 70.6L305.8 70.6L306.1 70.7L306.4 70.8L306.6 70.9L306.9 71L307.2 71L307.5 71.2L307.8 71.2L308.1 71.3L308.3 71.5L308.6 71.6L308.9 71.7L309.1 71.8L309.4 71.9L309.6 72L309.9 72.2L310.1 72.3L310.4 72.4L310.6 72.6L310.8 72.7L311.1 72.9L311.3 73L311.5 73.2L311.8 73.3L312 73.5L312.2 73.7L312.4 73.8L312.6 74L312.8 74.2L313 74.3L313.2 74.5L313.4 74.7L313.6 74.9L313.8 75.1L314 75.3L314.2 75.5L314.3 75.7L314.5 75.9L314.7 76.1L314.8 76.3L315 76.5L315.1 76.7L315.3 76.9L315.4 77.1L315.6 77.4L315.7 77.6L315.8 77.8L315.9 78L316.1 78.3L316.2 78.5L316.3 78.8L316.4 79L316.5 79.2L316.6 79.5L316.7 79.7L316.8 80L316.9 80.2L316.9 80.5L317 80.8L317.1 81L317.2 81.3L317.2 81.6L317.3 81.8L317.4 82.1L317.4 82.4L317.4 82.7L317.5 83L317.5 83.3L317.6 83.5L317.6 83.8L317.6 84.1L317.6 84.4L317.6 84.7L317.6 85L317.7 85.3L317.7 85.7L317.7 85.9L317.7 86.1L317.6 86.3L317.6 86.5L317.6 86.7L317.6 86.8L317.6 87L317.6 87.2L317.6 87.4L317.6 87.6L317.5 87.8L317.5 88L317.5 88.2L317.5 88.4L317.4 88.6L317.4 88.8L317.4 88.9L317.3 89.1L317.3 89.3L317.3 89.5L317.2 89.7L317.2 89.8L317.1 90L317.1 90.2L317 90.4L317 90.5L316.9 90.7L316.9 90.9L316.8 91.1L316.8 91.2L316.7 91.4L316.6 91.6L316.6 91.7L316.5 91.9L316.4 92L316.4 92.2L316.3 92.4L316.2 92.5L316.1 92.7L316.1 92.8L316 93L315.9 93.2L315.8 93.3L315.7 93.5L315.6 93.6L315.6 93.8L315.5 93.9L315.4 94.1L315.3 94.2L315.2 94.4L315.1 94.5L315 94.6L314.9 94.8L314.8 94.9L314.7 95.1L314.6 95.2L314.4 95.3L314.3 95.5L314.2 95.6L314.1 95.7L314 95.9L313.9 96L313.8 96.1L313.6 96.2L313.5 96.4L313.4 96.5L313.3 96.6L313.1 96.7L313 96.8L312.9 97L312.7 97.1L312.6 97.2L312.5 97.3L312.3 97.4L312.2 97.5L312.1 97.6L311.9 97.7L311.8 97.8L311.6 97.9L311.5 98L311.3 98.1L311.2 98.2L311 98.3L310.9 98.4L310.7 98.5L310.5 98.6L310.4 98.7L310.2 98.8L310.1 98.9L309.9 99L309.7 99.1L309.6 99.2L309.4 99.2L309.2 99.3L309 99.4L308.9 99.5L308.8 99.5L308.8 99.5L308.8 99.5L308.7 99.5L308.6 99.6L308.6 99.6L308.5 99.6L308.3 99.7L308.3 99.7L308.2 99.8L308.2 99.8L308.2 99.8L308.1 99.8L308.1 99.8L308 99.9L308 99.9L307.7 100L307.5 100.1L307.4 100.1L307.4 100.1L307.3 100.1L307.3 100.1L307.3 100.1L307.2 100.2L307.2 100.2L307.2 100.2L318.7 116.4L314 116.4L303.1 101.1L303 101.1L302.8 101.2L302.7 101.2L302.6 101.2L302.5 101.2L302.4 101.2L302.4 101.2L302.4 101.2L302.3 101.2L302.2 101.2L302.1 101.2L302 101.2L301.9 101.2L301.8 101.3L301.7 101.3L301.6 101.3L301.5 101.3L301.4 101.3L301.4 101.3L301.2 101.3L301.2 101.3L301.1 101.3L301 101.3L300.9 101.3L300.8 101.3L300.7 101.3L300.5 101.4L300.4 101.4L300.3 101.4L300.2 101.4L300.1 101.4L300 101.4L299.7 101.4L299.5 101.4L299.3 101.4L299.1 101.4L299 101.4L286.1 101.4L286.1 116.4L282.1 116.4L282.1 69.8L298.8 69.8ZM270.8 73.6L243.5 73.6L243.5 90.9L267.9 90.9L267.9 94.6L243.5 94.6L243.5 112.6L271.8 112.6L271.8 116.4L239.4 116.4L239.4 69.8L270.8 69.8ZM221.2 108.9L221.2 69.8L225.3 69.8L225.3 116.4L222 116.4L191.4 77.3L191.4 116.4L187.3 116.4L187.3 69.8L190.7 69.8ZM180.5 73.6L164.1 73.6L164.1 116.4L160 116.4L160 73.6L143.5 73.6L143.5 69.8L180.5 69.8ZM122.9 69.8L123.3 69.8L123.6 69.9L124 69.9L124.3 69.9L124.7 69.9L125 69.9L125.3 70L125.7 70L126 70L126.3 70.1L126.7 70.1L127 70.1L127.3 70.2L127.6 70.2L128 70.3L128.3 70.4L128.6 70.4L128.9 70.5L129.2 70.6L129.5 70.6L129.8 70.7L130.1 70.8L130.3 70.9L130.6 71L130.9 71L131.2 71.2L131.5 71.2L131.7 71.3L132 71.5L132.3 71.6L132.5 71.7L132.8 71.8L133.1 71.9L133.3 72L133.6 72.2L133.8 72.3L134.1 72.4L134.3 72.6L134.5 72.7L134.8 72.9L135 73L135.2 73.2L135.4 73.3L135.7 73.5L135.9 73.7L136.1 73.8L136.3 74L136.5 74.2L136.7 74.3L136.9 74.5L137.1 74.7L137.3 74.9L137.5 75.1L137.7 75.3L137.8 75.5L138 75.7L138.2 75.9L138.4 76.1L138.5 76.3L138.7 76.5L138.8 76.7L139 76.9L139.1 77.1L139.2 77.4L139.4 77.6L139.5 77.8L139.6 78L139.8 78.3L139.9 78.5L140 78.8L140.1 79L140.2 79.2L140.3 79.5L140.4 79.7L140.5 80L140.6 80.2L140.7 80.5L140.7 80.8L140.8 81L140.9 81.3L140.9 81.6L141 81.8L141 82.1L141.1 82.4L141.1 82.7L141.2 83L141.2 83.3L141.2 83.5L141.3 83.8L141.3 84.1L141.3 84.4L141.3 84.7L141.3 85L141.3 85.3L141.4 85.7L141.3 85.9L141.3 86.1L141.3 86.3L141.3 86.5L141.3 86.7L141.3 86.8L141.3 87L141.3 87.2L141.3 87.4L141.3 87.6L141.2 87.8L141.2 88L141.2 88.2L141.2 88.4L141.1 88.6L141.1 88.8L141.1 88.9L141 89.1L141 89.3L141 89.5L140.9 89.7L140.9 89.8L140.8 90L140.8 90.2L140.7 90.4L140.7 90.5L140.6 90.7L140.6 90.9L140.5 91.1L140.5 91.2L140.4 91.4L140.3 91.6L140.3 91.7L140.2 91.9L140.1 92L140.1 92.2L140 92.4L139.9 92.5L139.8 92.7L139.8 92.8L139.7 93L139.6 93.2L139.5 93.3L139.4 93.5L139.3 93.6L139.3 93.8L139.2 93.9L139.1 94.1L139 94.2L138.9 94.4L138.8 94.5L138.7 94.6L138.6 94.8L138.5 94.9L138.4 95.1L138.3 95.2L138.2 95.3L138 95.5L137.9 95.6L137.8 95.7L137.7 95.9L137.6 96L137.4 96.1L137.3 96.2L137.2 96.4L137.1 96.5L137 96.6L136.8 96.7L136.7 96.8L136.6 97L136.4 97.1L136.3 97.2L136.2 97.3L136 97.4L135.9 97.5L135.7 97.6L135.6 97.7L135.5 97.8L135.3 97.9L135.2 98L135 98.1L134.9 98.2L134.7 98.3L134.6 98.4L134.4 98.5L134.2 98.6L134.1 98.7L133.9 98.8L133.8 98.9L133.6 99L133.4 99.1L133.2 99.2L133.1 99.2L132.9 99.3L132.7 99.4L132.6 99.5L132.5 99.5L132.4 99.5L132.4 99.5L132.3 99.6L132.3 99.6L132.2 99.6L132.1 99.7L132.1 99.7L132.1 99.7L132 99.7L131.9 99.8L131.9 99.8L131.9 99.8L131.8 99.8L131.7 99.9L131.7 99.9L131.6 99.9L131.6 99.9L131.4 100L131.3 100L131.3 100L131.2 100.1L131.1 100.1L131.1 100.1L131 100.1L131 100.1L130.9 100.2L130.9 100.2L142.4 116.4L137.7 116.4L126.8 101.1L126.8 101.1L126.7 101.1L126.6 101.1L126.5 101.2L126.4 101.2L126.3 101.2L126.2 101.2L126.1 101.2L126.1 101.2L126.1 101.2L126 101.2L126 101.2L125.9 101.2L125.8 101.2L125.7 101.2L125.4 101.3L125.3 101.3L125.2 101.3L125.1 101.3L125 101.3L125 101.3L124.8 101.3L124.8 101.3L124.7 101.3L124.5 101.3L124.1 101.4L124 101.4L123.9 101.4L123.8 101.4L123.7 101.4L123.6 101.4L123.5 101.4L123.4 101.4L123.3 101.4L123.2 101.4L123.1 101.4L123 101.4L122.9 101.4L122.8 101.4L122.7 101.4L109.8 101.4L109.8 116.4L105.8 116.4L105.8 69.8L122.5 69.8ZM99.1 116.4L94.7 116.4L88.8 103.5L62.8 103.5L56.9 116.4L52.5 116.4L73.9 69.8L77.7 69.8ZM34.6 69.8L34.9 69.8L35.1 69.8L35.4 69.9L35.6 69.9L35.8 69.9L36.1 69.9L36.3 69.9L36.5 69.9L36.8 69.9L37 69.9L37.2 70L37.4 70L37.6 70L37.9 70L38.1 70L38.3 70.1L38.5 70.1L38.8 70.1L39 70.2L39.2 70.2L39.4 70.2L39.6 70.3L39.8 70.3L40.2 70.4L40.4 70.4L40.6 70.5L40.8 70.5L41 70.6L41.2 70.6L41.4 70.7L41.6 70.7L41.8 70.8L42 70.8L42.2 70.9L42.4 71L42.6 71L42.8 71.1L43 71.1L43.2 71.2L43.3 71.3L43.5 71.3L43.7 71.4L43.9 71.5L44.1 71.6L44.2 71.6L44.4 71.7L44.6 71.8L44.8 71.9L44.9 72L45.1 72L45.3 72.1L45.4 72.2L45.6 72.3L45.8 72.4L45.9 72.5L46.1 72.6L46.2 72.7L46.4 72.8L46.6 72.8L46.7 72.9L46.9 73L47 73.1L47.2 73.2L47.3 73.3L47.5 73.5L47.6 73.5L47.7 73.7L47.9 73.8L48 73.9L48.2 74L48.3 74.1L48.4 74.2L48.6 74.3L48.7 74.5L48.8 74.6L48.9 74.7L49.1 74.8L49.2 74.9L49.3 75.1L49.4 75.2L49.5 75.3L49.7 75.5L49.8 75.6L49.9 75.7L50 75.8L50.1 76L50.2 76.1L50.3 76.2L50.4 76.4L50.5 76.5L50.6 76.7L50.7 76.8L50.8 77L50.9 77.1L51 77.3L51.1 77.4L51.2 77.6L51.3 77.7L51.4 77.9L51.5 78L51.5 78.2L51.6 78.3L51.7 78.5L51.8 78.7L51.9 78.8L51.9 79L52 79.1L52.1 79.3L52.1 79.5L52.2 79.6L52.3 79.8L52.3 80L52.4 80.2L52.4 80.3L52.5 80.5L52.5 80.7L52.6 80.8L52.6 81L52.7 81.2L52.7 81.4L52.8 81.6L52.8 81.7L52.9 81.9L52.9 82.1L52.9 82.3L53 82.5L53 82.7L53 82.9L53 83.1L53.1 83.2L53.1 83.4L53.1 83.6L53.1 83.8L53.1 84L53.2 84.2L53.2 84.6L53.2 84.8L53.2 85L53.2 85.2L53.2 85.5L53.2 85.7L53.2 85.9L53.2 86.1L53.2 86.3L53.2 86.5L53.2 86.7L53.2 87L53.1 87.2L53.1 87.4L53.1 87.6L53.1 87.8L53.1 88L53 88.2L53 88.4L53 88.6L53 88.8L52.9 88.9L52.9 89.1L52.9 89.3L52.8 89.5L52.8 89.7L52.7 89.8L52.7 90L52.6 90.2L52.6 90.4L52.5 90.5L52.5 90.7L52.4 90.9L52.4 91.1L52.3 91.2L52.3 91.4L52.2 91.6L52.1 91.7L52.1 91.9L52 92.1L51.9 92.2L51.9 92.4L51.8 92.5L51.7 92.7L51.6 92.9L51.5 93L51.5 93.2L51.4 93.3L51.3 93.5L51.2 93.7L51.1 93.8L51 94L50.9 94.1L50.8 94.2L50.7 94.4L50.6 94.5L50.5 94.7L50.4 94.8L50.3 95L50.2 95.1L50.1 95.2L50 95.4L49.9 95.5L49.8 95.6L49.7 95.8L49.5 95.9L49.4 96L49.3 96.2L49.2 96.3L49.1 96.4L48.9 96.5L48.8 96.7L48.7 96.8L48.6 96.9L48.4 97L48.3 97.1L48.2 97.2L48 97.3L47.9 97.5L47.7 97.6L47.6 97.7L47.5 97.8L47.3 97.9L47.2 98L47 98.1L46.9 98.2L46.7 98.3L46.6 98.4L46.4 98.5L46.2 98.6L46.1 98.7L45.9 98.8L45.8 98.9L45.6 99L45.5 99L45.3 99.1L45.1 99.2L44.9 99.3L44.8 99.4L44.6 99.5L44.4 99.5L44.2 99.6L44.1 99.7L43.9 99.8L43.7 99.8L43.5 99.9L43.3 100L43.2 100L43 100.1L42.8 100.2L42.6 100.2L42.4 100.3L42.2 100.3L42 100.4L41.8 100.5L41.6 100.5L41.4 100.6L41.2 100.6L41 100.7L40.8 100.7L40.6 100.8L40.4 100.8L40.2 100.8L40 100.9L39.8 100.9L39.6 101L39.4 101L39.2 101L39 101.1L38.8 101.1L38.5 101.1L38.3 101.2L37.9 101.2L37.6 101.2L37.4 101.3L37.2 101.3L37 101.3L36.8 101.3L36.5 101.3L36.3 101.3L36.1 101.4L35.8 101.4L35.6 101.4L35.4 101.4L35.1 101.4L34.9 101.4L34.6 101.4L21.7 101.4L21.7 116.4L17.6 116.4L17.6 69.8L34.4 69.8ZM64.4 99.9L87.2 99.9L75.8 74.8ZM286.1 73.6L286.1 97.7L298.8 97.7L299.1 97.7L299.4 97.7L299.7 97.7L300 97.7L300.3 97.7L300.3 97.7L300.6 97.7L300.9 97.6L301.2 97.6L301.4 97.6L301.4 97.6L301.7 97.6L302 97.5L302.3 97.5L302.5 97.5L302.8 97.4L303.1 97.4L303.3 97.3L303.6 97.3L303.8 97.2L304.1 97.2L304.3 97.2L304.5 97.1L304.8 97L305 97L305.2 96.9L305.5 96.8L305.7 96.8L305.9 96.7L306.1 96.6L306.3 96.5L306.6 96.5L306.8 96.4L307 96.3L307.2 96.2L307.2 96.2L307.4 96.1L307.6 96L307.8 95.9L307.9 95.8L308.1 95.7L308.3 95.6L308.5 95.5L308.5 95.5L308.7 95.4L308.8 95.3L309 95.2L309.2 95L309.3 94.9L309.5 94.8L309.7 94.7L309.8 94.5L310 94.4L310.1 94.3L310.3 94.1L310.4 94L310.5 93.8L310.7 93.7L310.7 93.7L310.8 93.5L310.9 93.4L311.1 93.2L311.2 93.1L311.3 92.9L311.4 92.8L311.4 92.8L311.5 92.6L311.6 92.5L311.8 92.3L311.8 92.3L311.9 92.1L312 92L312.1 91.8L312.1 91.6L312.1 91.6L312.2 91.5L312.3 91.3L312.4 91.1L312.4 91.1L312.5 90.9L312.6 90.7L312.7 90.5L312.7 90.4L312.8 90.2L312.9 90L312.9 89.8L313 89.6L313 89.4L313.1 89.2L313.1 89.2L313.1 89L313.1 89L313.2 88.8L313.2 88.6L313.3 88.4L313.3 88.4L313.3 88.2L313.3 88.2L313.4 87.9L313.4 87.7L313.4 87.5L313.4 87.3L313.4 87L313.5 86.8L313.5 86.6L313.5 86.6L313.5 86.4L313.5 86.1L313.5 85.9L313.5 85.7L313.5 85.4L313.5 85.2L313.5 84.9L313.5 84.7L313.5 84.7L313.5 84.5L313.4 84.2L313.4 84L313.4 84L313.4 83.8L313.4 83.6L313.4 83.6L313.3 83.3L313.3 83.1L313.3 82.9L313.3 82.9L313.2 82.7L313.2 82.5L313.1 82.3L313.1 82.1L313 81.9L313 81.7L312.9 81.5L312.9 81.3L312.8 81.1L312.7 80.9L312.6 80.7L312.6 80.5L312.5 80.3L312.4 80.2L312.3 80L312.2 79.8L312.1 79.6L312.1 79.5L312 79.3L311.9 79.1L311.8 79L311.8 79L311.6 78.8L311.5 78.6L311.4 78.5L311.3 78.3L311.2 78.2L311.1 78L310.9 77.9L310.8 77.7L310.7 77.6L310.7 77.6L310.5 77.4L310.4 77.3L310.3 77.2L310.3 77.2L310.1 77L310 76.9L309.8 76.8L309.7 76.6L309.5 76.5L309.5 76.5L309.3 76.4L309.2 76.2L309.2 76.2L309 76.1L309 76.1L308.8 76L308.8 76L308.7 75.9L308.5 75.8L308.5 75.8L308.3 75.7L308.3 75.7L308.1 75.6L307.9 75.5L307.9 75.5L307.8 75.4L307.8 75.4L307.6 75.3L307.4 75.2L307.2 75.1L307 75L306.8 74.9L306.6 74.8L306.3 74.8L306.1 74.7L305.9 74.6L305.7 74.5L305.5 74.5L305.2 74.4L305 74.3L304.8 74.3L304.5 74.2L304.3 74.2L304.3 74.2L304.1 74.1L303.8 74L303.6 74L303.3 74L303.1 73.9L302.8 73.9L302.8 73.9L302.5 73.8L302.3 73.8L302 73.8L301.7 73.7L301.4 73.7L301.4 73.7L301.2 73.7L300.9 73.7L300.6 73.7L300.6 73.7L300.3 73.6L300 73.6L299.7 73.6L299.4 73.6L299.1 73.6L298.8 73.6ZM109.8 73.6L109.8 97.7L122.5 97.7L122.8 97.7L123.1 97.7L123.4 97.7L123.7 97.7L124 97.7L124 97.7L124.3 97.7L124.6 97.6L124.9 97.6L125.2 97.6L125.2 97.6L125.4 97.6L125.7 97.5L126 97.5L126.2 97.5L126.5 97.4L126.8 97.4L127 97.3L127.3 97.3L127.5 97.2L127.8 97.2L128 97.2L128.2 97.1L128.5 97L128.5 97L128.7 97L128.9 96.9L129.2 96.8L129.4 96.8L129.6 96.7L129.8 96.6L130 96.5L130 96.5L130.2 96.5L130.4 96.4L130.7 96.3L130.7 96.3L130.9 96.2L131.1 96.1L131.2 96L131.4 95.9L131.6 95.8L131.8 95.7L132 95.6L132.2 95.5L132.4 95.4L132.4 95.4L132.5 95.3L132.7 95.2L132.9 95L133 94.9L133.2 94.8L133.4 94.7L133.5 94.5L133.7 94.4L133.8 94.3L134 94.1L134.1 94L134.2 93.8L134.4 93.7L134.4 93.7L134.5 93.5L134.6 93.4L134.8 93.2L134.9 93.1L135 92.9L135.1 92.8L135.2 92.6L135.3 92.5L135.4 92.3L135.6 92.1L135.7 92L135.8 91.8L135.8 91.6L135.9 91.5L136 91.3L136.1 91.1L136.2 90.9L136.3 90.7L136.3 90.6L136.4 90.4L136.5 90.2L136.6 90L136.6 89.8L136.7 89.6L136.7 89.4L136.8 89.2L136.8 89.2L136.8 89L136.9 88.8L136.9 88.6L137 88.4L137 88.4L137 88.2L137 88.2L137 87.9L137.1 87.7L137.1 87.5L137.1 87.3L137.1 87L137.2 86.8L137.2 86.8L137.2 86.6L137.2 86.6L137.2 86.4L137.2 86.1L137.2 85.9L137.2 85.7L137.2 85.4L137.2 85.2L137.2 84.9L137.2 84.7L137.2 84.7L137.2 84.5L137.1 84.2L137.1 84L137.1 83.8L137.1 83.6L137 83.3L137 83.3L137 83.1L137 82.9L137 82.9L136.9 82.7L136.9 82.5L136.9 82.5L136.8 82.3L136.8 82.1L136.7 81.9L136.7 81.7L136.6 81.5L136.6 81.3L136.5 81.1L136.4 80.9L136.3 80.7L136.3 80.5L136.2 80.3L136.2 80.3L136.1 80.2L136.1 80.2L136 80L135.9 79.8L135.8 79.6L135.8 79.5L135.7 79.3L135.6 79.1L135.4 79L135.3 78.8L135.2 78.6L135.1 78.5L135 78.3L134.9 78.2L134.8 78L134.6 77.9L134.5 77.7L134.4 77.6L134.4 77.6L134.2 77.4L134.1 77.3L134 77.2L134 77.2L133.8 77L133.7 76.9L133.5 76.8L133.4 76.6L133.2 76.5L133.2 76.5L133 76.4L132.9 76.2L132.7 76.1L132.7 76.1L132.5 76L132.5 76L132.4 75.9L132.2 75.8L132.2 75.8L132 75.7L131.8 75.6L131.6 75.5L131.6 75.5L131.4 75.4L131.4 75.4L131.3 75.3L131.1 75.2L130.9 75.1L130.7 75L130.4 74.9L130.2 74.8L130 74.8L129.8 74.7L129.6 74.6L129.4 74.5L129.2 74.5L128.9 74.4L128.7 74.3L128.5 74.3L128.2 74.2L128 74.2L127.8 74.1L127.5 74L127.2 74L127 74L126.8 73.9L126.5 73.9L126.5 73.9L126.2 73.8L126 73.8L125.7 73.8L125.4 73.7L125.2 73.7L125.2 73.7L124.9 73.7L124.6 73.7L124.3 73.7L124.3 73.7L124 73.6L123.7 73.6L123.4 73.6L123.1 73.6L122.8 73.6L122.5 73.6ZM21.7 73.6L21.7 97.6L34.4 97.6L34.7 97.6L35 97.6L35.3 97.6L35.6 97.6L35.9 97.6L35.9 97.6L36.2 97.6L36.5 97.6L36.7 97.5L37 97.5L37 97.5L37.3 97.5L37.5 97.5L37.8 97.4L37.8 97.4L38.1 97.4L38.3 97.4L38.3 97.4L38.6 97.3L38.9 97.3L39.1 97.2L39.4 97.2L39.6 97.1L39.9 97.1L40.1 97L40.3 97L40.6 96.9L40.8 96.8L41 96.8L41 96.8L41.2 96.7L41.2 96.7L41.5 96.6L41.7 96.6L41.9 96.5L42.1 96.4L42.3 96.3L42.5 96.2L42.7 96.1L42.7 96.1L42.9 96L43.1 96L43.3 95.9L43.5 95.8L43.7 95.7L43.9 95.5L44 95.4L44.2 95.3L44.4 95.2L44.6 95.1L44.7 95L44.9 94.9L45 94.8L45.2 94.6L45.4 94.5L45.5 94.4L45.7 94.2L45.8 94.1L46 94L46.1 93.8L46.2 93.7L46.2 93.7L46.4 93.5L46.5 93.4L46.6 93.2L46.8 93.1L46.9 92.9L47 92.8L47.1 92.6L47.2 92.5L47.3 92.3L47.4 92.1L47.5 92L47.6 91.8L47.7 91.6L47.8 91.5L47.8 91.5L47.9 91.3L47.9 91.3L48 91.1L48 90.9L48.1 90.7L48.2 90.5L48.3 90.4L48.4 90.2L48.4 90L48.5 89.8L48.5 89.6L48.6 89.4L48.6 89.2L48.7 89L48.7 88.8L48.8 88.6L48.8 88.4L48.8 88.4L48.9 88.2L48.9 88.2L48.9 87.9L48.9 87.7L49 87.5L49 87.3L49 87.3L49 87L49 87L49 86.8L49 86.6L49 86.6L49 86.4L49 86.1L49.1 85.9L49.1 85.7L49.1 85.4L49 85.2L49 84.9L49 84.7L49 84.7L49 84.5L49 84.2L49 84L49 83.8L48.9 83.6L48.9 83.3L48.9 83.3L48.9 83.1L48.8 82.9L48.8 82.7L48.8 82.7L48.7 82.5L48.7 82.3L48.6 82.1L48.6 81.9L48.5 81.7L48.5 81.5L48.4 81.3L48.4 81.1L48.3 80.9L48.2 80.7L48.1 80.5L48 80.3L48 80.3L48 80.2L48 80.2L47.9 80L47.8 79.8L47.7 79.6L47.6 79.5L47.5 79.3L47.4 79.1L47.3 79L47.3 79L47.2 78.8L47.1 78.6L47 78.5L46.9 78.3L46.7 78.2L46.6 78L46.5 77.9L46.4 77.7L46.2 77.6L46.2 77.6L46.1 77.4L46 77.3L45.8 77.2L45.7 77L45.5 76.9L45.4 76.8L45.2 76.6L45 76.5L45 76.5L44.9 76.4L44.7 76.2L44.6 76.1L44.4 76L44.2 75.9L44 75.8L43.9 75.7L43.7 75.6L43.5 75.5L43.3 75.4L43.1 75.3L42.9 75.2L42.7 75.1L42.5 75L42.3 74.9L42.1 74.8L42.1 74.8L41.9 74.8L41.7 74.7L41.5 74.6L41.2 74.5L41 74.5L40.8 74.4L40.6 74.3L40.3 74.3L40.1 74.2L39.9 74.2L39.6 74.1L39.4 74L39.1 74L38.9 74L38.6 73.9L38.3 73.9L38.3 73.9L38.1 73.8L37.8 73.8L37.5 73.8L37.3 73.7L37 73.7L37 73.7L36.7 73.7L36.5 73.7L36.2 73.7L36.2 73.7L35.9 73.6L35.6 73.6L35.3 73.6L35 73.6L34.7 73.6L34.4 73.6Z';

  // Der Pfad steht einmal je Druckdokument, die Logos verweisen darauf.
  const LOGO_DEFS =
    '<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>' +
    `<path id="ps-logo" fill="#222" d="${LOGO_PATH}"/></defs></svg>`;
  const LOGO =
    '<svg class="logo" viewBox="14.58 69.84 457.8 142.58" role="img" aria-label="PartnerStudio">' +
    '<use href="#ps-logo"/></svg>';

  // ---------------------------------------------------------------------------
  // Druckdokument
  // ---------------------------------------------------------------------------

  const PRINT_CSS = `
    * { box-sizing: border-box; }
    body { margin: 0; font-family: Arial, sans-serif; color: #111; background: white; }
    /* Etwas niedriger als das Blatt, damit Rundung keine Leerseite erzeugt. */
    .page { width: ${SHEET.width}mm; height: ${SHEET.height - 0.5}mm; position: relative; overflow: hidden;
            break-after: page; }
    .page:last-child { break-after: auto; }
    .label { position: absolute; overflow: hidden; }
    .head { flex-shrink: 0; overflow: hidden; }
    .identity { min-width: 0; flex: 1; }
    /* Logo klein über dem QR-Code, rechtsbündig mit ihm. */
    .brand { flex-shrink: 0; display: flex; flex-direction: column; align-items: flex-end; gap: 1.5mm; }
    .logo { display: block; flex-shrink: 0; }
    .eyebrow { font-size: 8pt; letter-spacing: .7pt; font-weight: bold; color: #174e75; }
    .name { font-weight: 800; line-height: 1.05; margin-top: 1mm; overflow-wrap: anywhere; }
    .path { font-size: 9pt; margin-top: 2mm; line-height: 1.15; overflow-wrap: anywhere; }
    .number { font-weight: bold; flex-shrink: 0; }
    .text { min-height: 0; overflow: hidden; line-height: 1.15; }
    .text.wrap { overflow-wrap: anywhere; }
    .text > * { margin: 0; }
    .text > * + * { margin-top: .35em; }
    .text h1 { font-size: 2.333em; line-height: 1.05; }
    .text h2 { font-size: 1.667em; line-height: 1.1; }
    .text h3 { font-size: 1.25em; }
    .text h4, .text h5, .text h6 { font-size: 1em; }
    .text ul, .text ol { padding-left: 1.2em; }
    .photos { display: flex; min-height: 0; }
    .photos[hidden] { display: none; }
    .photos img { min-width: 0; min-height: 0; object-fit: contain; }

    /* M: Kopf 36 mm, Bilder 66 mm, dazwischen die Beschriftung (bei 210 mm Höhe 92 mm). */
    .tall { padding: 5mm; display: flex; flex-direction: column; gap: 3mm; }
    .tall .head, .column .head { display: flex; align-items: center; justify-content: space-between; gap: 4mm; }
    .tall .head { height: 36mm; }
    .tall .number { font-size: 130pt; line-height: 36mm; }
    .tall .name { font-size: 14pt; }
    /* Klein genug, dass es nicht in den 4 mm breiten Rand kommt, den Drucker nicht bedrucken. */
    .tall .logo { width: 13mm; height: 4.1mm; }
    /* Der QR-Code steht auf der Grundlinie der Zahl, das Logo darf darüber in den Rand ragen. */
    .tall .head, .column .head { overflow: visible; }
    .tall .brand, .column .brand { align-self: flex-end; }
    .tall .brand { margin-bottom: 2.1mm; }
    .tall .qr { width: 29mm; height: 29mm; flex: 0 0 29mm; }
    .tall .text { flex: 1; }
    .tall .text, .column .text { border-top: .3mm solid #b5c5d1; padding-top: 2mm; }
    .tall .photos { gap: 4mm; flex-shrink: 0; }
    .tall .photos img { flex: 1; height: 100%; }

    /* L, XL und XXL: Kopf über die ganze Breite, darunter Beschriftung links und Bildspalte rechts. */
    .column { padding: 8mm; display: grid; gap: 3mm 5mm; grid-template-columns: minmax(0, 1fr) var(--column);
              grid-template-rows: 44mm minmax(0, 1fr); }
    .column .head { grid-column: 1 / -1; }
    /* Höchstens 160pt: grössere Ziffern ragen oben aus dem 44 mm hohen Kopf und werden abgeschnitten. */
    .column .number { font-size: 160pt; line-height: 44mm; }
    .column .eyebrow { font-size: 9pt; }
    .column .name { font-size: 16pt; }
    .column .logo { width: 18mm; height: 5.6mm; }
    .column .brand { margin-bottom: 2.5mm; }
    .column .path { font-size: 11pt; }
    .column .qr { width: 36mm; height: 36mm; flex: 0 0 36mm; }
    .column .text.full { grid-column: 1 / -1; }
    .column .photos { flex-direction: column; gap: 3mm; }
    .column .photos img { flex: 1 1 0; width: 100%; height: 0; }

    /* XS und S: Nummer, QR-Code und Name links, daneben die Beschriftung. Drei Ziffern füllen die Spalte. */
    .low { padding: 5mm; display: grid; gap: 4mm; grid-template-columns: var(--side) minmax(0, 1fr);
           grid-template-rows: minmax(0, 1fr); }
    .low .head { display: flex; flex-direction: column; justify-content: space-between; min-height: 0; }
    .low .number { font-size: calc(var(--side) / 1.7); line-height: .82; }
    .low .about { display: flex; align-items: flex-end; gap: 3mm; min-height: 0; }
    .low .qr { width: 22mm; height: 22mm; flex: 0 0 22mm; }
    .low .eyebrow { font-size: 6pt; letter-spacing: 0; }
    .low .name { font-size: 10pt; }
    .low .logo { width: 22mm; height: 6.9mm; }
    .low .path { font-size: 7pt; margin-top: 1mm; }
    .low .body { display: flex; flex-direction: column; gap: 2mm; min-width: 0; min-height: 0; }
    /* Das Bild füllt, was die Beschriftung übrig lässt; bei breiten Etiketten steht es rechts. */
    .low .photos { position: relative; flex: 1 1 0; }
    .low .photos img { position: absolute; inset: 0; width: 100%; height: 100%; object-position: left bottom; }
    .low.beside .body { flex-direction: row; gap: 4mm; }
    .low.beside .text { flex: 1; min-width: 0; }
    .low.beside .photos { flex: 0 0 60mm; }
    .low.beside .photos img { object-position: center; }

    .cutmark { position: absolute; background: #666; }
    .cutmark.v { width: .2mm; height: 5mm; }
    .cutmark.h { width: 5mm; height: .2mm; }
    .ruler-box { position: absolute; width: 56mm; font-size: 8pt; color: #555; }
    .ruler { width: 50mm; height: 2mm; border: .3mm solid #333; border-bottom: 0; margin-top: 1mm; }
    @page { size: A4 landscape; margin: 0; }
    @media screen {
      html { zoom: .6; background: #d9dee5; }
      body { background: transparent; padding: 12mm 0; }
      .page { height: ${SHEET.height}mm; background: white; margin: 0 auto 12mm; }
    }
    * { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
  `;

  /**
   * Grosse Boxnummer, Beschriftung aus der Beschreibung und Bilder.
   * label: { box, width, height, x, y }, data: { path: string[], qr: url, images: url[] }
   */
  function labelHtml(label, data) {
    const { box, width, height, x = 0, y = 0 } = label;
    const { litres, layout, side, column } = PROFILES[box.size];
    const [size, smallest] = TEXT_SIZES[layout];
    const photos = data.images.map((src) => `<img src="${escapeHtml(src)}" alt="">`).join('');
    const number = `<div class="number">${escapeHtml(box.name.split('_')[1])}</div>`;
    const identity = `<div class="identity">
        <div class="eyebrow">BOX · ${box.size} · ${litres} L</div>
        <div class="name">${escapeHtml(box.name)}</div>
        <div class="path">${data.path.map(escapeHtml).join(' → ')}</div>
      </div>`;
    const qr = `<div class="brand">${LOGO}<img class="qr" src="${escapeHtml(data.qr)}" alt="QR-Code"></div>`;
    const text =
      `<div class="text${layout === 'column' && !photos ? ' full' : ''}" data-min="${smallest}" ` +
      `style="font-size:${size}pt">${markdownHtml(box.description)}</div>`;
    // Der Bildstreifen von M ist bei 210 mm Höhe 66 mm hoch.
    const stripe = layout === 'tall' ? ` style="height:${Math.round((height * 660) / 210) / 10}mm"` : '';
    const images = photos ? `<div class="photos"${stripe}>${photos}</div>` : '';
    const content =
      layout === 'low'
        ? `<div class="head">${number}<div class="about">${qr}${identity}</div></div>
           <div class="body">${text}${images}</div>`
        : `<div class="head">${number}${identity}${qr}</div>${text}${images}`;
    const variant = layout === 'low' ? (width >= 210 ? ' beside' : ' stacked') : '';
    const custom = layout === 'low' ? `;--side:${side}mm` : column ? `;--column:${column}mm` : '';
    return `<article class="label ${layout}${variant}" data-box="${escapeHtml(box.name)}"
      style="left:${x}mm;top:${y}mm;width:${width}mm;height:${height}mm${custom}">${content}</article>`;
  }

  /** Schnittzeichen an den Kanten, die nicht schon der Blattrand sind. */
  function cutMarksHtml(labels) {
    const marks = new Set();
    const mark = (direction, left, top) =>
      marks.add(`<i class="cutmark ${direction}" style="left:${left}mm;top:${top}mm"></i>`);
    const inside = (position, length) => position > 1.5 && position < length - 1.5;
    for (const { x, y, width, height } of labels) {
      const right = x + width;
      if (inside(right, SHEET.width)) {
        // Am Blattrand 4 mm eingerückt, weil Drucker nicht bis an die Kante drucken.
        mark('v', right - 0.1, y === 0 ? 4 : y);
        mark('v', right - 0.1, y + height === SHEET.height ? SHEET.height - 9 : y + height - 5);
      }
      const edge = y === 0 ? height : y;
      if (inside(edge, SHEET.height)) {
        mark('h', 4, edge - 0.1);
        mark('h', SHEET.width - 9, edge - 0.1);
      }
    }
    return [...marks].join('');
  }

  /** Kontrolllinie in eine freie Fläche: zwischen den Zeilen oder rechts unten, sonst gar nicht. */
  function rulerHtml(labels) {
    const upper = Math.max(...labels.filter((l) => l.y === 0).map((l) => l.height));
    const lower = Math.min(SHEET.height, ...labels.filter((l) => l.y > 0).map((l) => l.y));
    const right = Math.max(...labels.map((l) => l.x + l.width));
    let position = null;
    if (upper <= SHEET.height / 2 && lower - upper >= 14) position = [20, upper + 4];
    else if (right <= SHEET.width - 62) position = [SHEET.width - 62, SHEET.height - 18];
    if (!position) return '';
    return (
      `<div class="ruler-box" style="left:${position[0]}mm;top:${position[1]}mm">` +
      'Kontrolllinie: genau 50 mm bei Druck mit 100 %.<div class="ruler"></div></div>'
    );
  }

  /**
   * Verkleinert die Beschriftung, bis sie Platz hat; liefert einen Warnhinweis, wenn das nicht reicht.
   * Auf schmalen niedrigen Etiketten entfällt das Bild, wenn darunter zu wenig Platz bleibt.
   */
  function fitTexts(doc) {
    const smallestImage = (22 * 96) / 25.4; // 22 mm in Pixel
    const cut = new Set();
    for (const text of doc.querySelectorAll('.label .text')) {
      const label = text.closest('.label');
      const overflows = () => text.scrollHeight > text.clientHeight + 1 || text.scrollWidth > text.clientWidth + 1;
      for (let size = parseFloat(text.style.fontSize) - 1; size >= Number(text.dataset.min) && overflows(); size--) {
        text.style.fontSize = `${size}pt`;
        text.dataset.shrunk = size;
      }
      // Erst wenn auch die kleinste Schrift nicht reicht, lange Wörter trennen.
      if (text.scrollWidth > text.clientWidth + 1) text.classList.add('wrap');
      if (overflows()) cut.add(label.dataset.box);
      const photos = label.querySelector('.photos');
      if (photos && label.classList.contains('stacked') && photos.clientHeight < smallestImage) photos.hidden = true;
    }
    return cut.size ? `Achtung: Beschriftung gekürzt bei ${[...cut].join(', ')}.` : '';
  }

  function documentHtml(pages, dataByBox, withRuler) {
    const body = pages
      .map((labels) => {
        const content = labels.map((l) => labelHtml(l, dataByBox.get(l.box.id))).join('');
        return `<section class="page">${content}${cutMarksHtml(labels)}${withRuler ? rulerHtml(labels) : ''}</section>`;
      })
      .join('');
    return `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>Etiketten</title><style>${PRINT_CSS}</style></head><body>${LOGO_DEFS}${body}</body></html>`;
  }

  /** Ein einzelnes Etikett ohne Blatt und Schnittzeichen, in Originalgrösse. */
  function previewHtml(label, data) {
    const css = 'html { zoom: 1 !important; background: white !important; overflow: hidden; } body { padding: 0 !important; }';
    return `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${PRINT_CSS}${css}</style></head><body>${LOGO_DEFS}${labelHtml(label, data)}</body></html>`;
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
    /* Logo und QR-Code: bei A5 hoch übereinander neben dem Text, bei A5 quer nebeneinander darunter. */
    .brand { display: flex; flex-direction: column; justify-content: flex-end; align-items: flex-end; gap: 3mm; }
    .logo { display: block; flex-shrink: 0; width: 24mm; height: 7.5mm; }
    .qr { width: 24mm; height: 24mm; flex: 0 0 24mm; }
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
    .landscape .brand { flex-direction: row; justify-content: space-between; }
    .landscape .logo { width: 40mm; height: 12.5mm; }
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
        <div class="brand">${LOGO}<img class="qr" src="${escapeHtml(item.qr)}" alt="QR-Code"></div>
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
    return `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>Artikel</title><style>${itemCss(ITEM_FORMATS[format])}</style></head><body class="${format}">${LOGO_DEFS}${body}</body></html>`;
  }

  // ---------------------------------------------------------------------------
  // Übersicht eines Lagerplatzes: nur Bilder, dicht, zum Zusammenheften
  // ---------------------------------------------------------------------------

  const OVERVIEW_COLUMNS = [4, 5, 6];
  // A4 hoch in mm. top ist die Kopfzeile samt Rand; die Ecke oben links bleibt für die Heftklammer frei.
  const OVERVIEW = { width: 210, height: 297, margin: 6, top: 18, gap: 1.5, heading: 6, caption: 4 };

  const DEFECT_TAG = 'XXX_Defekt';
  const isDefective = (item) => (item.tags || []).some((tag) => tag.name === DEFECT_TAG);
  // Als SVG im Dokument: druckt ohne Schriftart und bleibt auch schwarzweiss erkennbar.
  const DEFECT_ICON =
    '<svg class="defect" viewBox="0 0 24 22" role="img" aria-label="Defekt">' +
    '<path d="M12 2L22.5 20H1.5Z" fill="#ffd21f" stroke="#111" stroke-width="2" stroke-linejoin="round"/>' +
    '<path d="M12 8v6M12 16.2v1.8" stroke="#111" stroke-width="2.4"/></svg>';

  const byName = (a, b) => a.name.localeCompare(b.name, 'de', { numeric: true });

  /** Alle Lagerplätze aus dem Baum von Homebox als flache Liste, Unterplätze direkt unter ihrem Platz. */
  function flattenPlaces(nodes, parents = []) {
    return nodes
      .filter((node) => node.type === 'location')
      .sort(byName)
      .flatMap((node) => [
        { id: node.id, name: node.name.trim(), parents },
        ...flattenPlaces(node.children || [], [...parents, node.name.trim()]),
      ]);
  }

  /**
   * Die Treffer eines Filters samt ihren übergeordneten Plätzen, damit die Einrückung verständlich bleibt.
   * Gesucht wird im ganzen Weg; context markiert Plätze, die nur wegen eines Unterplatzes erscheinen.
   */
  function filterPlaces(places, term) {
    const needle = term.trim().toLowerCase();
    const matches = places.map((place) => [...place.parents, place.name].join(' ').toLowerCase().includes(needle));
    const shown = [];
    // Von hinten, weil die Unterplätze nach ihrem Platz stehen; depth ist die Tiefe, bis zu der einer fehlt.
    let depth = 0;
    for (let i = places.length - 1; i >= 0; i--) {
      const level = places[i].parents.length;
      const ancestor = level < depth;
      if (!matches[i] && !ancestor) continue;
      shown.unshift({ place: places[i], context: !matches[i] });
      depth = level;
    }
    return shown;
  }

  /** Die Kennungen eines Platzes und aller Plätze darunter. */
  function subtreeIds(places, id) {
    const start = places.findIndex((place) => place.id === id);
    if (start < 0) return [];
    let end = start + 1;
    while (end < places.length && places[end].parents.length > places[start].parents.length) end++;
    return places.slice(start, end).map((place) => place.id);
  }

  /** Die neue Auswahl nach einem Klick; withSub wählt die Unterplätze gleich mit (an oder ab). */
  function togglePlace(places, selected, id, on, withSub) {
    const ids = new Set(selected);
    for (const each of withSub ? subtreeIds(places, id) : [id]) {
      if (on) ids.add(each);
      else ids.delete(each);
    }
    return places.filter((place) => ids.has(place.id)).map((place) => place.id);
  }

  /**
   * Die gewählten Plätze in der Reihenfolge des Baums. Liegen alle unter dem ersten, heisst die Übersicht
   * wie dieser und die Zwischentitel sind der Weg ab dort; sonst nennen sie den ganzen Weg.
   */
  function placeGroups(places, ids) {
    const selected = places.filter((place) => ids.includes(place.id));
    if (!selected.length) return { title: '', groups: [] };
    const [first] = selected;
    const below = new Set(subtreeIds(places, first.id));
    const common = selected.every((place) => below.has(place.id));
    const from = common ? first.parents.length + 1 : 0;
    return {
      title: common ? first.name : `${selected.length} Lagerplätze`,
      groups: selected.map((place) => ({
        id: place.id,
        title: common && place === first ? '' : [...place.parents.slice(from), place.name].join(' → '),
      })),
    };
  }

  /** Masse einer Bildzelle; die meisten Fotos sind 3:4 hoch. */
  function overviewCell(columns, names) {
    const { width, margin, gap, caption } = OVERVIEW;
    const cell = (width - 2 * margin - (columns - 1) * gap) / columns;
    return { width: cell, height: (cell * 4) / 3 + (names ? caption : 0) };
  }

  /**
   * Verteilt Zwischentitel und Bildzeilen auf Seiten. groups: [{ title, items }], ein Eintrag je Lagerplatz.
   * Ein Platz folgt direkt, wenn er ganz auf die Seite passt. Sonst beginnt er auf einer neuen. Ist er
   * grösser als ein Blatt, beginnt er noch hier, sofern zwei Zeilen Platz haben, und läuft mit «(Forts.)»
   * weiter. breaks: jeder Platz beginnt auf einer neuen Seite.
   */
  function paginateOverview(groups, columns, names, breaks = false) {
    const { height, margin, top, gap, heading } = OVERVIEW;
    const available = height - top - margin - 1;
    const row = overviewCell(columns, names).height;
    const pages = [];
    let used = 0;
    const newPage = () => {
      pages.push([]);
      used = 0;
    };
    for (const { title, items } of groups) {
      if (!items.length) continue;
      const titleHeight = title ? heading + gap : 0;
      const rows = Math.ceil(items.length / columns);
      const whole = titleHeight + rows * (row + gap) - gap;
      const split = whole > available;
      const needed = split ? titleHeight + 2 * row + gap : whole;
      if (!pages.length || breaks || used + needed > available) newPage();
      for (let i = 0; i < items.length; i += columns) {
        let titled = Boolean(title) && i === 0;
        if (used + (titled ? titleHeight : 0) + row > available) {
          newPage();
          titled = Boolean(title);
        }
        const page = pages[pages.length - 1];
        if (titled) {
          page.push({ heading: i ? `${title} (Forts.)` : title });
          used += titleHeight;
        }
        page.push({ items: items.slice(i, i + columns) });
        used += row + gap;
      }
    }
    return pages;
  }

  const overviewCss = (columns, names) => {
    const { width, height, margin, top, gap, heading, caption } = OVERVIEW;
    const cell = overviewCell(columns, names);
    return `
    * { box-sizing: border-box; }
    body { margin: 0; font-family: Arial, sans-serif; color: #111; background: white; }
    /* Etwas niedriger als das Blatt, damit Rundung keine Leerseite erzeugt. */
    .page { width: ${width}mm; height: ${height - 0.5}mm; padding: 0 ${margin}mm; overflow: hidden; break-after: page; }
    .page:last-child { break-after: auto; }
    header { height: ${top}mm; padding: ${margin}mm 0 0 18mm; display: flex; align-items: baseline; gap: 4mm;
             white-space: nowrap; }
    header strong { font-size: 15pt; overflow: hidden; text-overflow: ellipsis; }
    header span { font-size: 9pt; color: #555; }
    header span:last-of-type { margin-left: auto; }
    header .logo { width: 29mm; height: 9mm; flex-shrink: 0; align-self: center; }
    h2 { height: ${heading}mm; margin: 0 0 ${gap}mm; font-size: 11pt; line-height: ${heading}mm; overflow: hidden;
         white-space: nowrap; border-bottom: .3mm solid #888; }
    .row { display: flex; gap: ${gap}mm; margin-bottom: ${gap}mm; }
    figure { position: relative; width: ${cell.width}mm; height: ${cell.height}mm; margin: 0; display: flex;
             flex-direction: column; }
    figure .defect { position: absolute; top: 1mm; right: 1mm; width: 8mm; pointer-events: none; }
    header .defect { width: 4mm; vertical-align: middle; }
    figure a { flex: 1; min-height: 0; display: flex; flex-direction: column; color: inherit; text-decoration: none; }
    figure img { width: 100%; flex: 1; min-height: 0; object-fit: contain; }
    figcaption { height: ${caption}mm; font-size: 7pt; line-height: ${caption}mm; overflow: hidden; white-space: nowrap;
                 text-overflow: ellipsis; text-align: center; }
    .empty { flex: 1; min-height: 0; overflow: hidden; display: flex; align-items: center; justify-content: center;
             padding: 1mm; background: #f0f5f8; font-size: 9pt; text-align: center; overflow-wrap: anywhere; }
    @page { size: A4 portrait; margin: 0; }
    @media screen {
      html { zoom: .6; background: #d9dee5; }
      body { background: transparent; padding: 12mm 0; }
      .page { height: ${height}mm; background: white; margin: 0 auto 12mm; }
    }
    * { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
  `;
  };

  /**
   * items: [{ name, image: url|null, url, defect }]. Ohne Foto steht der Name an der Stelle des Bildes. Das Bild
   * verweist auf den Artikel (url muss vollständig sein), damit es auch im gespeicherten PDF anklickbar ist.
   */
  function overviewDocumentHtml({ title, info, pages, columns, names }) {
    const figure = ({ name, image, url, defect }) => {
      const picture = image
        ? `<img src="${escapeHtml(image)}" alt="${escapeHtml(name)}">`
        : `<div class="empty">${escapeHtml(name)}</div>`;
      // Neues Fenster, damit ein Klick in der Vorschau diese nicht durch Homebox ersetzt.
      const link = `<a href="${escapeHtml(url)}" target="_blank" rel="noopener">${picture}</a>`;
      return `<figure>${link}${defect ? DEFECT_ICON : ''}${names ? `<figcaption>${image ? escapeHtml(name) : ''}</figcaption>` : ''}</figure>`;
    };
    const defective = pages.flat().some((block) => block.items?.some((item) => item.defect));
    const legend = defective ? `<span>${DEFECT_ICON} Defekt</span>` : '';
    const body = pages
      .map((blocks, index) => {
        const content = blocks
          .map((block) =>
            block.heading
              ? `<h2>${escapeHtml(block.heading)}</h2>`
              : `<div class="row">${block.items.map(figure).join('')}</div>`,
          )
          .join('');
        return `<section class="page"><header><strong>${escapeHtml(title)}</strong><span>${escapeHtml(info)}</span>${legend}<span>Seite ${index + 1} / ${pages.length}</span>${LOGO}</header>${content}</section>`;
      })
      .join('');
    return `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${overviewCss(columns, names)}</style></head><body>${LOGO_DEFS}${body}</body></html>`;
  }

  const core = {
    isDefective,
    flattenPlaces,
    filterPlaces,
    placeGroups,
    togglePlace,
    paginateOverview,
    overviewDocumentHtml,
    VERSION,
    STAND,
    ITEM_FORMATS,
    photoOf,
    paginateItems,
    itemDocumentHtml,
    PROFILES,
    SHEET,
    parseBoxName,
    toBoxes,
    dimensions,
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

  /**
   * Homebox liefert den QR-Code mit weissem Rand. Ohne ihn schliesst der Code bündig mit Logo, Zahl und
   * Kanten ab; die nötige Ruhezone geben die Abstände auf dem weissen Blatt.
   */
  async function trimQr(src) {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let [left, top, right, bottom] = [canvas.width, canvas.height, -1, -1];
    for (let y = 0; y < canvas.height; y++) {
      for (let x = 0; x < canvas.width; x++) {
        if (data[(y * canvas.width + x) * 4] >= 128) continue;
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
    }
    if (right < 0) return src;
    const [width, height] = [right - left + 1, bottom - top + 1];
    canvas.width = width;
    canvas.height = height;
    context.drawImage(image, left, top, width, height, 0, 0, width, height);
    return canvas.toDataURL('image/png');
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
          getDataUrl(`/qrcode?data=${encodeURIComponent(`${location.origin}${pagePath}`)}`).then(trimQr),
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
   * Die Bilder eines Etiketts. Eine eigene Auswahl wird vollständig gedruckt; ohne Auswahl gelten die
   * Fotos am Lagerplatz, sonst die ersten Gegenstände mit Foto.
   */
  async function photoSelection(repository, box, picks) {
    const [entity, items] = await Promise.all([repository.entity(box.id), repository.items(box.id)]);
    const candidates = singleCandidates(box.id, photosOf(entity), items);
    const { layout, images: max } = PROFILES[box.size];
    const load = async (candidate) => {
      const photo = { id: candidate.imageId || candidate.thumbnailId, thumbnailId: candidate.thumbnailId || null };
      return { candidate, ...(await measure(await repository.photo(candidate.entityId, photo))) };
    };
    let chosen = [];
    if (picks) {
      chosen = await Promise.all(selectTiles(candidates, picks, max).map(load));
    } else {
      const own = candidates.filter((candidate) => candidate.own);
      const loaded = [];
      // Nur so viele laden, bis die Wahl feststeht.
      for (const candidate of (own.length ? own : candidates).slice(0, 6)) {
        loaded.push(await load(candidate));
        chosen = chooseImages(loaded, layout, max);
        const wide = chosen[0].width > chosen[0].height;
        if (layout === 'low' ? wide : chosen.length === max || (layout === 'tall' && wide)) break;
      }
    }
    return { candidates, chosen };
  }

  /** Alles, was labelHtml zu einer Box braucht. */
  async function labelData(repository, box, picks) {
    const [path, qr, { chosen }] = await Promise.all([
      repository.path(box.id),
      repository.qr(`/location/${box.id}`),
      photoSelection(repository, box, picks),
    ]);
    return { path, qr, images: chosen.map((image) => image.src) };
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
    .launcher { display: flex; gap: 8px; font-size: 14px; }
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
    .places { max-height: 50vh; }
    .boxes.places span:last-child { color: inherit; }
    .boxes.places span.context { color: #526172; opacity: .7; }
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
        const { candidates, chosen } = await photoSelection(repository, box, state.queue[box.id]?.picks);
        const entry = state.queue[box.id];
        if (!entry) return;
        const limit = PROFILES[box.size].images;
        const selected = chosen.map((image) => image.candidate.id);
        if (!candidates.length) {
          container.replaceChildren('Keine Fotos am Lagerplatz oder in der Box.');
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
              else if (limit === 1) entry.picks = [item.id]; // direkt tauschen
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
      const pages = paginate(labels);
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
        if (!boxes.length) throw new Error('Keine Lagerplätze mit dem Namen Box_<Nr>_<XS|S|M|L|XL|XXL> gefunden.');
      },
      async build(isStale) {
        if (testPrint.checked) return buildTest();
        const labels = expandLabels(boxes, state.queue, state.dimensions);
        if (!labels.length) return null;
        const data = new Map();
        // Nacheinander, damit eine lange Liste den Server nicht überrollt.
        for (const box of new Set(labels.map((label) => label.box))) {
          data.set(box.id, await labelData(repository, box, state.queue[box.id].picks));
          if (isStale()) return null;
        }
        const pages = paginate(labels);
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

  /** Übersicht: alle Bilder eines Lagerplatzes. Schnittstelle wie bei den anderen Bereichen. */
  function createOverviewPanel({ repository, state, changed, showStatus, currentPlace }) {
    let places = [];
    const options = state.overview;
    const search = el('input', { className: 'search', type: 'search', placeholder: 'Lagerplätze filtern …' });
    const list = el('div', { className: 'boxes places' });

    const count = el('span', { className: 'hint' });
    const clear = el('button', { textContent: 'Auswahl leeren' });
    clear.onclick = () => {
      options.places = [];
      changed();
    };

    function renderList() {
      const scroll = list.scrollTop;
      list.replaceChildren(
        ...filterPlaces(places, search.value).map(({ place, context }) => {
          const check = el('input', { type: 'checkbox', checked: options.places.includes(place.id) });
          check.onchange = () => {
            options.places = togglePlace(places, options.places, place.id, check.checked, options.sub);
            changed();
          };
          const label = el('label', {}, check, el('span', { textContent: place.name, className: context ? 'context' : '' }));
          label.style.paddingLeft = `${8 + place.parents.length * 20}px`;
          label.title = [...place.parents, place.name].join(' → ');
          return label;
        }),
      );
      list.scrollTop = scroll;
      count.textContent = `${options.places.length} gewählt`;
    }

    const columns = el(
      'select',
      {},
      ...OVERVIEW_COLUMNS.map((n) => el('option', { value: n, textContent: `${n} Bilder je Zeile` })),
    );
    columns.value = options.columns;
    columns.onchange = () => {
      options.columns = Number(columns.value);
      changed({ lists: false });
    };
    const checkbox = (key, text) => {
      const input = el('input', { type: 'checkbox', checked: options[key] });
      input.onchange = () => {
        options[key] = input.checked;
        changed({ lists: false });
      };
      return el('p', {}, el('label', {}, input, ` ${text}`));
    };
    search.oninput = renderList;

    return {
      element: el(
        'div',
        {},
        el('h2', { textContent: 'Lagerplatz' }),
        search,
        list,
        el('div', { className: 'row' }, clear, count),
        checkbox('sub', 'Unterplätze (z. B. Taschen) mitwählen'),
        el('h2', { textContent: 'Darstellung' }),
        columns,
        checkbox('names', 'Namen unter die Bilder'),
        checkbox('breaks', 'Jeder Lagerplatz auf neuer Seite'),
        el('p', { className: 'hint', textContent: 'Oben links bleibt Platz zum Zusammenheften.' }),
      ),
      empty: 'Lagerplätze mit Artikeln wählen.',
      refresh: renderList,
      async load() {
        places = flattenPlaces(await (await request('/entities/tree')).json());
        const known = new Set(places.map((place) => place.id));
        options.places = options.places.filter((id) => known.has(id));
        // Auf einer anderen Lagerplatz-Seite geöffnet: mit diesem Platz beginnen.
        if (known.has(currentPlace) && options.from !== currentPlace) {
          options.places = togglePlace(places, [], currentPlace, true, options.sub);
          options.from = currentPlace;
          saveState(state);
        }
        renderList();
        list.querySelector('input:checked')?.scrollIntoView({ block: 'nearest' });
      },
      async build(isStale) {
        const selection = placeGroups(places, options.places);
        const groups = [];
        for (const group of selection.groups) {
          groups.push({ title: group.title, items: await repository.items(group.id) });
          if (isStale()) return null;
        }
        const all = groups.flatMap((group) => group.items);
        if (!all.length) return null;
        const images = new Map();
        let failed = 0;
        let next = 0;
        // Wenige gleichzeitig, damit ein grosser Lagerplatz den Server nicht überrollt.
        const worker = async () => {
          while (next < all.length && !isStale()) {
            const item = all[next++];
            const photo = photoOf(item);
            if (!photo) continue;
            try {
              const image = photo.thumbnailId
                ? await repository.image(item)
                : await repository.photo(item.id, photo);
              images.set(item.id, image);
            } catch (error) {
              console.warn('[SAMLA-Etiketten]', error);
              failed++;
            }
            if (!isStale()) showStatus(`Bilder werden geladen: ${next} von ${all.length} …`);
          }
        };
        await Promise.all(Array.from({ length: 6 }, worker));
        if (isStale()) return null;
        const pages = paginateOverview(
          groups.map(({ title, items }) => ({
            title,
            items: items.map((item) => ({
              name: item.name,
              image: images.get(item.id) || null,
              url: `${location.origin}/item/${item.id}`,
              defect: isDefective(item),
            })),
          })),
          options.columns,
          options.names,
          options.breaks,
        );
        return {
          html: overviewDocumentHtml({
            title: selection.title,
            info: `${all.length} Artikel · ${new Date().toLocaleDateString('de-CH')}`,
            pages,
            columns: options.columns,
            names: options.names,
          }),
          summary:
            `${all.length} Artikel auf ${pages.length} Seite(n). Druck: A4 hoch, 100 %, ohne Kopf- und Fusszeilen.` +
            (failed ? ` Achtung: ${failed} Bild(er) nicht geladen.` : ''),
        };
      },
    };
  }

  function openDialog(root, mode, currentPlace, onClose) {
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

    const context = { repository, state, changed, showStatus, showError, currentPlace };
    const panels = {
      boxes: createBoxPanel(context),
      items: createItemPanel(context),
      overview: createOverviewPanel(context),
    };
    const loaded = {};
    const tabs = Object.fromEntries(
      [['boxes', 'Boxen'], ['items', 'Artikel'], ['overview', 'Übersicht']].map(([key, text]) => {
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
        if (!result) showStatus(panel.empty || 'Keine Etiketten in der Druckliste.');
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
        if (hint.open) data = await labelData(hint.repository, box, picks);
      } catch (error) {
        console.warn('[SAMLA-Etiketten]', error);
        failed = true;
      }
      // Zum Messen genügen Platzhalter; für die Texthöhe zählt nur, ob es Bilder gibt.
      if (!data) {
        const items = await hint.repository.items(hint.id).catch(() => []);
        const candidates = singleCandidates(hint.id, photosOf(hint.entity), items);
        const any = selectTiles(candidates, picks, PROFILES[box.size].images).length > 0;
        data = { path: [], qr: EMPTY_IMAGE, images: any ? [EMPTY_IMAGE] : [] };
      }
      if (run !== hint.run) return;

      const show = (measured) => {
        const result = descriptionHints(text, measured);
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
        'Die Beschreibung ist die grosse Beschriftung auf dem Etikett. #, ## und ### sind Titel; ohne Titel ' +
        'wird der erste Absatz zum Titel. Ein neuer Absatz beginnt nach einer Leerzeile. Listen, **fett** und ' +
        '*kursiv* funktionieren.';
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
        show({
          cut,
          size: Number(doc.querySelector('.text')?.dataset.shrunk) || null,
          noImage: Boolean(doc.querySelector('.photos[hidden]')),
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

  /*
   * Gemeinsame, verschiebbare Leiste für die Knöpfe aller Addon-Skripte; wer zuerst startet, legt sie an.
   * Steht gleich in samla-etiketten.user.js und qs.user.js, weil jedes auch allein laufen muss
   * (ein Test prüft, dass beide übereinstimmen).
   */
  function addonLeiste() {
    const existing = document.getElementById('homebox-addon-leiste');
    if (existing) return existing;
    const KEY = 'homebox-addon/leiste';
    const bar = document.createElement('div');
    bar.id = 'homebox-addon-leiste';
    const root = bar.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    // Kein transform: sonst bezögen sich die Dialoge darin auf die Leiste statt auf das Fenster.
    style.textContent = `
      :host { position: fixed; z-index: 2147483000; display: flex; align-items: center; gap: 8px; padding: 6px;
              background: white; border: 1px solid #ccd4dd; border-radius: 10px; box-shadow: 0 2px 12px #0004;
              pointer-events: auto; }
      button { border: 0; background: none; color: #667; font: 18px/1 Arial, sans-serif; padding: 6px 2px;
               cursor: move; touch-action: none; user-select: none; }
    `;
    const handle = document.createElement('button');
    handle.type = 'button';
    handle.textContent = '⠿';
    handle.title = 'Ziehen zum Verschieben, Doppelklick: zurück nach unten rechts';
    root.append(style, handle, document.createElement('slot'));

    // Gemerkt wird der Abstand zum näheren Rand, damit die Leiste beim Wachsen zur Mitte hin wächst.
    const START = { x: ['right', 16], y: ['bottom', 16] };
    let position = START;
    try {
      const stored = JSON.parse(localStorage.getItem(KEY));
      const valid = (value, sides) => sides.includes(value?.[0]) && Number.isFinite(value[1]);
      if (valid(stored?.x, ['left', 'right']) && valid(stored?.y, ['top', 'bottom'])) position = stored;
    } catch {
      // Ohne gültigen Eintrag gilt die Startposition.
    }
    const viewport = () => [document.documentElement.clientWidth, window.innerHeight];
    const within = (value, max) => Math.max(0, Math.min(value, max));
    const place = () => {
      const [width, height] = viewport();
      const [sideX, x] = position.x;
      const [sideY, y] = position.y;
      Object.assign(bar.style, { left: 'auto', right: 'auto', top: 'auto', bottom: 'auto' });
      bar.style[sideX] = `${within(x, width - bar.offsetWidth)}px`;
      bar.style[sideY] = `${within(y, height - bar.offsetHeight)}px`;
    };

    handle.onpointerdown = (down) => {
      if (down.button !== 0) return;
      const start = bar.getBoundingClientRect();
      handle.setPointerCapture(down.pointerId);
      handle.onpointermove = (move) => {
        const [width, height] = viewport();
        const left = within(start.left + move.clientX - down.clientX, width - start.width);
        const top = within(start.top + move.clientY - down.clientY, height - start.height);
        position = {
          x: left + start.width / 2 < width / 2 ? ['left', left] : ['right', width - left - start.width],
          y: top + start.height / 2 < height / 2 ? ['top', top] : ['bottom', height - top - start.height],
        };
        place();
      };
      handle.onlostpointercapture = () => {
        handle.onpointermove = null;
        localStorage.setItem(KEY, JSON.stringify(position));
      };
    };
    handle.ondblclick = () => {
      position = START;
      localStorage.removeItem(KEY);
      place();
    };

    document.body.append(bar);
    window.addEventListener('resize', place);
    new ResizeObserver(place).observe(bar);
    place();
    return bar;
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
    host.style.order = '1';
    addonLeiste().append(host);

    open.onclick = () => {
      launcher.style.display = 'none';
      const mode = location.pathname.startsWith('/item/')
        ? 'items'
        : location.pathname.startsWith('/location/')
          ? 'boxes'
          : null;
      const currentPlace = /^\/location\/([0-9a-f-]{36})/i.exec(location.pathname)?.[1];
      openDialog(root, mode, currentPlace, () => {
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
