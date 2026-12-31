# Let Curio listen to podcasts

A podcast whose feed links to a transcript needs nothing: Curio reads the transcript. For the others, something has to listen: a service, your own server, or a program. Without this step they show their show notes.

Only episodes that made the day's page are heard, one at a time, the shortest first, and at most three hours of sound a day. The page is built first; the summaries join it when the listening is done.

## The settings

They go in `~/.config/curio/env`, on Windows `C:\Users\you\.config\curio\env`. `curio setup` can make it for you. If you make it yourself, run `chmod 600` on it, because of the key.

```
CURIO_TRANSCRIBE=https://api.groq.com/openai/v1
CURIO_TRANSCRIBE_MODEL=whisper-large-v3-turbo
CURIO_TRANSCRIBE_KEY=
CURIO_TRANSCRIBE_HEADERS=
```

| Setting | |
| --- | --- |
| `CURIO_TRANSCRIBE` | the address of a service that takes OpenAI's transcription format, or the path of a program |
| `CURIO_TRANSCRIBE_MODEL` | the model's name, if the service wants one |
| `CURIO_TRANSCRIBE_KEY` | sent as `Authorization: Bearer ...`; leave it empty for your own server |
| `CURIO_TRANSCRIBE_HEADERS` | extra headers, as `name: value; other: value` |

`curio doctor` says what is set and never shows the key. A variable in the environment wins over the file. Curio gives up after twice the length of the episode plus ten minutes.

What comes back is checked before it is used: at least 80 words a minute (26 real shows in Dutch and English had 146 to 221), and not the same words over and over, which is what Whisper does when it gets stuck. An episode that fails the check, or takes too long, is not tried again. One that failed because the service was down is tried again on the next run. A transcript from the feed gets the same check, so a page that says "coming soon" is not taken for one.

## With a service

The recording goes to that service, and it may cost money. Curio asks `<address>/audio/transcriptions`; an address that already ends that way is used as it is.

| Service | `CURIO_TRANSCRIBE` | Also needs |
| --- | --- | --- |
| OpenAI | `https://api.openai.com/v1` | a model and a key |
| Groq | `https://api.groq.com/openai/v1` | a model and a key |
| Azure OpenAI | `https://<name>.openai.azure.com/openai/deployments/<deployment>/audio/transcriptions?api-version=<version>` | `CURIO_TRANSCRIBE_HEADERS=api-key: <key>` |
| Your own [whisper.cpp](https://github.com/ggml-org/whisper.cpp), [Speaches](https://speaches.ai) or [LocalAI](https://localai.io) | `http://127.0.0.1:<port>/v1` | nothing, or a model |

Only whisper.cpp has been tried for real; the others document the same format. Deepgram and ElevenLabs have a format of their own: use a program for those.

Many services take 25 MB at most. Curio makes a bigger recording smaller first when `ffmpeg` is installed: 93 minutes became 18 MB.

## With your own Whisper server

Get the model first:

```sh
mkdir -p ~/.local/share/curio
curl -fL -o ~/.local/share/curio/whisper.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin
echo '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2  '"$HOME/.local/share/curio/whisper.bin" | sha256sum -c
```

Then start the server, and set `CURIO_TRANSCRIBE=http://127.0.0.1:8091/v1`:

```sh
docker run -d --restart unless-stopped --init --name curio-whisper -p 127.0.0.1:8091:8080 \
  --read-only --tmpfs /tmp:size=1g,mode=1777 --workdir /tmp --cap-drop ALL --security-opt no-new-privileges \
  --user 65534:65534 --pids-limit 256 --cpus 4 --cpu-shares 128 --memory 4g \
  -v "$HOME/.local/share/curio/whisper.bin:/model.bin:ro" --entrypoint /app/build/bin/whisper-server \
  ghcr.io/ggml-org/whisper.cpp@sha256:3dcfb1bd36fb280f5dee942fb8fcf7771a1e20d7092ce48c3df6d980230f8a1a \
  -m /model.bin --host 0.0.0.0 --port 8080 --inference-path /v1/audio/transcriptions --convert -l auto -t 4
```

Keep the `127.0.0.1` in `-p`: the server asks nobody for a password. Do not add `-nt` (no timestamps): the server then leaves out whole stretches, and gave a quarter of a nine-minute episode.

## With a program

Curio runs the program with the file's path as its only argument, and keeps what it prints. `extras/curio-listen` runs the same Whisper in a Docker container without network access, and only while there is something to hear, so nothing uses memory the rest of the day. Get the model as above, then:

```sh
install -m 755 extras/curio-listen ~/.local/bin/curio-listen
curio-listen some-episode.mp3        # prints what is said
```

and set `CURIO_TRANSCRIBE=/home/you/.local/bin/curio-listen`.

Measured on an i5-9500 without a graphics card, four cores, two minutes of Dutch: this model needed 121 seconds and got the names right. `ggml-small-q5_1.bin` needed 35 seconds and garbled words. `CURIO_WHISPER_CPUS` sets the number of cores, 4 by default.

## YouTube captions

A video gets its summary from YouTube's captions. YouTube has no open way to read those of someone else's video, so Curio asks as YouTube's Android app does. That may go against YouTube's terms, and it can stop working any day. When YouTube's feeds are down, which is common in the morning, Curio asks for a channel's newest videos in a similar way, as the website does.

If you would rather have neither, put this line in `~/.config/curio/env`. Videos then show their own description, without a summary, and are missing on a morning when the feeds are down:

```
CURIO_YOUTUBE_CAPTIONS=off
```

`curio doctor` says whether it is on.
