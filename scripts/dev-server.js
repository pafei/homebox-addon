'use strict';

// Liefert die Skripte beim Entwickeln an Tampermonkey (Firefox kann keine file://-Dateien nachladen).
// Nur von diesem Rechner erreichbar und nur die aufgeführten Dateien.

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const PORT = 8377;
const FILES = {
  '/qs-regeln.js': 'src/qs-regeln.js',
  '/qs.user.js': 'src/qs.user.js',
  '/qs-lokal.user.js': 'dev/qs-lokal.user.js',
};

http
  .createServer((request, response) => {
    const file = FILES[request.url.split('?')[0]];
    if (!file) return response.writeHead(404).end();
    response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
    // Bei jeder Anfrage neu lesen, damit Speichern genügt.
    response.end(fs.readFileSync(path.join(__dirname, '..', file)));
  })
  .listen(PORT, '127.0.0.1', () => console.log(`Ladeskript installieren: http://127.0.0.1:${PORT}/qs-lokal.user.js`));
