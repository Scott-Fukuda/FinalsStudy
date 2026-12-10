/* store.js — library, progress and scheduling. Everything lives in
   localStorage on this device; nothing is sent anywhere. */
(function (global) {
  "use strict";

  var KEY = "slidedeck.flashcards.v1";
  var PALETTE = ["#11706b", "#a9741a", "#6b4ea8", "#a63d40", "#2d6a4f", "#1f5f8b", "#9a4a7c", "#7a6a1f"];

  function uid(prefix) {
    return (prefix || "id") + "-" + Date.now().toString(36) + "-" +
      Math.random().toString(36).slice(2, 7);
  }

  function blank() {
    return {
      version: 1,
      classes: [],
      decks: [],
      progress: {},
      settings: {
        order: "smart",
        front: "q",
        cardsPerDeck: 5,
        speak: false,
        gap: 4,
        rate: 1,
        apiKey: "",
        model: "claude-opus-5-5"
      }
    };
  }

  var state = blank();
  var listeners = [];
  var saveTimer = null;

  function load() {
    var raw = null;
    try { raw = global.localStorage.getItem(KEY); } catch (e) { raw = null; }
    if (!raw) { return; }
    try {
      var parsed = JSON.parse(raw);
      state = merge(parsed);
    } catch (e) {
      /* Keep the bad copy around rather than destroying it silently. */
      try { global.localStorage.setItem(KEY + ".broken", raw); } catch (e2) {}
      state = blank();
    }
  }

  function merge(parsed) {
    var fresh = blank();
    if (!parsed || typeof parsed !== "object") { return fresh; }
    fresh.classes = Array.isArray(parsed.classes) ? parsed.classes.filter(isClass) : [];
    fresh.decks = Array.isArray(parsed.decks) ? parsed.decks.filter(isDeck).map(fixDeck) : [];
    fresh.progress = (parsed.progress && typeof parsed.progress === "object") ? parsed.progress : {};

    /* A deck whose class is gone would be invisible and unstudiable. */
    var known = {};
    fresh.classes.forEach(function (c) { known[c.id] = 1; });
    var orphans = fresh.decks.filter(function (d) { return !known[d.classId]; });
    if (orphans.length) {
      var home = { id: uid("cl"), name: "Unsorted", color: PALETTE[0], on: true };
      fresh.classes.push(home);
      orphans.forEach(function (d) { d.classId = home.id; });
    }
    if (parsed.settings && typeof parsed.settings === "object") {
      Object.keys(fresh.settings).forEach(function (k) {
        if (parsed.settings[k] !== undefined && parsed.settings[k] !== null) {
          fresh.settings[k] = parsed.settings[k];
        }
      });
    }
    return fresh;
  }

  function isClass(c) { return c && typeof c.id === "string" && typeof c.name === "string"; }
  function isDeck(d) { return d && typeof d.id === "string" && Array.isArray(d.cards); }

  function fixDeck(d) {
    d.cards = d.cards.filter(function (c) {
      return c && typeof c.q === "string" && typeof c.a === "string" && c.q.trim() && c.a.trim();
    }).map(function (c) {
      if (!c.id) { c.id = uid("c"); }
      if (!c.kind) { c.kind = "term"; }
      return c;
    });
    if (d.on === undefined) { d.on = true; }
    return d;
  }

  function save() {
    if (saveTimer) { global.clearTimeout(saveTimer); }
    saveTimer = global.setTimeout(saveNow, 220);
  }

  function saveNow() {
    saveTimer = null;
    try {
      global.localStorage.setItem(KEY, JSON.stringify(state));
    } catch (e) {
      notifyError("This browser won't store any more data — try exporting and trimming old decks.");
    }
  }

  var errorHandler = null;
  function notifyError(msg) { if (errorHandler) { errorHandler(msg); } }

  function emit() {
    listeners.forEach(function (fn) { try { fn(state); } catch (e) {} });
  }

  function commit() { save(); emit(); }

  /* ── classes ─────────────────────────────────────────── */

  function addClass(name) {
    var c = {
      id: uid("cl"),
      name: (name || "New class").trim() || "New class",
      color: PALETTE[state.classes.length % PALETTE.length],
      on: true
    };
    state.classes.push(c);
    commit();
    return c;
  }

  function findClass(id) {
    for (var i = 0; i < state.classes.length; i++) {
      if (state.classes[i].id === id) { return state.classes[i]; }
    }
    return null;
  }

  /* Match on name, case- and space-insensitively; make it if it's new. */
  function classByName(name) {
    var want = String(name || "").trim().toLowerCase();
    if (!want) { return null; }
    for (var i = 0; i < state.classes.length; i++) {
      if (state.classes[i].name.trim().toLowerCase() === want) { return state.classes[i]; }
    }
    return addClass(name);
  }

  function renameClass(id, name) {
    var c = findClass(id);
    if (!c) { return; }
    c.name = String(name || "").trim() || c.name;
    commit();
  }

  function setClassOn(id, on) {
    var c = findClass(id);
    if (!c) { return; }
    c.on = !!on;
    commit();
  }

  function cycleClassColor(id) {
    var c = findClass(id);
    if (!c) { return; }
    var i = PALETTE.indexOf(c.color);
    c.color = PALETTE[(i + 1) % PALETTE.length];
    commit();
  }

  function removeClass(id) {
    state.decks.filter(function (d) { return d.classId === id; })
      .forEach(function (d) { dropProgressFor(d); });
    state.decks = state.decks.filter(function (d) { return d.classId !== id; });
    state.classes = state.classes.filter(function (c) { return c.id !== id; });
    commit();
  }

  /* ── cards ───────────────────────────────────────────── */

  var KINDS = { term: 1, concept: 1, idea: 1 };

  function oneLine(v) {
    return String(v == null ? "" : v).replace(/\s+/g, " ").trim();
  }

  /* Keep paragraph breaks in the expanded answer, drop the rest. */
  function block(v) {
    return String(v == null ? "" : v)
      .replace(/\r\n/g, "\n")
      .replace(/[ \t]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  /* Accepts both this app's own field names and the plain ones a model is
     asked for in FORMAT.md, so a hand-written file imports as-is. */
  function normCard(c) {
    if (!c || typeof c !== "object") { return null; }
    var q = oneLine(c.q || c.term || c.front || c.question || c.prompt);
    var a = oneLine(c.a || c.answer || c.answer_short || c.answerShort || c.back);
    if (!q || !a) { return null; }
    var more = block(
      c.more || c.answer_expanded || c.answerExpanded || c.expanded ||
      c.context || c.detail || c.explanation || ""
    );
    var kind = oneLine(c.kind).toLowerCase();
    return {
      id: uid("c"),
      q: q.slice(0, 400),
      a: a.slice(0, 1200),
      more: more.slice(0, 4000),
      kind: KINDS[kind] ? kind : "term"
    };
  }

  function normCards(list) {
    var out = [];
    (list || []).forEach(function (c) {
      var card = normCard(c);
      if (card) { out.push(card); }
    });
    return out;
  }

  /* ── decks ───────────────────────────────────────────── */

  function addDeck(classId, title, cards, source) {
    var deck = {
      id: uid("dk"),
      classId: classId,
      title: String(title || "Untitled deck").trim() || "Untitled deck",
      source: source || "",
      created: Date.now(),
      on: true,
      cards: normCards(cards)
    };
    state.decks.push(deck);
    commit();
    return deck;
  }

  function findDeck(id) {
    for (var i = 0; i < state.decks.length; i++) {
      if (state.decks[i].id === id) { return state.decks[i]; }
    }
    return null;
  }

  function decksOf(classId) {
    return state.decks.filter(function (d) { return d.classId === classId; });
  }

  function renameDeck(id, title) {
    var d = findDeck(id);
    if (!d) { return; }
    d.title = String(title || "").trim() || d.title;
    commit();
  }

  function setDeckOn(id, on) {
    var d = findDeck(id);
    if (!d) { return; }
    d.on = !!on;
    commit();
  }

  function moveDeck(id, classId) {
    var d = findDeck(id);
    if (!d || !findClass(classId)) { return; }
    d.classId = classId;
    commit();
  }

  function dropProgressFor(deck) {
    deck.cards.forEach(function (c) { delete state.progress[c.id]; });
  }

  function removeDeck(id) {
    var d = findDeck(id);
    if (d) { dropProgressFor(d); }
    state.decks = state.decks.filter(function (x) { return x.id !== id; });
    commit();
  }

  function updateCard(cardId, q, a, more) {
    for (var i = 0; i < state.decks.length; i++) {
      var cards = state.decks[i].cards;
      for (var j = 0; j < cards.length; j++) {
        if (cards[j].id === cardId) {
          if (typeof q === "string" && q.trim()) { cards[j].q = q.trim(); }
          if (typeof a === "string" && a.trim()) { cards[j].a = a.trim(); }
          /* The expanded answer is optional, so an empty string clears it. */
          if (typeof more === "string") { cards[j].more = block(more).slice(0, 4000); }
          commit();
          return true;
        }
      }
    }
    return false;
  }

  function deckOfCard(cardId) {
    for (var i = 0; i < state.decks.length; i++) {
      for (var j = 0; j < state.decks[i].cards.length; j++) {
        if (state.decks[i].cards[j].id === cardId) { return state.decks[i]; }
      }
    }
    return null;
  }

  /* ── progress ────────────────────────────────────────── */

  var MAX_BOX = 5;

  function progressOf(cardId) {
    return state.progress[cardId] || { box: 0, seen: 0, right: 0, wrong: 0, last: 0 };
  }

  function grade(cardId, correct) {
    var p = state.progress[cardId];
    if (!p) { p = { box: 0, seen: 0, right: 0, wrong: 0, last: 0 }; }
    p.seen += 1;
    if (correct) {
      p.right += 1;
      p.box = Math.min(MAX_BOX, p.box + 1);
    } else {
      p.wrong += 1;
      p.box = 0;
    }
    p.last = Date.now();
    state.progress[cardId] = p;
    commit();
    return p;
  }

  /* Wipe every card in the library: decks and all progress go with them,
     but the classes stay so the structure survives a fresh start. */
  function removeAllCards() {
    var removed = 0;
    state.decks.forEach(function (d) { removed += d.cards.length; });
    state.decks = [];
    state.progress = {};
    commit();
    return removed;
  }

  function resetProgress() {
    state.progress = {};
    commit();
  }

  /* ── the study queue ─────────────────────────────────── */

  function activeCards() {
    var out = [];
    var onClasses = {};
    state.classes.forEach(function (c) { if (c.on) { onClasses[c.id] = c; } });
    state.decks.forEach(function (d) {
      if (!d.on) { return; }
      var cl = onClasses[d.classId];
      if (!cl) { return; }
      d.cards.forEach(function (c) {
        out.push({ card: c, deck: d, cls: cl });
      });
    });
    return out;
  }

  /* Weighted shuffle: a card you've never seen, or keep missing, floats
     to the front, but the order still varies run to run so you don't
     memorise the sequence instead of the material. */
  function buildQueue() {
    var items = activeCards();
    var order = state.settings.order;

    if (order === "sequential") { return items; }

    if (order === "shuffle") {
      return shuffle(items);
    }

    var now = Date.now();
    var scored = items.map(function (it) {
      var p = progressOf(it.card.id);
      var weight = (MAX_BOX + 1 - p.box) * 2;
      if (p.seen === 0) { weight += 6; }
      if (p.wrong > p.right) { weight += 3; }
      var restDays = p.last ? (now - p.last) / 86400000 : 99;
      weight += Math.min(4, restDays);
      return { it: it, key: Math.random() * weight };
    });
    scored.sort(function (a, b) { return b.key - a.key; });
    return scored.map(function (s) { return s.it; });
  }

  function shuffle(arr) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  function stats() {
    var items = activeCards();
    var learned = 0;
    items.forEach(function (it) {
      if (progressOf(it.card.id).box >= 3) { learned += 1; }
    });
    var totalCards = 0;
    state.decks.forEach(function (d) { totalCards += d.cards.length; });
    return {
      active: items.length,
      learned: learned,
      decks: state.decks.length,
      classes: state.classes.length,
      cards: totalCards
    };
  }

  function deckStats(deck) {
    var learned = 0;
    deck.cards.forEach(function (c) {
      if (progressOf(c.id).box >= 3) { learned += 1; }
    });
    return { learned: learned, total: deck.cards.length };
  }

  /* ── settings ────────────────────────────────────────── */

  function setSetting(key, value) {
    state.settings[key] = value;
    commit();
  }

  /* ── import / export ─────────────────────────────────── */

  function exportAll() {
    return JSON.stringify({
      app: "slide-deck-flashcards",
      version: 1,
      exported: new Date().toISOString(),
      classes: state.classes,
      decks: state.decks,
      progress: state.progress
    }, null, 2);
  }

  /* Accepts a full export, a single deck, a bare array of cards, or a
     list of decks. Returns a short account of what came in. */
  /* A flat list of rows — one per card, each naming its own course and
     lecture — is the shape FORMAT.md asks a model for. Group it into
     classes and decks, keeping the order the rows arrived in. */
  function looksLikeRow(r) {
    if (!r || typeof r !== "object" || Array.isArray(r.cards)) { return false; }
    var hasFront = r.term || r.q || r.question || r.front || r.prompt;
    var hasBack = r.answer || r.a || r.answer_short || r.answerShort || r.back;
    var hasPlace = r.course || r.lecture || r.deck || r["class"] || r.className;
    return !!(hasFront && hasBack && hasPlace);
  }

  function anyRows(list) {
    if (!Array.isArray(list)) { return false; }
    for (var i = 0; i < list.length; i++) {
      if (looksLikeRow(list[i])) { return true; }
    }
    return false;
  }

  function importRows(list, added) {
    var order = [];
    var seen = {};

    list.forEach(function (r) {
      if (!normCard(r)) { return; }
      var course = oneLine(r.course || r["class"] || r.className || r.subject) || "Imported";
      var lecture = oneLine(r.lecture || r.deck || r.title || r.topic) || "Imported deck";
      var key = course.toLowerCase() + "\u0000" + lecture.toLowerCase();
      if (!seen[key]) {
        seen[key] = { course: course, lecture: lecture, cards: [] };
        order.push(seen[key]);
      }
      seen[key].cards.push(r);
    });

    order.forEach(function (g) {
      var before = state.classes.length;
      var cl = classByName(g.course);
      if (state.classes.length > before) { added.classes += 1; }
      var deck = addDeckQuiet(cl.id, g.lecture, g.cards, "");
      added.decks += 1;
      added.cards += deck.cards.length;
    });

    return added;
  }

  function importJSON(text) {
    var data = JSON.parse(text);
    var added = { classes: 0, decks: 0, cards: 0 };

    var rows = Array.isArray(data) ? data
      : (data && Array.isArray(data.cards) ? data.cards : null);
    if (anyRows(rows)) {
      added = importRows(rows, added);
      commit();
      return added;
    }

    if (Array.isArray(data)) {
      if (data.length && data[0] && (data[0].cards || data[0].title)) {
        data.forEach(function (d) { added = addOne(d, added); });
        commit();
        return added;
      }
      added = addOne({ title: "Imported cards", cards: data }, added);
      commit();
      return added;
    }

    if (data && Array.isArray(data.decks) && data.app === "slide-deck-flashcards") {
      var idMap = {};
      (data.classes || []).filter(isClass).forEach(function (c) {
        var existing = null;
        for (var i = 0; i < state.classes.length; i++) {
          if (state.classes[i].name.trim().toLowerCase() === c.name.trim().toLowerCase()) {
            existing = state.classes[i];
          }
        }
        if (existing) {
          idMap[c.id] = existing.id;
        } else {
          var fresh = { id: uid("cl"), name: c.name, color: c.color || PALETTE[0], on: c.on !== false };
          state.classes.push(fresh);
          idMap[c.id] = fresh.id;
          added.classes += 1;
        }
      });
      data.decks.filter(isDeck).forEach(function (d) {
        var cid = idMap[d.classId] || (state.classes[0] && state.classes[0].id);
        if (!cid) { cid = addClass("Imported").id; }
        var deck = addDeckQuiet(cid, d.title, d.cards, d.source);
        added.decks += 1;
        added.cards += deck.cards.length;
      });
      if (data.progress && typeof data.progress === "object") {
        /* Progress keys are card ids, which are regenerated on import,
           so only merge where the id still lines up (a restore of this
           same library). */
        Object.keys(data.progress).forEach(function (k) {
          if (!state.progress[k]) { state.progress[k] = data.progress[k]; }
        });
      }
      commit();
      return added;
    }

    if (data && Array.isArray(data.cards)) {
      added = addOne(data, added);
      commit();
      return added;
    }

    throw new Error("That JSON doesn't hold any cards I recognise.");
  }

  function addOne(d, added) {
    var cards = d.cards || [];
    if (!normCards(cards).length) { return added; }
    var className = d["class"] || d.className || "Imported";
    var before = state.classes.length;
    var cl = classByName(className);
    if (state.classes.length > before) { added.classes += 1; }
    var deck = addDeckQuiet(cl.id, d.title || "Imported deck", cards, d.source);
    added.decks += 1;
    added.cards += deck.cards.length;
    return added;
  }

  function addDeckQuiet(classId, title, cards, source) {
    var deck = {
      id: uid("dk"),
      classId: classId,
      title: String(title || "Untitled deck").trim() || "Untitled deck",
      source: source || "",
      created: Date.now(),
      on: true,
      cards: normCards(cards)
    };
    state.decks.push(deck);
    return deck;
  }

  load();

  global.Store = {
    get state() { return state; },
    uid: uid,
    palette: PALETTE,
    subscribe: function (fn) { listeners.push(fn); return function () {
      listeners = listeners.filter(function (f) { return f !== fn; });
    }; },
    onError: function (fn) { errorHandler = fn; },
    saveNow: saveNow,
    addClass: addClass,
    findClass: findClass,
    classByName: classByName,
    renameClass: renameClass,
    setClassOn: setClassOn,
    cycleClassColor: cycleClassColor,
    removeClass: removeClass,
    addDeck: addDeck,
    findDeck: findDeck,
    decksOf: decksOf,
    renameDeck: renameDeck,
    setDeckOn: setDeckOn,
    moveDeck: moveDeck,
    removeDeck: removeDeck,
    removeAllCards: removeAllCards,
    updateCard: updateCard,
    deckOfCard: deckOfCard,
    progressOf: progressOf,
    grade: grade,
    resetProgress: resetProgress,
    buildQueue: buildQueue,
    activeCards: activeCards,
    stats: stats,
    deckStats: deckStats,
    setSetting: setSetting,
    exportAll: exportAll,
    importJSON: importJSON
  };
})(window);
