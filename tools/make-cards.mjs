#!/usr/bin/env node
/*
 * make-cards.mjs — turn slide decks into FinalsStudy flashcards using an
 * open-weight model on NVIDIA's API, one request per deck.
 *
 * This runs on your machine, not in the browser, for two reasons: NVIDIA's
 * endpoint sends no CORS headers (a browser fetch is blocked outright), and
 * your API key never has to live in a web page.
 *
 *   export NVIDIA_API_KEY=nvapi-...
 *   node tools/make-cards.mjs ~/Desktop/ECON\ 1110 --out cards.json
 *
 * Then: open the app, Settings -> Import, pick cards.json.
 */

import { readFile, writeFile, readdir, stat } from "node:fs/promises";
import { execFile } from "node:child_process";
import { basename, extname, join, resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

const API_URL = "https://integrate.api.nvidia.com/v1/chat/completions";
const DEFAULT_MODEL = "nvidia/nemotron-3-ultra-550b-a55b";
const TEXT_EXT = new Set([".txt", ".md", ".markdown", ".vtt", ".srt", ".csv", ".tex"]);
const OOXML = { ".pptx": "pptx", ".docx": "docx" };
const CHUNK_LIMIT = 48000;

/* ---------- arguments ---------- */

function parseArgs(argv) {
  const opts = { paths: [], n: 5, model: DEFAULT_MODEL, out: "cards.json", className: null, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--n" || a === "--cards") { opts.n = Math.max(1, Math.min(40, Number(argv[++i]) || 5)); }
    else if (a === "--model") { opts.model = argv[++i]; }
    else if (a === "--out") { opts.out = argv[++i]; }
    else if (a === "--class") { opts.className = argv[++i]; }
    else if (a === "--dry-run") { opts.dryRun = true; }
    else if (a === "--help" || a === "-h") { opts.help = true; }
    else if (a.startsWith("--")) { throw new Error(`Unknown option ${a}`); }
    else { opts.paths.push(a); }
  }
  return opts;
}

const HELP = `
make-cards.mjs — slide decks -> FinalsStudy flashcards (NVIDIA open-weight models)

  node tools/make-cards.mjs <file-or-folder>... [options]

Options
  --class NAME   Put every deck in this class. Default: the containing
                 folder's name, so one folder per class just works.
  --n N          Cards per deck (default 5, max 40).
  --model ID     Default ${DEFAULT_MODEL}
                 Others: nvidia/nemotron-3.5-super-vl-120b-a12b (cheaper),
                 nvidia/nemotron-3.5-lightning-30b-a3b (fastest),
                 moonshotai/kimi-k3.1-pro, z-ai/glm-5.3-flash
                 Live list: curl -s https://integrate.api.nvidia.com/v1/models
  --out FILE     Where to write the import JSON (default cards.json).
  --dry-run      Extract and report, make no API calls, spend nothing.

Reads .pptx, .docx, .txt, .md, .vtt, .srt. PDFs are not read here — drop
those on the app itself, which has a PDF extractor built in.

Needs NVIDIA_API_KEY in the environment. Get one at build.nvidia.com.
`.trim();

/* ---------- extraction (ported from js/extract.js) ---------- */

function decodeEntities(s) {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCharCode(+d))
    .replace(/&amp;/g, "&");
}

/* Each <a:p>/<w:p> is a paragraph; <a:t>/<w:t> holds the runs inside it. */
function paragraphs(xml, tag) {
  const parts = xml.split(new RegExp(`</${tag}:p>`));
  const out = [];
  for (const p of parts) {
    const runs = p.match(new RegExp(`<${tag}:t[^>]*>[\\s\\S]*?</${tag}:t>`, "g"));
    if (!runs) { continue; }
    const line = runs
      .map((r) => decodeEntities(r.replace(new RegExp(`<${tag}:t[^>]*>`), "").replace(new RegExp(`</${tag}:t>`), "")))
      .join("").replace(/\s+/g, " ").trim();
    if (line) { out.push(line); }
  }
  return out;
}

