# KaraoCraft 🎤✨

> A desktop-native **macOS Apple Silicon** studio and **self-hosted web app** for creating karaoke videos and syllable-level lyric timings, built with **Tauri v2**, **Rust (Axum)**, and **Vue 3**.

**[🌐 Project Website](https://hubert17.github.io/KaraoCraft/)** · **[📦 Latest macOS Release](https://github.com/hubert17/KaraoCraft/releases/latest)**

KaraoCraft brings modern, local-first karaoke creation to your Mac—and lets you expose the exact same studio to any web browser over your LAN or a reverse proxy (such as `cloudflared`). Inspired by professional karaoke timing tools and the Croonify workflow, KaraoCraft enables creators to drop full songs or isolated vocal stems, extract clean backing tracks locally, align up to **3 synchronized lyrics tabs** (multilingual, multi-script, or duets) down to the syllable with local AI, polish timings on interactive waveforms, customize visual layouts with a live 4-corner bounding box, and export broadcast-ready 1080p 60fps karaoke videos and `.ass` subtitles.

---

## 🌟 Key Features

### 1. Built-In AI Stem Extraction, Melody Guide & Audio Engine
* **Built-In AI Stem Extraction (`MDX-Net` & `BS-Roformer`):** Drop any full song and KaraoCraft automatically detects full mixes vs. isolated vocals via DSP + filename analysis, offering **FAST** (`MDX-Net` Karaoke 2) or **MAX** (`BS-Roformer` 3-Stem: Lead Vocals + Instrumental + Backing Vocals) extraction locally.
* **Phonetic Forced Alignment (`MMS_FA` + `uroman` + `pykakasi`):** Uses Meta's Massively Multilingual Speech CTC forced aligner (`torchaudio.pipelines.MMS_FA`) on Apple Silicon GPU (`mps`) / CPU with smart transliteration (routing Japanese Kana through `pykakasi` and pure Chinese Hanzi through `uroman` for Mandarin Pinyin) and vocal-sustain tail extension for ~95% word-level accuracy.
* **Space-Free CJK Tokenization:** Splits unspaced Chinese and Japanese lines cleanly without inserting artificial gaps between characters during live preview or `.ass` rendering.
* **Whisper + Needleman-Wunsch & Vocal Waveform Fallbacks:** Automatically falls back to OpenAI Whisper / MLX-Whisper DP sequence alignment or built-in RMS vocal-island detection if `torchaudio` is not installed.
* **DDSP Flute/Synth Melody Guide & 3-Stem Mixer:** Synthesize an optional mono Flute or Synth melody guide from lead vocals, switch monitor mixes (`Instrumental Only`, `Melody Guide Mix`, `Guide Mix`, `Vocal Stem Only`), and fine-tune **Instrumental (`-6 to +6 dB`)**, **Backing Vocals (`-12 to +6 dB`)**, and **Melody Guide (`-9 to +3 dB`)** gain with clipping protection and `0.5x–1.5x` speed control.

### 2. Multi-Lyrics Tabs & Duets (Up to 3 Tabs)
* **Multilingual, Multi-Script & Duet Workflows (`+ Lyrics`):** Add up to **3 renameable lyrics tabs** in **Basics**—ideal for pairing **Romaji + Japanese + Tagalog**, **Pinyin + Chinese Hanzi**, or **Male + Female** duet vocals.
* **Full View & Split View:** Switch between focused single-tab editing and a side-by-side 2- or 3-column **Split View** featuring line-number gutters, synchronized vertical scrolling, live line-count match badges (`✓` / `⚠`), and per-tab text utilities (**Sentence case**, **Uppercase**, and **Remove `[Tags]`**).
* **Draggable Tab Reordering:** Drag tabs with the pointer grip (guided by a vertical insertion cursor) to reorder which lyrics appear at **Top**, **Middle**, or **Bottom** while preserving the `Main` vocal/timing anchor.
* **Per-Tab Vocal Stems (`Paired` vs. `Duet`):**
  * **Paired mode:** Automatically inherits line timings from `Main` (with 1-to-1 syllable-to-character timing when token counts match) or uses `-` placeholders for silent slots.
  * **Duet (`Independent`) mode:** Attach a dedicated vocal stem per tab (with automatic full-song detection and isolated vocal extraction) or time counterpoint parts independently on the shared waveform. Overlapping duet parts automatically render simultaneously in separate slots.

### 3. Project Workflow & Studio Tabs
* **Project Save & Open (`.karaocraft.json` v3 & `.karaocraft.zip`):**
  * **Desktop (`.json` / `.zip`):** Open `.karaocraft.json` projects, self-contained `.karaocraft.zip` archives, or save in-place (`⌘S` / `⇧⌘S`) and export project folders without duplicating media.
  * **Web Browser (`.karaocraft.zip`):** Save and reload self-contained `.karaocraft.zip` bundles (lossless stems, background image, and validated JSON) with live upload/extraction progress.
* **Options Tab:**
  * **Interactive 4-Corner Bounding Box:** Drag white corner handles directly on the stage preview to resize lyrics margins, line widths, and vertical slot spacing.
  * **Sections vs. Grouped Multi-Track Layout:** Defaults to **Sections** (`Top / Middle / Bottom` zones, capped at max 2 lines per frame with simultaneous sweep & 3-second lookahead replacement) with a one-click **Grouped** toggle.
  * **Per-Track Styling & Palette:** Customize each tab's **Sung Sweep** color, relative **Scale** (defaults: `100%` Main, `80%` additional tabs), and **Highlight Mode** (`Sweep`, `Line`, or `Static`), alongside shared aspect ratio (`4:3` / `16:9`), base/outline colors, bold, and centering toggles.
* **Line Timings & Word Timings Tabs:**
  * **Multi-Tab Timing Switcher:** Switch between all active lyrics tabs to view each tab's waveform, solo its vocal stem (or toggle **Hear All Vocals**), see paired sub-lines under `Main` rows, and polish timings with draggable capsules, Tap Sync (`T`), Undo (`⌘Z`), and the **Resync Modal**.
* **Broadcast Karaoke Transitions & Video Export Tab:**
  * **Dynamic Background Image:** Attach an optional background image (aspect-ratio-filled with no black bars) that starts at `100%` opacity in the Intro, dims to `40%` 5 seconds before lyrics begin so text pops, brightens back to `100%` across long instrumental breaks and the Outro, and fades out over 3 seconds after the Outro card.
  * **Global Lyrics Offset (`-2.0s` to `+2.0s`):** Non-destructively shift all lyrics earlier or later in `0.5s` increments right from the Video tab.
  * **3-Second Lyric Lead-In & Lookahead:** Incoming lyric frames (or Slot 0 lookahead on tight transitions) appear 3 seconds before their first sung word so singers always have time to read ahead.
  * **Automatic `------------ Break ------------` Banners:** Auto-inserted across long instrumental gaps (`>= 8.0s`) with a progressive sweep countdown.
  * **Moderate-Gap Hold & Smooth Fades:** Retains lyric frames for ~2 seconds on moderate pauses and applies `250ms` fade-in / `300ms` fade-out transitions in both live preview and `.ass` / MP4 output.
  * **Intro Musical Staff Branding & Outro Cards:** Auto-scheduled Intro card (starting immediately at frame 0 with glowing `𝄞 KaraoCraft` pentagram branding) and Outro card with a subtle `7s` closing watermark.
  * **One-Click MP4 & Subtitle Export:** Hardware-accelerated H.264 (`h264_videotoolbox`) MP4 rendering via FFmpeg + `libass` (`720p` / `1080p`), plus multi-track `.ass` and Enhanced `.lrc` export (with direct browser MP4 download in Web mode).

### 4. Built-In Web Server, LAN Access & Browser Studio
* **Desktop-as-Server (`Axum` HTTP + SSE):** Toggle the embedded web server directly from the KaraoCraft header bar on a fixed configurable port (default `48210`), binding to **Localhost (`127.0.0.1`)** for reverse proxies (`cloudflared`) or **LAN (`0.0.0.0`)** for local Wi-Fi devices—respecting `CF-Connecting-IP`, `X-Forwarded-For`, and `X-Forwarded-Proto`.
* **Passcode Gate, Magic Links & Activity Logs:** Protects remote access with constant-time `XXXX-XXXX` passcode authentication, brute-force rate limiting, one-click Magic Invite Links, an inline SVG QR code, and a persistent temporary Activity Log (`web-server-activity.log`).
* **64 kbps Opus Preview Proxy & Chunked Uploads:** Keeps lossless `.flac` masters sandboxed on the host Mac for AI alignment, MP4 baking, and `.karaocraft.zip` saves while streaming lightweight **64 kbps Opus** audio previews to browsers; supports 32 MB chunked uploads (`> 40 MB`) and auto-cleans idle session caches after **90 minutes** of inactivity.
* **macOS Menu Bar Tray Mode:** Closing the desktop window while the web server is running hides KaraoCraft to the macOS Menu Bar (`Show KaraoCraft`, `Start / Stop Web Server`, `Copy Server URL`, `Quit KaraoCraft`); closing while stopped exits cleanly.

---

## 📦 Download & Install (macOS Apple Silicon)

1. Download the latest **`KaraoCraft_x.y.z_aarch64.dmg`** from [GitHub Releases](https://github.com/hubert17/KaraoCraft/releases) and drag **KaraoCraft.app** into your `/Applications` folder.

> [!IMPORTANT]
> **macOS Gatekeeper Notice (Required Once Before First Launch)**
>
> Because KaraoCraft is currently distributed without a paid Apple Developer ID notarization, macOS Gatekeeper will block the app after downloading via a browser with *"KaraoCraft is damaged and can't be opened. You should move it to the Trash."*
>
> Run this command **once** in **Terminal** to clear the macOS quarantine attribute:
> ```bash
> xattr -cr /Applications/KaraoCraft.app
> ```
> After running this once, KaraoCraft will open normally from Applications or Spotlight.

2. **One-Click First-Run Setup:**
   On first launch, KaraoCraft automatically checks for **FFmpeg**, the **AI Phonetic Aligner (`MMS_FA`)**, and the **AI Stem Separator** and offers to download and configure them with one click—no manual Python or Homebrew setup required.

---

## 📋 System Requirements & Prerequisites (For Development)

| Requirement | Purpose | Recommended Installation |
| :--- | :--- | :--- |
| **macOS** | Desktop Host OS | Apple Silicon (M1/M2/M3/M4) or Intel macOS 12+ |
| **Node.js** | Frontend tooling | `v20.x` or `v22.x` (`brew install node`) |
| **Rust & Cargo** | Tauri native backend | `v1.80+` (`curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs \| sh`) |
| **FFmpeg with libass** | MP4 video baking & subtitle burn-in | `brew install ffmpeg-full` (verify with `/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg -filters \| grep " ass "`) |
| **Whisper / MMS_FA** | Phonetic forced alignment (`torchaudio`, `uroman`, `pykakasi`) & Whisper fallback | `pipx install --python python3.10 openai-whisper` + `pip install torchaudio uroman pykakasi` |

### Installing Phonetic Forced Alignment (`MMS_FA`) & Whisper

To enable Apple Silicon GPU-accelerated phonetic forced alignment (`MMS_FA`) and Whisper fallback, install them into your `openai-whisper` pipx environment:

```bash
# 1. Install OpenAI Whisper via pipx
pipx install --python /opt/homebrew/bin/python3.10 openai-whisper

# 2. Add torchaudio + universal phonetic transliteration (uroman & pykakasi)
~/.local/pipx/venvs/openai-whisper/bin/python -m pip install torchaudio uroman pykakasi
```

> [!TIP]
> KaraoCraft auto-detects `torchaudio` + `uroman` (for `MMS_FA` forced alignment on Apple Silicon `mps`/CPU) and falls back to `mlx_whisper` / `whisper` if unavailable.

---

## 🚀 Development & Build

### 1. Install Dependencies
```bash
npm install
```

### 2. Run in Development Mode
```bash
# Run full desktop app (Tauri + Vue 3 Vite)
npm run tauri dev

# Or run frontend only in browser (mock mode)
npm run dev
```

### 3. Run Test Suite
```bash
npm run test
```

### 4. Build Production Desktop App
```bash
# Produces universal/arm64 .app and .dmg in src-tauri/target/release/bundle/
npm run tauri build
```

---

## 🏗️ Architecture Overview

```
KaraoCraft/
├── src/
│   ├── components/
│   │   ├── AboutModal.vue          # App info, credits & engine setup shortcut
│   │   ├── BasicsPage.vue          # Multi-lyrics tabs (1–3), Split View & per-tab vocal stems
│   │   ├── EditorSidebar.vue       # Left navigation bar & project stats
│   │   ├── FirstRunSetupModal.vue  # One-click FFmpeg, MMS_FA & stem separator installer
│   │   ├── HeaderBar.vue           # Top bar with save/open, web server toggle & project title
│   │   ├── KaraokeRenderer.vue     # Live 4:3/16:9 stage with 4-corner box & multi-track sweep
│   │   ├── OptionsPage.vue         # Visual styling, Sections/Grouped layout & per-track controls
│   │   ├── ResyncModal.vue         # Word timing redistribution & full re-align dialog
│   │   ├── SetupScreen.vue         # Initial audio dropzone, stem extraction & lyrics setup
│   │   ├── TimingsEditor.vue       # Multi-tab line & word timing waveform editor
│   │   ├── VideoExportPage.vue     # Backing mix, gain sliders, MP4 rendering & subtitle export
│   │   ├── WebAuthGate.vue         # Browser passcode unlock screen with auto-hyphen formatting
│   │   └── WebServerModal.vue      # Desktop web host controls, QR/Magic Link & activity log
│   ├── services/
│   │   ├── alignmentEngine.ts      # MMS_FA/Whisper DP aligner, CJK tokenizer & paired sync
│   │   ├── audioClassifier.ts      # Full-mix vs. isolated-vocal DSP & filename classifier
│   │   ├── audioEngine.ts          # Multi-vocal, instrumental, backing & melody guide mixer
│   │   ├── platform.ts             # Unified StudioTransport (Desktop IPC vs. Web HTTP/SSE)
│   │   ├── subtitleExporter.ts     # Multi-track timeline, ASS (\kf tags), LRC & v3 JSON schema
│   │   └── webBackend.ts           # Chunked upload, Opus proxy fetch, SSE jobs & ZIP sync
│   └── stores/
│       ├── projectStore.ts         # Central Pinia store for multi-track state, undo & export
│       └── webServerStore.ts       # Desktop host state for embedded web server & activity logs
├── src-tauri/
│   └── src/
│       ├── lib.rs                  # Shared studio engine + Tauri desktop commands & lifecycle
│       ├── tray.rs                 # macOS Menu Bar tray integration
│       └── web_server.rs           # Embedded Axum HTTP/SSE server, auth, Opus proxy & ZIP I/O
└── tests/
    ├── karaokeEngine.test.ts       # Automated tests for alignment, multi-track ASS & validation
    └── webBackend.test.ts          # Automated tests for upload strategy, SSE & passcode format
```

---

## 📄 License
MIT
