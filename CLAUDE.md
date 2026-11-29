# LearnHarness fork: working context

This file is the handover for a new session. `AGENTS.md` also applies (read the Next docs in `node_modules/next/dist/docs/` before writing Next code). Where the two differ on asking questions, the section "How the owner wants to work" below is the owner's own later instruction.

Last updated: 2026-11-28.

## What this is

A personal fork of LearnHarness (`origin`: `github.com/Multigamess/learnharness`; upstream project: `amosblomqvist/learnharness`, not configured as a remote). LearnHarness is a local learning app: Next.js 16 App Router plus an Electron shell, React 19, Tailwind 4, with model calls through pi-ai / pi-agent-core.

The owner is an advanced maths and physics student and engineer, now focused on AI, aiming at a PhD in applied maths / AI. The goal of the fork: make the app the place where they study books (PDFs) and become very strong in maths, and have it open them to new fields.

What the fork adds is the **Library**: read a PDF in the app, select a region of a page, and ask about it, explain it, get a brain teaser on it, highlight it, pin a note to it, or save it to a theorem bank to recall from memory. Books and sessions are grouped into **courses**.

## How the owner wants to work

- **Build first, adjust after.** Their words: "Try to build the app, and we adjust after." Ask only the few decisions that are expensive to undo, state the defaults you chose, build, and show it running. Do not run a long design interview.
- **Reply in the language of their latest message** (French or English). Code, comments and docs stay in English. Interface text is written in English in the code and wrapped in `t()`; its French goes in `src/core/i18n/fr.ts` (see "Interface language" below).
- **Commit or push only when asked.** On 2026-11-28 they had the work committed and pushed straight to `main` of their fork ("tu peux faire sur main de mon fork"). That covered that commit; ask again where the next one should go.
- **Show it running.** They watch and use the browser tab while you test: they scroll, click and rate things. Do not read their actions as app bugs, and do not leave hacks or test state in a tab.
- **Real model calls spend their Claude subscription quota.** The model slots use the Claude Code provider (Strong: opus, Cheap: haiku, Vision: sonnet). Keep real test calls to one or two per feature; use the faux provider in tests.
- **Secrets:** never type, read or repeat API keys or passwords; never read `auth.json` or `*-credentials.json`. If they paste a key in chat, do not use or repeat it, and tell them to revoke it. They enter keys themselves in Settings.

## Commands (Windows 11, Node 24, Git Bash available)

| Task | Command |
| --- | --- |
| Setup after checkout | `npm ci`, then `npm run plugins:setup` (without it `tsc` reports about a hundred plugin errors) |
| Run | `npm run dev`, then http://localhost:3000 |
| Desktop window (Electron, works on Windows) | `npm run desktop:dev`; closing the window stops the server. If npm blocked Electron's install script, first run `node node_modules/electron/install.js`. `desktop:dist` still builds for Mac only. |
| Typecheck | `npx tsc --noEmit` (about 35 s) |
| Lint | `npx eslint <paths>` |
| Book tests | From Git Bash: `LH_DATA_DIR=<scratch>/test-data LH_AUTH_FILE=<scratch>/test-auth.json npx tsx --test "tests/books.test.ts"` |

Rules that came from real incidents:

- **Never run tests against the live profile.** Several upstream test files write sessions, jobs and graph files into the default `data/`, which is the owner's real data. Always set `LH_DATA_DIR` and `LH_AUTH_FILE` to scratch paths. The whole suite needs quoted globs (`"tests/*.test.ts" "tests/*.test.tsx"`) or the Windows command line is too long. About 40 upstream tests fail on clean HEAD on this machine (CRLF, permissions, symlinks); compare against that baseline.
- **Restart the dev server after editing `src/server/*` or `src/agent/*`.** The services (`books`, `sideChats`) are singletons on `globalThis`; hot reload keeps the old code answering.
- **Stopping the dev server:** stopping the npm task leaves the Next process on port 3000. Find the PID with `netstat -ano | grep ":3000 "` and run `taskkill //PID <pid> //T //F`.
- **Reload loop after a forced kill:** if every page reloads endlessly (console repeats "[HMR] connected / [Fast Refresh] rebuilding", nothing hydrates), the Turbopack cache is damaged. Stop the server, delete only `.next/dev/cache/turbopack`, restart.
- **Never delete a tree that contains junctions into the repo** (`git worktree remove --force`, `rm -rf`). It once followed a `node_modules` junction and wiped packages. Recovery: kill the server, `npm ci`, `npm run plugins:setup`.
- **Edit the running app's files atomically.** The owner's tab hot-reloads on every save; a half-applied multi-file change throws in their tab. For a change that spans files, prepare all edits, check them, then write them together.
- `react-hooks/...` ESLint disable comments are themselves lint errors here (the plugin is not installed).
- In `next dev`, the first request to a route compiles it and can take 1 to 3 seconds.

