# Dance Breakdown

> [!IMPORTANT]
> **This project isn't accepting outside contributions right now.** The code is public to read, but issues and pull
> requests from others are closed without being read. It's nothing to do with you or the quality of your work: this is a
> one-person project without the time to review contributions fairly. Please don't spend yours on it.
> See [CONTRIBUTING.md](CONTRIBUTING.md).

A small web app for breaking down dance videos: an ordered sequence of Segments
with shared notes, leader and follower remarks, and the Video beside them. A dance
pro can break a Video down into a lesson or critique a student's dancing, and a
student can use it to critique their own dancing and learn on their own.
The MVP is built around partner dances (it started with West Coast Swing).
Grew out of the single-page mockup kept in [`docs/mockup.html`](docs/mockup.html).

## Features

- **Multiple Breakdowns**, each with a title, description, optional Video, and a list
  of Segments. Create, duplicate, search, delete.
  Clicking a tile opens it for editing, or in View mode if you can only view it. Its ⋯ menu has the same actions
  on this browser and in Google Drive: Open (the editor), View mode, Printable handout, Duplicate, Export, Move to folder and Delete.
  Drive adds Share, and this browser adds Save to Google Drive.
- **Trash**: a deleted Breakdown, folder or Drive Video can be brought back with *Undo* right away, or from the Trash for 30 days.
- **Folders** for Breakdowns in this browser and in Google Drive. Saving to Drive keeps the same path and reuses the folders there.
- **Readable URLs**: a Breakdown gets one the first time it is named (`#/breakdown/Footwork_Variations`:
  spaces become underscores, other non-URL characters are dropped). Renaming keeps the URL;
  *More → Edit URL…* changes it, refusing one another Breakdown already uses. Old id links and links from the app's earlier `#/plan/…` URLs still work.
- **Segment cards**: drag (mouse or touch) or use the ⋯ menu to reorder, insert,
  duplicate or delete (with *Undo removal*). Notes, leader and follower fields stay hidden
  until you add them. *Compact view* collapses the cards to their titles.
- **Move Library**: reusable moves that suggest names for Segments (no notes: notes belong to each Breakdown), used by the
  *+ Add Segment* menu (searchable; typing an unknown name creates it). *Save to Move Library*
  from any card.
- **Video**: a file from this device, played in the browser and uploaded only if you save it to Google Drive, or one from Drive.
  ±5s, restart, speed, and *Mirror* (flips the picture like a studio mirror).
  - **Timestamps** (to hundredths, `mm:ss.cc`): set them with *Cut times* below, or with the
    clock (or pen) beside a Segment's name to type one (the × next to it clears it).
  - The time chip plays just that Segment once (to 1.25 seconds past the next one), then pauses.
  - The repeat icon left of it loops the Segment the same way, so you see the transition; click it again to stop.
  - **Cut times** (under the Video) opens a full-window cut screen: the Video, plus a big area to
    cut in that never scrolls or moves. Cut as each Segment starts by pressing almost any key, or by
    tapping or clicking anywhere outside the Video and the buttons. Space plays and pauses, ← →
    jump 5 s, Backspace undoes, and Esc returns to the editor. Each Cut flashes the Video and shows
    its time, and on phones that support it, it also vibrates. The screen shows which two Segments you're
    cutting between, starts at the first Segment without a time, has undo and skip, and ends after
    the last Segment.
    On an empty Breakdown each Cut adds a blank Segment starting there instead (press *Done* at the end),
    so you can time a whole Video first, at any speed, and name the Segments later.
  - A local file can't be stored, so after a reload the Breakdown asks you to re-open it.
  - **Space** plays/pauses the Video from anywhere on the page, except while typing in a field.
- **View mode** (*View* in the editor): the Video with the current Segment's card under it.
  While the Video plays, the card follows the Segment times; pause to step through every
  Segment's notes (‹ ›, arrow keys, or the numbered row) and *Play from here*.
