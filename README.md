# Dance Breakdown

> [!IMPORTANT]
> **This project isn't accepting outside contributions right now.** The code is public to read, but issues and pull
> requests from others are closed without being read. It's nothing to do with you or the quality of your work: this is a
> one-person project without the time to review contributions fairly. Please don't spend yours on it.
> See [CONTRIBUTING.md](CONTRIBUTING.md).

A small web app for breaking down a Video: an ordered sequence of Segments with notes, beside the recording.
A teacher can turn a recording into a lesson or critique a student with it, and anyone can review their own.
It began with partner dances, so a Segment can also have remarks for leaders and followers, and is becoming an app for any sport or craft.

The app runs at <https://alexfeigin.github.io/dance-breakdown/>.

## What it does

- **Breakdowns** with a title, description, song, tempo, one Video and any number of Segments. Search them, sort them into folders, duplicate them, and bring back deleted ones from the Trash.
- **Segments** are added, dragged into order and annotated. The Move Library suggests names for them.
- **Cuts** say when each Segment starts. In Cut mode, press almost any key or tap while the Video plays. Then play or loop a single Segment.
- **View mode** shows each Segment's notes as the Video reaches it.
- **The Video** is a file from the device or from Google Drive, with speed, mirror and jumps.
- **To take away:** Markdown, a printable handout, and JSON for one Breakdown or a full backup.
- **Without an account**, everything stays in this browser. **With Google Drive**, Breakdowns and Videos are saved in the user's own Drive,
  open on other devices and can be shared with others.

Exactly how it behaves, also when something fails, is in the [contracts](docs/contracts/). The words are in the [glossary](GLOSSARY.md).

## Development

Vue 3, TypeScript and Vite, as static files without a backend.

```bash
npm install
npm run dev           # http://localhost:5173
npm test              # unit tests
npm run verify        # lint, types, unit tests, build and docs checks
npm run test:browser  # whole tasks in Chromium, on a fresh build
npm run coverage      # both suites, and the lines each user flow has covered
npm run preview       # serve the production build
```

None of this needs Google credentials. The browser tests fake Google, and install Playwright's Chromium on the first run.

- [Coding standards](CODING_STANDARDS.md): patterns to follow, and where code goes
- [Testing](docs/testing.md): what is tested, and how a test is designed
- [Google Drive setup](docs/drive-setup.md): run the app against Google
- [Decisions](docs/adr/) that are hard to reverse
- [AGENTS.md](AGENTS.md): how agents work in this repo

## Publishing

The app is a subfolder of the `alexfeigin.github.io` user-site repo:

```bash
npm run publish:site -- --dry-run          # build and show what would change
npm run publish:site                       # commit and push to the Pages repo
npm run publish:site -- -m "Custom message"
```

The script needs clean source that is pushed to its upstream branch. It clones the Pages repo into the ignored `.pages/` folder,
runs the tests and build, and replaces only `dance-breakdown/`. It refuses to go on if anything else would change.

**Links in the app must be relative**, such as `./logo.png`. The build has `base: './'` and hash routes, so that it works from any folder,
and a link that starts with `/` works locally but breaks on Pages. Routes without `#`, or absolute URLs for a sitemap, would need a
fixed `base: '/dance-breakdown/'` and a `404.html`.
