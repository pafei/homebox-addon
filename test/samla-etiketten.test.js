'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../src/samla-etiketten.user.js');

const label = (height) => ({ height });

test('Boxnamen liefern Nummer und Grösse', () => {
  assert.deepEqual(core.parseBoxName('Box_27_M'), { nr: 27, size: 'M' });
  assert.deepEqual(core.parseBoxName(' box_3_xl '), { nr: 3, size: 'XL' });
  for (const name of ['Box_27', 'Box_27_XXL', 'Box_a_M', 'Regal B', 'Box_1_M alt']) {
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
  assert.deepEqual(core.dimensions('S', 'short'), [180, 80]);
  assert.deepEqual(core.dimensions('S', 'short', { S: { short: [999, ''] } }), [270, 80]);
  assert.deepEqual(core.dimensions('L', 'single'), [297, 210]);
  assert.deepEqual(core.dimensions('XL', 'single'), [270, 210]);
  assert.deepEqual(core.dimensions('M', 'single'), [180, 210]);
  // Alte Anpassungen für kurz und lang gelten beim Einzelformat nicht.
  assert.deepEqual(core.dimensions('M', 'single', { M: { short: [200, 100] } }), [180, 210]);
  assert.deepEqual(core.dimensions('M', 'single', { M: { single: [999, 1] } }), [297, 180]);
});

test('Bilder: ohne Auswahl die ersten mit Foto, sonst die gewählten', () => {
  const items = [{ id: '1' }, { id: '2', imageId: 'x' }, { id: '3', thumbnailId: 'y' }, { id: '4', imageId: 'z' }];
  const ids = (picks, limit) => core.selectTiles(items, picks, limit).map((i) => i.id);
  assert.deepEqual(ids(null, 2), ['2', '3']);
  assert.deepEqual(ids(['4', 'gelöscht', '1', '2'], 3), ['4', '2']);
  assert.deepEqual(ids([], 3), []);
  assert.equal(core.tileLimit('S'), 3);
  assert.equal(core.tileLimit('M'), 3);
  assert.equal(core.tileLimit('XL'), 2);
});

test('Druckliste ergibt je Box kurze und lange Etiketten', () => {
  const boxes = core.toBoxes([{ id: 'a', name: 'Box_1_XS' }, { id: 'b', name: 'Box_2_M' }]);
  const labels = core.expandLabels(boxes, { b: { short: 2, long: 0 }, a: { short: 1, long: 1 } });
  assert.deepEqual(
    labels.map((l) => [l.box.id, l.side, l.width]),
    [['a', 'short', 120], ['a', 'long', 180], ['b', 'single', 180], ['b', 'single', 180]],
  );
  const counts = (entry) => core.expandLabels(boxes, { b: entry }).length;
  assert.equal(counts({ count: 1 }), 1);
  assert.equal(counts({ count: 0 }), 0);
});

test('Einzelformat: jedes Etikett bekommt ein eigenes Blatt', () => {
  const single = { side: 'single', height: 210 };
  const low = { side: 'short', height: 75 };
  assert.deepEqual(core.paginate([low, single, single, low]), [[low, low], [single], [single]]);
});

test('Bilder auf M: ein Querformat oder bis zu drei Hochformate', () => {
  const wide = { width: 4, height: 3 };
  const tall = { width: 3, height: 4 };
  const choose = (images) => core.chooseImages(images, 3);
  assert.deepEqual(choose([]), []);
  assert.deepEqual(choose([wide, tall, tall]), [wide]);
  assert.deepEqual(choose([tall]), [tall]);
  assert.deepEqual(choose([tall, wide, tall]), [tall, tall]);
  assert.deepEqual(choose([tall, tall, wide, tall, tall]), [tall, tall, tall]);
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

test('Markdown: Klartext für Boxliste und übrige Etiketten', () => {
  assert.equal(core.plainText('## A & B\n\n- **x**\n- y'), 'A & B\n• x\n• y');
});

test('Etikett M: grosse Nummer, Markdown-Beschriftung, Bilder ohne Unterschrift', () => {
  const [box] = core.toBoxes([{ id: 'a', name: 'Box_088_M', description: '# Winter' }]);
  const data = new Map([['a', { path: ['Keller'], qr: 'data:,', images: ['data:,1', 'data:,2'] }]]);
  const html = core.documentHtml([[{ box, side: 'single', width: 180, height: 210 }]], data, false);
  assert.ok(html.includes('<div class="number">088</div>'));
  assert.ok(html.includes('<h1>Winter</h1>'));
  assert.ok(html.includes('style="height:66mm"><img src="data:,1" alt=""><img src="data:,2" alt=""></div>'));
  assert.ok(html.includes('class="page solo"'));
  assert.ok(!html.includes('class="caption"'));
});

test('niedrige Etiketten teilen sich eine Seite, hohe nicht', () => {
  const heights = (pages) => pages.map((page) => page.map((l) => l.height));
  assert.deepEqual(heights(core.paginate([75, 75, 80, 80].map(label))), [[75, 75], [80, 80]]);
  assert.deepEqual(heights(core.paginate([120, 120].map(label))), [[120], [120]]);
  // Eine Lücke auf einer früheren Seite wird noch gefüllt.
  assert.deepEqual(heights(core.paginate([75, 120, 75].map(label))), [[75, 75], [120]]);
});

test('jedes Standardetikett passt samt Schnittzeichen und Kontrolllinie auf die Seite', () => {
  for (const [size, profile] of Object.entries(core.PROFILES)) {
    for (const side of core.sidesOf(size).filter((s) => s !== 'single')) {
      const [width, height] = profile[side];
      assert.ok(width + 2 * core.BLEED <= core.PAGE.width, `${size} ${side} Breite`);
      assert.ok(height + 2 * core.BLEED + 10 <= core.PAGE.height, `${size} ${side} Höhe`);
    }
  }
});

test('gespeicherter Zustand wird bereinigt', () => {
  assert.deepEqual(core.normalizeState('kaputt'), {
    queue: {}, dimensions: {}, ruler: false, items: {}, itemFormat: 'portrait', mode: 'boxes',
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
  const [box] = core.toBoxes([{ id: 'a', name: 'Box_1_M', description: '<script>x</script>' }]);
  const data = new Map([['a', { path: ['A & B'], qr: 'data:,', tiles: [{ name: '"<b>', image: 'data:,' }], more: 2 }]]);
  const html = core.documentHtml([[{ box, width: 180, height: 120 }]], data, false);
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('A &amp; B'));
  assert.ok(html.includes('&quot;&lt;b&gt;'));
  assert.ok(html.includes('+ 2 weitere'));
});

test('Testdruck: jedes Format jeder Grösse, mit angepassten Massen beschriftet', () => {
  const { labels, data } = core.testLabels({ S: { short: [200, 100] } });
  assert.deepEqual(
    labels.map((l) => `${l.box.size} ${l.side}`),
    Object.keys(core.PROFILES).flatMap((size) => core.sidesOf(size).map((side) => `${size} ${side}`)),
  );
  const medium = labels.find((l) => l.box.id === 'test-S-short');
  assert.deepEqual([medium.width, medium.height], [200, 100]);
  assert.ok(medium.box.description.startsWith('TESTDRUCK S kurz: 200 × 100 mm'));
  assert.equal(data.get('test-S-long').tiles.length, core.tileLimit('S', { S: { short: [200, 100] } }));
  assert.equal(data.get('test-M').images.length, 3);
  assert.equal(core.paginate(core.testLabels().labels, true).length, 5);
});

test('Hinweise: Leerzeile fehlt nur, wenn Zeilen zum Titel verschmelzen', () => {
  const short = (text, size = 'M') => core.descriptionHints(text, size).short;
  assert.equal(short('Winterkleider\nSkisocken'), 'Leerzeile nach dem Titel einfügen');
  assert.equal(short('Winterkleider\n\nSkisocken\nMützen'), null);
  assert.equal(short('Winterkleider  \nSkisocken'), null);
  assert.equal(short('# Winter\nSkisocken'), null);
  assert.equal(short('Winterkleider\nSkisocken', 'S'), null);
  const message = (text) => core.descriptionHints(text, 'M').messages[0];
  assert.match(message('a\nb'), /bildet der ganze Text einen grossen Titel/);
  assert.match(message('a\nb\n\nc'), /bilden die ersten 2 Zeilen zusammen einen grossen Titel/);
});

test('Hinweise: Abschneiden geht vor, nicht Druckbares wird gemeldet', () => {
  const cut = core.descriptionHints('a\nb', 'M', { cut: true });
  assert.equal(cut.level, 'warn');
  assert.equal(cut.short, 'Text wird abgeschnitten');
  assert.equal(cut.messages.length, 2);
  assert.equal(core.descriptionHints('x', 'S', { cut: true, lines: 2 }).short, 'Nur 2 Zeilen werden gedruckt');
  for (const text of ['<br>', '![a](b.png)', '| a | b |', '```']) {
    assert.equal(core.descriptionHints(text, 'L').short, 'Teile werden nicht so gedruckt', text);
  }
});

test('Hinweise: ohne Warnung nur Information', () => {
  assert.deepEqual(core.descriptionHints('', 'M'), {
    level: 'info', short: null, messages: ['Da die Beschreibung leer ist, hat das Etikett keine Beschriftung.'],
  });
  assert.deepEqual(core.descriptionHints('Winter', 'M', { size: 18 }).messages, ['Da der Text lang ist, wird die Schrift auf 18 pt verkleinert.']);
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

test('L und XL: Bildspalte, Schnittzeichen nur bei XL, Beschriftung über 40 %', () => {
  const html = (size, images) => {
    const [box] = core.toBoxes([{ id: 'a', name: `Box_7_${size}`, description: 'Winter' }]);
    const [width, height] = core.dimensions(size, 'single');
    const data = new Map([['a', { path: [], qr: 'data:,', images }]]);
    return core.documentHtml([[{ box, side: 'single', width, height }]], data, false).split('<body>')[1];
  };
  assert.ok(html('L', ['data:,1']).includes('class="label single wide"'));
  assert.ok(html('L', ['data:,1']).includes('<div class="photos"><img'));
  assert.ok(html('L', []).includes('class="text full"'));
  assert.ok(!html('L', []).includes('cutmark'));
  assert.ok(html('XL', []).includes('class="cutmark v" style="left:269.9mm'));
  for (const size of ['L', 'XL']) {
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
