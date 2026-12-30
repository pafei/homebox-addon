'use strict';

// Prüft einen entpackten Homebox-Export (Sammlung exportieren) mit den aktuellen Regeln.
// npm run qs -- <Ordner> [Suchwort im Fund]

const fs = require('node:fs');
const path = require('node:path');
const regeln = require('../src/qs-regeln.js');
const { check } = require('../src/qs.user.js');

const [folder, search] = process.argv.slice(2);
if (!folder) {
  console.error('Aufruf: npm run qs -- <Ordner mit entpacktem Export> [Suchwort]');
  process.exit(1);
}
const read = (name) => JSON.parse(fs.readFileSync(path.join(folder, `${name}.json`), 'utf8')) || [];

const locations = new Set(read('entity_types').filter((t) => t.is_location).map((t) => t.id));
const tagNames = new Map(read('tags').map((t) => [t.id, t.name]));
const tags = new Map();
for (const { entity_id, tag_id } of read('tag_entities')) {
  tags.set(entity_id, [...(tags.get(entity_id) || []), tagNames.get(tag_id)]);
}
const photos = new Set(read('attachments').filter((a) => a.type === 'photo').map((a) => a.entity_attachments));

const entities = read('entities');
const names = new Map(entities.map((e) => [e.id, e.name]));
const items = entities
  .filter((e) => !locations.has(e.entity_type_entities) && !e.archived)
  .map((e) => ({
    id: e.id,
    name: e.name,
    description: e.description || '',
    tags: (tags.get(e.id) || []).sort(),
    hasPhoto: photos.has(e.id),
    hasLocation: Boolean(e.entity_children), // Spaltenname von Homebox für den übergeordneten Ort
    location: names.get(e.entity_children) || '',
  }));

const results = check(items, regeln);
const counts = new Map();
for (const { item, funde } of results) {
  const shown = funde.filter((f) => !search || `${f.art}: ${f.text}`.toLowerCase().includes(search.toLowerCase()));
  if (!shown.length) continue;
  console.log(`\n${item.name}`);
  if (search) console.log(`  ${item.description}`);
  for (const f of shown) {
    console.log(`  - ${f.art}: ${f.text}`);
    const group = `${f.art}: ${f.text.split(':')[0]}`;
    counts.set(group, (counts.get(group) || 0) + 1);
  }
}

console.log('\nZusammenfassung');
for (const [group, count] of [...counts].sort((a, b) => b[1] - a[1])) console.log(`${String(count).padStart(5)}  ${group}`);
console.log(`${results.length} von ${items.length} Artikeln mit Funden`);
