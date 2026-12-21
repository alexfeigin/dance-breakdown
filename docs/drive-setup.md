# Recover the Google Drive development key on a new machine

Google Cloud holds the key. The [checked-in configuration](../scripts/drive.config.json)
identifies the project, OAuth web client and browser key. The key ID selects the
resource in Google Cloud. It cannot be used as the browser key.

## First setup

1. Install the [Google Cloud CLI](https://cloud.google.com/sdk/docs/install) and a version of Node.js supported by the app.
2. From the repository root, sign in with an account that can retrieve keys in the
   `dance-breakdown` Cloud project. Being an OAuth test user alone does not grant that permission.

   ```sh
   gcloud auth login
   npm run drive:setup
   ```

The script calls [get-key-string](https://docs.cloud.google.com/sdk/gcloud/reference/services/api-keys/get-key-string)
with the full key resource name. Your default gcloud project stays unchanged.
It writes the three Vite settings to the ignored `.env.drive.local` with owner-only
permissions. It never prints the key. Rerunning uses a matching local configuration
without a network call. Regular local development needs no Google account.

If retrieval fails, confirm the API Keys API is enabled in the project and the signed-in
account has [apikeys.keys.getKeyString](https://docs.cloud.google.com/api-keys/docs/reference/rest/v2/projects.locations.keys/getKeyString).
If the key is replaced, update the key ID in Git, move the old local file aside,
run setup again and restart the development server. The script checks the format
of an existing key. It does not contact Google to check whether that key is still active.

## Browser and publishing boundaries

- Only Vite's `drive` mode loads this file. The current production app has no Drive integration.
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
