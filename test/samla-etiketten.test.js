'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../src/samla-etiketten.user.js');

test('Boxnamen liefern Nummer und Grösse', () => {
  assert.deepEqual(core.parseBoxName('Box_27_M'), { nr: 27, size: 'M' });
  assert.deepEqual(core.parseBoxName(' box_3_xl '), { nr: 3, size: 'XL' });
  for (const name of ['Box_27', 'Box_27_XXXL', 'Box_a_M', 'Regal B', 'Box_1_M alt']) {
    assert.equal(core.parseBoxName(name), null, name);
  }
});

test('Boxen werden gefiltert und numerisch sortiert', () => {
  const boxes = core.toBoxes([
    { id: 'a', name: 'Box_10_S' },
    { id: 'b', name: 'Tasche' },
    { id: 'c', name: 'Box_2_M', description: ' Kabel ' },
  ]);
  assert.deepEqual(
    boxes.map((b) => [b.name, b.description]),
    [['Box_2_M', 'Kabel'], ['Box_10_S', '']],
  );
});

test('angepasste Masse werden begrenzt, leere Werte ignoriert', () => {
  assert.deepEqual(core.dimensions('S', 'short'), [180, 85]);
  assert.deepEqual(core.dimensions('S', 'short', { S: { short: [999, ''] } }), [297, 85]);
  assert.deepEqual(core.dimensions('L', 'single'), [297, 210]);
  assert.deepEqual(core.dimensions('XL', 'single'), [270, 210]);
  assert.deepEqual(core.parseBoxName('Box_4_xxl'), { nr: 4, size: 'XXL' });
  assert.deepEqual(core.PROFILES.XXL, { ...core.PROFILES.L, litres: 130 });
  assert.deepEqual(core.dimensions('M', 'single'), [180, 210]);
  // Alte Anpassungen für kurz und lang gelten beim Einzelformat nicht.
  assert.deepEqual(core.dimensions('M', 'single', { M: { short: [200, 100] } }), [180, 210]);
  assert.deepEqual(core.dimensions('M', 'single', { M: { single: [999, 1] } }), [297, 60]);
});

test('Bilder: ohne Auswahl die ersten mit Foto, sonst die gewählten', () => {
  const items = [{ id: '1' }, { id: '2', imageId: 'x' }, { id: '3', thumbnailId: 'y' }, { id: '4', imageId: 'z' }];
  const ids = (picks, limit) => core.selectTiles(items, picks, limit).map((i) => i.id);
  assert.deepEqual(ids(null, 2), ['2', '3']);
  assert.deepEqual(ids(['4', 'gelöscht', '1', '2'], 3), ['4', '2']);
  assert.deepEqual(ids([], 3), []);
});

test('Druckliste ergibt je Box kurze und lange Etiketten', () => {
  const boxes = core.toBoxes([{ id: 'a', name: 'Box_1_XS' }, { id: 'b', name: 'Box_2_M' }]);
  const labels = core.expandLabels(boxes, { b: { short: 2, long: 0 }, a: { count: 1 } });
  assert.deepEqual(
    labels.map((l) => [l.box.id, l.side, l.width]),
    [['a', 'single', 148], ['b', 'single', 180], ['b', 'single', 180]],
  );
  const counts = (entry) => core.expandLabels(boxes, { b: entry }).length;
  assert.equal(counts({ count: 1 }), 1);
  assert.equal(counts({ count: 0 }), 0);
});

test('Blattaufteilung: niedrige Etiketten am oberen und unteren Rand, hohe allein', () => {
  const place = (sizes) =>
    core.paginate(sizes.map(([width, height]) => ({ width, height }))).map((page) => page.map((l) => [l.x, l.y]));
  const xs = [148, 85];
  assert.deepEqual(place([xs, xs, xs, xs, xs]), [[[0, 0], [148, 0], [0, 125], [148, 125]], [[0, 0]]]);
  assert.deepEqual(place([[180, 85], [240, 85]]), [[[0, 0], [0, 125]]]);
  assert.deepEqual(place([xs, [180, 210], xs]), [[[0, 0], [148, 0]], [[0, 0]]]);
});

