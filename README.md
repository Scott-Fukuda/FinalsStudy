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

## Getting cards in

Two ways:

1. **Drop slides on the app** (Add tab). It extracts text from `.pptx`, `.pdf`,
   `.docx`, `.txt`/`.md` in the browser and builds cards with a local heuristic
   engine — no key, no network, nothing leaves the device.
2. **Have your own AI write them.** Hand it [FORMAT.md](FORMAT.md), or the
   *Copy the instructions* button in Settings → Import, point it at your slides,
   and import the JSON it produces. This is the better path for dense slides,
   and it is the only one that fills in the expanded context shown on
   **More context**.

Cards carry an optional `answer_expanded` field: a short answer you grade
yourself on, plus a fuller explanation revealed on demand (`m`, or the
*More context* button). See [FORMAT.md](FORMAT.md) for the full field list.
