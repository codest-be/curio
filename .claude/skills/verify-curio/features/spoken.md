# What was said

## Sub-features
The feed's own transcript, YouTube captions in the language of the recording (with `CURIO_YOUTUBE_CAPTIONS=off` no request goes to `youtubei`), listening with `CURIO_TRANSCRIBE`, show notes when there is nothing.

## How to get to it (user POV)
Open an episode or a video on the page.

## Driving it with the shell
1. Take a word from the newest title of the Substack podcast (it links transcripts), the YouTube channel and the Buzzsprout podcast (its newest episodes have none). Add a `want:` line for each and run `up --fresh`: all three are picked.
2. `select kind, length(transcript), substr(transcript, 1, 200) from items join picks on id = item_id`: the first two are filled, in the language spoken.
3. Find a fact in the summary that is in the transcript and not in the item's `text` or `teaser`.
4. The Buzzsprout episode shows "Show notes".
5. Set `CURIO_TRANSCRIBE` to a script that prints 60 words and run `up`: "The page is ready" appears before the listening, and the summary is on the page after it.

6. The same with a service: start the Whisper server from `docs/listen.md`, write the settings file, run `curio doctor` (it names the host, never a key) and then `up --fresh` with one short episode. Compare the transcript with the one the program made.

## Gotchas
A `whisper-server` without `--workdir /tmp` answers "FFmpeg conversion failed" in a read-only container, without `-l auto` it takes everything for English, and with `-nt` it leaves out whole stretches: compare the number of words, not only the first lines.
YouTube lists dubbed captions first; the audio track ending in `.4` is the original.
