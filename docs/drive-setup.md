# Run the app and configure Google Drive development

## Start from a clean checkout

The setup was added on `drive-key-setup`. Until it is merged into `master`, start
from that branch. If the current checkout contains the local experiment, leave
it intact and work in a separate clone or worktree.

```sh
git clone --branch drive-key-setup https://github.com/alexfeigin/dance-breakdown.git
cd dance-breakdown
```

Use Node.js 24 or 26 with npm. Run these commands from the repository root.

```sh
npm ci
npm test
npm run build
npm run dev
```

Open the URL printed by Vite (normally <http://localhost:5173/>). Expect the
Breakdown list. A fresh browser starts empty. Choose **Create locally**,
edit the title, reload and export a backup. The build
type-checks the app and produces `dist/`. None of these steps requires Google
Cloud, an API key or a running probe.

## Configure the Drive development origin

Google Cloud holds the key. The [checked-in configuration](../scripts/drive.config.json)
identifies the project, OAuth web client and browser key. The key ID selects the
resource in Google Cloud. It cannot be used as the browser key.

If `.env.drive.local` already exists, run `npm run drive:setup` to check and
reuse it. For a new machine, install the [Google Cloud CLI](https://cloud.google.com/sdk/docs/install)
and sign in with an account that can retrieve keys in the `dance-breakdown`
Cloud project. Being an OAuth test user alone does not grant that permission.

```sh
gcloud auth login
npm run drive:setup
```

The script calls [get-key-string](https://docs.cloud.google.com/sdk/gcloud/reference/services/api-keys/get-key-string)
with the full key resource name. Your default gcloud project stays unchanged.
It writes the three Vite settings to the ignored `.env.drive.local` with owner-only
permissions. It never prints the key. The settings are `VITE_DRIVE_PROJECT`
(numeric Picker app ID), `VITE_DRIVE_CLIENT` (web OAuth client ID) and
`VITE_DRIVE_KEY` (browser key). Do not print or commit the file.

Start or restart Vite after setup. Use the exact origin registered with Google.

```sh
npm run dev -- --mode drive --host localhost --port 5174 --strictPort
```

Open <http://localhost:5174/>. This loads the settings for development. Choose
**Open from Google Drive** and select a test account. Allow pop-ups for this
origin. The app uses `drive.file` to find or create **Dance Breakdown** in
My Drive and its **Videos** and **Breakdowns** folders. Check the account
and file list, then use **Switch account** to reconnect. The connection
survives reloads and browser restarts until the token expires, after which
**Open from Google Drive** reconnects the same account. **Disconnect**
clears the app session and the remembered account. It leaves the Google grant
and Drive files intact.
Only files authorized for this app are visible. Open a .breakdown to view its contents. To test a private save, create a
disposable Local Breakdown and choose **Save to Google Drive**. Confirm the
account, then reopen the file in a fresh browser with that account.
See the [document contract](contracts/drive-documents.md). Use **Open another Breakdown** in the Breakdowns tab to open a shared Breakdown.
For a linked video that needs separate authorization, select **Authorize linked video**.
Keep Picker frame URLs out of logs and screenshots because they can contain credentials. The OAuth login
inside the app is separate from the CLI login. If port 5174 is busy, check
whether the local experiment is already running there. Switching to 5173
or `127.0.0.1` changes the origin and the browser storage you see.

## Troubleshooting

If retrieval fails, confirm the API Keys API is enabled in the project and the signed-in
account has [apikeys.keys.getKeyString](https://docs.cloud.google.com/api-keys/docs/reference/rest/v2/projects.locations.keys/getKeyString).
If the key is replaced, update the key ID in Git, move the old local file aside,
run setup again and restart the development server. The script checks the format
of an existing key. It does not contact Google to check whether that key is still active.
The setup tests exercise a simulated CLI, invalid output, permission errors,
configuration reuse and CI injection. Live retrieval on a new machine remains
to be verified. Confirm file creation and a working Google request separately.

## Browser and publishing boundaries

- Only Vite's `drive` mode loads this file. The ordinary build works without Google.
  The default Pages publisher does not provide `VITE_DRIVE_CLIENT`. On that
  build, **Open from Google Drive** explains that Drive is unconfigured.
  To enable workspace discovery on a static host, set `VITE_DRIVE_CLIENT`
  at build time and register the host's exact HTTPS origin (without a subpath)
  in the OAuth web client. Run `npm run build` and serve `dist/` at the desired
  path. This step only needs the public client ID. Google Picker in the app and probe
  also needs the project number and restricted key.
  A browser build that uses the key exposes it to its visitors. Keep the key restricted.
- This development key allows `http://localhost:5174/*` and the Google Picker and
  Drive APIs. Keep a separate key for a deployed origin. Configure the OAuth
  JavaScript origin separately. Check [Picker's current website restrictions](https://developers.google.com/workspace/drive/picker/guides/web-picker)
  for the hosted Picker frame. Never put an OAuth client secret or access token in Vite settings.
- On a clean CI runner, supply `DRIVE_API_KEY` from a secret scoped to the setup
  step instead of logging in interactively. Keep the generated file and Drive
  builds out of caches and source commits. No GitHub Actions secret is required
  by the current publisher.
- The existing Pages publisher commits built files to a second Git repository.
  It checks for Google API key strings before copying the build. A CI secret would
  still end up in that repository if the compiled JavaScript contained the key.
  Before publishing a Drive-enabled build, use deployment that serves the build
  directly without committing it, or load the browser configuration from a
  separately hosted resource. Both approaches still expose the browser key to visitors.

## Provisioning a separate development project

Create a Google Cloud project, enable Drive, Picker and API Keys APIs, and set up
Google Auth Platform for the `drive.file` scope. For an external app in Testing,
add both creator and recipient as test users. Create a web OAuth client for the
development origin and a browser key restricted to the required sites and APIs.
Use the project ID, numeric project number, web client ID and key ID from the
project in the configuration. Keep the key value out of that file.
