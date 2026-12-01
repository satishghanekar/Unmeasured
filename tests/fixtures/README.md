# Test fixtures

| File | Stands in for | How it was made |
| --- | --- | --- |
| `chrome-webm/chunk-*.webm` | Chrome MediaRecorder `audio/webm;codecs=opus`, 1 s timeslice | Real Chromium recording: `node scripts/record-chrome-fixture.mjs 4` |
| `safari-like-fmp4.m4a` | iOS Safari MediaRecorder `audio/mp4` (fragmented AAC) | `ffmpeg -f lavfi -i sine=frequency=440:duration=3 -c:a aac -b:a 48k -movflags frag_keyframe+empty_moov+default_base_moof -frag_duration 500000 -f mp4` |
| `whatsapp-like.ogg` | WhatsApp voice note `audio/ogg;codecs=opus` (mono 16 kHz) | `ffmpeg -f lavfi -i sine=frequency=330:duration=3 -ac 1 -ar 16000 -c:a libopus -b:a 16k -f ogg` |

The Safari and WhatsApp files are synthetic look-alikes made with ffmpeg. Real device
recordings must still be checked by hand; see `docs/PHASE0.md`.
