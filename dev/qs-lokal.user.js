// ==UserScript==
// @name         Qualitätsprüfung (lokale Entwicklung)
// @namespace    https://github.com/pafei/homebox-addon
// @version      1.3.0
// @description  Lädt die Prüfung bei jedem Seitenaufruf neu vom Entwicklungsserver (npm run dev).
// @match        https://homebox.partnerstudio.ch/*
// @match        http://localhost:7745/*
// @grant        GM_xmlhttpRequest
// @grant        GM_addElement
// @connect      127.0.0.1
// @noframes
// @run-at       document-idle
// ==/UserScript==

// Nicht @require: Tampermonkey speichert so geladene Dateien zwischen und zeigt alte Stände.
(async function () {
  'use strict';

  const load = (file) =>
    new Promise((resolve, reject) => {
      const fail = () => reject(new Error(`${file} nicht geladen. Läuft «npm run dev»?`));
      GM_xmlhttpRequest({
        method: 'GET',
        url: `http://127.0.0.1:8377/${file}?t=${Date.now()}`,
        onload: (response) => (response.status === 200 ? resolve(response.responseText) : fail()),
        onerror: fail,
      });
    });

  try {
    const sources = [await load('qs-regeln.js'), await load('qs.user.js')];
    // Die vom Server eingebundene Prüfung weicht der lokalen.
    document.getElementById('homebox-qs')?.remove();
    // Die Regeln müssen vor dem Skript da sein. Beide laufen in der Seite wie vom Server.
    for (const textContent of sources) GM_addElement('script', { textContent });
  } catch (error) {
    console.error(`Qualitätsprüfung: ${error.message}`);
  }
})();
