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
  assert.deepEqual(core.dimensions('M', 'short'), [180, 120]);
  assert.deepEqual(core.dimensions('M', 'short', { M: { short: [999, ''] } }), [270, 120]);
});

test('Bilder: ohne Auswahl die ersten mit Foto, sonst die gewählten', () => {
  const items = [{ id: '1' }, { id: '2', imageId: 'x' }, { id: '3', thumbnailId: 'y' }, { id: '4', imageId: 'z' }];
  const ids = (picks, limit) => core.selectTiles(items, picks, limit).map((i) => i.id);
  assert.deepEqual(ids(null, 2), ['2', '3']);
  assert.deepEqual(ids(['4', 'gelöscht', '1', '2'], 3), ['4', '2']);
  assert.deepEqual(ids([], 3), []);
  assert.equal(core.tileLimit('S'), 3);
  assert.equal(core.tileLimit('M'), 4);
});

test('Druckliste ergibt je Box kurze und lange Etiketten', () => {
  const boxes = core.toBoxes([{ id: 'a', name: 'Box_1_XS' }, { id: 'b', name: 'Box_2_M' }]);
  const labels = core.expandLabels(boxes, { b: { short: 2, long: 0 }, a: { short: 1, long: 1 } });
  assert.deepEqual(
    labels.map((l) => [l.box.id, l.side, l.width]),
    [['a', 'short', 120], ['a', 'long', 180], ['b', 'short', 180], ['b', 'short', 180]],
  );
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
    for (const side of ['short', 'long']) {
      const [width, height] = profile[side];
      assert.ok(width + 2 * core.BLEED <= core.PAGE.width, `${size} ${side} Breite`);
      assert.ok(height + 2 * core.BLEED + 10 <= core.PAGE.height, `${size} ${side} Höhe`);
    }
  }
});

test('gespeicherter Zustand wird bereinigt', () => {
  assert.deepEqual(core.normalizeState('kaputt'), { queue: {}, dimensions: {}, ruler: false });
  const state = core.normalizeState({ queue: { a: { short: 9, picks: ['x', 5] }, b: null } });
  assert.deepEqual(state.queue, { a: { short: 4, long: 1, picks: ['x'] } });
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
