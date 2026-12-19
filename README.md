# WCS Sequence Planner

A small web app for building West Coast Swing lesson plans: ordered sequences of
patterns with shared notes, leader and follower remarks, and a video player
beside them for reviewing a routine. Grew out of the single-page mockup kept in
[`docs/mockup.html`](docs/mockup.html).

## Features

- **Multiple lesson plans**, each with a title, description, optional video, and a list
  of patterns. Create, duplicate, search, delete.
- **Pattern cards**: drag (mouse or touch) or use the ⋯ menu to reorder, insert,
  duplicate or delete (with *Undo removal*). Notes, leader and follower fields stay hidden
  until you add them. *Compact view* collapses the cards to their titles.
- **Pattern library**: reusable pattern names with default notes, used by the
  *+ Add pattern* menu (searchable; typing an unknown name creates it). *Save to library*
  from any card.
- **Video**: a local file (played in the browser, never uploaded) or a YouTube link.
  ±5s, restart, speed, and *Mirror* (flips the picture like a studio mirror).
  - **Timestamps**: *Mark video time* on a pattern, click the ▶ chip to jump there, or type a time.
  - **Loop this pattern** repeats from the pattern's timestamp to the next one.
  - A local file can't be stored, so after a reload the plan asks you to re-open it.
- **Export**: copy as Markdown (the same format as the mockup), download `.md`, a printable
  handout view, and JSON export/import of one plan or a full backup.
  - Import also accepts the mockup's saved data. To get it, open the mockup page, run
    `copy(localStorage.getItem('wcs-footwork-lesson-notes-v1'))` in the browser console,
    paste the result into a `.json` file, and import that file.

All data lives in the browser's IndexedDB. There is no server or account. Use
**Backup → Export everything** to move plans between devices or browsers.

Known limitation: editing in two tabs at once means the tab that saves last wins.

## Stack

Vue 3 + TypeScript + Vite, vue-router (hash mode, so the build works from any static host),
`idb-keyval` for storage, `vue-draggable-plus` (SortableJS) for touch-friendly drag and drop,
Vitest for unit tests.

## Development

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # unit tests (markdown, time/YouTube parsing, import/export)
npm run build      # type-check + production build into dist/
npm run preview    # serve the production build
```

`dist/` is plain static files and can be deployed to GitHub Pages, Netlify, Cloudflare Pages, etc.

## Layout

```
src/
  lib/            pure logic: types, markdown export, time & YouTube parsing, import/export, seed data
  composables/    reactive store + IndexedDB persistence, local-video registry, status flash
  components/     PatternCard, VideoPanel, DropMenu, AutoTextarea, CopyDialog
  views/          Plans list, Plan editor, Print handout, Library
```
