// ==UserScript==
// @name         Qualitätsprüfung für Homebox
// @namespace    https://github.com/pafei/homebox-addon
// @version      0.3.0
// @description  Listet Artikel mit fehlenden oder widersprüchlichen Tags und typischen KI-Fehlern im Text.
// @match        https://homebox.partnerstudio.ch/*
// @grant        none
// @noframes
// @run-at       document-idle
// ==/UserScript==

// Schreibt nur, wenn man «ß → ss» bestätigt, und ändert dabei nur Name und Beschreibung.
(function () {
  'use strict';

  // Bei jeder Änderung am Skript beides anpassen, VERSION gleich wie @version oben.
  const VERSION = '0.3.0';
  const STAND = '30.12.2026 21:16';

  // ---------------------------------------------------------------------------
  // Logik ohne Browser (in test/ geprüft)
  // ---------------------------------------------------------------------------

  const bereich = (tag) => tag.split('_')[0];

  function checkTags(tags, regeln) {
    const funde = [];
    const hat = (name) => tags.some((tag) => tag.includes('_') && bereich(tag) === name);
    for (const name of regeln.pflicht) {
      if (!hat(name)) funde.push({ art: 'Tag fehlt', text: `${name}_` });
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
        for (const a of begonnen) funde.push({ art: 'Tag fehlt', text: a.fehlt.map(zeile).join(', ') });
      } else if (hat('Grösse')) {
        funde.push({ art: 'Tag fehlt', text: 'Kleidung_ oder Lingerie_' });
      } else {
        funde.push({ art: 'Tag fehlt', text: 'Art: Acc_, Kleidung_/Lingerie_ mit Grösse_, Schuh_ oder Technik_' });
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
    const key = (item) => item.name.trim().toLowerCase();
    for (const item of items) names.set(key(item), (names.get(key(item)) || 0) + 1);
    return items
      .map((item) => {
        const funde = [
          ...checkTags(item.tags, regeln),
          ...checkNameAgainstTags(item, regeln),
          ...checkTexts(item, regeln),
        ];
        if (!item.hasPhoto) funde.push({ art: 'Fehlt', text: 'Kein Foto' });
        if (!item.hasLocation) funde.push({ art: 'Fehlt', text: 'Kein Lagerort' });
        if (names.get(key(item)) > 1) funde.push({ art: 'Doppelt', text: `Name kommt ${names.get(key(item))}× vor` });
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

  /** Artikel aus der Listenantwort der API. */
  const fromApi = (entity) => ({
    id: entity.id,
    name: entity.name,
    description: entity.description,
    tags: (entity.tags || []).map((tag) => tag.name),
    hasPhoto: Boolean(entity.imageId),
    hasLocation: Boolean(entity.parent),
    thumbnail: entity.thumbnailId || entity.imageId || null,
  });

  const ersetzeEszett = (text) => (text || '').replace(/ß/g, 'ss').replace(/ẞ/g, 'SS');
  const hatEszett = (item) => /[ßẞ]/.test(`${item.name}${item.description || ''}`);

  /**
   * Homebox ersetzt beim Speichern den ganzen Artikel. Darum alle Felder der Einzelansicht zurückgeben;
   * Ort, Typ und Tags erwartet Homebox dabei als IDs. locationId liefert Homebox nur bei eigenem Lagerort.
   */
  const eszettUpdate = (entity) => ({
    ...entity,
    name: ersetzeEszett(entity.name),
    description: ersetzeEszett(entity.description),
    parentId: entity.parent?.id || null,
    entityTypeId: entity.entityType?.id || null,
    tagIds: (entity.tags || []).map((tag) => tag.id),
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { check, ohneBesitzer, fromApi, hatEszett, eszettUpdate };
    return;
  }

  // ---------------------------------------------------------------------------
  // Oberfläche
  // ---------------------------------------------------------------------------

  const CSS = `
    :host { all: initial; font: 14px system-ui, sans-serif; color: #111; }
    button { font: inherit; padding: 8px 14px; border: 1px solid #888; border-radius: 6px; background: #fff; cursor: pointer; }
    .launcher { position: fixed; right: 16px; bottom: 68px; z-index: 2147483000; }
    .panel { position: fixed; inset: 0; z-index: 2147483001; background: #f4f4f5; overflow: auto; padding: 16px; }
    header { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; max-width: 900px; margin: 0 auto 12px; }
    h1 { font-size: 18px; margin: 0; }
    header select { font: inherit; padding: 6px; }
    header .spacer { flex: 1; }
    article { display: flex; gap: 12px; max-width: 900px; margin: 0 auto 8px; padding: 12px; background: #fff; border-radius: 8px; }
    article img { width: 120px; height: 120px; object-fit: contain; flex: none; background: #eee; }
    article h2 { font-size: 15px; margin: 0 0 4px; }
    article p { margin: 4px 0; white-space: pre-wrap; }
    ul { margin: 6px 0; padding-left: 18px; color: #9a3412; }
    .tags { color: #555; font-size: 12px; }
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

  function openPanel(root, regeln, close) {
    const list = el('main');
    const status = el('span', { textContent: 'Lade Artikel …' });
    const filter = el('select');
    const reload = el('button', { textContent: 'Neu prüfen' });
    const closeButton = el('button', { textContent: 'Schliessen' });
    const eszett = el('button', { hidden: true });
    // Die Wahl bleibt in diesem Browser gespeichert.
    const besitzer = el('input', { type: 'checkbox', checked: localStorage.getItem('homebox-qs/besitzer') !== 'aus' });
    const besitzerLabel = el('label', {}, besitzer, ' Besitzer-Warnungen');
    const panel = el(
      'div',
      { className: 'panel' },
      el(
        'header',
        {},
        el('h1', { textContent: 'Qualitätsprüfung' }),
        el('small', { textContent: `${VERSION} (${STAND})` }),
        el('span', { className: 'spacer' }),
        besitzerLabel,
        filter,
        eszett,
        reload,
        closeButton,
      ),
      el('header', {}, status),
      list,
    );
    root.append(panel);

    let results = [];
    let total = 0;
    let mitEszett = [];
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

    const card = ({ item, funde }) => {
      const img = el('img', { alt: item.thumbnail ? '' : 'kein Foto' });
      if (item.thumbnail) {
        Object.assign(img.dataset, { id: item.id, attachment: item.thumbnail });
        observer.observe(img);
      }
      return el(
        'article',
        {},
        img,
        el(
          'div',
          {},
          // Neuer Tab, damit die Liste beim Korrigieren stehen bleibt.
          el('h2', {}, el('a', { href: `/item/${item.id}`, target: '_blank', rel: 'noopener', textContent: item.name })),
          el('div', { className: 'tags', textContent: item.tags.join(' · ') }),
          el('p', { textContent: item.description }),
          el('ul', {}, ...funde.map((f) => el('li', { textContent: `${f.art}: ${f.text}` }))),
        ),
      );
    };

    const show = () => {
      observer.disconnect();
      const active = besitzer.checked ? results : ohneBesitzer(results);
      const chosen = filter.value;
      const arten = [...new Set(active.flatMap((r) => r.funde.map((f) => f.art)))].sort();
      filter.replaceChildren(
        el('option', { value: '', textContent: 'Alle Funde' }),
        ...arten.map((art) => el('option', { value: art, textContent: art })),
      );
      filter.value = arten.includes(chosen) ? chosen : '';
      const shown = active.filter((r) => !filter.value || r.funde.some((f) => f.art === filter.value));
      status.textContent = `${shown.length} angezeigt, ${active.length} von ${total} Artikeln mit Funden`;
      list.replaceChildren(...shown.map(card));
    };

    const load = async () => {
      reload.disabled = true;
      status.textContent = 'Lade Artikel …';
      try {
        const { items } = await (await request('/entities?isLocation=false&orderBy=name')).json();
        total = items.length;
        mitEszett = items.filter(hatEszett);
        eszett.hidden = !mitEszett.length;
        eszett.textContent = `ß → ss (${mitEszett.length})`;
        results = check(items.map(fromApi), regeln);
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
    const open = el('button', { textContent: 'Prüfen' });
    const launcher = el('div', { className: 'launcher' }, open);
    root.append(el('style', { textContent: CSS }), launcher);
    document.body.append(host);
    open.onclick = () => {
      launcher.hidden = true;
      openPanel(root, regeln, () => {
        launcher.hidden = false;
      });
    };
  }

  start();
})();
