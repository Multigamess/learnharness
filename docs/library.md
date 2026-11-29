# Library: reading books in the app

The Library holds PDFs you read inside LearnHarness. While reading, you can ask about an exact spot on a page or highlight it; both stay pinned to that page.

## Add a book

Open **Library** in the sidebar, then:

- in the browser, press **Browse…** to walk your folders and pick one or several PDFs, or drop PDFs onto the page;
- in the desktop app, choose PDFs with the system's file dialog or drop them onto the page;
- anywhere, paste a file's full path.

**Browse…** opens a file browser inside the app: the usual folders and the drives on the left, the current folder's subfolders and PDFs on the right, a field to type or paste a folder's path, and a filter. Only folders and PDFs are listed. Click PDFs to select them and confirm, or double-click one to add it at once. PDFs already in the Library are marked. The browser reopens on the last folder you used. It is also what **Locate…** and a course's material use.

The app cannot use the browser's own file dialog for this: a web page is never told the path of a file picked that way, and a book is a path.

### A copy in the app, or a pointer to your file

By default the app **keeps its own copy** of each PDF you add, in its data folder beside the book's questions and notes. Your file stays where it is and is never changed; the book simply no longer depends on it. Move it, rename it or delete it, and the book still opens. The copy travels with the data folder, so backing that folder up backs up the books too.

Untick **Keep a copy in the app** before adding to make the book a **pointer** instead: the app then stores only the file's path and a fingerprint, which suits a very large scan you do not want twice on disk. A pointed-at book shows as missing when its file moves; use **Locate…** to point it at the new location. The choice is remembered for the next books.

- A book added before this option existed, or added as a pointer, has a **keep a copy** button on its row in the Library.
- A PDF dropped onto the page in the browser is always kept as a copy: the browser gives the app the file, not its location.
- Adding the same PDF twice gives the same book, even under another file name when a copy is kept.
- For a book with a copy, **Locate…** replaces the copy with another file (a new edition, say).
- Removing a book deletes its questions, highlights, notes and the app's copy. Your own file is never touched.

A copy costs disk space: each kept book exists twice on the computer.

The path passes the same guard as other learner files: known credential and private locations are refused, and the optional allowed-folders setting applies. Browsing is under that guard too: protected folders are not offered and cannot be opened, hidden and system entries are not listed, and nothing is read but folder listings.

## Read

The reader opens at the page you last read. The top bar has the page field (type a number, press Enter), zoom, the table of contents, the exercises, and the questions panel.

Pinch on a touchpad, or hold Ctrl and turn the mouse wheel, to zoom the PDF between 50 % and 300 % around the pointer: the point under it stays where it is. Over the PDF this zooms the PDF, not the whole window. During the gesture the pages stretch their current picture, then redraw sharply a moment after it ends.

### Contents read from the printed contents page

Many PDFs print a table of contents but carry no bookmarks. For those, the app reads the printed one, so the Contents list still works:

1. **Finding it.** Among the first 40 pages, it looks for a page headed "Contents", "Table des matières", "Sommaire" or the like (or a run of pages made of dotted contents lines), and the pages that follow it while they still read like contents.
2. **Listing the entries.** The Cheap model reads those pages' text and lists each line: its title, its level and its printed page number. It also repairs what the extraction breaks (accents, ligatures). One short text call per book. Without a Cheap model, or when its list does not match the text, a line parser lists them instead; titles may then keep some extraction damage.
3. **Placing them.** Printed page numbers are not PDF page numbers (the front matter shifts them). The app reads the page numbers printed in each page's header or footer, keeping only those a nearby page agrees with. Where none can be read, it uses where the titles appear in the book. An entry whose page cannot be placed is shown greyed out.

It happens on its own when a PDF without bookmarks is added, and otherwise the first time Contents is opened (a few seconds). The result is kept with the book; **Read the contents page again** (the circular arrow) redoes it, for example after setting up a Cheap model. The list shows each entry's printed page number; clicking goes to the right PDF page. A scanned PDF has no text to read, so this does not work for it yet.

Pages are drawn on demand, and the file is loaded in ranges, so long books and large scans open without loading the whole file.

## Progress

The reader keeps track of how far you are, in two ways. Both are saved with the book, and the Library (and each course page) shows them under the book's title: **Read: 35 %**, **Exercises: 12/40**.

