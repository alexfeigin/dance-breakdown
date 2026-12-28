# Drive Video playback checks

How fast a downloaded Video plays, and how to measure it on a phone. No phone has been measured yet. That is part of the release,
[#39](https://github.com/alexfeigin/dance-breakdown/issues/39).

## On a desktop, 22 December 2026

Chromium on macOS, loopback HTTP, a fake Drive and a disposable H.264 MP4 of 200 MB. Generate
the recording outside the repository.

```sh
ffmpeg -f lavfi -i testsrc2=size=1280x720:rate=30 -t 100 -c:v libx264 -preset ultrafast -b:v 16M -movflags +faststart movie.mp4
```

Each build opened the Breakdown twice in one tab. Times start before clicking the card. Play means that a muted `play()` resolved, and seek is a jump to 99.6 s.

| Path | Downloads | Player shown (ms) | Play (ms) | Seek (ms) |
| --- | ---: | ---: | ---: | ---: |
| Without the cache | 1 | 205–216 | 211–222 | 107–108 |
| With the [cache](contracts/drive-documents.md#reusing-a-drive-video), first time | 1 | 819 | 825 | 105 |
| With the cache, again | 0 | 814 | 819 | 112 |

The cache saves the download, but its checksum reads the whole recording each time, which costs about 0.6 s here. These are single
runs. Memory, Drive's own player and streaming weren't measured.

## Physical device protocol

Use a recording of about 50 MB, the size the MVP supports on phones (owner decision).

1. Use an approved HTTPS origin and disposable account per
   [Drive setup](drive-setup.md). Link two
   Breakdowns with distinct Cuts to the recording. Record device model, OS,
   browser version, format, exact bytes, network and storage estimate.
2. Start with unused
   storage or **Clear Video cache**. Measure from opening
   to transfer completion, first frame and first successful play. Count
   media requests. Seek near the end and time the response. Loop a Segment,
   check both Cut boundaries, speed, mirror and View mode.
3. Reopen the other Breakdown and repeat after a reload. Background during
   download and playback. Interrupt the network and retry. Repeat under
   storage pressure and after eviction. Record stalls, memory symptoms,
   quota errors and any condition that could not be reproduced.
4. During download choose **Open Video in Drive**. Measure preview start,
   seeking and replay over the same network. Record if Drive opens a native
   app or lacks looping. Return to the Breakdown to use its annotations.
   Compare with **Retry without caching** after a storage failure.
5. Replace contents under the same ID, then revoke Video access separately
   with a warm cache. Verify fresh playback after replacement and readable
   annotations alone after denial. Restore temporary access changes and
   report results without account, token or file identifiers.