async function zipList(file) {
  const { stdout } = await run("unzip", ["-Z1", file], { maxBuffer: 1 << 24 });
  return stdout.split("\n").filter(Boolean);
}

async function zipRead(file, entry) {
  const { stdout } = await run("unzip", ["-p", file, entry], { maxBuffer: 1 << 26, encoding: "utf8" });
  return stdout;
}

function slideNumber(path) {
  const m = path.match(/slide(\d+)\.xml$/);
  return m ? Number(m[1]) : 0;
}

async function fromPptx(file) {
  const names = (await zipList(file))
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => slideNumber(a) - slideNumber(b));
  const out = [];
  for (let i = 0; i < names.length; i++) {
    const lines = paragraphs(await zipRead(file, names[i]), "a");
    if (lines.length) { out.push(`[Slide ${i + 1}]\n${lines.join("\n")}`); }
  }
  return out.join("\n\n");
}

async function fromDocx(file) {
  const xml = await zipRead(file, "word/document.xml");
  return paragraphs(xml, "w").join("\n");
}

async function extract(file) {
  const ext = extname(file).toLowerCase();
  if (OOXML[ext] === "pptx") { return fromPptx(file); }
  if (OOXML[ext] === "docx") { return fromDocx(file); }
  if (TEXT_EXT.has(ext)) { return (await readFile(file, "utf8")).replace(/\r\n/g, "\n"); }
  throw new Error(ext === ".pdf"
    ? "PDFs aren't read here — drop it on the app, which extracts PDF text in the browser"
    : `unsupported file type ${ext || "(none)"}`);
}

/* ---------- walking the inputs ---------- */

const SUPPORTED = new Set([...TEXT_EXT, ...Object.keys(OOXML)]);

async function collect(path, depth = 0) {
  const info = await stat(path);
  if (info.isFile()) { return [path]; }
  if (!info.isDirectory() || depth > 5) { return []; }
  const found = [];
  for (const name of (await readdir(path)).sort()) {
    if (name.startsWith(".") || name === "node_modules") { continue; }
    found.push(...await collect(join(path, name), depth + 1));
  }
  return found;
}

/* ---------- the model call ---------- */

const SCHEMA = {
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
    `Write exactly ${want} flashcards from the slide text below. Spread them across the whole deck — do not take them all from the first few slides.`,
    "",
    "Cover a mix of:",
    '- key terms and their definitions (kind: "term")',
    '- core concepts, mechanisms, distinctions, how something works or why it\'s done that way (kind: "concept")',
    '- the big ideas and takeaways the lecture is built around, including comparisons and trade-offs (kind: "idea")',
    "",
    "Rules:",
    "- Only use material actually present in the slides. Never invent facts, numbers or examples.",
    '- The front (q) is a single question or an instruction like "Define X" — at most 110 characters, answerable without seeing the slides.',
    '- The back (a) is a complete, self-contained answer in 1-3 sentences, at most 350 characters. No bullet characters, no "see slide 4", no markdown.',
    "- Skip course logistics, titles, outlines, agendas, office hours, exam dates, thank-you slides and reference lists.",
    "- Prefer what an exam would actually ask. If the slides state a definition, a formula in words, a condition, or a cause and effect, favour that.",
    "- Do not write two cards that test the same fact.",
    "",
    'Reply with JSON only: {"cards":[{"q":"...","a":"...","kind":"term"}]}',
    "",
    `Deck name: ${deckTitle || "untitled"}`,
    "",
    "Slide text:",
    "---",
    slideText,
    "---"
  ].join("\n");
}

/* Cut on slide boundaries so no card is built from half a slide. */
function chunk(text, limit) {
  const slides = text.split(/\n(?=\[Slide \d+\])/);
  const chunks = [];
  let cur = "";
  for (const s of slides) {
    if (cur && cur.length + s.length > limit) { chunks.push(cur); cur = s.slice(0, limit); }
    else { cur += (cur ? "\n\n" : "") + s; }
  }
  if (cur.trim()) { chunks.push(cur); }
  return chunks.length ? chunks : [text.slice(0, limit)];
}