## Architecture rules

Import law, enforced by ESLint:

- `components/**` imports only `@/src/core`.
- `app/**` imports `@/src/core` and `@/src/server`.
- `src/core` is pure (types, validation, no I/O).
- `src/agent` never imports server or store code.
- Stores sit behind ports declared in `src/core/ports.ts` and are wired in `src/server/stores.ts`.

Next 16 specifics: route `params` are Promises; `proxy.ts` replaces middleware; Next strips `Content-Length` from route responses.

## The Library: where things are

User and developer guide: `docs/library.md`. Keep it current when behaviour changes.

| Area | File |
| --- | --- |
| Types, validation, recall scheduling | `src/core/books.ts` |
| File storage | `src/store/books.ts` |
| Service (library, PDF bytes, threads, highlights, bank) | `src/server/books.ts` |
| Book text index, search, page rendering for lookups | `src/server/book-lookup.ts` |
| Progress: section keys, ticking, reading by pages, the exercise heading detector, merging a new search (all pure) | `src/core/book-progress.ts`; service `progress`, `setSections`, `markExercise`, `addExercise`, `removeExercise` in `src/server/books.ts`; bookmarks read on the server by `bookOutlineEntries` in `src/server/book-lookup.ts`; routes `app/api/books/[id]/progress/**`; UI `components/library/exercise-list.tsx`, `use-book-progress.ts`, `progress-bar.tsx`, the boxes in `pdf-page.tsx` |
| Contents from the printed contents page (finding the pages, line parser, placing printed page numbers, checking the model's list; all pure) | `src/core/book-contents.ts`; service `buildContents` in `src/server/books.ts`; model call `listBookContents` in `src/agent/book-reader.ts`; route `app/api/books/[id]/contents` |
| Model call, lookup tools, instructions | `src/agent/book-reader.ts` |
| pdf.js asset allowlist | `src/server/pdfjs-assets.ts` |
| Browsing the computer for a PDF (`GET /api/books/browse`, read-only, under the learner-file guard; a plain module, not part of the `books` singleton) | `src/server/book-browse.ts`, dialog in `components/library/file-browser.tsx`, opened from `pick-pdf.tsx` in browser mode |
| Courses (folders and books read as one view; the only thing stored is each course's own page of links and notes) | `src/server/courses.ts`, store `src/store/courses.ts`, page section `components/library/course-info.tsx` |
| Routes | `app/api/books/**`, `app/api/courses/**`, `app/library/**` (reader `[id]`, course page `course/[id]`), `app/pdfjs/[...file]` |
| Reader UI | `components/library/` (`book-reader.tsx`, `pdf-page.tsx`, `thread-panel.tsx`, `use-book-threads.ts`, `pdf.ts`, `images.ts`, `library-screen.tsx`, `course-screen.tsx`, `pick-pdf.tsx`) |
| Tests | `tests/books.test.ts` (73 tests, faux provider). It sets its own temp data folder before importing anything that loads the config: add server imports there as late `await import(...)`, never as static imports. |

Touch points in upstream files (expect merge work when pulling upstream): `components/sidebar.tsx`, `components/side-thread.tsx` (follows the answer through `components/use-follow-bottom.ts`), `docs/README.md`, `next.config.ts`, `src/core/index.ts`, `src/core/ports.ts`, `src/server/index.ts`, `src/server/stores.ts`, `tests/provider-tracing.test.ts`.

### Decisions the owner made

- Built in core, additively; not as a plugin.
- A Library door in the sidebar, a library page, a reader page with the panel docked right.
- Books were first referenced by path only. On 2026-11-28 the owner asked for the PDF to be copied into the app's data, and approved my proposal: **a copy by default, with the option not to**. A book now keeps its own copy (`copied: true`, file at `data/books/<id>/book.pdf`, origin in `sourcePath`) unless the "Keep a copy in the app" box is unticked; then it is a pointer, as before.
- Selection is by region (drag a rectangle, sent to the model as an image), not by text.
- On 2026-11-28 they asked for three more things, built the same day with these defaults of mine (not yet confirmed by them): notes with pictures pinned to a region; brain teasers as a one-click thread; a course as the existing top-level session folder plus a `courseId` on books, shown in the Library instead of a new sidebar door.

### What is built

- **Reader:** pdf.js in the browser, pages drawn on demand, the file loaded in ranges through a custom transport (`openBookPdf`), outline, zoom, saved reading position.
- **Pinch to zoom** (asked by the owner on 2026-11-29, "like in Edge"): a touchpad pinch arrives as `wheel` events with `ctrlKey`, as does Ctrl + mouse wheel. A non-passive listener on the reader's scroll area takes them (so they zoom the PDF, not the window), zooms continuously between 50 % and 300 %, one layout per animation frame, and keeps the point under the pointer fixed (page + fractions, both axes). A drawn page waits 150 ms after its last size change before redrawing (`REDRAW_DELAY_MS` in `pdf-page.tsx`). Checked with synthetic Ctrl+wheel events in Chrome; not yet with a real touchpad by me.
- **Scrolling while an answer streams** (owner, 2026-11-29: scrolling up during an answer flickered back down): the reader's panel and the side discussions used to jump to the bottom on each piece of text when within 200 px (160 px) of it, so a wheel notch up was undone. `components/use-follow-bottom.ts` now follows only while the learner is at the bottom: a wheel up or any scroll away lets go, scrolling back to the bottom follows again, and their own new message follows again. The main chat already uses `use-stick-to-bottom` and was not changed. Typecheck, lint and the side-thread tests pass; not yet checked during a live answer by me.
- **Contents from the printed contents page** (asked by the owner on 2026-11-29: many PDFs print a contents page but carry no bookmarks): an algorithm finds the contents pages in the first 40 pages of the extracted text; the Cheap model lists the entries (title with repaired accents and ligatures, level, printed page), its list checked against the text; without a model, or when the list is refused, a line parser does it. Printed pages are placed on PDF pages from the page numbers in headers and footers (kept only when a nearby page agrees), else from where the titles appear past the contents pages. Read in the background when a PDF without bookmarks is added (`autoContents`), otherwise the first time Contents is opened; kept as `contents` on the book record; the circular arrow rereads it. Not for scans (no text): a vision pass would be the follow-up.
- **Ask:** a thread pinned to a region. The model gets the region image, the page image, nearby text and the thread.
- **Lookup:** the companion can search the book's text, read pages and view pages as images (up to 6 rounds), and cites pages as (p. N).
- **Explain:** the learner writes their own explanation; the companion names the first gap and asks a repair question. It never certifies a proof.
- **Highlights:** four colors, by region.
- **Theorem bank:** Save a region; the model files it (kind, label, title, LaTeX statement). Recall shows only the name and masks the statement on the page; the companion compares as mathematics and suggests a verdict; the learner's own rating reschedules it (got: gap ×2.5 up to 180 days; partly: gap ÷2, at least 1 day; missed: 10 minutes). New entries are due the next day.

- **Brain teasers:** one click on a selection, or the lightbulb in the top bar for the whole page. The companion poses one small intuition problem and then checks the learner's answer in the same thread.
- **Notes:** a remark pinned to a region: Markdown with LaTeX, saved as typed (the reader owns the debounce), plus pasted, dropped or picked pictures re-encoded in the browser. Never sent to a model. An empty note is discarded on leaving it.
- **Courses:** the Library lists the top-level session folders as courses; a course page shows its PDFs and its sessions. Creating, renaming and filing sessions go through the existing `POST /api/graph/sources`; books carry `courseId`.
- **Progress** (asked by the owner on 2026-11-29: "un système de suivi de progression dans un livre et aussi dans les pdf de tds (cocher les exos faits)"). Built the same day with my defaults, not yet confirmed by them:
  - **Sections read:** a box on every Contents entry (bookmarks or printed contents). Ticking a part ticks its sections; the last section ticks the part; unticking a section unticks the parts above. Stored as keys built from the folded titles of the entry and its parents ("#2" for a repeated title under one parent), so marks survive re-reading the same contents. "Read: N %" is counted by pages: an entry runs to the next entry at its level or above.
  - **Exercises:** found in the extracted text by an algorithm, no model: a capitalized line starting "Exercice/Exercise/Exo/Ex./Problème/Problem…" plus a number (3, 2.4, I.2.4). Contents pages skipped; one per label per page. After a solutions heading ("Correction", "Corrigés", "Solutions", "Indications"), a label already listed is its solution, until each has had one; then the same label is a new exercise (exam papers that restart at 1). Ids are the folded label (roman numbers as digits) plus the occurrence, so a new search keeps the marks. Checked on the owner's PDFs: TD1-e 9 of 9; the calcul book 113, the remaining "Exercice" lines all being corrections; the topology course has none.
  - Each exercise is `todo`, `done` or `review` ("to go over again"). A box in the page's left margin, placed on the heading line by reading the page's text positions in the browser (`exerciseSpots`), cycles them. The Exercises list (checklist button in the top bar, or the second tab of the side list) groups them by chapter, or by page without contents. It has filters, and it can remove an exercise (one found in the text stays removed when the text is searched again), add one by hand on the page in view, and search the text again.
  - The server reads the PDF's bookmarks with their pages once (`book.outline`) and searches the text once (`progress.foundAt`): when the book is added, or on the first `GET /progress`. The Library and course pages show "Read: N %" and "Exercises: d/n" under each book. I checked the screens in Chrome on TD1-e and the calcul book, ticking and unticking one item each, so their data is back as it was.
- **A course's own page** (asked by the owner on 2026-11-29: "the teacher's site links, some info if needed"): an "About this course" section at the top of the course page, with links (name optional, http/https/mailto only, `https://` added when missing) and free notes in Markdown with LaTeX. Edited in a form, saved on Save or Ctrl+Enter (`PATCH /api/courses/:id`), never sent to a model. My defaults, not yet confirmed: explicit Save rather than saving as typed; the section sits above the material.

- **Dictation in the reader:** the panel's `Composer` (questions, follow-ups, explanations, recalls, teaser answers) carries upstream's `DictationBar`, through `useDictation` with an explicit destination. It needs a Deepgram key. I only saw the bar idle; on 2026-11-28 the owner then set up Deepgram and reported that dictation works ("j'ai utilisé deepgram c'est bon"), without saying in which window. Never click it in browser automation: it asks for the microphone permission.

Thread modes: absent (ask), `"explain"`, `"recall"` (with `entryId`), `"teaser"`. Asks stream as NDJSON events: `thread | text | activity | done | error`. Answers are server-owned runs and continue if the page is left.

### Data

Local files under `data/` (git-ignored, no backup, no sync; override with `LH_DATA_DIR`):

- `data/books/<id>/book.json`: the whole record (book, `courseId`, threads, highlights, bank entries with their review history, notes, `contents` read from the printed contents page, `outline` (the PDF's bookmarks with pages), `progress` (finished section keys, exercises with status, removed exercise ids)), rewritten on each change.
- `data/books/<id>/images/<sha256>.png|jpg`: region and page captures and note pictures, stored once per content.
- `data/books/<id>/text.json`: extracted page text for search.
- `data/books/<id>/book.pdf`: the app's own copy of the PDF, for books that keep one. The store reads such a book with this file's current location as its `path`, so the data folder can move.
- `data/courses/<course id>.json`: a course's own page (links and notes). Deleting the course's folder leaves it behind, unread.
- `data/books/.uploads/<id>.part`: a PDF arriving from the browser in pieces (`POST /api/books/upload`, 8 MiB pieces, because the proxy limits request bodies to about 26 MB).

Known limit: one JSON blob per book, and no cross-book view (for example "everything due across all books") without reading every record.

This checkout is a fresh clone (set up on 2026-11-28 with `npm ci`), so its `data/` holds a new profile: the books of the earlier profile (`Abstract Algebra`, `sample-book`) are not in it. Its library holds `Calcul différentiel et analyse complexe` (`book_mx13l820_9b3de5ed`, 247 pages, a copy in the app, a French LaTeX course with no bookmarks and no page labels; its contents were read by the model on 2026-11-29: 71 entries, all placed). It also holds `Topologie-générale-et-calcul-différentiel` (`book_mx1y7dir_a0d9625c`, 127 pages, with bookmarks) and the problem sheet `TD1-e` (`book_mx2all95_adb89769`, 5 pages, 9 exercises). The owner connected the models in this profile on 2026-11-29. `tests/helpers/tiny-pdf.ts` can generate test PDFs.

## Interface language (English / French)

Guide: `docs/i18n.md`. The owner asked on 2026-11-28 for a French/English switch and chose **the whole site, in stages**: screens are translated one at a time, each checked.

- Switch: Settings → General → Language, stored as `general.language` in the settings record, server-rendered in `app/layout.tsx`.
- English is the source and the key: `t("English text")`, `t("page {0} of {1}", [a, b])`, `tn(count, "question", "questions")`, `t("Save##bank")` for a second sense of a word. `t` is a plain function from `components/i18n.tsx`, never called at module scope. Missing French falls back to English.
- Switching remounts the app under `LocaleProvider`; Settings reopens through a session-storage note.
- Translated so far: the Library, the reader, course pages, the sidebar, the home prompts. Not yet: chat screens, Settings (apart from the Language row), graph, chains, dictation, activity dock, dialogs, plugins.
- To translate another screen: `node scripts/i18n-wrap.mjs scan|apply <file>`, fix the listed cases by hand (sentences cut by a value, plurals, single words, module constants), then `node scripts/i18n-keys.mjs` lists the keys still missing from `fr.ts`. `tests/i18n.test.ts` enforces coverage.
- French style chosen by me, not yet confirmed by the owner: « vous » or the infinitive; bank = banque, recall = restituer, save to the bank = retenir, teaser = énigme, highlight = surlignage, course = cours, teaching = apprentissage, practice = entraînement.
- The companion follows the learner's own language; with a French interface it also writes one-click teasers and bank titles in French. The teaching and practice agents are not told the interface language.
- Translating an upstream file makes it diverge from upstream. Translated upstream files so far: `components/sidebar.tsx`, `components/home.tsx`, plus small edits in `app/layout.tsx`, `components/settings/settings-dialog.tsx`, `src/core/settings.ts`, `src/core/settings-resolution.ts`, `src/server/settings-body.ts` and two pinned defaults in `tests/settings.test.ts` and `tests/settings-resolution.test.ts`.

## Current state

- Everything above is committed and pushed to `origin/main` (2026-11-29), except **progress**, which is not committed yet: ask before committing it.
- **Logo (owner's choice, 2026-11-28):** option E of eight proposals, a small white knowledge graph (four nodes) on a blue squircle, iOS style. Source `build/icon-flat.svg` (plus `build/icon-small.svg` for 24 px and below), rendered to `build/icon.ico` and `build/icon.png` by `node scripts/make-icons.mjs`; browser tab icon `app/icon.svg`; one-colour sidebar mark `components/lh-mark.tsx`. The Mac icon (`build/icon.icon`, `build/icon.icns`) still holds upstream's logo: rebuilding it needs Apple's tools.
- Typecheck and lint are clean; `tests/books.test.ts` passes 73 of 73 and `tests/i18n.test.ts` 11 of 11.
- `desktop:dev` (`scripts/desktop-dev.mjs`) waits up to 3 minutes for the dev server before opening the window: the shell's own 30-second budget ran out once while `npm run dev` was still building the core plugins on a machine short of memory.
- Not yet seen on screen by me: the course page's "About this course" section, and the contents list in the reader (the contents were checked through the API only).
- The earlier profile's settings were set to French; this new profile's settings may not be.
- Checked in the browser with real model calls on `sample-book` (earlier profile): Save, Recall, verdict, rating; a note with text and a picture; a teaser on a selection; creating a course and filing a book under it.
- Not yet seen on screen: the companion's suggested rating shown as the primary button; the bookmark button lit while a recall thread is open; the whole-page teaser from the top bar; the selection toolbar's icon-only form on a narrow page; pasting or dropping a picture into a note; a course's session list with real sessions (the owner's profile had none; the logic is unit-tested).
- In dev, the Next badge can sit over the top bar's rightmost button (the bank); it can be dragged away.

## What could come next

Candidates, not commitments. Confirm which one the owner wants before building.

1. **Mastery ledger:** what they actually know, from recalls, explanations and practice. Needs the cross-book view noted above.
2. **Proof problems and timed qualifying-exam mocks.**
3. **Discovery features**, for the "open the mind" goal: one-sitting field tours, an unlock frontier, a bridge finder between fields, "where does this live?".
4. Smaller items: a PDF text layer (text selection, copy, find), a book index (numbered definitions and theorems, notation table), the book's own exercises in practice mode, per-chapter knowledge-graph extraction, a review queue across all books, backup or export of `data/books/`.
5. The next screens to translate, most visible first: the chat screens (`components/chat.tsx`, `question-dock.tsx`, `new-session.tsx`), Settings, the knowledge graph, the activity dock.
6. Follow-ups to the three features above: starting a session directly inside a course (needs a hook in upstream's session creation); a daily teaser drawn from a course's bank and notes; letting the companion read the learner's notes on a page when asked; slides other than PDF.
