# Local media adapter and checks

On Web, create a `WebAudioMixer` for the game and a `WebMediaAssets` for each visual stage. Give the media stage the T04 `ContentStage` and the mixer's audio context. Call `unlock()` from a trusted click, tap or key event. Then send leases from `audioClip()` to `playMusic()` or `playEffect()`. Music loops by default, while effect calls can overlap. Releasing a lease stops its active audio. Close the media stage before its content stage. Close the mixer when the game exits.

Use `movie(logicalKey, element)` to acquire a movie lease, then call `playMovie(lease, element)`. The caller owns the video element and decides which inputs may call `skip()`. The playback resolves to `completed`, `skipped` or `cancelled`. A stage close cancels playback and releases its object URL. If Chrome does not expose an OGV decoder, provide a playable variant in the options map. The T04 content source must expose the variant bytes at the recorded variant key. A caller using two sources can route the configured variant keys to its variant source and delegate other keys to T04.

Use `font(key, family, noticeKey)` to register a packaged font. Pass its packaged OFL text as the notice key. The lease exposes the notice and unregisters the browser font on release. Use `texture(key)` to decode image bytes, including packaged aliases whose logical extension differs from the payload.

## Local verification

Inspect an existing clip without generating new media, or generate one verified VP9/Opus variant of a supplied clip.

```sh
python3 tools/xingai/media/verify.py inspect /path/to/local-clip.ogv
python3 tools/xingai/media/verify.py convert /path/to/local-clip.ogv .xingai/variants/local-clip.webm \
  --key video/local-clip.ogv --variant-key video/local-clip.webm
```

The JSON record beside the new output includes a `variants` map suitable for the adapter constructor, input and output hashes, codec metadata, FFmpeg settings and the timing tolerance. Both streams are decoded for verification.

Run the browser regression with a licensed font and its notice. The probe generates three original clips and synthetic audio and textures. It uses a fresh Chrome profile with its default autoplay policy.

```sh
python3 tools/xingai/media/prepare_probe.py .xingai/evidence/t05/probe \
  /path/to/font.otf /path/to/OFL.txt
node tools/xingai/media/browser.mjs .xingai/evidence/t05/probe \
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
```