function parseCards(raw) {
  let text = String(raw || "").trim();
  /* Reasoning models sometimes wrap the object in prose or a code fence. */
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) { text = fence[1].trim(); }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start < 0 || end <= start) { throw new Error("model returned no JSON object"); }
    data = JSON.parse(text.slice(start, end + 1));
  }
  const list = Array.isArray(data) ? data : data.cards;
  if (!Array.isArray(list)) { throw new Error("model returned no cards array"); }
  return list
    .filter((c) => c && typeof c.q === "string" && typeof c.a === "string" && c.q.trim() && c.a.trim())
    .map((c) => ({
      q: c.q.trim().slice(0, 220),
      a: c.a.trim().slice(0, 600),
      kind: ["term", "concept", "idea"].includes(c.kind) ? c.kind : "concept"
    }));
}

/* json_schema is honoured by some models and 400s on others, so step down. */
const FORMATS = [
  { type: "json_schema", json_schema: { name: "flashcards", strict: true, schema: SCHEMA } },
  { type: "json_object" },
  null
];

async function callModel(key, model, prompt, want) {
  let lastErr;
  for (let fi = 0; fi < FORMATS.length; fi++) {
    const body = {
      model,
      messages: [{ role: "user", content: prompt }],
      temperature: 0.3,
      top_p: 0.9,
      max_tokens: Math.max(1200, want * 320)
    };
    if (FORMATS[fi]) { body.response_format = FORMATS[fi]; }

    let res;
    try {
      res = await fetch(API_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(body)
      });
    } catch (e) {
      throw new Error(`network error reaching NVIDIA: ${e.message}`);
    }

    const text = await res.text();
    if (!res.ok) {
      const detail = (() => { try { const j = JSON.parse(text); return j.detail || j.title || j.error?.message || text; } catch { return text; } })();
      if (res.status === 401 || res.status === 403) { throw new Error(`NVIDIA rejected the key (${res.status}). Check NVIDIA_API_KEY.`); }
      if (res.status === 404 || res.status === 410) { throw new Error(`model "${model}" is unavailable: ${detail}`); }
      if (res.status === 429) { throw new Error("rate limited by NVIDIA — wait and rerun"); }
      /* A format the model won't take: try the next one down. */
      if (res.status === 400 && fi < FORMATS.length - 1) { lastErr = new Error(detail); continue; }
      throw new Error(`NVIDIA returned ${res.status}: ${String(detail).slice(0, 300)}`);
    }

    const json = JSON.parse(text);
    const choice = json.choices?.[0];
    const content = choice?.message?.content ?? "";
    if (choice?.finish_reason === "length") {
      lastErr = new Error("response hit max_tokens before finishing");
    }
    try {
      const cards = parseCards(content);
      if (cards.length) { return { cards, usage: json.usage || {} }; }
      lastErr = new Error("model returned zero usable cards");
    } catch (e) {
      lastErr = e;
      if (fi < FORMATS.length - 1) { continue; }
    }
  }
  throw lastErr || new Error("could not get cards from the model");
}

/* ---------- main ---------- */

function deckTitle(file) {
  return basename(file, extname(file)).replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim() || "Untitled deck";
}

