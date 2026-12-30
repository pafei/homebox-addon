/*
 * Prüfregeln für die Qualitätskontrolle. Hier anpassen, die Prüflogik steht in qs.user.js.
 * Ausprobieren: npm run qs -- <Ordner mit entpacktem Homebox-Export>
 *
 * Muster sind reguläre Ausdrücke, Gross-/Kleinschreibung ist egal. Geprüft werden Name und Beschreibung.
 */
(function () {
  'use strict';

  const regeln = {
    // Tags heissen <Bereich>_<Eigenschaft>. Diese Bereiche braucht jeder Artikel.
    pflicht: ['Besitzer', 'Farbe'],

    // Zusätzlich muss mindestens eine dieser Gruppen vollständig sein.
    // Je Gruppe braucht es alle Zeilen; in einer Zeile genügt einer der Bereiche.
    artikelarten: {
      Accessoire: [['Acc']],
      Kleidung: [['Grösse'], ['Kleidung', 'Lingerie']],
      Schuh: [['Schuh']],
      Technik: [['Technik']],
    },

    // Bereiche, in denen nur ein Tag sinnvoll ist.
    hoechstensEines: ['Besitzer', 'Länge'],
    // Lagerplätze mit Bedingung: enthält der Name den Text, braucht es einen Tag mit einer dieser
    // Eigenschaften (der Teil nach «_», Bereich egal).
    lagerplaetze: [
      { enthaelt: 'Ziert Oberkörper', eines: ['Top', 'BH'] },
      { enthaelt: 'Ziert Unter- und Oberkörper', eines: ['Kleid', 'Set', 'Body'] },
      { enthaelt: 'Ziert Unterkörper', eines: ['Panty', 'Hose', 'Rock'] },
    ],

    // Dieser Tag schliesst jeden anderen Tag seines Bereichs aus.
    alleine: ['Grösse_Unisize'],
    // Tags, die auf offene Arbeit hinweisen.
    offen: /^(XXX_|BesitzerXXX_)/i,

    // Beschreibungen unter dieser Länge werden gemeldet.
    mindestLaenge: 20,

    texte: [
      {
        titel: 'Beschreibt das Foto statt den Artikel',
        muster: [
          'liegt (\\S+ )?(auf|in|neben|vor)\\b',
          'häng(t|en) (an|am|auf)\\b',
          'aufgehängt',
          '(auf|an) einem (\\S+ )?(kleider|metall)?bügel',
          'platziert',
          'präsentiert',
          'holz(span)?(platte|oberfläche)',
          'hintergrund',
          'worn by|is worn',
          'wird (über|mit) .{0,40}(getragen|kombiniert)',
          'zettel|auf dem blatt|handschriftlich|informationskarte',
          '(etikett|barcode)[^.]{0,80}(sichtbar|angebracht|befestigt|zeigt|steht)',
          'auf (dem|der) (\\S+ )?(etikett|bügel|rahmen)\\b',
          'auf dem etikett',
          '(ist|sind) [^.]{0,60}sichtbar(?! verzier)',
          'eine (brille|maske) ist\\b',
        ],
      },
      {
        titel: 'Unsichere Formulierung',
        muster: ['\\bwirkt\\b', '\\bscheint\\b', 'vermutlich', 'möglicherweise', 'eventuell', 'offenbar'],
      },
      {
        titel: 'Füllfloskel',
        muster: ['(als|dient als) accessoire', 'geeignet für (kostüm|karneval)', 'für jede \\S*party', 'betont die figur'],
      },
      { titel: 'Englischer Text', muster: ['\\b(the|with|and|made of|features)\\b'] },
      { titel: '«ss» statt «ß»', muster: ['ß'] },
    ],

    // Farbwort im Namen → Tag, der dazu passen muss.
    farben: {
      schwarz: 'Farbe_Schwarz',
      weiss: 'Farbe_Weiss',
      grau: 'Farbe_Grau',
      rot: 'Farbe_Rot',
      blau: 'Farbe_Blau',
      gelb: 'Farbe_Gelb',
      braun: 'Farbe_Braun',
      pink: 'Farbe_Pink',
      silber: 'Farbe_Silber',
    },
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = regeln;
  else globalThis.homeboxQsRegeln = regeln;
})();
