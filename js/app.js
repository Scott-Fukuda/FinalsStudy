/* app.js — the interface. */
(function (global) {
  "use strict";

  var doc = global.document;
  var $ = function (id) { return doc.getElementById(id); };

  /* ───────────────────────── small helpers ───────────────────────── */

  var toastTimer = null;
  function toast(msg) {
    var t = $("toast");
    t.textContent = msg;
    t.hidden = false;
    if (toastTimer) { global.clearTimeout(toastTimer); }
    toastTimer = global.setTimeout(function () { t.hidden = true; }, 2600);
  }

  function setStatus(el, msg, kind) {
    el.textContent = msg || "";
    el.className = "status" + (kind ? " " + kind : "");
  }

  function plural(n, one, many) {
    return n + " " + (n === 1 ? one : (many || one + "s"));
  }

  function typing() {
    var a = doc.activeElement;
    if (!a) { return false; }
    var tag = a.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || a.isContentEditable;
  }

  function download(name, text, type) {
    var blob = new global.Blob([text], { type: type || "application/json" });
    var url = global.URL.createObjectURL(blob);
    var a = doc.createElement("a");
    a.href = url;
    a.download = name;
    doc.body.appendChild(a);
    a.click();
    doc.body.removeChild(a);
    global.setTimeout(function () { global.URL.revokeObjectURL(url); }, 1500);
  }

  /* ───────────────────────── first run ───────────────────────── */

  function seedIfEmpty() {
    if (Store.state.classes.length || Store.state.decks.length) { return; }
    var cl = Store.addClass("Sample class");
    Store.addDeck(cl.id, "How this app works", [
      { q: "How do I get my own slides in here?",
        a: "Open Add, pick a class, then drop the .pptx or .pdf in — or paste the slide text. The app writes about five cards per deck, you check them over, and you save.",
        kind: "concept" },
      { q: "What does \"Again\" do to a card?",
        a: "It sends the card back to the start of the pile. \"Got it\" moves it up a level, and cards at low levels come round sooner.",
        kind: "concept" },
      { q: "What does hands-free mode do?",
        a: "It reads each question out, pauses so you can answer in your head, then reads the answer and moves on. It's built for walking.",
        kind: "idea" },
      { q: "How do I study only one class?",
        a: "Open Classes and switch the others off. Only cards from classes and decks that are switched on go into the queue.",
        kind: "concept" },
      { q: "Where are my cards stored?",
        a: "In this browser on this device, and nowhere else. Export from Settings to keep a copy or move them to another device.",
        kind: "idea" }
    ], "built in");
    Store.saveNow();
  }

  /* ───────────────────────── routing ───────────────────────── */

  var VIEWS = ["study", "add", "classes"];
  var current = "study";

  function go(name, skipHash) {
    if (VIEWS.indexOf(name) < 0) { name = "study"; }
    current = name;
    VIEWS.forEach(function (v) {
      $("view-" + v).hidden = (v !== name);
    });
    Array.prototype.forEach.call(doc.querySelectorAll(".tab"), function (t) {
      var on = t.getAttribute("data-goto") === name;
      t.classList.toggle("is-on", on);
      if (on) { t.setAttribute("aria-current", "page"); } else { t.removeAttribute("aria-current"); }
    });
    if (!skipHash) {
      try { global.history.replaceState(null, "", "#" + name); } catch (e) { global.location.hash = name; }
    }
    if (name !== "study") { stopHandsFree(); speechCancel(); }
    if (name === "classes") { renderClasses(); }
    if (name === "add") { refreshClassPicker(); refreshEngineLabel(); }
  }

  /* ───────────────────────── speech ───────────────────────── */

  var synth = global.speechSynthesis || null;
  var voice = null;

  function pickVoice() {
    if (!synth) { return; }
    var all = synth.getVoices() || [];
    if (!all.length) { return; }
    var en = all.filter(function (v) { return /^en(-|_|$)/i.test(v.lang || ""); });
    var pool = en.length ? en : all;
    var local = pool.filter(function (v) { return v.localService; });
    voice = (local.length ? local : pool)[0] || null;
  }

  if (synth) {
    pickVoice();
    synth.onvoiceschanged = pickVoice;
  }

  function speechCancel() {
    if (synth) { try { synth.cancel(); } catch (e) {} }
  }

  function speak(text, done) {
    if (!synth || !text) { if (done) { done(); } return; }
    try {
      synth.cancel();
      var u = new global.SpeechSynthesisUtterance(String(text).slice(0, 600));
      if (voice) { u.voice = voice; }
      u.rate = Number(Store.state.settings.rate) || 1;
      u.lang = (voice && voice.lang) || "en-US";
      var called = false;
      function finish() { if (!called) { called = true; if (done) { done(); } } }
      u.onend = finish;
      u.onerror = finish;
      synth.speak(u);
      /* Some browsers never fire onend; fall forward on a rough estimate. */
      global.setTimeout(finish, 1200 + String(text).length * 75 / (Number(Store.state.settings.rate) || 1));
    } catch (e) {
      if (done) { done(); }
    }
  }

  /* ───────────────────────── the study session ───────────────────────── */

  var queue = [];
  var pos = 0;
  var flipped = false; moreOpen = false;
  var moreOpen = false;
  var reviewed = 0;
  var flipSide = "q";

  function rebuild(keepCount) {
    queue = Store.buildQueue();
    pos = 0;
    flipped = false; moreOpen = false;
    if (!keepCount) { reviewed = 0; }
    renderStudy();
  }

  function currentItem() { return queue[pos] || null; }

  function renderStudy() {
    var item = currentItem();
    var card = $("card");
    var empty = $("study-empty");
    var controls = $("study-controls");
    var st = Store.stats();

    $("stat-due").textContent = st.active === 1 ? "1 card on" : st.active + " cards on";

    if (!item) {
      card.hidden = true;
      controls.style.visibility = "hidden";
      empty.hidden = false;
      $("study-position").textContent = "–";
      $("study-source").textContent = "";
      $("progress-fill").style.width = "0%";
      var msg = $("study-empty-msg");
      var head = empty.querySelector("h2");
      var act = empty.querySelector("button");
      if (st.cards === 0) {
        head.textContent = "No cards yet";
        msg.innerHTML = "Paste a slide deck in <strong>Add</strong> and this fills up with flashcards.";
        act.textContent = "Add slides";
        act.setAttribute("data-goto", "add");
        act.removeAttribute("data-reshuffle");
      } else if (st.active === 0) {
        head.textContent = "Everything is switched off";
        msg.innerHTML = "You have " + plural(st.cards, "card") + " saved. Switch a class back on in <strong>Classes</strong>.";
        act.textContent = "Open Classes";
        act.setAttribute("data-goto", "classes");
        act.removeAttribute("data-reshuffle");
      } else {
        head.textContent = "That's the whole pile";
        msg.textContent = "You went through " + plural(reviewed, "card") + ". Go again whenever you like.";
        act.textContent = "Go again";
        act.setAttribute("data-goto", "study");
        act.setAttribute("data-reshuffle", "1");
      }
      return;
    }

    card.hidden = false;
    controls.style.visibility = "visible";
    empty.hidden = true;

    var front = Store.state.settings.front;
    flipSide = front === "a" ? "a" : (front === "mix" ? (hash(item.card.id) % 2 ? "a" : "q") : "q");

    var qText = flipSide === "a" ? item.card.a : item.card.q;
    var aText = flipSide === "a" ? item.card.q : item.card.a;

    $("card-q").textContent = qText;
    $("card-a").textContent = aText;

    /* The expanded answer is the card's own context, so it stays put when
       the card is being shown back-to-front. */
    var more = (item.card.more || "").trim();
    var moreBtn = $("btn-more");
    var morePanel = $("card-more");
    moreBtn.hidden = !more;
    morePanel.hidden = !more || !moreOpen;
    morePanel.textContent = moreOpen ? more : "";
    moreBtn.setAttribute("aria-expanded", moreOpen ? "true" : "false");
    moreBtn.querySelector(".more-key").nextSibling.textContent =
      moreOpen ? " Hide context" : " More context";

    var kind = $("card-kind");
    kind.textContent = flipSide === "a" ? "name it" : (item.card.kind || "term");
    kind.setAttribute("data-kind", item.card.kind || "term");

    card.classList.toggle("is-flipped", flipped);
    card.setAttribute("aria-label", (flipped ? "Answer: " + aText : "Question: " + qText) + ". Press space to flip.");

    $("study-position").textContent = (pos + 1) + " of " + queue.length;
    var p = Store.progressOf(item.card.id);
    var lvl = p.box > 0 ? " · level " + p.box + "/5" : " · new";
    $("study-source").innerHTML = "";
    var tag = doc.createElement("span");
    tag.innerHTML = "<b></b>";
    tag.querySelector("b").textContent = item.cls.name;
    tag.appendChild(doc.createTextNode(" · " + item.deck.title + lvl));
    $("study-source").appendChild(tag);

    $("progress-fill").style.width = (queue.length ? Math.round((pos / queue.length) * 100) : 0) + "%";
    $("btn-flip").textContent = flipped ? "Hide" : "Flip";
  }

  function hash(s) {
    var h = 0;
    for (var i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) & 0x7fffffff; }
    return h;
  }

  function flip() {
    if (!currentItem()) { return; }
    flipped = !flipped;
    if (!flipped) { moreOpen = false; }
    renderStudy();
    if (flipped && Store.state.settings.speak && !handsFree) {
      speak($("card-a").textContent);
    }
  }

  function toggleMore() {
    var item = currentItem();
    if (!item || !(item.card.more || "").trim()) { return; }
    /* Asking for context implies you want to see the answer. */
    if (!flipped) { flipped = true; }
    moreOpen = !moreOpen;
    renderStudy();
    if (moreOpen) { $("card-more").scrollIntoView({ block: "nearest" }); }
  }

  function grade(correct) {
    var item = currentItem();
    if (!item) { return; }
    Store.grade(item.card.id, correct);
    reviewed += 1;
    if (!correct) {
      /* Put it back a little further along, so it comes round again. */
      var again = queue.splice(pos, 1)[0];
      var at = Math.min(queue.length, pos + 7);
      queue.splice(at, 0, again);
    } else {
      pos += 1;
    }
    flipped = false; moreOpen = false;
    renderStudy();
    if (handsFree) { handsFreeStep(); }
  }

  function next() {
    if (!currentItem()) { return; }
    pos += 1;
    flipped = false; moreOpen = false;
    renderStudy();
  }

  function prev() {
    if (pos === 0) { return; }
    pos -= 1;
    flipped = false; moreOpen = false;
    renderStudy();
  }

  /* ───────────────────────── hands-free ───────────────────────── */

  var handsFree = false;
  var hfTimer = null;

  function clearHf() {
    if (hfTimer) { global.clearTimeout(hfTimer); hfTimer = null; }
  }

  function startHandsFree() {
    if (!synth) {
      toast("This browser can't read cards aloud.");
      return;
    }
    if (!currentItem()) { toast("Nothing to read — add some cards first."); return; }
    handsFree = true;
    $("btn-handsfree").setAttribute("aria-pressed", "true");
    $("btn-handsfree").lastChild.textContent = " Stop";
    handsFreeStep();
  }

  function stopHandsFree() {
    if (!handsFree) { return; }
    handsFree = false;
    clearHf();
    speechCancel();
    var b = $("btn-handsfree");
    b.setAttribute("aria-pressed", "false");
    b.lastChild.textContent = " Hands-free";
  }

  function handsFreeStep() {
    clearHf();
    if (!handsFree) { return; }
    var item = currentItem();
    if (!item) { stopHandsFree(); return; }
    flipped = false; moreOpen = false;
    renderStudy();
    var gap = Math.max(1, Number(Store.state.settings.gap) || 4) * 1000;
    speak($("card-q").textContent, function () {
      if (!handsFree) { return; }
      hfTimer = global.setTimeout(function () {
        if (!handsFree) { return; }
        flipped = true;
        renderStudy();
        speak($("card-a").textContent, function () {
          if (!handsFree) { return; }
          hfTimer = global.setTimeout(function () {
            if (!handsFree) { return; }
            pos += 1;
            if (!currentItem()) { stopHandsFree(); renderStudy(); toast("That's the whole pile."); return; }
            handsFreeStep();
          }, 1400);
        });
      }, gap);
    });
  }

  /* ───────────────────────── swipe ───────────────────────── */

  function wireSwipe() {
    var card = $("card");
    var x0 = 0, y0 = 0, dx = 0, dy = 0, active = false;

    card.addEventListener("touchstart", function (e) {
      if (e.touches.length !== 1) { return; }
      active = true;
      x0 = e.touches[0].clientX;
      y0 = e.touches[0].clientY;
      dx = dy = 0;
      card.classList.add("is-swiping");
    }, { passive: true });

    card.addEventListener("touchmove", function (e) {
      if (!active) { return; }
      dx = e.touches[0].clientX - x0;
      dy = e.touches[0].clientY - y0;
      if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 8) {
        card.style.transform = "translateX(" + (dx * 0.5) + "px) rotate(" + (dx * 0.012) + "deg)";
      }
    }, { passive: true });

    card.addEventListener("touchend", function () {
      if (!active) { return; }
      active = false;
      card.classList.remove("is-swiping");
      card.style.transform = "";
      if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy)) {
        grade(dx > 0);
      } else if (Math.abs(dx) < 10 && Math.abs(dy) < 10) {
        flip();
      }
    });
  }

  /* ───────────────────────── classes view ───────────────────────── */

  function renderClasses() {
    var wrap = $("class-list");
    wrap.textContent = "";

    if (!Store.state.classes.length) {
      var p = doc.createElement("p");
      p.className = "hint block";
      p.textContent = "No classes yet. Make one, then drop your slides onto it.";
      wrap.appendChild(p);
      return;
    }

    Store.state.classes.forEach(function (cl) {
      wrap.appendChild(classCard(cl));
    });
  }

  function classCard(cl) {
    var decks = Store.decksOf(cl.id);
    var cards = decks.reduce(function (n, d) { return n + d.cards.length; }, 0);

    var box = doc.createElement("div");
    box.className = "class-card" + (cl.on ? "" : " is-off");
    box.setAttribute("data-class", cl.id);

    var head = doc.createElement("div");
    head.className = "class-head";

    var sw = doc.createElement("button");
    sw.type = "button";
    sw.className = "swatch";
    sw.style.background = cl.color;
    sw.title = "Change colour";
    sw.setAttribute("aria-label", "Change colour for " + cl.name);
    sw.addEventListener("click", function () { Store.cycleClassColor(cl.id); renderClasses(); });

    var name = doc.createElement("input");
    name.type = "text";
    name.className = "class-name";
    name.value = cl.name;
    name.setAttribute("aria-label", "Class name");
    name.addEventListener("change", function () { Store.renameClass(cl.id, name.value); renderClasses(); });

    var count = doc.createElement("span");
    count.className = "class-count";
    count.textContent = decks.length ? plural(decks.length, "deck") + " · " + plural(cards, "card") : "empty";

    var tog = doc.createElement("button");
    tog.type = "button";
    tog.className = "switch";
    tog.setAttribute("role", "switch");
    tog.setAttribute("aria-checked", cl.on ? "true" : "false");
    tog.setAttribute("aria-label", "Study " + cl.name);
    tog.addEventListener("click", function () {
      Store.setClassOn(cl.id, !cl.on);
      renderClasses();
      rebuild();
    });

    head.appendChild(sw);
    head.appendChild(name);
    head.appendChild(count);
    head.appendChild(tog);
    box.appendChild(head);

    if (decks.length) {
      var rows = doc.createElement("div");
      rows.className = "deck-rows";
      decks.forEach(function (d) { rows.appendChild(deckRow(d, cl)); });
      box.appendChild(rows);
    }

    var foot = doc.createElement("div");
    foot.className = "class-empty";
    foot.style.display = "flex";
    foot.style.justifyContent = "space-between";
    foot.style.alignItems = "center";
    foot.style.gap = "8px";

    var note = doc.createElement("span");
    note.textContent = decks.length ? "Drop more slides onto this class" : "Drop slide files here";
    foot.appendChild(note);

    var del = doc.createElement("button");
    del.type = "button";
    del.className = "link-btn danger";
    del.textContent = "Delete class";
    del.addEventListener("click", function () {
      if (decks.length) {
        var ok = global.confirm("Delete " + cl.name + " and its " +
          plural(decks.length, "deck") + "? The cards go with it.");
        if (!ok) { return; }
      }
      Store.removeClass(cl.id);
      renderClasses();
      rebuild();
      toast("Deleted " + cl.name + ".");
    });
    foot.appendChild(del);
    box.appendChild(foot);

    /* Drop targets: a dragged deck row, or files from the desktop. */
    box.addEventListener("dragover", function (e) {
      e.preventDefault();
      box.classList.add("is-over");
    });
    box.addEventListener("dragleave", function () { box.classList.remove("is-over"); });
    box.addEventListener("drop", function (e) {
      e.preventDefault();
      e.stopPropagation();
      box.classList.remove("is-over");
      var deckId = e.dataTransfer.getData("text/deck-id");
      if (deckId) {
        var d = Store.findDeck(deckId);
        if (d && d.classId !== cl.id) {
          Store.moveDeck(deckId, cl.id);
          renderClasses();
          rebuild();
          toast("Moved " + d.title + " into " + cl.name + ".");
        }
        return;
      }
      if (e.dataTransfer.files && e.dataTransfer.files.length) {
        Extract.filesFromDrop(e.dataTransfer).then(function (files) {
          if (!files.length) { return; }
          $("add-class").value = cl.id;
          go("add");
          handleFiles(files, cl.id);
        });
      }
    });

    return box;
  }

  function deckRow(d, cl) {
    var row = doc.createElement("div");
    row.className = "deck-row" + (d.on ? "" : " is-off");
    row.draggable = true;

    var grip = doc.createElement("span");
    grip.className = "grip";
    grip.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="6" r="1.7"/><circle cx="15" cy="6" r="1.7"/><circle cx="9" cy="12" r="1.7"/><circle cx="15" cy="12" r="1.7"/><circle cx="9" cy="18" r="1.7"/><circle cx="15" cy="18" r="1.7"/></svg>';

    var name = doc.createElement("input");
    name.type = "text";
    name.className = "deck-name";
    name.value = d.title;
    name.setAttribute("aria-label", "Deck name");
    name.addEventListener("change", function () { Store.renameDeck(d.id, name.value); renderClasses(); });

    var ds = Store.deckStats(d);
    var bar = doc.createElement("span");
    bar.className = "bar-mini";
    bar.title = ds.learned + " of " + ds.total + " cards at level 3 or better";
    var fill = doc.createElement("i");
    fill.style.width = (ds.total ? Math.round(ds.learned / ds.total * 100) : 0) + "%";
    bar.appendChild(fill);

    var meta = doc.createElement("span");
    meta.className = "deck-meta";
    meta.textContent = ds.total + "";

    var more = doc.createElement("button");
    more.type = "button";
    more.className = "link-btn";
    more.textContent = "⋯";
    more.setAttribute("aria-label", "Options for " + d.title);

    var tog = doc.createElement("button");
    tog.type = "button";
    tog.className = "switch mini-switch";
    tog.setAttribute("role", "switch");
    tog.setAttribute("aria-checked", d.on ? "true" : "false");
    tog.setAttribute("aria-label", "Study " + d.title);
    tog.addEventListener("click", function () {
      Store.setDeckOn(d.id, !d.on);
      renderClasses();
      rebuild();
    });

    row.appendChild(grip);
    row.appendChild(name);
    row.appendChild(bar);
    row.appendChild(meta);
    row.appendChild(more);
    row.appendChild(tog);

    row.addEventListener("dragstart", function (e) {
      e.dataTransfer.setData("text/deck-id", d.id);
      e.dataTransfer.effectAllowed = "move";
      row.classList.add("is-dragging");
    });
    row.addEventListener("dragend", function () { row.classList.remove("is-dragging"); });

    var panel = null;
    more.addEventListener("click", function () {
      if (panel) { panel.remove(); panel = null; return; }
      panel = doc.createElement("div");
      panel.className = "class-empty";
      panel.style.display = "flex";
      panel.style.flexWrap = "wrap";
      panel.style.gap = "8px";
      panel.style.alignItems = "center";

      if (Store.state.classes.length > 1) {
        var lab = doc.createElement("span");
        lab.textContent = "Move to";
        var sel = doc.createElement("select");
        sel.style.width = "auto";
        sel.style.padding = "4px 28px 4px 9px";
        sel.style.fontSize = ".8rem";
        Store.state.classes.forEach(function (c) {
          var o = doc.createElement("option");
          o.value = c.id;
          o.textContent = c.name;
          if (c.id === d.classId) { o.selected = true; }
          sel.appendChild(o);
        });
        sel.addEventListener("change", function () {
          Store.moveDeck(d.id, sel.value);
          renderClasses();
          rebuild();
          toast("Moved " + d.title + ".");
        });
        panel.appendChild(lab);
        panel.appendChild(sel);
      }

      var del = doc.createElement("button");
      del.type = "button";
      del.className = "link-btn danger";
      del.textContent = "Delete deck";
      del.addEventListener("click", function () {
        Store.removeDeck(d.id);
        renderClasses();
        rebuild();
        toast("Deleted " + d.title + ".");
      });
      panel.appendChild(del);
      row.parentNode.insertBefore(panel, row.nextSibling);
    });

    return row;
  }

  /* ───────────────────────── add view ───────────────────────── */

  var pending = [];   /* decks waiting to be saved */

  function refreshClassPicker() {
    var sel = $("add-class");
    var keep = sel.value;
    sel.textContent = "";
    Store.state.classes.forEach(function (c) {
      var o = doc.createElement("option");
      o.value = c.id;
      o.textContent = c.name + (c.on ? "" : " (off)");
      sel.appendChild(o);
    });
    if (!Store.state.classes.length) {
      var o2 = doc.createElement("option");
      o2.value = "";
      o2.textContent = "— make a class first —";
      sel.appendChild(o2);
    }
    if (keep && Store.findClass(keep)) { sel.value = keep; }
  }

  function refreshEngineLabel() {
    var key = (Store.state.settings.apiKey || "").trim();
    $("engine-label").textContent = key
      ? "written by Claude"
      : "pulled from the slides on this device";
  }

  function classIdForAdd() {
    var sel = $("add-class");
    if (sel.value && Store.findClass(sel.value)) { return sel.value; }
    if (Store.state.classes.length) { return Store.state.classes[0].id; }
    var c = Store.addClass("My class");
    refreshClassPicker();
    $("add-class").value = c.id;
    return c.id;
  }

  function makeFromPaste() {
    var text = $("paste-text").value;
    if (!Extract.tidy(text)) {
      setStatus($("add-status"), "Paste some slide text first, or drop a file above.", "err");
      return;
    }
    var title = $("paste-title").value.trim() || "Pasted deck";
    var classId = classIdForAdd();
    runGeneration([{ title: title, text: text, classId: classId, source: "pasted" }]);
  }

  function handleFiles(files, classId) {
    var usable = files.filter(function (f) { return f && f.size >= 0 && !/^\./.test(f.name); });
    if (!usable.length) { return; }
    if (usable.length > 40) {
      usable = usable.slice(0, 40);
      toast("Taking the first 40 files.");
    }
    var cid = classId || classIdForAdd();
    var status = $("add-status");
    setStatus(status, "Reading " + plural(usable.length, "file") + "…", "busy");

    var jobs = [];
    var problems = [];

    function readNext(i) {
      if (i >= usable.length) { return Promise.resolve(); }
      var f = usable[i];
      setStatus(status, "Reading " + f.name + " (" + (i + 1) + "/" + usable.length + ")…", "busy");
      return Extract.fromFile(f).then(function (text) {
        if (Extract.tidy(text).split(/\s+/).length < 12) {
          problems.push(f.name + " had almost no text in it.");
        } else {
          jobs.push({
            title: Extract.titleFor(f.name),
            text: text,
            classId: cid,
            source: f.name
          });
        }
      }, function (err) {
        problems.push(err && err.message ? err.message : ("Couldn't read " + f.name + "."));
      }).then(function () { return readNext(i + 1); });
    }

    readNext(0).then(function () {
      if (problems.length) {
        setStatus(status, problems.join(" "), jobs.length ? "" : "err");
      }
      if (!jobs.length) {
        if (!problems.length) { setStatus(status, "Nothing readable in those files.", "err"); }
        return;
      }
      runGeneration(jobs, problems);
    });
  }

  function runGeneration(jobs, problems) {
    var status = $("add-status");
    var want = Math.max(1, Math.min(40, parseInt($("cards-per-deck").value, 10) || 5));
    Store.setSetting("cardsPerDeck", want);
    var key = (Store.state.settings.apiKey || "").trim();
    var model = Store.state.settings.model;
    var notes = (problems || []).slice();

    $("btn-make").disabled = true;
    pending = [];

    function step(i) {
      if (i >= jobs.length) { return Promise.resolve(); }
      var job = jobs[i];
      var label = jobs.length > 1 ? (" (" + (i + 1) + "/" + jobs.length + ")") : "";
      setStatus(status, "Writing cards for " + job.title + label + "…", "busy");

      return Generate.makeCards({
        text: job.text,
        want: want,
        title: job.title,
        apiKey: key,
        model: model,
        onNote: function (m) { setStatus(status, m, "busy"); }
      }).then(function (res) {
        if (res.note) { notes.push(res.note); }
        if (!res.cards.length) {
          notes.push("Couldn't find anything card-shaped in " + job.title + ".");
        } else {
          pending.push({
            title: job.title,
            classId: job.classId,
            source: job.source,
            cards: res.cards,
            engine: res.engine
          });
        }
      }, function (err) {
        notes.push((err && err.message) ? err.message : ("Couldn't make cards for " + job.title + "."));
      }).then(function () { return step(i + 1); });
    }

    step(0).then(function () {
      $("btn-make").disabled = false;
      var total = pending.reduce(function (n, d) { return n + d.cards.length; }, 0);
      if (!total) {
        setStatus(status, notes.length ? notes.join(" ") : "No cards came out of that. Try pasting more of the slide text.", "err");
        $("review").hidden = true;
        return;
      }
      var engines = {};
      pending.forEach(function (p) { engines[p.engine] = 1; });
      var by = engines.claude ? "Claude wrote" : "Pulled";
      setStatus(status, by + " " + plural(total, "card") + " from " +
        plural(pending.length, "deck") + ". " + notes.join(" "), notes.length ? "" : "ok");
      renderReview();
    });
  }

  function renderReview() {
    var list = $("review-list");
    list.textContent = "";
    var total = 0;

    pending.forEach(function (deck, di) {
      if (pending.length > 1 || deck.title) {
        var h = doc.createElement("h4");
        h.style.margin = "14px 0 6px";
        h.style.fontSize = ".9rem";
        h.textContent = deck.title;
        var small = doc.createElement("span");
        small.className = "hint";
        small.textContent = "  " + plural(deck.cards.length, "card");
        h.appendChild(small);
        list.appendChild(h);
      }
      deck.cards.forEach(function (c, ci) {
        total += 1;
        list.appendChild(reviewCard(deck, di, c, ci));
      });
    });

    $("review-count").textContent = plural(total, "card");
    $("review").hidden = false;
    $("review").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function reviewCard(deck, di, c, ci) {
    var box = doc.createElement("div");
    box.className = "rcard";

    var head = doc.createElement("div");
    head.className = "rcard-head";

    var num = doc.createElement("span");
    num.className = "rnum";
    num.textContent = "Card " + (ci + 1);

    var kind = doc.createElement("select");
    ["term", "concept", "idea"].forEach(function (k) {
      var o = doc.createElement("option");
      o.value = k;
      o.textContent = k;
      if (k === c.kind) { o.selected = true; }
      kind.appendChild(o);
    });
    kind.addEventListener("change", function () { c.kind = kind.value; });

    var drop = doc.createElement("button");
    drop.type = "button";
    drop.className = "link-btn danger";
    drop.textContent = "Remove";
    drop.addEventListener("click", function () {
      deck.cards.splice(ci, 1);
      if (!deck.cards.length) { pending.splice(di, 1); }
      if (!pending.length) { $("review").hidden = true; setStatus($("add-status"), "All cards removed.", ""); return; }
      renderReview();
    });

    head.appendChild(num);
    var spacer = doc.createElement("span");
    spacer.style.flex = "1";
    head.appendChild(spacer);
    head.appendChild(kind);
    head.appendChild(drop);

    var q = doc.createElement("textarea");
    q.rows = 2;
    q.value = c.q;
    q.setAttribute("aria-label", "Question");
    q.addEventListener("input", function () { c.q = q.value; });

    var a = doc.createElement("textarea");
    a.rows = 3;
    a.value = c.a;
    a.setAttribute("aria-label", "Answer");
    a.addEventListener("input", function () { c.a = a.value; });

    box.appendChild(head);
    box.appendChild(q);
    box.appendChild(a);
    return box;
  }

  function savePending() {
    if (!pending.length) { return; }
    var saved = 0;
    var cards = 0;
    pending.forEach(function (p) {
      var good = p.cards.filter(function (c) {
        return String(c.q).trim() && String(c.a).trim();
      });
      if (!good.length) { return; }
      Store.addDeck(p.classId, p.title, good, p.source);
      saved += 1;
      cards += good.length;
    });
    Store.saveNow();
    pending = [];
    $("review").hidden = true;
    $("paste-text").value = "";
    $("paste-title").value = "";
    setStatus($("add-status"), "Saved " + plural(saved, "deck") + " — " + plural(cards, "card") + " added.", "ok");
    rebuild();
    toast("Saved " + plural(cards, "card") + ".");
  }

  /* ───────────────────────── edit the current card ───────────────── */

  function editCurrent() {
    var item = currentItem();
    if (!item) { return; }

    var wrap = doc.createElement("div");
    wrap.className = "sheet-wrap";
    wrap.innerHTML = '<div class="sheet-scrim"></div>';

    var sheet = doc.createElement("div");
    sheet.className = "sheet";
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-modal", "true");

    var head = doc.createElement("div");
    head.className = "sheet-head";
    var h = doc.createElement("h2");
    h.textContent = "Edit card";
    head.appendChild(h);
    var x = doc.createElement("button");
    x.type = "button";
    x.className = "icon-btn";
    x.setAttribute("aria-label", "Close");
    x.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';
    head.appendChild(x);

    var where = doc.createElement("p");
    where.className = "hint block";
    where.textContent = item.cls.name + " · " + item.deck.title;

    var fq = field("Question", "textarea", item.card.q, 3);
    var fa = field("Answer", "textarea", item.card.a, 5);
    var fm = field("More context (optional)", "textarea", item.card.more || "", 5);

    var row = doc.createElement("div");
    row.className = "row";
    var save = doc.createElement("button");
    save.type = "button";
    save.className = "btn btn-primary";
    save.textContent = "Save card";
    var del = doc.createElement("button");
    del.type = "button";
    del.className = "link-btn danger";
    del.textContent = "Delete this card";
    row.appendChild(save);
    row.appendChild(del);

    sheet.appendChild(head);
    sheet.appendChild(where);
    sheet.appendChild(fq.wrap);
    sheet.appendChild(fa.wrap);
    sheet.appendChild(fm.wrap);
    sheet.appendChild(row);
    wrap.appendChild(sheet);
    doc.body.appendChild(wrap);
    fq.input.focus();

    function close() {
      doc.removeEventListener("keydown", onEsc, true);
      wrap.remove();
    }
    function onEsc(e) {
      if (e.key === "Escape") { e.stopPropagation(); close(); }
    }
    doc.addEventListener("keydown", onEsc, true);
    x.addEventListener("click", close);
    wrap.querySelector(".sheet-scrim").addEventListener("click", close);

    save.addEventListener("click", function () {
      if (!fq.input.value.trim() || !fa.input.value.trim()) {
        toast("Both sides need some text.");
        return;
      }
      Store.updateCard(item.card.id, fq.input.value, fa.input.value, fm.input.value);
      close();
      renderStudy();
      toast("Card saved.");
    });

    del.addEventListener("click", function () {
      var deck = Store.deckOfCard(item.card.id);
      if (!deck) { close(); return; }
      deck.cards = deck.cards.filter(function (c) { return c.id !== item.card.id; });
      Store.saveNow();
      close();
      var removedId = item.card.id;
      queue = queue.filter(function (q) { return q.card.id !== removedId; });
      if (pos >= queue.length) { pos = Math.max(0, queue.length - 1); }
      flipped = false; moreOpen = false;
      renderStudy();
      toast("Card deleted.");
    });
  }

  function field(label, kind, value, rows) {
    var wrap = doc.createElement("div");
    wrap.className = "field";
    var l = doc.createElement("label");
    l.textContent = label;
    var id = "f-" + Math.random().toString(36).slice(2, 8);
    l.setAttribute("for", id);
    var input = doc.createElement(kind === "textarea" ? "textarea" : "input");
    input.id = id;
    if (kind === "textarea") { input.rows = rows || 3; } else { input.type = kind; }
    input.value = value || "";
    wrap.appendChild(l);
    wrap.appendChild(input);
    return { wrap: wrap, input: input };
  }

  /* ───────────────────────── sheets ───────────────────────── */

  function openSheet() {
    refreshSettings();
    $("sheet").hidden = false;
  }
  function closeSheet() { $("sheet").hidden = true; }

  function refreshSettings() {
    var s = Store.state.settings;
    $("set-order").value = s.order;
    $("set-front").value = s.front;
    $("set-gap").value = s.gap;
    $("set-rate").value = s.rate;
    $("rate-label").textContent = Number(s.rate).toFixed(2) + "×";
    $("set-key").value = s.apiKey || "";
    $("set-model").value = s.model || "claude-opus-5-5";
    var st = Store.stats();
    $("lib-stats").textContent = plural(st.classes, "class", "classes") + " · " +
      plural(st.decks, "deck") + " · " + plural(st.cards, "card") + " · " +
      st.learned + " at level 3 or better";
  }

  function openImport() {
    $("import-sheet").hidden = false;
    setStatus($("import-status"), "");
  }
  function closeImport() { $("import-sheet").hidden = true; }

  function doImport(text) {
    try {
      var added = Store.importJSON(text);
      if (!added.cards) {
        setStatus($("import-status"), "Nothing in there to add.", "err");
        return;
      }
      Store.saveNow();
      setStatus($("import-status"), "Added " + plural(added.decks, "deck") + " and " +
        plural(added.cards, "card") + ".", "ok");
      $("import-text").value = "";
      refreshClassPicker();
      renderClasses();
      rebuild();
      toast("Imported " + plural(added.cards, "card") + ".");
      global.setTimeout(closeImport, 1200);
    } catch (err) {
      setStatus($("import-status"), (err && err.message) ? err.message : "That isn't valid JSON.", "err");
    }
  }

  /* ───────────────────────── wiring ───────────────────────── */

  function wire() {
    Array.prototype.forEach.call(doc.querySelectorAll("[data-goto]"), function (b) {
      b.addEventListener("click", function () {
        if (b.getAttribute("data-reshuffle")) { rebuild(); }
        go(b.getAttribute("data-goto"));
      });
    });

    $("card").addEventListener("click", flip);
    $("card").addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); flip(); }
    });
    $("btn-flip").addEventListener("click", flip);
    $("btn-again").addEventListener("click", function () { grade(false); });
    $("btn-good").addEventListener("click", function () { grade(true); });
    $("btn-shuffle").addEventListener("click", function () { rebuild(); toast("Reshuffled."); });
    $("btn-edit-card").addEventListener("click", editCurrent);

    /* The card itself flips on click, so keep this one to itself. */
    $("btn-more").addEventListener("click", function (e) {
      e.stopPropagation();
      toggleMore();
    });

    $("btn-speak").addEventListener("click", function () {
      if (!synth) { toast("This browser can't read cards aloud."); return; }
      var on = !Store.state.settings.speak;
      Store.setSetting("speak", on);
      $("btn-speak").setAttribute("aria-pressed", on ? "true" : "false");
      if (on) {
        speak(flipped ? $("card-a").textContent : $("card-q").textContent);
        toast("Cards will be read out as they come up.");
      } else {
        speechCancel();
      }
    });

    $("btn-handsfree").addEventListener("click", function () {
      if (handsFree) { stopHandsFree(); } else { startHandsFree(); }
    });

    /* settings sheet */
    $("btn-settings").addEventListener("click", openSheet);
    Array.prototype.forEach.call(doc.querySelectorAll("[data-close-sheet]"), function (b) {
      b.addEventListener("click", closeSheet);
    });
    Array.prototype.forEach.call(doc.querySelectorAll("[data-close-import]"), function (b) {
      b.addEventListener("click", closeImport);
    });

    $("set-order").addEventListener("change", function () {
      Store.setSetting("order", $("set-order").value);
      rebuild();
      toast("Order changed — pile reshuffled.");
    });
    $("set-front").addEventListener("change", function () {
      Store.setSetting("front", $("set-front").value);
      renderStudy();
    });
    $("set-gap").addEventListener("change", function () {
      Store.setSetting("gap", Math.max(1, Math.min(20, parseInt($("set-gap").value, 10) || 4)));
      $("set-gap").value = Store.state.settings.gap;
    });
    $("set-rate").addEventListener("input", function () {
      var r = Number($("set-rate").value) || 1;
      Store.setSetting("rate", r);
      $("rate-label").textContent = r.toFixed(2) + "×";
    });
    $("set-key").addEventListener("change", function () {
      Store.setSetting("apiKey", $("set-key").value.trim());
      refreshEngineLabel();
      setStatus($("key-status"), $("set-key").value.trim()
        ? "Key saved in this browser. Claude will write your cards from now on."
        : "Key cleared. Cards are pulled from the slide text on this device.", "ok");
    });
    $("set-model").addEventListener("change", function () {
      Store.setSetting("model", $("set-model").value);
    });

    $("btn-test-key").addEventListener("click", function () {
      var key = $("set-key").value.trim();
      if (!key) { setStatus($("key-status"), "Paste a key above first.", "err"); return; }
      Store.setSetting("apiKey", key);
      refreshEngineLabel();
      setStatus($("key-status"), "Asking Claude for one test card…", "busy");
      $("btn-test-key").disabled = true;
      Generate.testKey(key, $("set-model").value).then(function () {
        setStatus($("key-status"), "Works. Claude will write your cards.", "ok");
      }, function (err) {
        setStatus($("key-status"), (err && err.message) ? err.message : "That didn't work.", "err");
      }).then(function () { $("btn-test-key").disabled = false; });
    });

    $("btn-export").addEventListener("click", function () {
      var stamp = new Date().toISOString().slice(0, 10);
      download("flashcards-" + stamp + ".json", Store.exportAll());
      toast("Exported.");
    });

    $("btn-import").addEventListener("click", openImport);
    $("btn-import-2").addEventListener("click", function () { closeSheet(); openImport(); });
    $("btn-do-import").addEventListener("click", function () {
      var t = $("import-text").value.trim();
      if (!t) { setStatus($("import-status"), "Paste some JSON first.", "err"); return; }
      doImport(t);
    });
    $("btn-copy-spec").addEventListener("click", function () {
      var text = $("spec-text").textContent;
      var done = function () { toast("Instructions copied — paste them to your AI."); };
      if (global.navigator.clipboard && global.navigator.clipboard.writeText) {
        global.navigator.clipboard.writeText(text).then(done, selectSpec);
      } else {
        selectSpec();
      }
    });

    /* No clipboard permission (or no API): select it so one keystroke copies. */
    function selectSpec() {
      var node = $("spec-text");
      var range = doc.createRange();
      range.selectNodeContents(node);
      var sel = global.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      toast("Selected — press " + (/Mac/.test(global.navigator.platform) ? "\u2318C" : "Ctrl+C") + " to copy.");
    }

    $("btn-import-file").addEventListener("click", function () { $("import-file").click(); });
    $("import-file").addEventListener("change", function (e) {
      var f = e.target.files && e.target.files[0];
      if (!f) { return; }
      var r = new global.FileReader();
      r.onload = function () { doImport(String(r.result || "")); };
      r.onerror = function () { setStatus($("import-status"), "Couldn't read that file.", "err"); };
      r.readAsText(f);
      e.target.value = "";
    });

    $("btn-reset-progress").addEventListener("click", function () {
      Store.resetProgress();
      Store.saveNow();
      refreshSettings();
      renderClasses();
      rebuild();
      toast("Progress reset. Your cards are untouched.");
    });

    $("btn-delete-all").addEventListener("click", function () {
      var st = Store.stats();
      if (!st.cards) { toast("There are no cards to delete."); return; }
      var ok = global.confirm("Delete all " + plural(st.cards, "card") + " in " +
        plural(st.decks, "deck") + "? Your classes stay, but this can't be undone — " +
        "export first if you want a copy.");
      if (!ok) { return; }
      var removed = Store.removeAllCards();
      Store.saveNow();
      refreshSettings();
      renderClasses();
      rebuild();
      toast("Deleted " + plural(removed, "card") + ".");
    });

    /* add view */
    $("btn-new-class").addEventListener("click", function () { newClassFlow(); });
    $("btn-new-class-2").addEventListener("click", function () { newClassFlow(true); });
    $("btn-make").addEventListener("click", makeFromPaste);
    $("btn-save-deck").addEventListener("click", savePending);
    $("btn-discard").addEventListener("click", function () {
      pending = [];
      $("review").hidden = true;
      setStatus($("add-status"), "Discarded.", "");
    });
    $("btn-add-blank").addEventListener("click", function () {
      if (!pending.length) {
        pending.push({
          title: $("paste-title").value.trim() || "New deck",
          classId: classIdForAdd(),
          source: "typed",
          cards: [],
          engine: "typed"
        });
      }
      pending[pending.length - 1].cards.push({ q: "", a: "", kind: "term" });
      renderReview();
    });

    $("btn-pick-files").addEventListener("click", function () { $("file-input").click(); });
    $("btn-pick-folder").addEventListener("click", function () { $("folder-input").click(); });
    $("file-input").addEventListener("change", function (e) {
      var files = Array.prototype.slice.call(e.target.files || []);
      e.target.value = "";
      if (files.length) { handleFiles(files); }
    });
    $("folder-input").addEventListener("change", function (e) {
      var files = Array.prototype.slice.call(e.target.files || []);
      e.target.value = "";
      if (files.length) { handleFiles(files); }
    });

    var dz = $("dropzone");
    ["dragenter", "dragover"].forEach(function (ev) {
      dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.add("is-over"); });
    });
    ["dragleave", "dragend"].forEach(function (ev) {
      dz.addEventListener(ev, function () { dz.classList.remove("is-over"); });
    });
    dz.addEventListener("drop", function (e) {
      e.preventDefault();
      dz.classList.remove("is-over");
      Extract.filesFromDrop(e.dataTransfer).then(function (files) {
        if (!files.length) {
          setStatus($("add-status"), "Nothing came through in that drop.", "err");
          return;
        }
        handleFiles(files);
      });
    });

    /* Stop the browser from navigating away when a file lands off-target. */
    global.addEventListener("dragover", function (e) { e.preventDefault(); });
    global.addEventListener("drop", function (e) { e.preventDefault(); });

    /* keyboard */
    doc.addEventListener("keydown", function (e) {
      if (typing() || e.metaKey || e.ctrlKey || e.altKey) { return; }
      if (!$("sheet").hidden || !$("import-sheet").hidden) {
        if (e.key === "Escape") { closeSheet(); closeImport(); }
        return;
      }
      if (doc.querySelector(".sheet-wrap:not([hidden])")) { return; }
      if (current !== "study") {
        if (e.key === "Escape") { go("study"); }
        return;
      }
      switch (e.key) {
        case " ":
        case "Enter":
          e.preventDefault(); flip(); break;
        case "1": case "a": case "A":
          grade(false); break;
        case "2": case "g": case "G":
          grade(true); break;
        case "ArrowRight": case "j":
          next(); break;
        case "ArrowLeft": case "k":
          prev(); break;
        case "s": case "S":
          $("btn-speak").click(); break;
        case "h": case "H":
          $("btn-handsfree").click(); break;
        case "m": case "M":
          toggleMore(); break;
        case "e": case "E":
          editCurrent(); break;
        case "r": case "R":
          rebuild(); toast("Reshuffled."); break;
      }
    });

    global.addEventListener("hashchange", function () {
      go((global.location.hash || "").replace(/^#/, ""), true);
    });

    global.addEventListener("beforeunload", function () { Store.saveNow(); });

    doc.addEventListener("visibilitychange", function () {
      if (doc.hidden) { stopHandsFree(); }
    });
  }

  function newClassFlow(fromClasses) {
    var name = global.prompt("Name this class (e.g. CS 4410, Orgo II)", "");
    if (name === null) { return; }
    name = name.trim();
    if (!name) { return; }
    var c = Store.addClass(name);
    refreshClassPicker();
    $("add-class").value = c.id;
    if (fromClasses) { renderClasses(); } else { renderClasses(); }
    toast("Added " + c.name + ".");
  }

  /* ───────────────────────── go ───────────────────────── */

  function start() {
    Store.onError(function (msg) { toast(msg); });
    seedIfEmpty();
    wire();
    wireSwipe();
    refreshClassPicker();
    refreshEngineLabel();
    $("cards-per-deck").value = Store.state.settings.cardsPerDeck || 5;
    $("btn-speak").setAttribute("aria-pressed", Store.state.settings.speak ? "true" : "false");
    rebuild();
    go((global.location.hash || "").replace(/^#/, "") || "study", true);
  }

  if (doc.readyState === "loading") {
    doc.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})(window);