function classFor(file, forced, roots) {
  if (forced) { return forced; }
  const full = resolve(file);
  /* Name the class after the folder the deck sits in, unless that folder is
     an input root given on the command line and the deck sits loose in it. */
  const parts = full.split("/");
  const parent = parts[parts.length - 2] || "Imported";
  if (roots.some((r) => resolve(r) === full)) { return "Imported"; }
  return parent.replace(/[_-]+/g, " ").trim() || "Imported";
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !opts.paths.length) { console.log(HELP); process.exit(opts.help ? 0 : 1); }

  const key = (process.env.NVIDIA_API_KEY || "").trim();
  if (!key && !opts.dryRun) {
    console.error("NVIDIA_API_KEY is not set.\n  export NVIDIA_API_KEY=nvapi-...\nOr pass --dry-run to check extraction without calling the API.");
    process.exit(1);
  }

  const files = [];
  for (const p of opts.paths) {
    try { files.push(...await collect(p)); }
    catch (e) { console.error(`! ${p}: ${e.message}`); }
  }
  const usable = files.filter((f) => SUPPORTED.has(extname(f).toLowerCase()));
  const skipped = files.filter((f) => !SUPPORTED.has(extname(f).toLowerCase()));

  if (!usable.length) {
    console.error("No readable slide files found. Supported: .pptx .docx .txt .md .vtt .srt");
    if (skipped.length) { console.error(`Skipped ${skipped.length} other file(s), including ${skipped.slice(0, 3).map(basename).join(", ")}`); }
    process.exit(1);
  }

  const classes = new Map();
  const decks = [];
  let totalIn = 0;
  let totalOut = 0;
  let failures = 0;

  for (const file of usable) {
    const title = deckTitle(file);
    let text;
    try {
      text = (await extract(file)).trim();
    } catch (e) {
      console.log(`skip  ${title} — ${e.message}`);
      failures++;
      continue;
    }
    if (text.length < 200) {
      console.log(`skip  ${title} — only ${text.length} characters of text`);
      failures++;
      continue;
    }

    const className = classFor(file, opts.className, opts.paths);
    if (!classes.has(className)) {
      classes.set(className, { id: `imp-cl-${classes.size + 1}`, name: className, on: true });
    }

    if (opts.dryRun) {
      const slides = (text.match(/\[Slide \d+\]/g) || []).length;
      console.log(`ok    ${className} / ${title} — ${text.length} chars${slides ? `, ${slides} slides` : ""}, 1 request`);
      continue;
    }

    /* One request per deck. A deck too big for one request is split on slide
       boundaries and the cards are shared out across the pieces. */
    const pieces = chunk(text, CHUNK_LIMIT);
    const cards = [];
    for (let i = 0; i < pieces.length; i++) {
      const want = Math.max(1, Math.round(opts.n / pieces.length));
      try {
        const got = await callModel(key, opts.model, promptFor(pieces[i], want, title), want);
        cards.push(...got.cards);
        totalIn += got.usage.prompt_tokens || 0;
        totalOut += got.usage.completion_tokens || 0;
      } catch (e) {
        console.log(`fail  ${title}${pieces.length > 1 ? ` (part ${i + 1}/${pieces.length})` : ""} — ${e.message}`);
      }
    }

    if (!cards.length) { failures++; continue; }
    decks.push({
      id: `imp-dk-${decks.length + 1}`,
      classId: classes.get(className).id,
      title,
      source: basename(file),
      on: true,
      cards: cards.slice(0, opts.n)
    });
    console.log(`ok    ${className} / ${title} — ${Math.min(cards.length, opts.n)} cards`);
  }

  if (opts.dryRun) {
    console.log(`\n${usable.length - failures} deck(s) ready, ${usable.length - failures} request(s) would be made. No API calls happened.`);
    return;
  }

  if (!decks.length) { console.error("\nNo cards were generated."); process.exit(1); }

  const payload = {
    app: "slide-deck-flashcards",
    version: 1,
    exportedAt: new Date().toISOString(),
    generator: `nvidia:${opts.model}`,
    classes: [...classes.values()],
    decks
  };
  await writeFile(opts.out, JSON.stringify(payload, null, 2), "utf8");

  const cardCount = decks.reduce((n, d) => n + d.cards.length, 0);
  console.log(`\nWrote ${resolve(opts.out)}`);
  console.log(`${cardCount} cards, ${decks.length} decks, ${classes.size} classes${failures ? `, ${failures} deck(s) failed` : ""}.`);
  if (totalIn || totalOut) { console.log(`Tokens: ${totalIn} in, ${totalOut} out.`); }
  console.log("Open the app -> Settings -> Import, and pick that file.");
}

main().catch((e) => { console.error(`\n${e.message}`); process.exit(1); });
