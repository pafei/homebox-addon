'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const regeln = require('../src/qs-regeln.js');
const { check, ohneBesitzer, fromApi, eszettUpdate, tagUpdate, compareTags, photosOf, textUpdate, selectRows } = require('../src/qs.user.js');

const item = (over = {}) => ({
  id: '1',
  name: 'Rock',
  description: 'Schwarzer Rock aus geripptem Stoff.',
  tags: ['Besitzer_Marcel', 'Farbe_Schwarz', 'Grösse_S', 'Kleidung_Rock'],
  hasPhoto: true,
  hasLocation: true,
  ...over,
});
const funde = (over) => (check([item(over)], regeln)[0]?.funde || []).map((f) => `${f.art}: ${f.text}`);
const tags = (...list) => funde({ tags: ['Besitzer_Marcel', 'Farbe_Schwarz', ...list] });

test('ein vollständiger Artikel hat keine Funde', () => {
  assert.deepEqual(funde(), []);
  assert.deepEqual(tags('Acc_Brille'), []);
  assert.deepEqual(tags('Schuh_37'), []);
  assert.deepEqual(tags('Technik_Stativ'), []);
  assert.deepEqual(tags('Grösse_S', 'Lingerie_BH'), []);
});

test('fehlende Pflicht-Tags werden gemeldet', () => {
  assert.deepEqual(funde({ tags: ['BesitzerXXX_zu_bestimmen', 'Acc_Brille'] }), [
    'Tag fehlt: Besitzer_',
    'Tag fehlt: Farbe_',
    'Offen: BesitzerXXX_zu_bestimmen',
  ]);
  assert.deepEqual(tags('Kleidung_Rock'), ['Tag fehlt: Grösse_']);
  assert.deepEqual(tags('Grösse_S'), ['Tag fehlt: Kleidung_ oder Lingerie_']);
  assert.match(tags()[0], /^Tag fehlt: Art:/);
});

test('widersprüchliche Tags werden gemeldet', () => {
  assert.deepEqual(tags('Acc_Brille', 'Technik_Stativ'), ['Widerspruch: Mehrere Artikelarten: Accessoire, Technik']);
  assert.deepEqual(tags('Acc_Brille', 'Länge_Kurz', 'Länge_Lang'), ['Widerspruch: Länge_Kurz und Länge_Lang']);
  assert.deepEqual(tags('Acc_Brille', 'Grösse_Unisize', 'Grösse_M'), ['Widerspruch: Grösse_Unisize und Grösse_M']);
});

test('Name und Tags müssen bei Grösse und Farbe zusammenpassen', () => {
  assert.deepEqual(funde({ name: 'Rock, Grösse M' }), ['Widerspruch: Name nennt Grösse M, Tag Grösse_S']);
  assert.deepEqual(funde({ name: 'Rock, Grösse XS/S' }), []);
  assert.deepEqual(funde({ name: 'Roter Rock' }), ['Widerspruch: Name nennt rot, Tag Farbe_Schwarz']);
  assert.deepEqual(funde({ name: 'Rotlicht-Rock' }), []);
  assert.deepEqual(funde({ name: 'Weisse Bluse' }), ['Widerspruch: Name nennt weiss, Tag Farbe_Schwarz']);
});

test('typische KI-Formulierungen werden gefunden', () => {
  for (const text of [
    'Schwarzer Rock, hängt an einem Kleiderbügel.',
    'Die Shorts sind an einem Holzkleiderbügel aufgehängt.',
    'Sie liegt auf einer Holzspanplatte.',
    'Black mini skirt, worn by a model.',
    'Die Grösse S ist im Text auf dem Blatt angegeben.',
    'Material wirkt wie Baumwolle.',
    'Weißer Rock mit Spitze am Saum.',
  ]) {
    assert.ok(funde({ description: text }).some((f) => f.startsWith('Text:')), text);
  }
  assert.deepEqual(funde({ description: 'Schwarze Leggings mit sichtbaren Nähten.' }), []);
});

test('fehlende Angaben und doppelte Namen', () => {
  assert.deepEqual(funde({ description: '', hasPhoto: false, hasLocation: false }), [
    'Text: Beschreibung fehlt',
    'Fehlt: Kein Foto',
    'Fehlt: Kein Lagerort',
  ]);
  assert.equal(check([item(), item({ id: '2' })], regeln)[0].funde[0].text, 'Name kommt 2× vor');
});

test('API-Antwort wird übersetzt', () => {
  const result = fromApi({ id: 'a', name: 'n', description: '', tags: [{ name: 'Farbe_Rot' }], parent: { id: 'b' } });
  assert.deepEqual(result.tags, ['Farbe_Rot']);
  assert.equal(result.hasLocation, true);
  assert.equal(result.hasPhoto, false);
});

test('ß ersetzen ändert nur Name und Beschreibung und behält alle Verknüpfungen', () => {
  const entity = {
    id: 'a', name: 'Grosse Maße', description: 'weiß, groß', notes: 'Fuß', locationId: 'l',
    parent: { id: 'p' }, entityType: { id: 't' }, tags: [{ id: 'x' }], fields: [{ id: 'f' }],
  };
  assert.deepEqual(eszettUpdate(entity), {
    ...entity, name: 'Grosse Masse', description: 'weiss, gross', parentId: 'p', entityTypeId: 't', tagIds: ['x'],
  });
});

