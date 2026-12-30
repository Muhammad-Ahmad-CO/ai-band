# AI BAND

**One line becomes a full song.** Type a line in any language (Roman Urdu welcome), hum into the mic, or tap a mood. AI BAND composes a complete track around it, with drums, bass, chords, a lead and a sung vocal line of your words. Then a glowing animated band performs it on a live stage.

It is a static site. There are no audio files, no servers and no external APIs, and it works offline after the first load.

## Honest note

AI BAND is a **seeded generative music engine that runs in your browser**. It is not a cloud AI model, and nothing you type leaves your device. The "AI" is rule-based composition: music theory, weighted randomness and a seed taken from your line.

## Features

- **Input:** a one-line text field, six mood chips (Happy, Sad, Night Drive, Wedding, Rain, Gym), a tempo slider, a key selector and a voice mode.
- **Hum it:** records 4 seconds from the mic. Autocorrelation tracks the pitch, the track is split into notes, and the contour becomes the verse melody. If the mic is denied, missing, or hears nothing tuneful, the app shows a friendly message and keeps working.
- **Shareable songs:** the same line, mood and variation always give the same song. Share links put everything in the URL hash (`#l=…&m=…&v=…`).
- **Controls:** play/pause, Remix (new variation), click-to-seek, mood change that keeps your line (and keeps playing from the same bar), WAV download and copy share link.
- **Three demos**, preloaded:
  - Roman Urdu wedding: "Mehndi ki raat hai, dil mein baraat hai"
  - English night drive: "We drove all night chasing the city lights"
  - Funny gym track: "My protein shake has more muscles than me"

## How it works

| File | Role |
| --- | --- |
| `js/lyrics.js` | Splits the line into singable units. Latin and Cyrillic text uses vowel groups, CJK uses one character per unit, and Arabic or Indic scripts use grapheme chunks. It also picks a vowel and consonant type for each unit and guesses the speech language (Roman Urdu is detected and spoken with a Hindi or Urdu voice). |
| `js/composer.js` | The seeded composer. Song structure: intro 2 bars, verse 8, chorus 8, verse 4, chorus 8, outro 4. Diatonic progressions come from the I–V–vi–IV family and its minor and mixolydian relatives. The last verse bar is forced to V (or bVII) so the chorus resolves, and the outro cadences to the tonic. Chords are voice-led to the nearest inversion. Each syllable gets one note. The rhythm favours word endings and downbeats, and leaves breaths between phrases. Melody notes on strong beats snap to chord tones. Phrases repeat, with "answer" endings. The chorus lifts: higher register and longer notes. The melody seed ignores the mood, so the same tune comes back in a new mood. |
| `js/styles.js` | Six mood recipes: scale, tempo range, drum, bass and comp patterns, swing, instruments, mix settings and colour palette. |
| `js/instruments.js` | Everything is synthesized: kick, snare, clap, hats, toms, dhol, shaker, crash, riser, rain bed with vinyl crackle, five bass types, piano, Rhodes (FM), harmonium, pads, supersaw, bell, shehnai and leads. The vocal is a formant synth (sawtooth through vowel formant filters, with vibrato, glides and consonant noise bursts). |
| `js/engine.js` | The mixer and scheduler. Each part has its own bus. Pads, leads and bass duck under each kick (sidechain-style). Reverb is a convolver with a generated impulse, plus a tempo-synced delay. The master chain is highpass → glue compressor → limiter → soft clipper. Live playback uses a look-ahead scheduler. The WAV export renders the same events with `OfflineAudioContext`, scheduled in chunks, then peak-normalizes to −1 dBFS. |
| `js/voice.js` | Browser speech synthesis speaks your line at phrase starts, with rate and pitch fitted to the melody. |
| `js/hum.js` | Mic pitch tracking and note segmentation. |
| `js/stage.js` | A Canvas 2D stage with five glowing characters (drummer, bassist, singer, keys, lead). Each one reacts to the actual scheduled notes. The stage also has a spectrum, a waveform, particles on drum hits, beams and a perspective floor. It uses pre-rendered glow sprites with additive blending instead of `shadowBlur`, caps the pixel ratio on phones, and lowers its own quality if frames run slow. |

### Voice modes

- **Sing + speak** (default): the formant singer sings each syllable on the melody, and TTS speaks the line at the start of each section.
- **Sing:** the synth singer only.
- **Speak:** TTS speaks every phrase, and the lead instrument plays the tune.

**Limitation:** browsers cannot route speech synthesis into Web Audio, so TTS is **live only**. The WAV contains the synth singer (or, in Speak mode, the lead instrument playing the tune). If TTS is unavailable, the app falls back to Sing.

## Run / deploy

ES modules need to be served over HTTP. Opening `index.html` directly as a file will not work.

```bash
python3 -m http.server 8080   # then open http://localhost:8080
```

To deploy, upload the folder as-is to any static host (GitHub Pages, Netlify, Vercel, Cloudflare Pages). Mic access needs HTTPS, which all of these provide. `tests/` and `package.json` are only for development.

## Tests

```bash
npm test                 # runs all four suites below
node tests/unit.mjs      # 26 checks: determinism, chord-tone melodies, vocal range, edge-case lines, hum segmentation
node tests/contrast.mjs  # WCAG AA contrast for 11 text/background pairs in each of the 6 mood palettes
node tests/browser.mjs   # 30 checks, headless Chromium at 360x780 (Oppo F9 size)
node tests/audit.mjs     # 37 adversarial checks
```

- **`tests/browser.mjs`** checks: playback and spectrum energy, karaoke highlighting, frame rate (normal and 4x CPU throttle), pause/resume, all six moods, remix, seek, share-link round trip, WAV validity and peak level, offline-render levels per mood (no clipping or NaN), hum through a fake microphone, and the mic-denied fallback.
- **`tests/audit.mjs`** throws bad input and abuse at the app:
  - lines that are empty, 300+ characters, an unbroken 350-letter word, Urdu script, emoji only, symbols only, or mixed RTL and emoji
  - 40 rapid play/pause/remix/mood taps
  - tempo and key changes mid-playback, and 15 rapid seeks
  - audio-node leak accounting through the Chrome DevTools WebAudio domain
  - share round trip for every mood, and a WAV of the longest possible song (139 s)
  - mic denied or missing, and speech synthesis missing or with zero voices
  - accessible names, 44 px tap targets, visible keyboard focus, and labels that match the visible text
  - `prefers-reduced-motion`, with a control run so the check cannot pass by accident

Screenshots go to `tests/output/`, which git ignores. To use a different Chromium build, set the `CHROME` environment variable (and `PW_PATH` for playwright-core).

## Accessibility

- Every control has an accessible name that includes its visible text.
- Every control has a visible keyboard focus ring.
- Tap targets are at least 44x44 px, and text meets WCAG AA contrast in every mood palette.
- Mood buttons use `aria-pressed`. The position bar is a keyboard slider (arrow keys and Home) with spoken time.
- The hum dialog moves focus to its Cancel button and closes on Escape.
- With `prefers-reduced-motion`, the stage turns off particles, flashes, beam sweeps and the scrolling floor (the characters still react to the music, gently). CSS animations stop too.

## Credits

Built with the Web Audio API and Canvas, with the help of **Kiro AI**.

Live: https://muhammad-ahmad-co.github.io/ai-band/