- **Export**: copy as Markdown (the same format as the mockup), download `.md`, a printable
  handout view, and JSON export/import of one Breakdown or a full backup.
  - Import also accepts the mockup's saved data. To get it, open the mockup page, run
    `copy(localStorage.getItem('wcs-footwork-lesson-notes-v1'))` in the browser console,
    paste the result into a `.json` file, and import that file.

**Create** beside **On this browser** starts a Breakdown without an account. The browser stores it in
IndexedDB. Optional **Google Drive** connects to your account and
lists the Breakdowns and Videos in the Drive workspace, next to those on this browser. Its own
**Create** starts a Breakdown in the open Drive folder. Use
**Backup → Export everything** to move Breakdowns between devices or browsers.

If a Breakdown is changed in two places, both versions are safe until you choose the one to keep. A Breakdown in Drive is edited in one tab at a time.
Changes that didn't reach Drive stay on your device, and the app keeps trying to save them.

## Stack

Vue 3 + TypeScript + Vite, vue-router (hash mode, so the build works from any static host),
`idb-keyval` for storage, `vue-draggable-plus` (SortableJS) for touch-friendly drag and drop,
Vitest for unit tests, Playwright for whole tasks in the browser.

## Development

```bash
npm install
npm run dev           # http://localhost:5173
npm test              # unit tests
npm run verify        # lint, types, unit tests, build and docs checks
npm run test:browser  # whole tasks in Chromium, on a fresh build
npm run coverage      # both suites, and the lines each user flow has covered
npm run preview       # serve the production build
```

`test:browser` builds the app into the ignored `.e2e-dist/` and serves it on port 4791.
It fakes Google sign-in and Drive, and fails if any request leaves the machine.
It installs Playwright's Chromium on the first run.
What is tested, and where, is in [`docs/testing.md`](docs/testing.md).
Behaviour that survives failures is specified in [`docs/contracts/`](docs/contracts/).

`dist/` is plain static files and can be deployed to GitHub Pages, Netlify, Cloudflare Pages, etc.

For the Google Drive MVP, see the [live checks](docs/drive-probe.md)
and [how to configure a new machine](docs/drive-setup.md). The current app runs locally
without credentials.

## Publishing

The app is served at <https://alexfeigin.github.io/dance-breakdown/>, a subfolder of the
`alexfeigin.github.io` user-site repo (the same setup as recipe-grams):

```bash
npm run publish:site -- --dry-run          # build and show what would change
npm run publish:site                       # commit and push to the Pages repo
npm run publish:site -- -m "Custom message"
```

The script needs clean source that is pushed to its upstream branch. It clones the Pages repo into the ignored `.pages/` folder
the first time, fast-forwards it, runs the tests and build, and replaces only `dance-breakdown/`
with `dist/`. It then commits and pushes to `master`, and refuses to proceed if anything outside
that folder would change.

### Base path: relative today, fixed sub-path possible later

`vite.config.ts` uses `base: './'` and the router uses hash history, so the same build works from
any folder: `/` locally, `/dance-breakdown/` on Pages, or any other host. recipe-grams instead
sets a fixed `base: "/recipe-grams"`, so its dev server runs at `localhost:port/recipe-grams/`.
Astro needs that for absolute URLs and its sitemap.

- **Keep `./` while** this stays a single-page app with hash routes and no root-relative URLs.
- **Watch out for** links that start with `/`, such as `/logo.png` for a file in `public/`. They
  work at `localhost:port/` but break on Pages, because they resolve to the site root. Write
  `./logo.png` or `` `${import.meta.env.BASE_URL}logo.png` `` instead.
- **Switch to `base: '/dance-breakdown/'` if** the app moves to HTML5 history routes (clean
  URLs without `#`), needs absolute URLs (sitemap, Open Graph tags), or you want dev to match
  production exactly. The cost: the build then only works at that path, and history routes on
  Pages also need a `404.html` fallback.

## Layout

```
src/
  lib/            pure logic: types, markdown export, time parsing, import/export, seed data
  composables/    reactive store + IndexedDB persistence, local-video registry, messages
  components/     SegmentCard, VideoPanel, DropMenu, AutoTextarea, CopyDialog
  views/          Breakdowns list, Breakdown editor, view mode, cut screen, print handout, Move Library
```
