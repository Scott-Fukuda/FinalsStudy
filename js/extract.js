/* extract.js — pull readable text out of a dropped file.
   .pptx / .docx are unzipped in the browser with JSZip; .pdf goes
   through pdf.js. Everything else is read as text. Both libraries load
   only the first time a file needs them. */
(function (global) {
  "use strict";

  var CDN = {
    jszip: "https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js",
    pdfjs: "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js",
    pdfworker: "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js"
  };

  var loaded = {};

  function loadScript(url) {
    if (loaded[url]) { return loaded[url]; }
    loaded[url] = new Promise(function (resolve, reject) {
      var s = global.document.createElement("script");
      s.src = url;
      s.async = true;
      s.onload = function () { resolve(); };
      s.onerror = function () {
        delete loaded[url];
        reject(new Error("Couldn't load the reader for this file type. Check your connection, or paste the text instead."));
      };
      global.document.head.appendChild(s);
    });
    return loaded[url];
  }

  function extFor(name) {
    var m = /\.([a-z0-9]+)$/i.exec(String(name || ""));
    return m ? m[1].toLowerCase() : "";
  }

  var TEXTISH = { txt: 1, md: 1, markdown: 1, csv: 1, tsv: 1, text: 1, rtf: 1, json: 1, log: 1 };

  function decodeEntities(s) {
    return s
      .replace(/&#(\d+);/g, function (_, d) { return String.fromCharCode(parseInt(d, 10)); })
      .replace(/&#x([0-9a-f]+);/gi, function (_, h) { return String.fromCharCode(parseInt(h, 16)); })
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&");
  }

  function tidy(s) {
    return String(s || "")
      .replace(/\r\n?/g, "\n")
      .replace(/ /g, " ")
      .replace(/[ \t]+/g, " ")
      .replace(/ *\n */g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function readAsText(file) {
    return new Promise(function (resolve, reject) {
      var r = new global.FileReader();
      r.onload = function () { resolve(String(r.result || "")); };
      r.onerror = function () { reject(new Error("Couldn't read " + file.name + ".")); };
      r.readAsText(file);
    });
  }

  function readAsArrayBuffer(file) {
    return new Promise(function (resolve, reject) {
      var r = new global.FileReader();
      r.onload = function () { resolve(r.result); };
      r.onerror = function () { reject(new Error("Couldn't read " + file.name + ".")); };
      r.readAsArrayBuffer(file);
    });
  }

  /* ── PowerPoint ──────────────────────────────────────── */

  function slideNumber(path) {
    var m = /slide(\d+)\.xml$/.exec(path);
    return m ? parseInt(m[1], 10) : 1e9;
  }

  function textFromSlideXml(xml) {
    /* Each <a:p> is a paragraph (a bullet or a title line); <a:t> holds
       the runs inside it. Rebuilding paragraph breaks matters — the card
       writer leans on the line structure. */
    var paras = xml.split(/<\/a:p>/);
    var lines = [];
    paras.forEach(function (p) {
      var runs = p.match(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g);
      if (!runs) { return; }
      var line = runs.map(function (r) {
        return decodeEntities(r.replace(/<a:t[^>]*>/, "").replace(/<\/a:t>/, ""));
      }).join("");
      line = line.replace(/\s+/g, " ").trim();
      if (line) { lines.push(line); }
    });
    return lines.join("\n");
  }

  function fromPptx(file) {
    return loadScript(CDN.jszip)
      .then(function () { return readAsArrayBuffer(file); })
      .then(function (buf) { return global.JSZip.loadAsync(buf); })
      .then(function (zip) {
        var slides = [];
        zip.forEach(function (path, entry) {
          if (/^ppt\/slides\/slide\d+\.xml$/.test(path) && !entry.dir) {
            slides.push(path);
          }
        });
        if (!slides.length) {
          throw new Error(file.name + " has no slides in it — is it really a .pptx?");
        }
        slides.sort(function (a, b) { return slideNumber(a) - slideNumber(b); });
        return Promise.all(slides.map(function (p) {
          return zip.file(p).async("string").then(function (xml) {
            return textFromSlideXml(xml);
          });
        })).then(function (parts) {
          var out = [];
          parts.forEach(function (t, i) {
            if (t.trim()) { out.push("[Slide " + (i + 1) + "]\n" + t); }
          });
          return out.join("\n\n");
        });
      });
  }

  /* ── Word ────────────────────────────────────────────── */

  function fromDocx(file) {
    return loadScript(CDN.jszip)
      .then(function () { return readAsArrayBuffer(file); })
      .then(function (buf) { return global.JSZip.loadAsync(buf); })
      .then(function (zip) {
        var f = zip.file("word/document.xml");
        if (!f) { throw new Error(file.name + " isn't a readable .docx."); }
        return f.async("string");
      })
      .then(function (xml) {
        var paras = xml.split(/<\/w:p>/);
        var lines = [];
        paras.forEach(function (p) {
          var runs = p.match(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g);
          if (!runs) { return; }
          var line = runs.map(function (r) {
            return decodeEntities(r.replace(/<w:t[^>]*>/, "").replace(/<\/w:t>/, ""));
          }).join("").replace(/\s+/g, " ").trim();
          if (line) { lines.push(line); }
        });
        return lines.join("\n");
      });
  }

  /* ── PDF ─────────────────────────────────────────────── */

  function fromPdf(file) {
    return loadScript(CDN.pdfjs)
      .then(function () {
        var lib = global.pdfjsLib;
        if (!lib) { throw new Error("The PDF reader didn't load. Paste the text instead."); }
        try {
          lib.GlobalWorkerOptions.workerSrc = CDN.pdfworker;
        } catch (e) { /* pdf.js falls back to the main thread */ }
        return readAsArrayBuffer(file).then(function (buf) {
          return lib.getDocument({ data: new Uint8Array(buf) }).promise;
        });
      })
      .then(function (pdf) {
        var pages = [];
        var n = pdf.numPages;
        function page(i) {
          if (i > n) { return Promise.resolve(); }
          return pdf.getPage(i).then(function (pg) {
            return pg.getTextContent();
          }).then(function (content) {
            /* Rebuild lines by vertical position — PDF text comes in
               loose runs with no line breaks of its own. */
            var rows = {};
            content.items.forEach(function (item) {
              if (!item.str || !item.str.trim()) { return; }
              var y = item.transform ? Math.round(item.transform[5]) : 0;
              var key = Math.round(y / 3);
              if (!rows[key]) { rows[key] = { y: y, parts: [] }; }
              rows[key].parts.push({ x: item.transform ? item.transform[4] : 0, s: item.str });
            });
            var lines = Object.keys(rows).map(function (k) { return rows[k]; })
              .sort(function (a, b) { return b.y - a.y; })
              .map(function (row) {
                return row.parts.sort(function (a, b) { return a.x - b.x; })
                  .map(function (p) { return p.s; }).join(" ")
                  .replace(/\s+/g, " ").trim();
              })
              .filter(function (l) { return l; });
            if (lines.length) {
              pages.push("[Slide " + i + "]\n" + lines.join("\n"));
            }
            return page(i + 1);
          });
        }
        return page(1).then(function () { return pages.join("\n\n"); });
      })
      .catch(function (err) {
        throw new Error("Couldn't read " + file.name + " (" + (err && err.message ? err.message : "unknown error") +
          "). If it's a scan, there's no text in it to pull — paste the text instead.");
      });
  }

  /* ── captions and HTML ───────────────────────────────── */

  function fromCaptions(text) {
    var lines = text.split("\n");
    var out = [];
    lines.forEach(function (l) {
      var t = l.trim();
      if (!t) { return; }
      if (/^WEBVTT/.test(t)) { return; }
      if (/^\d+$/.test(t)) { return; }
      if (/-->/.test(t)) { return; }
      t = t.replace(/<[^>]+>/g, "");
      if (t) { out.push(t); }
    });
    /* Captions arrive as a stream of fragments; glue them into sentences. */
    return out.join(" ").replace(/\s+/g, " ").replace(/([.?!])\s+/g, "$1\n");
  }

  function fromHtml(text) {
    var s = text
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<\/(p|div|li|h[1-6]|tr|section|article)>/gi, "\n")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, " ");
    return decodeEntities(s);
  }

  function fromRtf(text) {
    return text
      .replace(/\{\\\*?[^{}]*\}/g, " ")
      .replace(/\\par[d]?/g, "\n")
      .replace(/\\'([0-9a-f]{2})/gi, " ")
      .replace(/\\[a-z]+-?\d* ?/gi, " ")
      .replace(/[{}]/g, " ");
  }

  /* ── the one entry point ─────────────────────────────── */

  function fromFile(file) {
    var ext = extFor(file.name);

    if (ext === "pptx" || ext === "potx" || ext === "ppsx") { return fromPptx(file).then(tidy); }
    if (ext === "docx") { return fromDocx(file).then(tidy); }
    if (ext === "pdf") { return fromPdf(file).then(tidy); }

    if (ext === "ppt" || ext === "doc" || ext === "key" || ext === "pages") {
      return Promise.reject(new Error(
        file.name + " is in an older format I can't open. Save it as .pptx or .pdf, or paste the text."));
    }

    if (ext === "vtt" || ext === "srt") { return readAsText(file).then(fromCaptions).then(tidy); }
    if (ext === "html" || ext === "htm") { return readAsText(file).then(fromHtml).then(tidy); }
    if (ext === "rtf") { return readAsText(file).then(fromRtf).then(tidy); }

    if (TEXTISH[ext] || !ext) { return readAsText(file).then(tidy); }

    /* Unknown extension: try it as text, and say so plainly if it isn't. */
    return readAsText(file).then(function (t) {
      var clean = tidy(t);
      /* Binary read as text comes back littered with replacement chars. */
      var junk = (clean.match(/[�\u0000-\u0008\u000e-\u001f]/g) || []).length;
      if (!clean || junk > clean.length / 60) {
        throw new Error(file.name + " isn't a text, .pptx, .pdf or .docx file — paste the text instead.");
      }
      return clean;
    });
  }

  function titleFor(name) {
    return String(name || "")
      .replace(/\.[a-z0-9]+$/i, "")
      .replace(/[_]+/g, " ")
      .replace(/\s+/g, " ")
      .trim() || "Untitled deck";
  }

  /* Pull every file out of a drop, folders included. */
  function filesFromDrop(dataTransfer) {
    var items = dataTransfer.items;
    if (!items || !items.length || !items[0].webkitGetAsEntry) {
      return Promise.resolve(Array.prototype.slice.call(dataTransfer.files || []));
    }
    var entries = [];
    for (var i = 0; i < items.length; i++) {
      var e = items[i].webkitGetAsEntry && items[i].webkitGetAsEntry();
      if (e) { entries.push(e); }
    }
    if (!entries.length) {
      return Promise.resolve(Array.prototype.slice.call(dataTransfer.files || []));
    }
    return Promise.all(entries.map(walk)).then(function (lists) {
      var out = [];
      lists.forEach(function (l) { out = out.concat(l); });
      return out;
    });
  }

  function walk(entry, depth) {
    depth = depth || 0;
    if (!entry || depth > 6) { return Promise.resolve([]); }
    if (entry.isFile) {
      return new Promise(function (resolve) {
        entry.file(function (f) {
          if (/^\./.test(f.name)) { resolve([]); return; }
          resolve([f]);
        }, function () { resolve([]); });
      });
    }
    if (entry.isDirectory) {
      var reader = entry.createReader();
      var all = [];
      return new Promise(function (resolve) {
        function next() {
          reader.readEntries(function (batch) {
            if (!batch.length) {
              Promise.all(all.map(function (e) { return walk(e, depth + 1); })).then(function (lists) {
                var out = [];
                lists.forEach(function (l) { out = out.concat(l); });
                resolve(out);
              });
              return;
            }
            all = all.concat(Array.prototype.slice.call(batch));
            next();
          }, function () { resolve([]); });
        }
        next();
      });
    }
    return Promise.resolve([]);
  }

  global.Extract = {
    fromFile: fromFile,
    titleFor: titleFor,
    filesFromDrop: filesFromDrop,
    tidy: tidy
  };
})(window);