**Sections read.** Every entry of the Contents list has a box. Tick it once you have read that part. Ticking a chapter ticks its sections; ticking a chapter's last section ticks the chapter; unticking a section unticks the chapter above it. The top of the list shows how much of the book the ticked parts cover, **by pages**: a 40-page chapter counts four times a 10-page one. A part runs from its first page to the next entry at its level, the last one to the end of the book. This works with the PDF's own bookmarks and with contents read from the printed contents page.

**Exercises.** The app looks through the PDF's text for exercise headings: "Exercice 3 : Distance ultramétrique", "Exercice I.2.4.", "Exercise 2.4", "Problème 2", "Ex. 5". It does this when the book is added, or the first time it is opened. A heading counts at the start of a line and with a capital letter, so "l'exercice 3 montre que…" is not one. The contents pages are skipped. After a heading such as "Correction", "Corrigés", "Solutions" or "Indications", an exercise already listed comes back as its solution and is not counted again. Once every listed one has had its solution, the same number is a new exercise: the next exam paper, or the next chapter's numbering.

Each exercise is **to do**, **done**, or **to go over again** (done once, worth redoing). Change it in two places:

- **On the page**: a box in the left margin, beside the exercise's heading. A click moves it from to do to done, then to go over again, then back to to do.
- **In the Exercises list** (the checklist button in the top bar, or the Exercises tab of the side list): grouped by chapter, or by page on a sheet without contents. Tick the box for done. The circular arrow marks it to go over again. The cross takes it off the list. Clicking a name goes to the exercise. Filters show what is left to do, or what to go over again.

An exercise the search missed can be added by hand, on the page in view: type its name at the bottom of the list. **Search the text again** reads the text once more. The marks are kept, and the exercises you took off the list stay off. A scanned PDF has no text, so its exercises can only be added by hand.

## Select a region

Drag a rectangle over anything on a page: a formula, a proof step, a figure. A small toolbar appears under the selection.

