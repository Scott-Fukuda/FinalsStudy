/* generate.js — turn slide text into flashcards.
   Two engines: a local one that reads the structure of slide text on
   this device, and Claude, if a key is set in Settings. */
(function (global) {
  "use strict";

  /* ───────────────────────── shared cleanup ───────────────────────── */

  var JUNK_TITLES = /^(outline|agenda|overview|roadmap|contents|today|today'?s plan|questions\??|any questions\??|thank you!?|thanks!?|references|further reading|bibliography|acknowledg(e)?ments|announcements|logistics|admin|housekeeping|recap|summary|review|next time|next lecture|office hours|syllabus|grading|exam info|the end|fin)$/i;

  var LEFT_STOP = /^(note|notes|example|examples|e\.?g|i\.?e|remember|recall|source|sources|reference|references|figure|fig|table|see|warning|caution|tip|hint|step|steps|goal|goals|objective|objectives|aim|aims|today|outline|agenda|summary|recap|question|questions|answer|problem|solution|hint|reading|homework|hw|due|exam|midterm|final|quiz|lecture|chapter|ch|section|part|week|day|slide|pros|cons|advantages|disadvantages|key|important|why|how|what|when|where|who)$/i;

  function splitSlides(text) {
    var t = String(text || "").replace(/\r\n?/g, "\n").trim();
    if (!t) { return []; }

    var slides;
    if (/\[Slide \d+\]/.test(t)) {
      slides = t.split(/\n?\[Slide \d+\]\n?/).map(function (s) { return s.trim(); });
    } else if (/\n\s*\n/.test(t)) {
      slides = t.split(/\n\s*\n+/).map(function (s) { return s.trim(); });
    } else {
      /* One unbroken block: chop it into workable chunks by line count. */
      var lines = t.split("\n").filter(function (l) { return l.trim(); });
      slides = [];
      for (var i = 0; i < lines.length; i += 8) {
        slides.push(lines.slice(i, i + 8).join("\n"));
      }
    }
    return slides.filter(function (s) { return s; });
  }

  function dropBoilerplate(slides) {
    /* A line repeated on most slides is a header or footer, not content. */
    var freq = {};
    slides.forEach(function (s) {
      var seen = {};
      s.split("\n").forEach(function (l) {
        var k = norm(l);
        if (!k || k.length > 70 || seen[k]) { return; }
        seen[k] = 1;
        freq[k] = (freq[k] || 0) + 1;
      });
    });
    var cutoff = Math.max(3, Math.ceil(slides.length * 0.4));

    return slides.map(function (s) {
      return s.split("\n").filter(function (l) {
        var line = l.trim();
        if (!line) { return false; }
        if (slides.length >= 5 && freq[norm(line)] >= cutoff) { return false; }
        if (/^\d{1,3}$/.test(line)) { return false; }
        if (/^(page|slide)\s*\d+(\s*\/\s*\d+)?$/i.test(line)) { return false; }
        if (/^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(line)) { return false; }
        if (/^(copyright|©)/i.test(line)) { return false; }
        if (/^https?:\/\/\S+$/i.test(line)) { return false; }
        if (line.length < 2) { return false; }
        return true;
      }).join("\n");
    }).filter(function (s) { return s.trim(); });
  }

  function norm(s) {
    return String(s || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
  }

  function stripBullet(s) {
    return String(s || "").replace(/^[\s•▪●■–—*\-·o]+\s*/, "")
      .replace(/^\(?\d+[.)]\s+/, "").trim();
  }

  function sentenceCap(s, max) {
    var t = String(s || "").trim();
    if (t.length <= max) { return t; }
    var cut = t.slice(0, max);
    var stop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("; "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
    if (stop > max * 0.5) { return cut.slice(0, stop + 1).trim(); }
    var sp = cut.lastIndexOf(" ");
    return (sp > 0 ? cut.slice(0, sp) : cut).trim() + "…";
  }

  function endPunct(s) {
    var t = String(s || "").trim();
    if (!t) { return t; }
    return /[.!?:;…]$/.test(t) ? t : t + ".";
  }

  function wordCount(s) { return String(s || "").trim().split(/\s+/).filter(Boolean).length; }

  /* Slide bullets are written mid-sentence ("a fixed-size block…"); on a
     card the answer stands alone, so it reads as a sentence. */
  function upperFirst(s) {
    var t = String(s || "").trim();
    if (!t) { return t; }
    /* Leave an all-caps term or a deliberate lowercase identifier alone. */
    if (/^[A-Z0-9]/.test(t)) { return t; }
    if (/^[a-z]+[A-Z]/.test(t.split(/\s/)[0])) { return t; }
    return t.charAt(0).toUpperCase() + t.slice(1);
  }

  function asSentences(lines, cap) {
    return lines.map(function (l) {
      return endPunct(upperFirst(sentenceCap(stripBullet(l), cap || 150)));
    }).join(" ");
  }

  /* ───────────────────────── local engine ───────────────────────── */

  function localCards(text, want) {
    var slides = dropBoilerplate(splitSlides(text));
    if (!slides.length) { return []; }

    var perSlide = slides.map(function (slide) {
      return candidatesFor(slide);
    });

    /* Take the best card from each slide in turn, so the deck covers the
       whole lecture instead of mining one dense slide. */
    perSlide.forEach(function (list) {
      list.sort(function (a, b) { return b.score - a.score; });
    });

    var deepest = 0;
    perSlide.forEach(function (l) { deepest = Math.max(deepest, l.length); });

    var picked = [];
    var seenQ = {};
    var seenA = {};
    for (var round = 0; round < deepest && picked.length < want; round++) {
      for (var i = 0; i < perSlide.length && picked.length < want; i++) {
        var cand = perSlide[i][round];
        if (!cand) { continue; }
        var qk = norm(cand.q);
        var ak = norm(cand.a).slice(0, 80);
        if (!qk || seenQ[qk] || (ak && seenA[ak])) { continue; }
        seenQ[qk] = 1;
        if (ak) { seenA[ak] = 1; }
        picked.push({ q: cand.q, a: cand.a, kind: cand.kind });
      }
    }
    return picked;
  }

  function candidatesFor(slide) {
    var lines = slide.split("\n").map(stripBullet).filter(Boolean);
    if (!lines.length) { return []; }

    var title = lines[0];
    var body = lines.slice(1);
    var titleIsJunk = JUNK_TITLES.test(title.replace(/[:.]$/, "").trim());
    var out = [];

    /* A title that asks a question is already a flashcard front. */
    if (/\?$/.test(title) && body.length) {
      out.push({
        q: title,
        a: sentenceCap(asSentences(body.slice(0, 4), 170), 440),
        kind: "concept",
        score: 11
      });
    }

    lines.forEach(function (line) {
      /* "Term — definition" / "Term: definition" */
      var m = /^(.{2,64}?)\s*(?:[:–—]|\s-\s)\s*(.{24,})$/.exec(line);
      if (m) {
        var term = m[1].trim().replace(/[*_"]/g, "");
        var def = m[2].trim();
        if (wordCount(term) <= 7 && !/[.?!,;]$/.test(term) &&
            !LEFT_STOP.test(term.replace(/[^A-Za-z ]/g, "").trim()) &&
            !/^\d+$/.test(term) && wordCount(def) >= 4) {
          out.push({
            q: wordCount(term) <= 3 ? ("Define: " + term) : ("What does " + term + " mean?"),
            a: endPunct(upperFirst(sentenceCap(def, 400))),
            kind: "term",
            score: 10
          });
        }
      }

      /* "LRU (least recently used)" / "Least Recently Used (LRU)" */
      var ac = /\b([A-Z][A-Z0-9]{1,7})\s*\(([^)]{6,90})\)/.exec(line);
      if (ac && /[a-z]/.test(ac[2]) && wordCount(ac[2]) <= 12) {
        out.push({
          q: "What does " + ac[1] + " stand for?",
          a: endPunct(upperFirst(ac[2].trim())),
          kind: "term",
          score: 9
        });
      } else {
        var ac2 = /\b([A-Z][A-Za-z]+(?:\s+[A-Za-z]+){1,5})\s*\(([A-Z][A-Z0-9]{1,7})\)/.exec(line);
        if (ac2) {
          out.push({
            q: "What does " + ac2[2] + " stand for?",
            a: endPunct(ac2[1].trim()),
            kind: "term",
            score: 9
          });
        }
      }

      /* "X is a …" / "X refers to …" / "X means …" */
      var isa = /^(.{3,52}?)\s+(?:is|are)\s+(a|an|the|defined as|known as|called|used to|responsible for|the process of)\s+(.{12,})$/i.exec(line);
      if (!isa) {
        isa = /^(.{3,52}?)\s+(refers to|means|describes|measures|captures)\s+(.{12,})$/i.exec(line);
      }
      if (isa && wordCount(isa[1]) <= 6 && !LEFT_STOP.test(isa[1].replace(/[^A-Za-z ]/g, "").trim())) {
        out.push({
          q: "What is " + isa[1].trim().replace(/[*_"]/g, "") + "?",
          a: endPunct(upperFirst(sentenceCap(line, 400))),
          kind: "term",
          score: 8
        });
      }

      /* A line carrying a figure worth remembering becomes a blank. */
      var num = /(^|[\s(])(\d[\d,.]*\s?(?:%|percent|ms|s|kb|mb|gb|tb|hz|khz|mhz|ghz|bits?|bytes?|years?|days?|x|fold|degrees?|°[cf]?))(?=[\s.,);]|$)/i.exec(line);
      if (num && wordCount(line) >= 7 && wordCount(line) <= 34) {
        out.push({
          q: "Fill in the blank: " + line.replace(num[2], "______").trim(),
          a: endPunct(num[2].trim()),
          kind: "idea",
          score: 5
        });
      }
    });

    /* The slide itself: its title against its bullets. */
    if (!titleIsJunk && body.length >= 2 && wordCount(title) <= 12) {
      var points = body.filter(function (l) { return wordCount(l) >= 3; }).slice(0, 4);
      if (points.length >= 2) {
        out.push({
          q: "What are the key points about " + title.replace(/[:.?]$/, "").trim() + "?",
          a: asSentences(points, 150),
          kind: "concept",
          score: 6
        });
      }
    }

    /* A long single statement on its own slide is usually the big idea. */
    if (!titleIsJunk && body.length === 1 && wordCount(body[0]) >= 10) {
      out.push({
        q: "What's the main idea of \"" + title.replace(/[:.?]$/, "").trim() + "\"?",
        a: endPunct(upperFirst(sentenceCap(body[0], 400))),
        kind: "idea",
        score: 7
      });
    }

    return out;
  }

  /* ───────────────────────── Claude engine ───────────────────────── */

  var API_URL = "https://api.anthropic.com/v1/messages";
  var API_VERSION = "2026-10-21";
  var FALLBACK_BETA = "server-side-fallback-2026-07-01";

  var SCHEMA = {
    type: "object",
    properties: {
      cards: {
        type: "array",
        items: {
          type: "object",
          properties: {
            q: { type: "string" },
            a: { type: "string" },
            kind: { type: "string", enum: ["term", "concept", "idea"] }
          },
          required: ["q", "a", "kind"],
          additionalProperties: false
        }
      }
    },
    required: ["cards"],
    additionalProperties: false
  };

  function promptFor(slideText, want, deckTitle) {
    return [
      "You are writing flashcards for a student revising for a final exam from their own lecture slides.",
      "",
      "Write exactly " + want + " flashcards from the slide text below. Spread them across the whole deck — do not take them all from the first few slides.",
      "",
      "Cover a mix of:",
      "- key terms and their definitions (kind: \"term\")",
      "- core concepts, mechanisms, distinctions, how something works or why it's done that way (kind: \"concept\")",
      "- the big ideas and takeaways the lecture is built around, including comparisons and trade-offs (kind: \"idea\")",
      "",
      "Rules:",
      "- Only use material actually present in the slides. Never invent facts, numbers or examples.",
      "- The front (q) is a single question or an instruction like \"Define X\" — at most 110 characters, answerable without seeing the slides.",
      "- The back (a) is a complete, self-contained answer in 1-3 sentences, at most 350 characters. No bullet characters, no \"see slide 4\", no markdown.",
      "- Skip course logistics, titles, outlines, agendas, office hours, exam dates, thank-you slides and reference lists.",
      "- Prefer what an exam would actually ask. If the slides state a definition, a formula in words, a condition, or a cause and effect, favour that.",
      "- Do not write two cards that test the same fact.",
      "",
      "Deck name: " + (deckTitle || "untitled"),
      "",
      "Slide text:",
      "---",
      slideText,
      "---"
    ].join("\n");
  }

  /* Keep each request to a sane size, cutting on slide boundaries. */
  function chunk(text, limit) {
    var slides = splitSlides(text);
    var chunks = [];
    var cur = "";
    slides.forEach(function (s) {
      var piece = (cur ? "\n\n" : "") + s;
      if (cur && (cur.length + piece.length) > limit) {
        chunks.push(cur);
        cur = s.slice(0, limit);
      } else {
        cur += piece;
      }
    });
    if (cur.trim()) { chunks.push(cur); }
    return chunks.length ? chunks : [text.slice(0, limit)];
  }

  function callClaude(key, model, prompt, useFallback) {
    var headers = {
      "content-type": "application/json",
      "x-api-key": key,
      "anthropic-version": API_VERSION,
      "anthropic-dangerous-direct-browser-access": "true"
    };
    var body = {
      model: model,
      max_tokens: 16000,
      output_config: {
        effort: "medium",
        format: { type: "json_schema", schema: SCHEMA }
      },
      messages: [{ role: "user", content: prompt }]
    };
    if (useFallback) {
      headers["anthropic-beta"] = FALLBACK_BETA;
      body.fallbacks = "default";
    }

    return global.fetch(API_URL, {
      method: "POST",
      headers: headers,
      body: JSON.stringify(body)
    }).then(function (res) {
      return res.text().then(function (raw) {
        var data = null;
        try { data = JSON.parse(raw); } catch (e) {}

        if (!res.ok) {
          var msg = (data && data.error && data.error.message) || raw || ("HTTP " + res.status);
          /* An unsupported beta or fallback shape: retry plainly once. */
          if (res.status === 400 && useFallback && /fallback|beta/i.test(msg)) {
            return callClaude(key, model, prompt, false);
          }
          if (res.status === 401) {
            throw new Error("That API key was rejected. Check it in Settings.");
          }
          if (res.status === 429) {
            throw new Error("Claude is rate-limiting your key. Wait a minute and try again.");
          }
          if (res.status === 400 && /credit|balance/i.test(msg)) {
            throw new Error("Your Anthropic account is out of credit.");
          }
          throw new Error("Claude returned an error: " + msg);
        }

        if (!data) { throw new Error("Claude's reply wasn't readable."); }
        if (data.stop_reason === "refusal") {
          throw new Error("Claude declined to write cards for this deck. The local writer still works — clear your key, or use this deck's text another way.");
        }

        var text = "";
        (data.content || []).forEach(function (b) {
          if (b && b.type === "text" && typeof b.text === "string") { text += b.text; }
        });
        if (!text.trim()) { throw new Error("Claude sent back an empty answer."); }

        var parsed = parseCards(text);
        if (!parsed.length) { throw new Error("Claude's answer held no usable cards."); }
        return parsed;
      });
    }, function () {
      throw new Error("Couldn't reach the Claude API from this page. Your network or an extension may be blocking it — the local card writer still works without a key.");
    });
  }

  function parseCards(text) {
    var obj = null;
    try {
      obj = JSON.parse(text);
    } catch (e) {
      var m = /\{[\s\S]*\}/.exec(text);
      if (m) { try { obj = JSON.parse(m[0]); } catch (e2) { obj = null; } }
    }
    if (!obj) { return []; }
    var list = Array.isArray(obj) ? obj : (Array.isArray(obj.cards) ? obj.cards : []);
    return list.filter(function (c) {
      return c && typeof c.q === "string" && typeof c.a === "string" && c.q.trim() && c.a.trim();
    }).map(function (c) {
      var kind = (c.kind === "concept" || c.kind === "idea") ? c.kind : "term";
      return { q: c.q.trim(), a: c.a.trim(), kind: kind };
    });
  }

  function claudeCards(text, want, deckTitle, key, model, onNote) {
    var chunks = chunk(text, 14000);
    var perChunk = Math.max(2, Math.ceil(want / chunks.length));
    var all = [];

    function step(i) {
      if (i >= chunks.length || all.length >= want) { return Promise.resolve(); }
      if (chunks.length > 1 && onNote) {
        onNote("Writing cards — part " + (i + 1) + " of " + chunks.length + "…");
      }
      var need = Math.min(perChunk, want - all.length);
      return callClaude(key, model, promptFor(chunks[i], need, deckTitle), true)
        .then(function (cards) {
          all = all.concat(cards);
          return step(i + 1);
        });
    }

    return step(0).then(function () {
      var seen = {};
      var out = [];
      all.forEach(function (c) {
        var k = norm(c.q);
        if (!k || seen[k]) { return; }
        seen[k] = 1;
        out.push(c);
      });
      return out.slice(0, want);
    });
  }

  /* ───────────────────────── entry point ───────────────────────── */

  /* Always resolves with cards if any engine can produce them; the
     `note` field explains anything the user should know. */
  function makeCards(opts) {
    var text = Extract.tidy(opts.text || "");
    var want = Math.max(1, Math.min(40, opts.want || 5));
    var key = (opts.apiKey || "").trim();

    if (wordCount(text) < 12) {
      return Promise.reject(new Error("There isn't enough text here to make cards from."));
    }

    if (!key) {
      return Promise.resolve({ cards: localCards(text, want), engine: "local", note: "" });
    }

    return claudeCards(text, want, opts.title, key, opts.model || "claude-opus-5-5", opts.onNote)
      .then(function (cards) {
        if (!cards.length) { throw new Error("Claude sent back no cards."); }
        return { cards: cards, engine: "claude", note: "" };
      })
      .catch(function (err) {
        var cards = localCards(text, want);
        if (!cards.length) { throw err; }
        return {
          cards: cards,
          engine: "local",
          note: (err && err.message ? err.message : "Claude couldn't be reached.") +
            " Wrote these on your device instead."
        };
      });
  }

  function testKey(key, model) {
    return callClaude((key || "").trim(), model || "claude-opus-5-5",
      promptFor("[Slide 1]\nCache coherence\nA cache is coherent when every processor sees the same value for a memory location.", 1, "test"), true)
      .then(function (cards) { return cards.length > 0; });
  }

  global.Generate = {
    makeCards: makeCards,
    localCards: localCards,
    testKey: testKey,
    splitSlides: splitSlides
  };
})(window);
