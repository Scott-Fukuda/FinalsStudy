# Card file format

Hand this page (or the **Copy the instructions** button in the app's Import
sheet) to whatever AI you use to read your slides. It produces a JSON file; you
import that file into the app.

## The shape

A flat JSON array. One object per flashcard. Nothing else in the file.

```json
[
  {
    "course": "CS 4410",
    "lecture": "Lecture 9 - Virtual memory",
    "term": "What is a page fault?",
    "answer": "A trap raised when a referenced page is not resident in memory.",
    "answer_expanded": "The MMU finds no valid mapping for the virtual address and traps to the kernel, which locates the page, reads it in, updates the page table and restarts the faulting instruction.",
    "kind": "concept"
  },
  {
    "course": "CS 4410",
    "lecture": "Lecture 9 - Virtual memory",
    "term": "Thrashing",
    "answer": "A state where the system spends more time paging than executing, because the working set exceeds physical memory."
  }
]
```

## Fields

| Field | Required | What it does |
|---|---|---|
| `course` | yes | Becomes a class you can switch on and off. Rows with the same course name join the same class. |
| `lecture` | yes | Becomes one deck inside that course. Rows sharing `course` + `lecture` become one deck. |
| `term` | yes | The front of the card. A term to define, or a full question. Under 110 characters. |
| `answer` | yes | The short answer, one or two sentences. Under 350 characters. This is what you grade yourself on. |
| `answer_expanded` | no | The fuller explanation. Hidden until you tap **More context** (or press `m`). Blank lines between paragraphs are kept. |
| `kind` | no | `"term"`, `"concept"` or `"idea"`. Only sets the little chip on the card. Defaults to `"term"`. |

Rows may be in any order — the app groups them. Order within a deck is kept.

### Names it also accepts

So a file written to a slightly different spec still imports:

- front: `term`, `q`, `question`, `front`, `prompt`
- short answer: `answer`, `a`, `answer_short`, `back`
- expanded: `answer_expanded`, `more`, `expanded`, `context`, `detail`, `explanation`
- course: `course`, `class`, `className`, `subject`
- lecture: `lecture`, `deck`, `title`, `topic`

A row missing a front or a short answer is skipped; the rest still import.

## Rules worth passing on

- Plain text only. No markdown, no bullet characters, no `see slide 4`.
- Only use what the slides actually say. Never invent facts, numbers or examples.
- Skip logistics: titles, outlines, agendas, office hours, exam dates, reference lists.
- Don't write two cards testing the same fact.
- About 5 cards per lecture unless you want more.

## Importing it

App → Settings → **Import** → paste the JSON, or **Choose a .json file**.

## Does the browser store the file?

No — the file itself isn't kept, and the app never holds a reference to it.
On import the cards are copied into the browser's `localStorage` under the key
`slidedeck.flashcards.v1`, and that copy is what you study from. So:

- Delete or move the JSON file afterwards; the cards stay.
- Importing the same file twice adds a second copy of those decks.
- Storage is per-browser, per-device. Your phone and your laptop keep separate
  libraries. Settings → **Export everything** gives you a JSON file to carry
  between them.
- Clearing site data for the page wipes the library. Keep the file as a backup.
