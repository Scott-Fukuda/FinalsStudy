# Slide Deck Flashcards

A static web app that turns lecture slides into flashcards you can run through
on your phone while walking around. No build step, no server, no account.

**Live:** https://scott-fukuda.github.io/FinalsStudy/

## What it does

- **Add slides** — drop a `.pptx`, `.pdf`, `.docx`, `.txt`/`.md`, or a whole
  folder of them, or paste the slide text. Each file becomes one deck, and the
  app writes about five cards per deck (you choose the number).
- **Check them over** — every card is editable before it's saved, so nothing
  bad gets in.
- **Study** — tap to flip, swipe right for *Got it* and left for *Again*.
  Cards you miss come back sooner (a five-level Leitner box per card).
- **Hands-free** — reads the question out, pauses so you can answer in your
  head, reads the answer, moves on. This is the walking-around mode.
- **Classes** — switch a class or a single deck off to keep it out of the
  queue. Drag a deck onto another class to move it, or drop files straight
  onto a class.

## Where your stuff lives

Everything — decks, cards, progress — is in `localStorage` in the browser you
used, and nowhere else. It isn't synced. To move it to another device, use
**Settings → Export everything** and import the file on the other side.

Clearing site data in your browser wipes it, so export before you do that.

## How the cards get written

Two engines:

**Local (default, no setup).** Reads the structure of the slide text on your
device and pulls out term/definition lines, acronyms, "X is a …" statements,
figures worth remembering, and the key points of each slide. It drops repeated
headers and footers, skips agenda and thank-you slides, and spreads the cards
across the whole deck instead of mining one dense slide. Nothing leaves the
browser.

**Claude (optional).** Put an Anthropic API key in Settings and the app calls
the Messages API directly from the browser to write the cards instead. Much
better on dense or prose-heavy slides. The key is stored only in your browser
and is sent only to `api.anthropic.com`. If a request fails, the app falls back
to the local engine and tells you why. Get a key at
[console.anthropic.com](https://console.anthropic.com/) — you pay Anthropic
per use; a lecture deck is a fraction of a cent on Haiku, a few cents on Opus.

There's no third option where cards go to a server of mine, because there is no
server of mine.

## Importing cards from elsewhere

**Settings → Import JSON** takes a full export, or a single deck:

```json
{
  "title": "Lecture 9 — Memory Hierarchy",
  "class": "CS 4410",
  "cards": [
    { "q": "What is a page fault?",
      "a": "A trap raised when a referenced page isn't resident in memory.",
      "kind": "term" }
  ]
}
```

So if you'd rather have a chat model write a deck for you, ask it for that
shape and paste the result in.

## Keyboard

| Key | |
|---|---|
| `Space` / `Enter` | flip |
| `1` or `A` | Again |
| `2` or `G` | Got it |
| `←` `→` (or `k` `j`) | back / forward without grading |
| `S` | read aloud |
| `H` | hands-free |
| `E` | edit this card |
| `R` | reshuffle |

## Running it locally

It's plain HTML, CSS and JS — open `index.html`, or serve the folder:

```sh
python3 -m http.server 8000
```

`.pptx` and `.docx` are unzipped in the browser with JSZip, and `.pdf` goes
through pdf.js; both load from a CDN the first time one is needed. Everything
else works offline.

## Layout

```
index.html        markup and the two sheets
css/app.css       tokens, layout, light and dark themes
js/store.js       library, progress, scheduling, import/export
js/extract.js     text out of pptx / pdf / docx / captions / plain files
js/generate.js    the two card writers
js/app.js         views, study session, speech, drag and drop
```

## Generating cards with an open-weight model (NVIDIA)

NVIDIA's API (`https://integrate.api.nvidia.com/v1`) is OpenAI-compatible, but it
returns no `Access-Control-Allow-Origin` header, so a browser **cannot** call it
from this page — the request is blocked before it leaves. It therefore runs as a
prep step on your own machine, which also keeps the key out of a web page:

```sh
export NVIDIA_API_KEY=nvapi-...              # from build.nvidia.com
node tools/make-cards.mjs ~/Desktop/ECON\ 1110 --n 5
```

One API request per slide deck. Each folder becomes a class, each file a deck.
It writes `cards.json`; open the app, Settings → Import, and pick that file.

- `--dry-run` reports what it found and costs nothing.
- `--model ID` picks another model (default `nvidia/nemotron-3-ultra-550b-a55b`;
  `nvidia/nemotron-3.5-lightning-30b-a3b` is the fast, cheap one). Current list:
  `curl -s https://integrate.api.nvidia.com/v1/models`
- Reads `.pptx`, `.docx`, `.txt`, `.md`, `.vtt`, `.srt`. For PDFs, drop them on
  the app instead — it extracts PDF text in the browser.

The in-app generators are unchanged: the local heuristic engine, and the
optional Claude key, which does work from the browser because Anthropic sends
CORS headers for direct browser access.
