// ==UserScript==
// @name         Qualitätsprüfung für Homebox
// @namespace    https://github.com/pafei/homebox-addon
// @version      0.12.0
// @description  Listet Artikel mit fehlenden oder widersprüchlichen Tags und typischen KI-Fehlern im Text.
// @match        https://homebox.partnerstudio.ch/*
// @grant        none
// @noframes
// @run-at       document-idle
// ==/UserScript==

// Schreibt nur auf Klick: Name, Beschreibung und Tags eines Artikels, oder nach Rückfrage «ß → ss» in Name und Beschreibung.
(function () {
  'use strict';

  // Bei jeder Änderung am Skript beides anpassen, VERSION gleich wie @version oben.
  const VERSION = '0.12.0';
  const STAND = '31.12.2026 16:31';

  // ---------------------------------------------------------------------------
  // Logik ohne Browser (in test/ geprüft)
  // ---------------------------------------------------------------------------

  const bereich = (tag) => tag.split('_')[0];

  /** Artikel mit gleichem Schlüssel gelten als gleich benannt. */
  const nameKey = (item) => item.name.trim().toLowerCase();

  function checkTags(tags, regeln) {
    const funde = [];
    const hat = (name) => tags.some((tag) => tag.includes('_') && bereich(tag) === name);
    for (const name of regeln.pflicht) {
      if (!hat(name)) funde.push({ art: 'Tag fehlt', text: `${name}_`, bereiche: [name] });
    }

    const zeile = (bereiche) => bereiche.map((b) => `${b}_`).join(' oder ');
    const arten = Object.entries(regeln.artikelarten).map(([art, zeilen]) => ({
      art,
      zeilen,
      fehlt: zeilen.filter((z) => !z.some(hat)),
    }));
    const erfuellt = arten.filter((a) => a.fehlt.length === 0);
    // Angefangen ist eine Art, wenn ein Tag auf sie hinweist, der nicht nur die Grösse nennt.
    const begonnen = arten.filter((a) => a.zeilen.some((z) => !z.includes('Grösse') && z.some(hat)));
    if (!erfuellt.length) {
      if (begonnen.length) {
        for (const a of begonnen) {
          for (const z of a.fehlt) funde.push({ art: 'Tag fehlt', text: zeile(z), bereiche: z });
        }
      } else if (hat('Grösse')) {
        funde.push({ art: 'Tag fehlt', text: 'Kleidung_ oder Lingerie_', bereiche: ['Kleidung', 'Lingerie'] });
      } else {
        const bereiche = arten.flatMap((a) => a.zeilen.flat()).filter((b) => b !== 'Grösse');
        funde.push({ art: 'Tag fehlt', text: 'Art: Acc_, Kleidung_/Lingerie_ mit Grösse_, Schuh_ oder Technik_', bereiche });
      }
    }
    if (begonnen.length > 1) {
      funde.push({ art: 'Widerspruch', text: `Mehrere Artikelarten: ${begonnen.map((a) => a.art).join(', ')}` });
    }

    for (const name of regeln.hoechstensEines) {
      const doppelt = tags.filter((tag) => bereich(tag) === name);
      if (doppelt.length > 1) funde.push({ art: 'Widerspruch', text: doppelt.join(' und ') });
    }
    for (const allein of regeln.alleine) {
      const andere = tags.filter((tag) => tag !== allein && bereich(tag) === bereich(allein));
      if (tags.includes(allein) && andere.length) {
        funde.push({ art: 'Widerspruch', text: `${allein} und ${andere.join(', ')}` });
      }
    }
    for (const tag of tags) {
      if (regeln.offen.test(tag)) funde.push({ art: 'Offen', text: tag });
    }
    return funde;
  }

  const eigenschaft = (tag) => tag.slice(tag.indexOf('_') + 1);

  function checkLocation(item, regeln) {
    const location = (item.location || '').toLowerCase();
    return regeln.lagerplaetze
      .filter((r) => location.includes(r.enthaelt.toLowerCase()))
      .filter((r) => !item.tags.some((tag) => tag.includes('_') && r.eines.includes(eigenschaft(tag))))
      .map((r) => ({
        art: 'Tag fehlt',
        text: `${r.eines.map((e) => `_${e}`).join(' oder ')} (Lagerplatz «${item.location}»)`,
        eigenschaften: r.eines,
      }));
  }

  function checkTexts(item, regeln) {
    const funde = [];
    const name = item.name.trim();
    const description = (item.description || '').trim();
    if (!description) funde.push({ art: 'Text', text: 'Beschreibung fehlt' });
    else if (description.length < regeln.mindestLaenge || description.toLowerCase() === name.toLowerCase()) {
      funde.push({ art: 'Text', text: 'Beschreibung sagt nichts Zusätzliches' });
    }
    for (const gruppe of regeln.texte) {
      const treffer = [];
      for (const muster of gruppe.muster) {
        for (const feld of [name, description]) {
          const match = new RegExp(muster, 'iu').exec(feld);
          if (match) treffer.push(match[0]);
        }
      }
      // Treffer, die schon in einem längeren stecken, nicht wiederholen.
      const kurz = [...new Set(treffer)].filter((t) => !treffer.some((u) => u !== t && u.includes(t)));
      if (kurz.length) funde.push({ art: 'Text', text: `${gruppe.titel}: «${kurz.join('», «')}»` });
    }
    return funde;
  }

  /** Name und Tags dürfen sich bei Grösse und Farbe nicht widersprechen. */
  function checkNameAgainstTags(item, regeln) {
    const funde = [];
    const sizeTags = item.tags.filter((tag) => bereich(tag) === 'Grösse').map((tag) => tag.slice('Grösse_'.length));
    const inName = /Grösse (S\/M|XS\/S|XXL|XL|XS|S|M|L)(?![\p{L}])/u.exec(item.name)?.[1].split('/');
    if (inName && sizeTags.length && !inName.some((size) => sizeTags.includes(size))) {
      funde.push({ art: 'Widerspruch', text: `Name nennt Grösse ${inName.join('/')}, Tag Grösse_${sizeTags.join(', ')}` });
    }
    const colourTags = item.tags.filter((tag) => bereich(tag) === 'Farbe');
    const named = Object.entries(regeln.farben).filter(([word]) =>
      new RegExp(`(?<![\\p{L}])${word}(e[mnrs]?)?(?![\\p{L}])`, 'iu').test(item.name),
    );
    if (colourTags.length && named.length && !named.some(([, tag]) => colourTags.includes(tag))) {
      funde.push({
        art: 'Widerspruch',
        text: `Name nennt ${named.map(([word]) => word).join(', ')}, Tag ${colourTags.join(', ')}`,
      });
    }
    return funde;
  }

  /**
   * items: {id, name, description, tags: [Namen], hasPhoto, hasLocation}
   * Liefert nur Artikel mit Funden, die mit den meisten zuerst.
   */
  function check(items, regeln) {
    const names = new Map();
    for (const item of items) names.set(nameKey(item), (names.get(nameKey(item)) || 0) + 1);
    return items
      .map((item) => {
        const funde = [
          ...checkTags(item.tags, regeln),
          ...checkLocation(item, regeln),
          ...checkNameAgainstTags(item, regeln),
          ...checkTexts(item, regeln),
        ];
        if (!item.hasPhoto) funde.push({ art: 'Fehlt', text: 'Kein Foto' });
        if (!item.hasLocation) funde.push({ art: 'Fehlt', text: 'Kein Lagerort' });
        if (names.get(nameKey(item)) > 1) funde.push({ art: 'Doppelt', text: `Name kommt ${names.get(nameKey(item))}× vor` });
        return { item, funde };
      })
      .filter((result) => result.funde.length)
      .sort((a, b) => b.funde.length - a.funde.length || a.item.name.localeCompare(b.item.name, 'de'));
  }

  /** Blendet fehlende und noch zu klärende Besitzer aus; zwei Besitzer bleiben ein Widerspruch. */
  const ohneBesitzer = (results) =>
    results
      .map(({ item, funde }) => ({
        item,
        funde: funde.filter((f) => !(['Tag fehlt', 'Offen'].includes(f.art) && f.text.startsWith('Besitzer'))),
      }))
      .filter((result) => result.funde.length);

  const ALLE_ARTIKEL = '*';

  /**
   * Die Zeilen der Liste. art: '' alle mit Funden, ALLE_ARTIKEL auch die ohne (in der Reihenfolge von
   * items), sonst nur diese Fundart. besitzer: Tag-Name oder ''.
   * Gleich benannte Artikel folgen direkt aufeinander (twin), auch wenn der Filter sie sonst ausblendet.
   */
  function selectRows(items, results, art, besitzer) {
    let rows = results;
    if (art === ALLE_ARTIKEL) {
      const funde = new Map(results.map((r) => [r.item, r.funde]));
      rows = items.map((item) => ({ item, funde: funde.get(item) || [] }));
    } else if (art) {
      rows = results.filter((r) => r.funde.some((f) => f.art === art));
    }
    if (besitzer) rows = rows.filter((r) => r.item.tags.includes(besitzer));

    const seen = new Set();
    const grouped = [];
    for (const row of rows) {
      if (seen.has(row.item)) continue;
      seen.add(row.item);
      grouped.push(row);
      if (!row.funde.some((f) => f.art === 'Doppelt')) continue;
      for (const other of results) {
        if (seen.has(other.item) || nameKey(other.item) !== nameKey(row.item)) continue;
        seen.add(other.item);
        grouped.push({ ...other, twin: true });
      }
    }
    return grouped;
  }

  /** Artikel aus der Listenantwort der API. */
  const fromApi = (entity) => ({
    id: entity.id,
    name: entity.name,
    description: entity.description,
    tags: (entity.tags || []).map((tag) => tag.name),
    hasPhoto: Boolean(entity.imageId),
    hasLocation: Boolean(entity.parent),
    location: (entity.location || entity.parent)?.name || '',
    locationId: (entity.location || entity.parent)?.id || null,
    thumbnail: entity.thumbnailId || entity.imageId || null,
  });

  const ersetzeEszett = (text) => (text || '').replace(/ß/g, 'ss').replace(/ẞ/g, 'SS');
  const hatEszett = (item) => /[ßẞ]/.test(`${item.name}${item.description || ''}`);

  /**
   * Homebox ersetzt beim Speichern den ganzen Artikel. Darum alle Felder der Einzelansicht zurückgeben;
   * Ort, Typ und Tags erwartet Homebox dabei als IDs. locationId liefert Homebox nur bei eigenem Lagerort.
   */
  const toUpdate = (entity) => ({
    ...entity,
    parentId: entity.parent?.id || null,
    entityTypeId: entity.entityType?.id || null,
    tagIds: (entity.tags || []).map((tag) => tag.id),
  });

  const eszettUpdate = (entity) => ({
    ...toUpdate(entity),
    name: ersetzeEszett(entity.name),
    description: ersetzeEszett(entity.description),
  });

  /** add: {id, name} oder remove: Tag-Name. Ein Besitzer ersetzt zugleich den Marker «BesitzerXXX_…». */
  function tagUpdate(entity, { add, remove }) {
    const tags = (entity.tags || []).filter(
      (tag) =>
        tag.name !== remove &&
        tag.id !== add?.id &&
        !(add && bereich(add.name) === 'Besitzer' && tag.name.startsWith('BesitzerXXX_')),
    );
    return toUpdate({ ...entity, tags: add ? [...tags, add] : tags });
  }

  /** Neuer Name oder Text; bricht ab, wenn das Feld seit dem Öffnen anderswo geändert wurde. */
  function textUpdate(entity, field, before, value) {
    if ((entity[field] || '') !== before) {
      throw new Error('Inzwischen anderswo geändert. Text sichern und «Neu prüfen».');
    }
    return { ...toUpdate(entity), [field]: value };
  }

  const SIZES = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL'];
  const compareTags = (a, b) => {
    const [i, j] = [a, b].map((tag) => SIZES.indexOf(tag.name.replace(/^Grösse_/, '')));
    return i >= 0 && j >= 0 ? i - j : a.name.localeCompare(b.name, 'de', { numeric: true });
  };

  /** Alle Fotos eines Artikels, das Titelbild zuerst. */
  const photosOf = (entity) =>
    (entity.attachments || [])
      .filter((attachment) => attachment.type === 'photo')
      .sort((a, b) => Number(Boolean(b.primary)) - Number(Boolean(a.primary)));

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { check, ohneBesitzer, fromApi, hatEszett, eszettUpdate, tagUpdate, compareTags, photosOf, textUpdate, selectRows };
    return;
  }

  // ---------------------------------------------------------------------------
  // Oberfläche
  // ---------------------------------------------------------------------------

  const CSS = `
    :host { all: initial; font: 14px system-ui, sans-serif; color: #111; }
    button { font: inherit; padding: 8px 14px; border: 1px solid #888; border-radius: 6px; background: #fff; cursor: pointer; }
    .launcher button { padding: 6px 10px; border-color: #174e75; color: #174e75; font: 14px Arial, sans-serif; }
    .panel { position: fixed; inset: 0; z-index: 2147483001; background: #f4f4f5; overflow: auto; padding: 16px; }
    header { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; max-width: 1400px; margin: 0 auto 12px; }
    h1 { font-size: 18px; margin: 0; }
    header select { font: inherit; padding: 6px; }
    header .spacer { flex: 1; }
    /* «Schliessen» bleibt immer oben rechts, auch wenn die übrigen Bedienelemente umbrechen. */
    header.top { flex-wrap: nowrap; align-items: flex-start; }
    .tools { flex: 1; display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
    article { display: flex; gap: 12px; max-width: 1400px; margin: 0 auto 8px; padding: 12px; background: #fff; border-radius: 8px; }
    article img { width: 120px; height: 120px; object-fit: contain; flex: none; background: #eee; }
    article img[role='button'] { cursor: zoom-in; }
    .viewer { position: fixed; inset: 0; z-index: 2147483002; background: rgba(0, 0, 0, 0.9); color: #fff; display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 12px; }
    .viewer figure { flex: 1; min-height: 0; width: 100%; margin: 0; display: flex; align-items: center; justify-content: center; }
    .viewer img { max-width: 100%; max-height: 100%; object-fit: contain; cursor: zoom-out; }
    .viewer nav { display: flex; gap: 12px; align-items: center; }
    .edit { border: 0; background: none; padding: 0 6px; font-size: 14px; color: #555; }
    .editor { margin: 4px 0; }
    .editor input, .editor textarea { box-sizing: border-box; width: 100%; font: inherit; padding: 6px; }
    .editor textarea { min-height: 110px; resize: vertical; }
    .editor button { margin: 4px 6px 0 0; padding: 4px 10px; }
    article > div { flex: 1; min-width: 0; }
    article.twin { margin-left: auto; max-width: 1360px; margin-top: -4px; border-left: 4px solid #9a3412; }
    article h2 { font-size: 15px; margin: 0 0 4px; }
    article p { margin: 4px 0; white-space: pre-wrap; }
    ul { margin: 6px 0; padding-left: 18px; color: #9a3412; }
    .row { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; margin: 4px 0; font-size: 12px; }
    .row button, .row select { font: inherit; padding: 3px 8px; border: 1px solid #888; border-radius: 12px; background: #fff; }
    .row .chip { background: #e4e4e7; border-color: #e4e4e7; }
    .row span { color: #9a3412; min-width: 70px; }
    .row.place { margin-bottom: 14px; }
    .done { color: #166534; }
    .location { font-size: 12px; color: #555; margin: 2px 0; }
    .error { color: #b91c1c; font-weight: 600; }
  `;

  const el = (tag, props = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  };

  /** Zugriff auf Homebox, mit der in der Oberfläche gewählten Sammlung. */
  async function request(path, body) {
    let tenant = null;
    try {
      tenant = JSON.parse(localStorage.getItem('homebox/preferences/location'))?.collectionId || null;
    } catch {
      // Ohne gewählte Sammlung nimmt Homebox die Standardsammlung.
    }
    const response = await fetch(`/api/v1${path}`, {
      credentials: 'same-origin',
      method: body ? 'PUT' : 'GET',
      headers: { ...(tenant && { 'X-Tenant': tenant }), ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    if (response.status === 401) throw new Error('Bitte zuerst in Homebox anmelden.');
    if (!response.ok) throw new Error(`Homebox antwortet mit Fehler ${response.status}.`);
    return response;
  }

  /** Grossansicht der Fotos eines Artikels; Pfeiltasten blättern, Esc oder Klick schliesst. */
  function openViewer(root, item) {
    const image = el('img', { alt: item.name });
    const caption = el('span', { textContent: 'Lade …' });
    const previous = el('button', { textContent: '‹ Zurück', disabled: true });
    const next = el('button', { textContent: 'Weiter ›', disabled: true });
    const closeButton = el('button', { textContent: 'Schliessen' });
    const figure = el('figure', {}, image);
    const viewer = el('div', { className: 'viewer', tabIndex: -1 }, figure, el('nav', {}, previous, caption, next, closeButton));
    const urls = new Map();
    let photos = [];
    let index = 0;
    let open = true;

    const close = () => {
      open = false;
      urls.forEach((url) => URL.revokeObjectURL(url));
      viewer.remove();
    };

    const show = async (wanted) => {
      if (!photos.length) return;
      index = (wanted + photos.length) % photos.length;
      const { id } = photos[index];
      caption.textContent = `${item.name} – ${index + 1} / ${photos.length}`;
      image.removeAttribute('src');
      try {
        if (!urls.has(id)) {
          const blob = await (await request(`/entities/${item.id}/attachments/${id}`)).blob();
          if (!open) return;
          urls.set(id, URL.createObjectURL(blob));
        }
        // Inzwischen kann weitergeblättert worden sein.
        if (photos[index].id === id) image.src = urls.get(id);
      } catch (error) {
        caption.textContent = `Foto nicht ladbar: ${error.message}`;
      }
    };

    previous.onclick = () => show(index - 1);
    next.onclick = () => show(index + 1);
    closeButton.onclick = close;
    figure.onclick = close;
    viewer.onkeydown = (event) => {
      if (event.key === 'Escape') close();
      if (event.key === 'ArrowLeft') show(index - 1);
      if (event.key === 'ArrowRight') show(index + 1);
    };
    root.append(viewer);
    viewer.focus();

    request(`/entities/${item.id}`)
      .then((response) => response.json())
      .then((entity) => {
        if (!open) return;
        photos = photosOf(entity);
        previous.disabled = next.disabled = photos.length < 2;
        if (photos.length) show(0);
        else caption.textContent = 'Kein Foto';
      })
      .catch((error) => {
        caption.textContent = `Fotos nicht ladbar: ${error.message}`;
      });
  }

  function openPanel(root, regeln, close) {
    const list = el('main');
    const status = el('span', { textContent: 'Lade Artikel …' });
    const filter = el('select');
    const ownerFilter = el('select');
    const reload = el('button', { textContent: 'Neu prüfen' });
    const closeButton = el('button', { textContent: 'Schliessen' });
    const eszett = el('button', { hidden: true });
    // Die Wahl bleibt in diesem Browser gespeichert.
    const besitzer = el('input', { type: 'checkbox', checked: localStorage.getItem('homebox-qs/besitzer') !== 'aus' });
    const besitzerLabel = el('label', {}, besitzer, ' Besitzer-Warnungen');
    // Kurze Erklärungen, die beim Darüberfahren mit der Maus erscheinen.
    filter.title = 'Nur Artikel mit dieser Art von Fund zeigen, oder alle Artikel';
    ownerFilter.title = 'Nur Artikel mit diesem Besitzer-Tag zeigen';
    besitzerLabel.title = 'Ohne Haken werden fehlende und noch zu klärende Besitzer nicht gemeldet. Zwei Besitzer werden weiterhin gemeldet.';
    eszett.title = 'Ersetzt in allen Artikeln «ß» durch «ss» (Name und Beschreibung), nach Rückfrage';
    reload.title = 'Lädt alle Artikel neu und prüft sie. Offene Eingaben gehen verloren.';
    closeButton.title = 'Zurück zu Homebox';
    const panel = el(
      'div',
      { className: 'panel' },
      el(
        'header',
        { className: 'top' },
        el(
          'div',
          { className: 'tools' },
          el('h1', { textContent: 'Qualitätsprüfung' }),
          el('small', { textContent: `${VERSION} (${STAND})` }),
          el('span', { className: 'spacer' }),
          besitzerLabel,
          filter,
          ownerFilter,
          eszett,
          reload,
        ),
        closeButton,
      ),
      el('header', {}, status),
      list,
    );
    root.append(panel);

    let results = [];
    let total = 0;
    let mitEszett = [];
    let items = [];
    let tags = [];
    const cards = new Map();
    const images = [];
    const observer = new IntersectionObserver((entries) => {
      for (const { isIntersecting, target } of entries) {
        if (!isIntersecting) continue;
        observer.unobserve(target);
        request(`/entities/${target.dataset.id}/attachments/${target.dataset.attachment}`)
          .then((response) => response.blob())
          .then((blob) => {
            target.src = URL.createObjectURL(blob);
            images.push(target.src);
          })
          .catch(() => {
            target.alt = 'Foto nicht ladbar';
          });
      }
    });

    const active = () => (besitzer.checked ? results : ohneBesitzer(results));
    const count = (shown) => {
      status.textContent = `${shown} angezeigt, ${active().length} von ${total} Artikeln mit Funden`;
    };

    const updateEszett = () => {
      mitEszett = items.filter(hatEszett);
      eszett.hidden = !mitEszett.length;
      eszett.textContent = `ß → ss (${mitEszett.length})`;
    };

    /** Zeichnet den Inhalt einer Karte neu; offene Eingaben samt Text bleiben, ausser der erledigten. */
    const refresh = (item, finished) => {
      const body = cards.get(item)?.lastElementChild;
      if (!body) return;
      const next = content(item, active().find((r) => r.item === item)?.funde || []);
      for (const editor of body.querySelectorAll('.editor')) {
        if (editor !== finished) next.querySelector(`[data-field="${editor.dataset.field}"]`).replaceWith(editor);
      }
      body.replaceWith(next);
    };

    /** Speichert eine Änderung und erneuert nur diese Karte, damit die Liste nicht springt. */
    const save = async (item, body, update, finished) => {
      const controls = [...body.querySelectorAll('button, select, input, textarea')];
      controls.forEach((control) => (control.disabled = true));
      try {
        // Erst jetzt lesen, damit zwischenzeitliche Änderungen nicht überschrieben werden.
        const entity = await (await request(`/entities/${item.id}`)).json();
        const saved = await (await request(`/entities/${item.id}`, update(entity))).json();
        const before = nameKey(item);
        Object.assign(item, {
          name: saved.name,
          description: saved.description,
          tags: saved.tags.map((tag) => tag.name),
        });
        results = check(items, regeln);
        controls.forEach((control) => (control.disabled = false));
        refresh(item, finished);
        // Nach einer Umbenennung stimmt auch bei den bisher und neu gleichnamigen die Meldung nicht mehr.
        if (before !== nameKey(item)) {
          for (const other of items) {
            if (other !== item && [before, nameKey(item)].includes(nameKey(other))) refresh(other);
          }
        }
        updateEszett();
        count(list.children.length);
      } catch (error) {
        controls.forEach((control) => (control.disabled = false));
        body.querySelector('.error').textContent = `Nicht gespeichert: ${error.message}`;
      }
    };

    /** ✎ neben Name oder Beschreibung: Eingabefeld an Ort und Stelle. */
    const editable = (item, field, node) => {
      const label = field === 'name' ? 'Name' : 'Beschreibung';
      const pencil = el('button', { className: 'edit', textContent: '✎', title: `${label} bearbeiten` });
      node.append(pencil);
      node.dataset.field = field;
      pencil.onclick = () => {
        const before = item[field] || '';
        const input = el(field === 'name' ? 'input' : 'textarea', {
          value: before,
          maxLength: field === 'name' ? 255 : 1000,
          ariaLabel: label,
        });
        const ok = el('button', { textContent: 'Speichern' });
        const cancel = el('button', { textContent: 'Abbrechen' });
        const editor = el('div', { className: 'editor' }, input, ok, cancel);
        editor.dataset.field = field;
        cancel.onclick = () => editor.replaceWith(node);
        ok.onclick = () => {
          const value = input.value.trim();
          if (value === before) return cancel.onclick();
          const body = editor.closest('article > div');
          if (field === 'name' && !value) {
            body.querySelector('.error').textContent = 'Der Name darf nicht leer sein.';
            return;
          }
          save(item, body, (entity) => textUpdate(entity, field, before, value), editor);
        };
        input.onkeydown = (event) => {
          if (event.key === 'Escape') cancel.onclick();
          // Im Name genügt Enter, in der Beschreibung macht Enter eine neue Zeile.
          if (event.key === 'Enter' && (field === 'name' || event.ctrlKey)) {
            event.preventDefault();
            ok.onclick();
          }
        };
        node.replaceWith(editor);
        input.focus();
      };
      return node;
    };

    /** Auswahlliste, nach Bereich gegliedert. */
    const choose = (label, options, pick) => {
      const select = el('select', {}, el('option', { value: '', textContent: label }));
      for (const name of [...new Set(options.map((tag) => bereich(tag.name)))]) {
        const group = el('optgroup', { label: name });
        group.append(...options.filter((t) => bereich(t.name) === name).map((t) => el('option', { value: t.id, textContent: t.name })));
        select.append(group);
      }
      select.onchange = () => pick(options.find((tag) => tag.id === select.value));
      return select;
    };

    const content = (item, funde) => {
      const body = el('div');
      const change = (tagChange) => save(item, body, (entity) => tagUpdate(entity, tagChange));
      const add = (tag) => change({ add: tag });
      const free = tags.filter((tag) => !item.tags.includes(tag.name));

      const chips = item.tags.map((name) => {
        const chip = el('button', { className: 'chip', textContent: `${name} ×`, title: `${name} entfernen` });
        chip.onclick = () => change({ remove: name });
        return chip;
      });
      // Zum Lagerplatz passende Tags zuerst, danach je fehlendem Bereich eine eigene Zeile mit den übrigen.
      const row = (label, ...children) => el('div', { className: 'row' }, el('span', { textContent: label }), ...children);
      const tagButton = (tag, text) => {
        const button = el('button', { textContent: text, title: `${tag.name} hinzufügen` });
        button.onclick = () => add(tag);
        return button;
      };
      const eigenschaften = funde.flatMap((f) => f.eigenschaften || []);
      const passend = free.filter((tag) => eigenschaften.includes(eigenschaft(tag.name)));
      const suggestions = [];
      if (passend.length) {
        const place = row('Lagerplatz', ...passend.map((tag) => tagButton(tag, tag.name)));
        place.classList.add('place');
        suggestions.push(place);
      }
      for (const { bereiche } of funde.filter((f) => f.bereiche)) {
        const options = free.filter((tag) => bereiche.includes(bereich(tag.name)) && !passend.includes(tag));
        // Fehlt die ganze Artikelart, sind es zu viele für Knöpfe.
        if (bereiche.length > 2) suggestions.push(row('Art', choose('wählen …', options, add)));
        else {
          for (const name of bereiche) {
            const buttons = options
              .filter((tag) => bereich(tag.name) === name)
              .map((tag) => tagButton(tag, eigenschaft(tag.name)));
            if (buttons.length) suggestions.push(row(name, ...buttons));
          }
        }
      }

      // Marker für offene Arbeit sind auf jeder Karte mit einem Klick erreichbar; entfernt werden sie mit ×.
      const markers = free
        .filter((tag) => regeln.offen.test(tag.name))
        .map((tag) => {
          const button = el('button', { textContent: `+ ${tag.name}`, title: `${tag.name} hinzufügen` });
          button.onclick = () => add(tag);
          return button;
        });

      body.append(
        // Neuer Tab, damit die Liste beim Korrigieren stehen bleibt.
        editable(item, 'name', el('h2', {}, el('a', { href: `/item/${item.id}/edit`, target: '_blank', rel: 'noopener', textContent: item.name }))),
        el(
          'div',
          { className: 'location' },
          'Lagerplatz: ',
          item.locationId
            ? el('a', { href: `/location/${item.locationId}`, target: '_blank', rel: 'noopener', textContent: item.location })
            : 'keiner',
        ),
        el('div', { className: 'row' }, ...chips, choose('+ Tag', free, add)),
        editable(item, 'description', el('p', { textContent: item.description })),
        funde.length
          ? el('ul', {}, ...funde.map((f) => el('li', { textContent: `${f.art}: ${f.text}` })))
          : el('p', { className: 'done', textContent: '✓ erledigt' }),
        ...suggestions,
        ...(markers.length ? [el('div', { className: 'row' }, el('span', { textContent: 'Marker' }), ...markers)] : []),
        el('div', { className: 'error' }),
      );
      return body;
    };

    const card = ({ item, funde, twin }) => {
      const img = el('img', { alt: item.thumbnail ? '' : 'kein Foto' });
      if (item.thumbnail) {
        Object.assign(img.dataset, { id: item.id, attachment: item.thumbnail });
        observer.observe(img);
        Object.assign(img, { role: 'button', tabIndex: 0, title: 'Vergrössern und alle Fotos ansehen' });
        img.onclick = () => openViewer(root, item);
        img.onkeydown = (event) => event.key === 'Enter' && openViewer(root, item);
      }
      const article = el('article', { className: twin ? 'twin' : '' }, img, content(item, funde));
      cards.set(item, article);
      return article;
    };

    const show = () => {
      observer.disconnect();
      const chosen = filter.value;
      const arten = [...new Set(active().flatMap((r) => r.funde.map((f) => f.art)))].sort();
      filter.replaceChildren(
        el('option', { value: '', textContent: 'Alle Funde' }),
        el('option', { value: ALLE_ARTIKEL, textContent: 'Alle Artikel' }),
        ...arten.map((art) => el('option', { value: art, textContent: art })),
      );
      filter.value = chosen === ALLE_ARTIKEL || arten.includes(chosen) ? chosen : '';
      const shown = selectRows(items, active(), filter.value, ownerFilter.value);
      count(shown.length);
      cards.clear();
      list.replaceChildren(...shown.map(card));
    };

    const load = async () => {
      reload.disabled = true;
      status.textContent = 'Lade Artikel …';
      try {
        const [{ items: entities }, allTags] = await Promise.all(
          ['/entities?isLocation=false&orderBy=name', '/tags'].map(async (path) => (await request(path)).json()),
        );
        tags = allTags.sort(compareTags);
        total = entities.length;
        items = entities.map(fromApi);
        updateEszett();
        const owner = ownerFilter.value;
        ownerFilter.replaceChildren(
          el('option', { value: '', textContent: 'Alle Besitzer' }),
          ...tags
            .filter((tag) => /^Besitzer(XXX)?_/.test(tag.name))
            .map((tag) => el('option', { value: tag.name, textContent: tag.name })),
        );
        ownerFilter.value = tags.some((tag) => tag.name === owner) ? owner : '';
        results = check(items, regeln);
        show();
      } catch (error) {
        status.textContent = error.message;
      } finally {
        reload.disabled = false;
      }
    };

    eszett.onclick = async () => {
      const namen = mitEszett.slice(0, 15).map((item) => `• ${item.name}`);
      if (mitEszett.length > namen.length) namen.push(`… und ${mitEszett.length - namen.length} weitere`);
      if (!confirm(`In ${mitEszett.length} Artikeln «ß» durch «ss» ersetzen (Name und Beschreibung)?\n\n${namen.join('\n')}`)) return;
      for (const button of [eszett, reload, closeButton]) button.disabled = true;
      const fehler = [];
      for (const [index, { id, name }] of mitEszett.entries()) {
        status.textContent = `Ersetze ${index + 1} von ${mitEszett.length} …`;
        try {
          // Erst jetzt lesen, damit zwischenzeitliche Änderungen nicht überschrieben werden.
          const entity = await (await request(`/entities/${id}`)).json();
          await request(`/entities/${id}`, eszettUpdate(entity));
        } catch (error) {
          fehler.push(`${name}: ${error.message}`);
        }
      }
      for (const button of [eszett, reload, closeButton]) button.disabled = false;
      await load();
      if (fehler.length) alert(`Nicht geändert:\n${fehler.join('\n')}`);
    };
    filter.onchange = show;
    ownerFilter.onchange = show;
    besitzer.onchange = () => {
      localStorage.setItem('homebox-qs/besitzer', besitzer.checked ? 'an' : 'aus');
      show();
    };
    reload.onclick = load;
    closeButton.onclick = () => {
      observer.disconnect();
      images.forEach((url) => URL.revokeObjectURL(url));
      panel.remove();
      close();
    };
    load();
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
    if (document.getElementById('homebox-qs')) return;
    const regeln = globalThis.homeboxQsRegeln;
    if (!regeln) {
      console.error('Qualitätsprüfung: qs-regeln.js ist nicht geladen.');
      return;
    }
    const host = el('div', { id: 'homebox-qs' });
    const root = host.attachShadow({ mode: 'open' });
    for (const type of ['keydown', 'keyup', 'keypress']) host.addEventListener(type, (e) => e.stopPropagation());
    const open = el('button', { textContent: 'Prüfen', title: 'Qualitätsprüfung: fehlende Tags und Textfehler anzeigen' });
    const launcher = el('div', { className: 'launcher' }, open);
    root.append(el('style', { textContent: CSS }), launcher);
    host.style.order = '2';
    addonLeiste().append(host);
    open.onclick = () => {
      launcher.hidden = true;
      openPanel(root, regeln, () => {
        launcher.hidden = false;
      });
    };
  }

  start();
})();
