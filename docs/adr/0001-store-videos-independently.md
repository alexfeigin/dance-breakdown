# Store videos independently of Drive Breakdowns

A dancer and a teacher can each annotate the same recording without duplicating it. Store each Breakdown as a separate document in Google Drive with an optional reference to a video, so replacing the recording in one Breakdown leaves the others intact. This rules out sharing a single folder per Breakdown as proposed in [issue #1](https://github.com/alexfeigin/dance-breakdown/issues/1) and means access to the document and the recording can differ.

## Consequences

Drive is the authority on ownership and sharing for each file. A recipient list saved inside a Breakdown would become stale when someone changed access in Drive. Sharing a Breakdown through the app should grant viewing access to the video where permitted, even when the recipient can edit the Breakdown. The video owner can revoke access independently, leaving the annotations and Cuts intact.