test('Besitzer-Warnungen lassen sich ausblenden, Widersprüche bleiben', () => {
  const offen = item({ tags: ['BesitzerXXX_zu_bestimmen', 'Acc_Brille', 'Farbe_Schwarz'] });
  assert.deepEqual(ohneBesitzer(check([offen], regeln)), []);
  const doppelt = item({ tags: ['Besitzer_Marcel', 'Besitzer_Patrick', 'Acc_Brille', 'Farbe_Schwarz'] });
  assert.equal(ohneBesitzer(check([doppelt], regeln))[0].funde[0].art, 'Widerspruch');
});

test('Tags hinzufügen und entfernen behält die übrigen Felder', () => {
  const entity = {
    name: 'n', notes: 'x', parent: { id: 'p' }, entityType: { id: 't' },
    tags: [{ id: '1', name: 'BesitzerXXX_zu_bestimmen' }, { id: '2', name: 'XXX_Defekt' }],
  };
  const added = tagUpdate(entity, { add: { id: '3', name: 'Besitzer_Marcel' } });
  assert.deepEqual(added.tagIds, ['2', '3']);
  assert.equal(added.notes, 'x');
  assert.equal(added.parentId, 'p');
  assert.deepEqual(tagUpdate(entity, { remove: 'XXX_Defekt' }).tagIds, ['1']);
});

test('Grössen stehen in Kleidergrössen-Reihenfolge', () => {
  const names = ['Grösse_L', 'Grösse_XS', 'Grösse_M', 'Grösse_S'].map((name) => ({ name }));
  assert.deepEqual(names.sort(compareTags).map((t) => t.name), ['Grösse_XS', 'Grösse_S', 'Grösse_M', 'Grösse_L']);
});

test('fehlende Tags nennen ihre Bereiche', () => {
  const [result] = check([item({ tags: ['Besitzer_Marcel', 'Grösse_S'] })], regeln);
  assert.deepEqual(result.funde.map((f) => f.bereiche), [['Farbe'], ['Kleidung', 'Lingerie']]);
});

test('Fotos eines Artikels: Titelbild zuerst, ohne Vorschaubilder und Dokumente', () => {
  const attachments = [
    { id: 'a', type: 'photo' }, { id: 'b', type: 'thumbnail' }, { id: 'c', type: 'manual' }, { id: 'd', type: 'photo', primary: true },
  ];
  assert.deepEqual(photosOf({ attachments }).map((a) => a.id), ['d', 'a']);
});

test('Name oder Beschreibung ändern, ohne fremde Änderungen zu überschreiben', () => {
  const entity = { name: 'alt', description: 'Text', notes: 'x', tags: [{ id: '1' }] };
  const update = textUpdate(entity, 'name', 'alt', 'neu');
  assert.equal(update.name, 'neu');
  assert.equal(update.description, 'Text');
  assert.deepEqual(update.tagIds, ['1']);
  assert.throws(() => textUpdate(entity, 'description', 'früherer Text', 'neu'), /geändert/);
});

test('Filter nach Fundart und Besitzer, auf Wunsch mit fehlerfreien Artikeln', () => {
  const gut = item({ id: 'gut', name: 'A' });
  const offen = item({ id: 'offen', name: 'B', tags: ['BesitzerXXX_zu_bestimmen', 'Acc_Brille', 'Farbe_Rot'] });
  const items = [gut, offen];
  const results = check(items, regeln);
  const ids = (art, besitzer) => selectRows(items, results, art, besitzer).map((r) => r.item.id);
  assert.deepEqual(ids('', ''), ['offen']);
  assert.deepEqual(ids('*', ''), ['gut', 'offen']);
  assert.deepEqual(ids('*', 'Besitzer_Marcel'), ['gut']);
  assert.deepEqual(ids('', 'BesitzerXXX_zu_bestimmen'), ['offen']);
  assert.deepEqual(ids('Text', ''), []);
});

test('gleich benannte Artikel stehen untereinander, auch gegen den Filter', () => {
  const a = item({ id: 'a', name: 'Body', tags: [] });
  const b = item({ id: 'b', name: 'Zelt', tags: [] });
  const c = item({ id: 'c', name: 'body ' });
  const items = [a, b, c];
  const results = check(items, regeln);
  const rows = (besitzer) => selectRows(items, results, '', besitzer).map((r) => [r.item.id, Boolean(r.twin)]);
  assert.deepEqual(rows(''), [['a', false], ['c', true], ['b', false]]);
  assert.deepEqual(rows('Besitzer_Marcel'), [['c', false], ['a', true]]);
});

test('Lagerplätze mit Bedingung verlangen passende Tags', () => {
  const at = (location, ...extra) =>
    funde({ location, tags: ['Besitzer_Marcel', 'Farbe_Schwarz', 'Grösse_S', ...extra] }).filter((f) => f.includes('Lagerplatz'));
  const oben = 'Ziert Oberkörper (bis zu Taille)';
  assert.deepEqual(at(oben, 'Kleidung_Rock'), [`Tag fehlt: _Top oder _BH (Lagerplatz «${oben}»)`]);
  assert.deepEqual(at(oben, 'Lingerie_BH'), []);
  assert.deepEqual(at('Ziert Unter- und Oberkörper (ohne Kleider)', 'Kleidung_Body'), []);
  assert.equal(at('Ziert Unter- und Oberkörper (ohne Kleider)', 'Kleidung_Top').length, 1);
  assert.deepEqual(at('Ziert Unterkörper (Taille abwärts)', 'Lingerie_Panty'), []);
  assert.equal(at('Ziert Unterkörper (Taille abwärts)', 'Kleidung_Top').length, 1);
  assert.deepEqual(at('Box_42_S', 'Kleidung_Top'), []);
});