test('Schnittzeichen nur an Kanten, die nicht am Blattrand liegen', () => {
  const marks = (size, copies) => {
    const [box] = core.toBoxes([{ id: 'a', name: `Box_1_${size}` }]);
    const [width, height] = core.dimensions(size, 'single');
    const data = new Map([['a', { path: [], qr: 'data:,', images: [] }]]);
    const pages = core.paginate(Array(copies).fill({ box, side: 'single', width, height }));
    const html = core.documentHtml(pages, data, false);
    return [...html.matchAll(/class="cutmark (.)" style="left:([\d.]+)mm;top:([\d.]+)mm/g)].map((m) => m.slice(1).join(' '));
  };
  assert.deepEqual(marks('L', 1), []);
  assert.deepEqual(marks('XL', 1), ['v 269.9 4', 'v 269.9 201']);
  // Vier XS: ein senkrechter und zwei waagrechte Schnitte.
  assert.deepEqual(marks('XS', 4), [
    'v 147.9 4', 'v 147.9 80', 'h 4 84.9', 'h 288 84.9', 'v 147.9 125', 'v 147.9 201', 'h 4 124.9', 'h 288 124.9',
  ]);
});

test('Bilder ohne Auswahl je nach Layout', () => {
  const wide = { width: 4, height: 3 };
  const tall = { width: 3, height: 4 };
  const tallLabel = (images) => core.chooseImages(images, 'tall', 3);
  assert.deepEqual(tallLabel([]), []);
  assert.deepEqual(tallLabel([wide, tall, tall]), [wide]);
  assert.deepEqual(tallLabel([tall, wide, tall]), [tall, tall]);
  assert.deepEqual(tallLabel([tall, tall, wide, tall, tall]), [tall, tall, tall]);
  assert.deepEqual(core.chooseImages([tall, wide, wide], 'low', 1), [wide]);
  assert.deepEqual(core.chooseImages([tall, tall], 'low', 1), [tall]);
  assert.deepEqual(core.chooseImages([tall, wide, tall], 'column', 2), [tall, wide]);
});

test('Fotos eines Lagerplatzes: nur Fotos, Hauptfoto zuerst', () => {
  const attachments = [
    { id: 'a', type: 'photo' },
    { id: 'm', type: 'manual' },
    { id: 'b', type: 'photo', primary: true, thumbnail: { id: 'bt' } },
  ];
  assert.deepEqual(core.photosOf({ attachments }), [{ id: 'b', thumbnailId: 'bt' }, { id: 'a', thumbnailId: null }]);
  assert.deepEqual(core.photosOf({}), []);
});

test('Bildauswahl M: Lagerplatzfotos und Gegenstände lassen sich kombinieren', () => {
  const photos = [{ id: 'p1', thumbnailId: null }, { id: 'p2', thumbnailId: 't2' }];
  const items = [{ id: 'i1', name: 'Kabel', imageId: 'x' }, { id: 'i2', name: 'ohne Foto' }];
  const candidates = core.singleCandidates('box', photos, items);
  assert.deepEqual(
    candidates.map((c) => [c.id, c.entityId, c.name]),
    [['p1', 'box', 'Lagerplatz 1'], ['p2', 'box', 'Lagerplatz 2'], ['i1', 'i1', 'Kabel']],
  );
  assert.deepEqual(core.selectTiles(candidates, ['i1', 'p2'], 2).map((c) => c.id), ['i1', 'p2']);
});

test('Markdown: Überschriften, Absätze erst nach Leerzeile, Listen', () => {
  assert.equal(
    core.markdownHtml('# Winter\n\n### Skisocken\nund Mützen\n\n- **warm**\n- *alt*'),
    '<h1>Winter</h1><h3>Skisocken</h3><p>und Mützen</p><ul><li><strong>warm</strong></li><li><em>alt</em></li></ul>',
  );
  assert.equal(core.markdownHtml('a\nb\n\nc  \nd'), '<h1>a b</h1><p>c<br>d</p>');
  assert.equal(core.markdownHtml(''), '');
});

test('Markdown: ohne Überschrift wird der erste Absatz zum Titel', () => {
  assert.equal(core.markdownHtml('Winterkleider\n\nSkisocken'), '<h1>Winterkleider</h1><p>Skisocken</p>');
  assert.equal(core.markdownHtml('Kleider\n\n## Winter'), '<p>Kleider</p><h2>Winter</h2>');
});

test('Markdown: HTML wird maskiert, Unterstriche in Namen bleiben', () => {
  assert.equal(core.markdownHtml('<img src=x> Box_88_M \\*nein\\*'), '<h1>&lt;img src=x&gt; Box_88_M *nein*</h1>');
  assert.equal(core.markdownHtml('[Liste](http://x) ![b](y.png)'), '<h1>Liste </h1>');
});

test('Markdown: Klartext für die Boxliste', () => {
  assert.equal(core.plainText('## A & B\n\n- **x**\n- y'), 'A & B\n• x\n• y');
});

test('Etikett M: grosse Nummer, Markdown-Beschriftung, Bilder ohne Unterschrift', () => {
  const [box] = core.toBoxes([{ id: 'a', name: 'Box_088_M', description: '# Winter' }]);
  const data = new Map([['a', { path: ['Keller'], qr: 'data:,', images: ['data:,1', 'data:,2'] }]]);
  const html = core.documentHtml([[{ box, side: 'single', width: 180, height: 210, x: 0, y: 0 }]], data, false);
  assert.ok(html.includes('<div class="number">088</div>'));
  assert.ok(html.includes('<h1>Winter</h1>'));
  assert.ok(html.includes('style="height:66mm"><img src="data:,1" alt=""><img src="data:,2" alt=""></div>'));
  assert.ok(html.includes('class="label tall"'));
  assert.ok(!html.includes('class="caption"'));
});

test('gespeicherter Zustand wird bereinigt', () => {
  assert.deepEqual(core.normalizeState('kaputt'), {
    queue: {}, dimensions: {}, ruler: false, items: {}, itemFormat: 'portrait', mode: 'boxes',
    overview: { places: [], from: null, columns: 5, sub: true, names: false, breaks: false },
  });
  const state = core.normalizeState({
    queue: { a: { short: 9, picks: ['x', 5] }, b: null },
    items: { i: 0, j: '2' },
    itemFormat: 'toString',
  });
  assert.deepEqual(state.queue, { a: { short: 4, long: 1, count: 2, picks: ['x'] } });
  assert.deepEqual(state.items, { i: 1, j: 2 });
  assert.equal(state.itemFormat, 'portrait');
});

test('Artikel: Hauptfoto vor erstem Foto, ohne Foto null', () => {
  assert.deepEqual(core.photoOf({ imageId: 'p', thumbnailId: 't' }), { id: 'p', thumbnailId: 't' });
  const attachments = [{ id: 'm', type: 'manual' }, { id: 'f', type: 'photo', thumbnail: { id: 'ft' } }];
  assert.deepEqual(core.photoOf({ attachments }), { id: 'f', thumbnailId: 'ft' });
  assert.equal(core.photoOf({ attachments: [attachments[0]] }), null);
});

test('Artikel: zwei je Blatt, Exemplare zählen einzeln', () => {
  assert.deepEqual(core.paginateItems({ a: 1, b: 2 }), [['a', 'b'], ['b']]);
  assert.deepEqual(core.paginateItems({}), []);
});

test('Artikel-Etikett zeigt Tags, maskiert Texte und prüft Farben', () => {
  const item = {
    name: '<i>Jacke</i>',
    description: 'warm',
    tags: [{ name: 'Winter', color: '#ff0000' }, { name: 'Gr. M', color: 'red;}body{display:none' }],
    image: null,
    qr: 'data:,',
  };
  const html = core.itemDocumentHtml([['a']], new Map([['a', item]]), 'landscape');
  assert.ok(html.includes('&lt;i&gt;Jacke'));
  assert.ok(html.includes('style="border-color:#ff0000">Winter'));
  assert.ok(html.includes('<span class="tag">Gr. M'));
  assert.ok(!html.includes('display:none'));
  assert.ok(html.includes('Kein Foto'));
  assert.ok(html.includes('size: A4 portrait'));
});

test('Texte aus Homebox werden im Druckdokument maskiert', () => {
  const [box] = core.toBoxes([{ id: 'a', name: 'Box_1_S', description: '<script>x</script>' }]);
  const data = new Map([['a', { path: ['A & B'], qr: 'data:,', images: ['"<b>'] }]]);
  const html = core.documentHtml([[{ box, side: 'short', width: 180, height: 85, x: 0, y: 0 }]], data, false);
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('A &amp; B'));
  assert.ok(html.includes('&quot;&lt;b&gt;'));
});

test('XS und S: Nummer links, Bild daneben oder darunter', () => {
  const html = (width) => {
    const [box] = core.toBoxes([{ id: 'a', name: 'Box_7_S', description: 'Winter' }]);
    const data = new Map([['a', { path: [], qr: 'data:,', images: ['data:,1'] }]]);
    return core.documentHtml([[{ box, side: 'long', width, height: 85, x: 0, y: 0 }]], data, false);
  };
  assert.ok(html(240).includes('class="label low beside"'));
  assert.ok(html(180).includes('class="label low stacked"'));
  assert.ok(html(180).includes('--side:76mm'));
});

test('Testdruck: jedes Format jeder Grösse, mit angepassten Massen beschriftet', () => {
  const { labels, data } = core.testLabels({ S: { short: [200, 100] } });
  assert.deepEqual(
    labels.map((l) => `${l.box.size} ${l.side}`),
    Object.keys(core.PROFILES).flatMap((size) => core.sidesOf(size).map((side) => `${size} ${side}`)),
  );
  const medium = labels.find((l) => l.box.id === 'test-S-short');
  assert.deepEqual([medium.width, medium.height], [200, 100]);
  assert.ok(medium.box.description.includes('TESTDRUCK S kurz: 200 × 100 mm'));
  assert.equal(data.get('test-S-long').images.length, 1);
  assert.equal(data.get('test-M-single').images.length, 3);
  assert.equal(core.paginate(core.testLabels().labels).length, 6);
});

test('Hinweise: Leerzeile fehlt nur, wenn Zeilen zum Titel verschmelzen', () => {
  const short = (text) => core.descriptionHints(text).short;
  assert.equal(short('Winterkleider\nSkisocken'), 'Leerzeile nach dem Titel einfügen');
  assert.equal(short('Winterkleider\n\nSkisocken\nMützen'), null);
  assert.equal(short('Winterkleider  \nSkisocken'), null);
  assert.equal(short('# Winter\nSkisocken'), null);
  const message = (text) => core.descriptionHints(text).messages[0];
  assert.match(message('a\nb'), /bildet der ganze Text einen grossen Titel/);
  assert.match(message('a\nb\n\nc'), /bilden die ersten 2 Zeilen zusammen einen grossen Titel/);
});

test('Hinweise: Abschneiden geht vor, nicht Druckbares wird gemeldet', () => {
  const cut = core.descriptionHints('a\nb', { cut: true });
  assert.equal(cut.level, 'warn');
  assert.equal(cut.short, 'Text wird abgeschnitten');
  assert.equal(cut.messages.length, 2);
  for (const text of ['<br>', '![a](b.png)', '| a | b |', '```']) {
    assert.equal(core.descriptionHints(text).short, 'Teile werden nicht so gedruckt', text);
  }
});

test('Hinweise: ohne Warnung nur Information', () => {
  assert.deepEqual(core.descriptionHints(''), {
    level: 'info', short: null, messages: ['Da die Beschreibung leer ist, hat das Etikett keine Beschriftung.'],
  });
  assert.deepEqual(core.descriptionHints('Winter', { size: 18 }).messages, ['Da der Text lang ist, wird die Schrift auf 18 pt verkleinert.']);
  assert.match(core.descriptionHints('Winter', { noImage: true }).messages[0], /kein Bild/);
});

test('Vorschau: ein Etikett ohne Blatt, Text maskiert', () => {
  const [box] = core.toBoxes([{ id: 'a', name: 'Box_1_M', description: '# <b>' }]);
  const html = core.previewHtml({ box, side: 'single', width: 180, height: 210 }, { path: [], qr: 'data:,', images: [] });
  assert.ok(html.includes('<h1>&lt;b&gt;</h1>'));
  assert.ok(!html.includes('class="page'));
});

test('Beschreibungsfeld: Kennung liegt bei Homebox auf einem div um das textarea', () => {
  const description = { tagName: 'TEXTAREA' };
  const notes = { tagName: 'TEXTAREA' };
  const elements = {
    name: { tagName: 'INPUT', querySelector: () => null },
    d: { tagName: 'DIV', querySelector: () => description },
    n: { tagName: 'DIV', querySelector: () => notes },
  };
  const doc = (ids) => ({
    querySelectorAll: () => ids.map((htmlFor) => ({ htmlFor })),
    getElementById: (id) => elements[id] ?? null,
  });
  assert.equal(core.findDescriptionField(doc(['weg', 'name', 'd', 'n'])), description);
  assert.equal(core.findDescriptionField(doc(['name'])), null);
});

test('L, XL und XXL: Bildspalte, Schnittzeichen nur bei XL, Beschriftung über 40 %', () => {
  const html = (size, images) => {
    const [box] = core.toBoxes([{ id: 'a', name: `Box_7_${size}`, description: 'Winter' }]);
    const [width, height] = core.dimensions(size, 'single');
    const data = new Map([['a', { path: [], qr: 'data:,', images }]]);
    return core.documentHtml([[{ box, side: 'single', width, height, x: 0, y: 0 }]], data, false).split('<body>')[1];
  };
  assert.ok(html('L', ['data:,1']).includes('class="label column"'));
  assert.ok(html('L', ['data:,1']).includes('<div class="photos"><img'));
  assert.ok(html('L', []).includes('class="text full"'));
  assert.ok(!html('L', []).includes('cutmark'));
  assert.ok(!html('XXL', []).includes('cutmark'));
  assert.ok(html('XL', []).includes('class="cutmark v" style="left:269.9mm'));
  for (const size of ['L', 'XL', 'XXL']) {
    const [width, height] = core.dimensions(size, 'single');
    // Rand 8 mm, Kopf 44 mm, Abstände 3 und 5 mm
    const text = (width - 16 - 5 - core.PROFILES[size].column) * (height - 16 - 44 - 3);
    assert.ok(text / (width * height) > 0.4, size);
  }
});

test('angezeigte Version entspricht @version im Skriptkopf', () => {
  const source = require('node:fs').readFileSync(require.resolve('../src/samla-etiketten.user.js'), 'utf8');
  assert.equal(/@version\s+(\S+)/.exec(source)[1], core.VERSION);
  assert.match(core.STAND, /^\d\d\.\d\d\.\d{4} \d\d:\d\d$/);
});

test('Übersicht: Unterplätze folgen ihrem Platz, Artikel im Baum zählen nicht', () => {
  const node = (id, name, children = [], type = 'location') => ({ id, name, children, type });
  const places = core.flattenPlaces([
    node('k', 'Keller', [node('b10', 'Box_10_S'), node('b2', 'Box_2_M', [node('t', 'Tasche')]), node('x', 'Ding', [], 'item')]),
    node('e', 'Estrich'),
  ]);
  assert.deepEqual(places.map((p) => p.id), ['e', 'k', 'b2', 't', 'b10']);
  const groups = (ids) => core.placeGroups(places, ids);
  assert.equal(groups(['k', 'b2', 't', 'b10']).title, 'Keller');
  assert.deepEqual(groups(['k', 'b2', 't', 'b10']).groups.map((g) => g.title), ['', 'Box_2_M', 'Box_2_M → Tasche', 'Box_10_S']);
  // Ohne gemeinsamen Platz nennt jeder Zwischentitel den ganzen Weg.
  assert.equal(groups(['t', 'e']).title, '2 Lagerplätze');
  assert.deepEqual(groups(['t', 'e']).groups.map((g) => g.title), ['Estrich', 'Keller → Box_2_M → Tasche']);
  assert.deepEqual(groups(['weg']).groups, []);

  const all = core.togglePlace(places, [], 'k', true, true);
  assert.deepEqual(all, ['k', 'b2', 't', 'b10']);
  assert.deepEqual(core.togglePlace(places, all, 'b2', false, true), ['k', 'b10']);
  assert.deepEqual(core.togglePlace(places, all, 'b2', false, false), ['k', 't', 'b10']);
  assert.deepEqual(core.togglePlace(places, ['b10'], 'e', true, false), ['e', 'b10']);
});

test('Übersicht: Seiten füllen, Zwischentitel nie allein und auf der Folgeseite wiederholt', () => {
  const items = (n) => Array(n).fill({ name: 'a', image: null });
  const shape = (groups, columns = 5) =>
    core.paginateOverview(groups, columns, false).map((page) => page.map((b) => b.heading || b.items.length));
  assert.deepEqual(shape([{ title: '', items: items(27) }]), [[5, 5, 5, 5, 5], [2]]);
  assert.deepEqual(shape([{ title: '', items: items(25) }, { title: 'Tasche', items: items(1) }]), [
    [5, 5, 5, 5, 5],
    ['Tasche', 1],
  ]);
  assert.deepEqual(shape([{ title: 'T', items: items(30) }]), [['T', 5, 5, 5, 5, 5], ['T (Forts.)', 5]]);
  assert.deepEqual(shape([{ title: '', items: [] }]), []);
  assert.equal(shape([{ title: '', items: items(36) }], 6).length, 1);
  assert.equal(shape([{ title: '', items: items(16) }], 4).length, 1);
});

test('Übersicht: Name ersetzt fehlendes Bild und wird maskiert', () => {
  const pages = core.paginateOverview([{ title: '', items: [{ name: '<b>', image: null, url: 'https://h/item/1' }] }], 5, false);
  const html = core.overviewDocumentHtml({ title: 'Box_1_L', info: '', pages, columns: 5, names: false });
  assert.match(html, /<div class="empty">&lt;b&gt;<\/div>/);
  assert.doesNotMatch(html, /figcaption>/);
  assert.match(html, /<a href="https:\/\/h\/item\/1" target="_blank"/);
});

test('die Leiste ist in beiden Skripten gleich', () => {
  const fs = require('node:fs');
  const source = (file) => {
    const text = fs.readFileSync(`${__dirname}/../src/${file}`, 'utf8').replace(/\r\n/g, '\n');
    return /\n  function addonLeiste\(\) \{\n[\s\S]*?\n  \}\n/.exec(text)[0];
  };
  assert.equal(source('qs.user.js'), source('samla-etiketten.user.js'));
});

test('Übersicht: defekte Artikel tragen ein Symbol, mit Erklärung im Kopf', () => {
  assert.equal(core.isDefective({ tags: [{ name: 'XXX_Defekt' }] }), true);
  assert.equal(core.isDefective({ tags: [{ name: 'XXX_Waschen' }] }), false);
  assert.equal(core.isDefective({}), false);
  const html = (defect) => {
    const items = [{ name: 'a', image: null, url: 'u', defect }];
    const pages = core.paginateOverview([{ title: '', items }], 5, false);
    return core.overviewDocumentHtml({ title: 't', info: '', pages, columns: 5, names: false });
  };
  assert.equal(html(true).match(/<svg class="defect"/g).length, 2);
  assert.doesNotMatch(html(false), /<svg class="defect"/);
});

test('Übersicht: Filtern behält die übergeordneten Plätze als Zusammenhang', () => {
  const node = (id, name, children = []) => ({ id, name, children, type: 'location' });
  const places = core.flattenPlaces([
    node('k', 'Keller', [node('a', 'Box_1_L', [node('t', 'Tasche')]), node('b', 'Box_2_M')]),
    node('o', 'Office', [node('r', 'Regal')]),
  ]);
  const shown = (term) => core.filterPlaces(places, term).map((e) => (e.context ? `(${e.place.id})` : e.place.id));
  assert.deepEqual(shown(''), ['k', 'a', 't', 'b', 'o', 'r']);
  assert.deepEqual(shown('tasche'), ['(k)', '(a)', 't']);
  assert.deepEqual(shown('keller'), ['k', 'a', 't', 'b']);
  assert.deepEqual(shown(' box_2 '), ['(k)', 'b']);
  assert.deepEqual(shown('nichts'), []);
});

test('Übersicht: ein Lagerplatz wird nur zerschnitten, wenn er grösser als ein Blatt ist', () => {
  const group = (title, n) => ({ title, items: Array(n).fill({ name: 'a', image: null }) });
  const shape = (groups, breaks) =>
    core.paginateOverview(groups, 5, false, breaks).map((page) => page.map((b) => b.heading || b.items.length));
  // Passt nicht mehr auf die Seite, aber auf eine leere: neue Seite.
  assert.deepEqual(shape([group('', 15), group('A', 15)]), [[5, 5, 5], ['A', 5, 5, 5]]);
  // Grösser als ein Blatt und zwei Zeilen frei: beginnt noch hier.
  assert.deepEqual(shape([group('', 15), group('A', 30)]), [[5, 5, 5, 'A', 5, 5], ['A (Forts.)', 5, 5, 5, 5]]);
  // Nur eine Zeile frei: neue Seite.
  assert.deepEqual(shape([group('', 20), group('A', 30)]), [[5, 5, 5, 5], ['A', 5, 5, 5, 5, 5], ['A (Forts.)', 5]]);
  // Erzwungener Umbruch, leere Plätze erzeugen keine Seite.
  assert.deepEqual(shape([group('', 5), group('A', 0), group('B', 5)], true), [[5], ['B', 5]]);
});

test('Logo: in jedem Druckdokument, die Pfade nur einmal', () => {
  const [box] = core.toBoxes([{ id: '1', name: 'Box_1_M' }]);
  const label = { box, side: 'single', width: 180, height: 210, x: 0, y: 0 };
  const data = { path: [], qr: 'data:,', images: [] };
  const item = { name: 'a', description: '', tags: [], image: null, qr: 'data:,' };
  const pages = core.paginateOverview([{ title: '', items: Array(30).fill({ name: 'a', image: null, url: 'u' }) }], 5, false);
  const documents = [
    [core.documentHtml([[label], [label]], new Map([['1', data]]), false), 2],
    [core.previewHtml(label, data), 1],
    [core.itemDocumentHtml([['a', 'a']], new Map([['a', item]]), Object.keys(core.ITEM_FORMATS)[0]), 2],
    [core.overviewDocumentHtml({ title: 't', info: '', pages, columns: 5, names: false }), 2],
  ];
  for (const [html, logos] of documents) {
    assert.equal(html.match(/<svg class="logo"/g).length, logos);
    assert.equal(html.match(/id="ps-camera"/g).length, 1);
    assert.equal(html.match(/id="ps-letters"/g).length, 1);
  }
});