- **Ask** (or the Enter key) opens a question about that region in the questions panel.
- **Explain** opens the same panel for your own explanation of the passage: you write why each step follows, and the companion checks it. It says what is right, names the first gap and asks a question that lets you repair it, without writing the reasoning for you. It never certifies a whole proof as correct. The two modes can be switched in the panel before sending.
- **Teaser** has the companion pose one small problem about the region (see [Brain teasers](#brain-teasers)).
- **Save** files the region in the book's theorem bank, to be stated from memory later (see [The theorem bank](#the-theorem-bank)).
- **Note** pins a remark of your own to the region (see [Notes](#notes)).
- A **color** highlights the region. Click a highlight later to ask about it, change its color, or remove it.

The toolbar moves above the selection when there is no visible room below it, and on a narrow page it keeps its buttons but drops their labels. Escape clears the selection.

In a wide window the questions panel and the contents list sit beside the PDF. In a narrow one, questions dock under the PDF and the contents list floats over it and closes when you pick an entry, so the page keeps its width.

Selection is by region, not by text, so it works the same on formulas, figures and scanned pages. There is no text selection, copy, or in-PDF text search yet.

## Ask

A question opens a thread pinned to the region. Follow-up questions continue the same thread. A marker in the page margin reopens it, and the panel lists every thread in the book.

Each thread sends the model:

- the selected region, re-rendered from the PDF as an image at reading-glass resolution;
- the whole page as an image, for context;
- text extracted from that page and its two neighbours, when the PDF has a text layer;
- your questions and its earlier answers in that thread.

The model can also **consult the rest of the book** before it answers: search its text for a label or phrase ("Lemma 3.2"), read the extracted text of pages, and look at pages as images. It is instructed to do so only when the answer depends on something stated elsewhere, and to cite the PDF page it relied on as (p. N). While it looks, the panel shows what it is doing; afterwards the answer lists the pages it consulted, and each one jumps to that page.

Search matches literal text, so it cannot find formulas, and a scanned book has no text to search; the model can still look at pages. The book's text is extracted once per file version and kept in `books/<id>/text.json`. When the PDF is no longer at its path the model answers from the page alone and is told to say what it is assuming.

Every field where you write to the companion (a question, a follow-up, your explanation, a statement from memory, an answer to a teaser) has a **Dictate** bar under it. It is the app's own dictation: it needs a Deepgram key (Settings → Providers) and uses the dictation language chosen in Settings. Spoken words are added to what is already typed; sending while still dictating waits for the last words; Escape cancels the dictation without leaving the view; the dictation shortcut works while the focus is in the field. Notes have no dictation.

Answers use the **Strong** model slot, which must accept images. Region and page images, the nearby text and your questions are sent to that model's provider. Answers continue if you leave the page; **Stop** keeps the partial reply.

## The theorem bank

The bank holds the statements of a book you want to be able to state from memory: definitions, theorems, lemmas. Select the statement on the page and press **Save**. The model reads the region and files it with its kind, the book's own label ("Theorem 3.1") and a short title that names the subject without giving the content away. Saved statements carry a bar in the page margin. If no model is available the statement is still saved, untitled; name it under **Rename**.

The **Bank** tab of the panel, and the bookmark button in the top bar, list the entries. What is due comes first, and the button shows how many are due.

**Recall** opens an entry by name only. The statement is covered on the page while you write it from memory. When you send, the companion compares your statement with the book's as mathematics, not as wording: it lists a dropped hypothesis, a wrong quantifier or an inequality of the wrong strictness, says what goes wrong without it, and ends with a suggested verdict. The book's statement is shown beside its reply. A recall does not consult the rest of the book.

You then rate yourself, and that rating sets when the entry returns:

| Rating | Next recall |
| --- | --- |
| **Got it** | The gap is multiplied by 2.5, up to 180 days. |
| **Partly** | The gap is halved, down to one day. |
| **Missed** | In ten minutes, and the gap starts over. |

A new entry is first due the next day. "I can't recall it" counts as a miss and shows the statement. The companion's verdict is highlighted among the three buttons as a suggestion; only your click is recorded, once per recall.

Expanding an entry shows the saved region, its past recalls, **Rename** and **Remove**. Removing an entry keeps the recalls already written; they then appear in the Questions tab.

## Brain teasers

A teaser is one small problem meant to build intuition for what is on the page: solvable in the head or in a few lines, in two to five minutes. Select a region and press **Teaser**, or press the lightbulb in the top bar for a teaser on the whole current page. Nothing has to be typed first.

The companion poses the problem and stops. Typical shapes: predict before computing, find the smallest counterexample once a hypothesis is dropped, true or false with a reason, the degenerate case, the same idea in another setting. Answer in the thread: it says whether you are right, gives the one-line reason when you are, and when you are not it points at a check you can run yourself before giving the solution. "Another" asks for a new one on the same region.

A teaser is a thread like any other: it has a lightbulb pin in the page margin and appears in the Questions tab. It uses the Strong model and can consult the rest of the book.

## Notes

A note is a remark of your own pinned to a region of a page. Select the region and press **Note**: the note opens in the panel, ready to type.

- The text is Markdown with LaTeX between dollar signs. It is saved as you type; **Preview** shows it typeset, and double-clicking the preview returns to editing.
- Pictures can be added with **Add picture**, pasted from the clipboard, or dropped on the note: a photo of a handwritten derivation, a screenshot, a figure from elsewhere. Any format the browser can read is stored as PNG or JPEG, scaled down to 2000 pixels on its longest side. A note holds up to 12 pictures.
- A note has a square pin in the page margin, and the **Notes** tab lists every note in the book. A note left with no text and no picture is discarded when you leave it.

Notes are not sent to any model.

## Courses

A course gathers what belongs to one subject: its PDFs (the textbook, the lecture slides, problem sheets) and its teaching and practice sessions. The Library lists courses above the books; **Create** makes one and opens its page.

A course is the top-level folder of the same name in the sidebar, not a second structure. Sessions filed in that folder or in its subfolders are the course's sessions, wherever they were filed from.

On a course page:

- **About this course**: the course's own page, at the top. Keep links there (the teacher's site, the course's page on the university site, a forum) and free notes (the exam dates, what to read first), in Markdown with $LaTeX$. **Add links and notes** opens the form, and the pencil or a double-click on the notes edits them again. A link needs an address; its name is optional, and the address shows when there is none. An address typed without `https://` gets it, and an email address becomes a mail link. Only web and mail links are accepted. Links open in the system browser on the desktop and in a new tab in a browser. Saved on **Save** (or Ctrl+Enter); never sent to a model.
- **Material**: add PDFs by path, by picker or by drop, several at once, or pick a book already in the library. Each book row has a selector to move it to another course or out of any. Slides sort by the number in their title.
- **Sessions**: add an existing session that is in no course, or take one out; both only move it between folders. A new session starts outside any course: add it afterwards here, or drag it onto the folder in the sidebar.
- A line at the top counts the statements due for recall across the course's books.

To delete a course, delete its folder in the sidebar. That also deletes the sessions inside it, as it always has; the course's books stay in the library, unfiled. Slides are supported as PDF only: export a PowerPoint deck to PDF first.

## Where it is stored

Under the learning-data folder:

| Data | Files |
| --- | --- |
| The book record: path, reading position, course, threads (questions, explanations, recalls, teasers), highlights, bank entries and their recall history, notes, contents read from the printed contents page, the PDF's bookmarks with their pages, progress (sections read, exercises and their status) | `books/<id>/book.json` |
| The app's own copy of the PDF, when the book keeps one | `books/<id>/book.pdf` |
| A PDF arriving from the browser, until its last piece | `books/.uploads/` |
| The region and page images of each thread and bank entry, and the pictures in notes | `books/<id>/images/` |
| Courses: the session folders and which session sits in which | the app's existing source organization file |
| A course's own page: its links and notes. Deleting the course's folder leaves this file behind, unread. | `courses/<course id>.json` |

Library threads are separate from teaching sessions and from the knowledge graph: nothing is extracted from them.

## For developers

| Area | Starting points |
| --- | --- |
| Record shapes, input validation, byte ranges | [`src/core/books.ts`](../src/core/books.ts) |
| Storage | [`src/store/books.ts`](../src/store/books.ts), [`src/store/courses.ts`](../src/store/courses.ts) |
| Service: library, PDF bytes, threads, highlights, bank entries | [`src/server/books.ts`](../src/server/books.ts) |
| Recall scheduling (`nextEntrySchedule`) | [`src/core/books.ts`](../src/core/books.ts) |
| The model call, its lookup tools and its instructions | [`src/agent/book-reader.ts`](../src/agent/book-reader.ts) |
| Book text index, search and page rendering for lookups | [`src/server/book-lookup.ts`](../src/server/book-lookup.ts) |
| Contents from the printed contents page: finding the pages, the line parser, placing printed page numbers, checking the model's list (pure); the service's `buildContents` | [`src/core/book-contents.ts`](../src/core/book-contents.ts), [`src/server/books.ts`](../src/server/books.ts), `listBookContents` in [`src/agent/book-reader.ts`](../src/agent/book-reader.ts), `POST /api/books/:id/contents` |
| Progress: section keys, ticking, reading by pages, the exercise heading detector, merging a new search (pure); the service's `progress`, `setSections`, `markExercise`, `addExercise`, `removeExercise`; bookmarks read on the server | [`src/core/book-progress.ts`](../src/core/book-progress.ts), [`src/server/books.ts`](../src/server/books.ts), `bookOutlineEntries` in [`src/server/book-lookup.ts`](../src/server/book-lookup.ts), `app/api/books/:id/progress/**`, [`components/library/exercise-list.tsx`](../components/library/exercise-list.tsx), [`components/library/use-book-progress.ts`](../components/library/use-book-progress.ts) |
| Browsing the computer for a PDF (folder listings under the guard) | [`src/server/book-browse.ts`](../src/server/book-browse.ts), [`components/library/file-browser.tsx`](../components/library/file-browser.tsx) |
| Courses: folders and books read as one view, and each course's own page | [`src/server/courses.ts`](../src/server/courses.ts), [`src/store/courses.ts`](../src/store/courses.ts), [`components/library/course-info.tsx`](../components/library/course-info.tsx) |
| Reader UI, the Library and course pages | [`components/library/`](../components/library/) |
| Routes | `app/api/books/`, `app/api/courses/`, `app/library/`, `app/pdfjs/` |

The browser reader runs pdf.js. Its worker and data files are served from the installed `pdfjs-dist` package by `app/pdfjs/`, outside `/api`, because the worker fetches them itself and the desktop API capability header is only attached to main-frame requests.

Next removes `Content-Length` from route responses, and pdf.js only loads a URL in ranges when it sees that header. The reader therefore drives ranges itself through pdf.js's transport seam (`openBookPdf` in `components/library/pdf.ts`) and takes the file size from `Content-Range`. pdf.js checks the last page when a document opens, so a PDF with a flat page tree is read almost entirely at open; books with a balanced page tree need only a few chunks.

Tests: `tests/books.test.ts`. Some other tests in this repository write into the default `data/` folder, so run the suite with `LH_DATA_DIR` and `LH_AUTH_FILE` pointing at scratch locations when `data/` holds real records.
