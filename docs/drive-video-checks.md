# Drive Video playback checks

[Issue #7](https://github.com/alexfeigin/dance-breakdown/issues/7) still needs
physical iPhone Safari and Android measurements. No phone was available for
this run. The external Drive preview fallback is provisional.

## Desktop experiment, 22 December 2026

Playwright Chromium 161.0.8219.4 on macOS 27.2.1, 1280 × 800, loopback HTTP,
fake Drive metadata and a disposable 199,976,921-byte H.264 MP4. Initial
estimated site quota was 10,737,565,696 bytes with 147,456 used. Generate
the recording outside the repository with ffmpeg.

```sh
ffmpeg -f lavfi -i testsrc2=size=1280x720:rate=30 -t 100 -c:v libx264 -preset ultrafast -b:v 16M -movflags +faststart movie.mp4
```

A temporary Playwright test used the linked Video setup of the browser tests
with this size and checksum. It
served the MP4 from the isolated preview server, substituting a same-origin
fetch with HTTP caching disabled for the media request. Each build opened the
Breakdown twice in one tab. Times start before clicking the card. Attachment
means the player appeared after the complete file was available. Play means
muted play() resolved. Seek measures setting currentTime to 99.6 seconds
through seeked. The native loop returned below three seconds in all runs.

| Path | Media fetches this open | Attached (ms) | Play (ms) | Seek (ms) |
| --- | ---: | ---: | ---: | ---: |
| 3a47f7a first | 1 | 216 | 222 | 107 |
| 3a47f7a repeat | 1 | 205 | 211 | 108 |
| OPFS first | 1 | 819 | 825 | 105 |
| OPFS repeat | 0 | 814 | 819 | 112 |
| Direct local HTTP video element | — | 2 | 15 | 116 |

The OPFS cold fetch took 236 ms by Resource Timing. Verification reads
the whole recording even on a hit. It saved a transfer but increased time
to play on loopback. No visible quota or playback errors occurred. Peak
memory was unmeasured. These are individual observations. The direct HTTP
control started from inserting a video element, bypassing the app and
authorization. Neither Drive preview nor authenticated streaming was timed.

## Physical device protocol

Use a recording of about 50 MB, the size the MVP supports on phones (owner decision in
[#1](https://github.com/alexfeigin/dance-breakdown/issues/1), 22 December 2026).

1. Use an approved HTTPS origin and disposable account per
   [Drive setup](drive-setup.md). Link two
   Breakdowns with distinct Cuts to the recording. Record device model, OS,
   browser version, format, exact bytes, network and storage estimate.
2. Compare integration commit 3a47f7a and the PR head. Start with unused
   storage or **Clear video cache** on the new build. Measure from opening
   to transfer completion, first frame and first successful play. Count
   media requests. Seek near the end and time the response. Loop a Segment,
   check both Cut boundaries, speed, mirror and View mode.
3. Reopen the other Breakdown and repeat after a reload. Background during
   download and playback. Interrupt the network and retry. Repeat under
   storage pressure and after eviction. Record stalls, memory symptoms,
   quota errors and any condition that could not be reproduced.
4. During download choose **Open video in Drive**. Measure preview start,
   seeking and replay over the same network. Record if Drive opens a native
   app or lacks looping. Return to the Breakdown to use its annotations.
   Compare with **Retry without caching** after a storage failure.
5. Replace contents under the same ID, then revoke Video access separately
   with a warm cache. Verify fresh playback after replacement and readable
   annotations alone after denial. Restore temporary access changes and
   report results without account, token or file identifiers.
