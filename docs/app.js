/* ==========================================================================
   KaraoCraft — Landing Page Interactions
   - Two-state color-scheme toggle (persisted, cross-tab synced)
   - Interactive Karaoke Stage Demo (Multilingual/Duet, Sections/Grouped, 4-Corner Box)
   - Background-efficient animation loop (content-visibility + IO fallback)
   - Accessible Studio Tour tabs + native <dialog closedby="any"> lightbox
   - Live GitHub Releases latest .dmg resolver with graceful fallback
   - Copy Gatekeeper Terminal command button
   ========================================================================== */

(() => {
  'use strict';

  const FALLBACK_VERSION = 'v0.9.4';
  const FALLBACK_DMG =
    'https://github.com/hubert17/KaraoCraft/releases/download/v0.9.4/KaraoCraft_0.9.4_aarch64.dmg';
  const RELEASES_API = 'https://api.github.com/repos/hubert17/KaraoCraft/releases/latest';

  /* ------------------------------------------------------------------------
     1. Two-state Light/Dark Theme Toggle (syncs with <meta name="color-scheme">)
     ------------------------------------------------------------------------ */
  const metaScheme = document.querySelector('meta[name="color-scheme"]');
  const themeToggle = document.getElementById('theme-toggle');
  const darkMedia = window.matchMedia('(prefers-color-scheme: dark)');

  function getRenderedScheme() {
    const content = metaScheme ? metaScheme.getAttribute('content') : 'light dark';
    if (content === 'light' || content === 'dark') return content;
    return darkMedia.matches ? 'dark' : 'light';
  }

  function applyStoredScheme(val) {
    if (!metaScheme) return;
    if (val === 'light' || val === 'dark') {
      metaScheme.setAttribute('content', val);
    } else {
      metaScheme.setAttribute('content', 'light dark');
    }
  }

  if (themeToggle) {
    themeToggle.addEventListener('click', () => {
      const rendered = getRenderedScheme();
      const target = rendered === 'dark' ? 'light' : 'dark';
      const system = darkMedia.matches ? 'dark' : 'light';
      try {
        if (target === system) {
          localStorage.removeItem('color-scheme');
          applyStoredScheme('light dark');
        } else {
          localStorage.setItem('color-scheme', target);
          applyStoredScheme(target);
        }
      } catch {
        applyStoredScheme(target);
      }
    });
  }

  window.addEventListener('storage', (event) => {
    if (event.key === 'color-scheme') {
      applyStoredScheme(event.newValue);
    }
  });

  /* ------------------------------------------------------------------------
     2. Interactive Karaoke Stage Demo
     ------------------------------------------------------------------------ */
  const DEMO_DURATION = 12.0;

  const DEMO_DATA = {
    multilingual: {
      tracks: [
        {
          id: 'main',
          label: 'Romaji · Main',
          color: '#3dbeff',
          role: 'primary',
          lines: [
            {
              start: 0.6,
              end: 5.5,
              words: [
                { text: 'Yoru', s: 0.6, e: 1.5, sp: true },
                { text: 'no', s: 1.5, e: 2.0, sp: true },
                { text: 'kaze', s: 2.0, e: 2.9, sp: true },
                { text: 'ga', s: 2.9, e: 3.4, sp: true },
                { text: 'utau', s: 3.4, e: 4.6, sp: true },
                { text: 'yo', s: 4.6, e: 5.5, sp: false },
              ],
            },
            {
              start: 6.0,
              end: 11.2,
              words: [
                { text: 'Hoshi', s: 6.0, e: 7.1, sp: true },
                { text: 'no', s: 7.1, e: 7.6, sp: true },
                { text: 'hikari', s: 7.6, e: 9.2, sp: true },
                { text: 'afurete', s: 9.2, e: 11.2, sp: false },
              ],
            },
          ],
        },
        {
          id: 'sub',
          label: '日本語 · Paired',
          color: '#ff9494',
          role: 'secondary',
          lines: [
            {
              start: 0.6,
              end: 5.5,
              words: ['夜', 'の', '風', 'が', '歌', 'う', 'よ'].map((ch, i, arr) => ({
                text: ch,
                s: 0.6 + (i / arr.length) * 4.9,
                e: 0.6 + ((i + 1) / arr.length) * 4.9,
                sp: false,
              })),
            },
            {
              start: 6.0,
              end: 11.2,
              words: ['星', 'の', '光', 'あ', 'ふ', 'れ', 'て'].map((ch, i, arr) => ({
                text: ch,
                s: 6.0 + (i / arr.length) * 5.2,
                e: 6.0 + ((i + 1) / arr.length) * 5.2,
                sp: false,
              })),
            },
          ],
        },
      ],
    },
    duet: {
      tracks: [
        {
          id: 'lead',
          label: 'Lead Vocal',
          color: '#3dbeff',
          role: 'primary',
          lines: [
            {
              start: 0.5,
              end: 5.6,
              words: [
                { text: 'Hear', s: 0.5, e: 1.5, sp: true },
                { text: 'the', s: 1.5, e: 2.0, sp: true },
                { text: 'echoes', s: 2.0, e: 3.4, sp: true },
                { text: 'fade', s: 3.4, e: 4.5, sp: true },
                { text: 'tonight', s: 4.5, e: 5.6, sp: false },
              ],
            },
            {
              start: 6.1,
              end: 11.3,
              words: [
                { text: 'Sing', s: 6.1, e: 7.2, sp: true },
                { text: 'with', s: 7.2, e: 7.9, sp: true },
                { text: 'me', s: 7.9, e: 8.6, sp: true },
                { text: 'until', s: 8.6, e: 9.8, sp: true },
                { text: 'the', s: 9.8, e: 10.2, sp: true },
                { text: 'light', s: 10.2, e: 11.3, sp: false },
              ],
            },
          ],
        },
        {
          id: 'harmony',
          label: 'Harmony · Independent',
          color: '#00dddd',
          role: 'secondary',
          lines: [
            {
              start: 1.9,
              end: 5.8,
              words: [
                { text: '(echoes', s: 1.9, e: 3.3, sp: true },
                { text: 'in', s: 3.3, e: 3.8, sp: true },
                { text: 'the', s: 3.8, e: 4.3, sp: true },
                { text: 'midnight', s: 4.3, e: 5.2, sp: true },
                { text: 'air)', s: 5.2, e: 5.8, sp: false },
              ],
            },
            {
              start: 6.8,
              end: 11.4,
              words: [
                { text: '(hold', s: 6.8, e: 7.9, sp: true },
                { text: 'the', s: 7.9, e: 8.4, sp: true },
                { text: 'melody', s: 8.4, e: 9.9, sp: true },
                { text: 'with', s: 9.9, e: 10.5, sp: true },
                { text: 'me)', s: 10.5, e: 11.4, sp: false },
              ],
            },
          ],
        },
      ],
    },
  };

  const demoShell = document.getElementById('demo-shell');
  const stageViewport = document.getElementById('stage-viewport');
  const stageLinesEl = document.getElementById('stage-lines');
  const stageModeLabel = document.getElementById('stage-mode-label');
  const stageFrameLabel = document.getElementById('stage-frame-label');
  const stageDot = document.getElementById('stage-dot');
  const scrubber = document.getElementById('stage-scrubber');
  const timeDisplay = document.getElementById('stage-time');
  const playBtn = document.getElementById('stage-play-btn');
  const iconPlay = document.getElementById('icon-play');
  const iconPause = document.getElementById('icon-pause');
  const waveformBarsEl = document.getElementById('waveform-bars');
  const toggleBoxBtn = document.getElementById('toggle-box');
  const modeBtns = Array.from(document.querySelectorAll('[data-mode]'));
  const layoutBtns = Array.from(document.querySelectorAll('[data-layout]'));

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let currentMode = 'multilingual';
  let currentLayout = 'sections';
  let currentTime = 3.6;
  let isPlaying = !reducedMotion;
  let isVisibleForRender = true;
  let rafId = null;
  let lastTick = 0;

  // Build decorative waveform bars
  const WAVE_BAR_COUNT = 56;
  const waveBars = [];
  if (waveformBarsEl) {
    for (let i = 0; i < WAVE_BAR_COUNT; i++) {
      const bar = document.createElement('span');
      bar.className = 'wave-bar';
      const p = i / WAVE_BAR_COUNT;
      // Dip slightly between frame 1 and frame 2 (~0.47)
      const gapDip = p > 0.44 && p < 0.52 ? 0.25 : 1;
      const h = (24 + Math.abs(Math.sin(i * 0.62) * Math.cos(i * 0.23)) * 72) * gapDip;
      bar.style.height = `${Math.max(18, Math.round(h))}%`;
      waveformBarsEl.appendChild(bar);
      waveBars.push(bar);
    }
  }

  function formatTime(sec) {
    const clamped = Math.max(0, Math.min(DEMO_DURATION, sec));
    const m = Math.floor(clamped / 60);
    const s = Math.floor(clamped % 60);
    const tenths = Math.floor((clamped % 1) * 10);
    return `${m}:${String(s).padStart(2, '0')}.${tenths}`;
  }

  function buildWordElements(line, color) {
    const frag = document.createDocumentFragment();
    line.words.forEach((w) => {
      const span = document.createElement('span');
      span.className = w.sp ? 'lyric-word has-space' : 'lyric-word';
      span.textContent = w.text;
      span.style.setProperty('--word-active', color);
      span.dataset.start = String(w.s);
      span.dataset.end = String(w.e);
      frag.appendChild(span);
    });
    return frag;
  }

  let wordNodes = [];

  function rebuildStageDom() {
    if (!stageLinesEl) return;
    stageLinesEl.dataset.layout = currentLayout;
    stageLinesEl.textContent = '';
    wordNodes = [];

    const data = DEMO_DATA[currentMode];
    const isFrame2 = currentTime >= 5.85;
    const frameIdx = isFrame2 ? 1 : 0;

    if (stageFrameLabel) {
      stageFrameLabel.textContent = `Frame ${frameIdx + 1} / 2 · 3s lookahead`;
    }
    if (stageModeLabel) {
      const layoutLabel = currentLayout === 'sections' ? 'Sections' : 'Grouped';
      const modeLabel = currentMode === 'multilingual' ? 'Simultaneous Sweep' : 'Duet Overlap';
      stageModeLabel.textContent = `${layoutLabel} · 16:9 · ${modeLabel}`;
    }
    if (stageDot) {
      stageDot.style.background = data.tracks[1].color;
    }

    if (currentLayout === 'sections') {
      data.tracks.forEach((track) => {
        const zone = document.createElement('div');
        zone.className = 'stage-track-zone';

        const lbl = document.createElement('span');
        lbl.className = 'stage-track-label';
        lbl.textContent = track.label;
        zone.appendChild(lbl);

        const activeLine = track.lines[frameIdx];
        const lineEl = document.createElement('div');
        lineEl.className = `stage-line ${track.role}`;
        lineEl.appendChild(buildWordElements(activeLine, track.color));
        zone.appendChild(lineEl);

        if (!isFrame2) {
          const nextEl = document.createElement('div');
          nextEl.className = `stage-line ${track.role} lookahead`;
          nextEl.appendChild(buildWordElements(track.lines[1], track.color));
          zone.appendChild(nextEl);
        }

        stageLinesEl.appendChild(zone);
      });
    } else {
      // Grouped layout: interleave line 1 of both tracks, then line 2 lookahead
      const group = document.createElement('div');
      group.className = 'stage-track-zone';

      data.tracks.forEach((track) => {
        const lineEl = document.createElement('div');
        lineEl.className = `stage-line ${track.role}`;
        lineEl.appendChild(buildWordElements(track.lines[frameIdx], track.color));
        group.appendChild(lineEl);
      });
      stageLinesEl.appendChild(group);

      if (!isFrame2) {
        const lookGroup = document.createElement('div');
        lookGroup.className = 'stage-track-zone';
        data.tracks.forEach((track) => {
          const lineEl = document.createElement('div');
          lineEl.className = `stage-line ${track.role} lookahead`;
          lineEl.appendChild(buildWordElements(track.lines[1], track.color));
          lookGroup.appendChild(lineEl);
        });
        stageLinesEl.appendChild(lookGroup);
      }
    }

    wordNodes = Array.from(stageLinesEl.querySelectorAll('.lyric-word'));
    updateSweep(currentTime);
  }

  let renderedFrameIdx = -1;

  function updateSweep(t) {
    const frameIdx = t >= 5.85 ? 1 : 0;
    if (frameIdx !== renderedFrameIdx) {
      renderedFrameIdx = frameIdx;
      rebuildStageDom();
      return;
    }

    wordNodes.forEach((el) => {
      const s = parseFloat(el.dataset.start || '0');
      const e = parseFloat(el.dataset.end || '1');
      let pct = 0;
      if (t >= e) pct = 100;
      else if (t > s) pct = ((t - s) / Math.max(0.01, e - s)) * 100;
      el.style.setProperty('--sweep', `${pct.toFixed(1)}%`);
    });

    if (scrubber) scrubber.value = t.toFixed(2);
    if (timeDisplay) timeDisplay.textContent = `${formatTime(t)} / 0:12`;

    const progress = t / DEMO_DURATION;
    const playedCount = Math.floor(progress * waveBars.length);
    for (let i = 0; i < waveBars.length; i++) {
      waveBars[i].classList.toggle('played', i <= playedCount);
    }
  }

  function syncPlayButton() {
    if (!playBtn || !iconPlay || !iconPause) return;
    playBtn.setAttribute('aria-pressed', String(isPlaying));
    playBtn.setAttribute('aria-label', isPlaying ? 'Pause stage preview' : 'Play stage preview');
    iconPause.hidden = !isPlaying;
    iconPlay.hidden = isPlaying;
  }

  function tick(now) {
    if (!isPlaying || !isVisibleForRender) {
      rafId = null;
      return;
    }
    if (!lastTick) lastTick = now;
    const dt = Math.min(0.1, (now - lastTick) / 1000);
    lastTick = now;
    currentTime = (currentTime + dt) % DEMO_DURATION;
    updateSweep(currentTime);
    rafId = requestAnimationFrame(tick);
  }

  function startLoop() {
    if (!isPlaying || !isVisibleForRender || rafId !== null) return;
    lastTick = 0;
    rafId = requestAnimationFrame(tick);
  }

  function stopLoop() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  if (playBtn) {
    playBtn.addEventListener('click', () => {
      isPlaying = !isPlaying;
      syncPlayButton();
      if (isPlaying) startLoop();
      else stopLoop();
    });
  }

  if (scrubber) {
    scrubber.addEventListener('input', () => {
      currentTime = parseFloat(scrubber.value) || 0;
      updateSweep(currentTime);
    });
  }

  modeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      currentMode = btn.dataset.mode || 'multilingual';
      modeBtns.forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
      renderedFrameIdx = -1;
      rebuildStageDom();
    });
  });

  layoutBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      currentLayout = btn.dataset.layout || 'sections';
      layoutBtns.forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
      renderedFrameIdx = -1;
      rebuildStageDom();
    });
  });

  if (toggleBoxBtn && stageViewport) {
    toggleBoxBtn.addEventListener('click', () => {
      const next = toggleBoxBtn.getAttribute('aria-pressed') !== 'true';
      toggleBoxBtn.setAttribute('aria-pressed', String(next));
      stageViewport.setAttribute('data-show-box', String(next));
    });
  }

  // Efficient background processing: pause when content-visibility skips or scrolled away
  if (demoShell) {
    if ('contentVisibility' in document.documentElement.style) {
      demoShell.addEventListener('contentvisibilityautostatechange', (event) => {
        isVisibleForRender = !event.skipped;
        if (event.skipped) stopLoop();
        else startLoop();
      });
    } else if ('IntersectionObserver' in window) {
      const observer = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            isVisibleForRender = entry.isIntersecting;
            if (entry.isIntersecting) startLoop();
            else stopLoop();
          });
        },
        { rootMargin: '200px' }
      );
      observer.observe(demoShell);
    }
  }

  syncPlayButton();
  rebuildStageDom();
  startLoop();

  /* ------------------------------------------------------------------------
     3. Studio Tour Tabs (accessible arrow-key navigation)
     ------------------------------------------------------------------------ */
  const tourTabs = Array.from(document.querySelectorAll('.tour-tab'));
  const tourWindowTitle = document.getElementById('tour-window-title');
  const tabTitles = {
    'tab-basics': 'KaraoCraft — Basics (Split View)',
    'tab-options': 'KaraoCraft — Options & Live Stage',
    'tab-timings': 'KaraoCraft — Word Timings Waveform',
    'tab-export': 'KaraoCraft — Video & Subtitle Export',
  };

  function activateTab(tab, focusTab = false) {
    tourTabs.forEach((t) => {
      const selected = t === tab;
      t.setAttribute('aria-selected', String(selected));
      t.tabIndex = selected ? 0 : -1;
      const panelId = t.getAttribute('aria-controls');
      const panel = panelId ? document.getElementById(panelId) : null;
      if (panel) panel.hidden = !selected;
    });
    if (tourWindowTitle && tabTitles[tab.id]) {
      tourWindowTitle.textContent = tabTitles[tab.id];
    }
    if (focusTab) tab.focus();
  }

  tourTabs.forEach((tab, idx) => {
    tab.addEventListener('click', () => activateTab(tab));
    tab.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        activateTab(tourTabs[(idx + 1) % tourTabs.length], true);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        activateTab(tourTabs[(idx - 1 + tourTabs.length) % tourTabs.length], true);
      } else if (event.key === 'Home') {
        event.preventDefault();
        activateTab(tourTabs[0], true);
      } else if (event.key === 'End') {
        event.preventDefault();
        activateTab(tourTabs[tourTabs.length - 1], true);
      }
    });
  });

  /* ------------------------------------------------------------------------
     4. Native Lightbox <dialog closedby="any"> + Safari fallback
     ------------------------------------------------------------------------ */
  const lightbox = document.getElementById('screenshot-lightbox');
  const lightboxImg = document.getElementById('lightbox-img');
  const lightboxTitle = document.getElementById('lightbox-title');
  const lightboxCaption = document.getElementById('lightbox-caption');

  document.querySelectorAll('[data-lightbox-src]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!lightbox || !lightboxImg) return;
      const src = btn.getAttribute('data-lightbox-src') || '';
      const title = btn.getAttribute('data-lightbox-title') || 'Studio Screenshot';
      const caption = btn.getAttribute('data-lightbox-caption') || '';
      const innerImg = btn.querySelector('img');
      lightboxImg.src = src;
      lightboxImg.alt = innerImg ? innerImg.alt : title;
      if (lightboxTitle) lightboxTitle.textContent = title;
      if (lightboxCaption) lightboxCaption.textContent = caption;
      lightbox.showModal();
    });
  });

  // Fallback for browsers without <dialog closedby> support (e.g. Safari)
  if (lightbox && !('closedBy' in HTMLDialogElement.prototype)) {
    lightbox.addEventListener('click', (event) => {
      if (event.target !== lightbox) return;
      const rect = lightbox.getBoundingClientRect();
      const inside =
        rect.top <= event.clientY &&
        event.clientY <= rect.top + rect.height &&
        rect.left <= event.clientX &&
        event.clientX <= rect.left + rect.width;
      if (!inside) lightbox.close();
    });
  }

  /* ------------------------------------------------------------------------
     5. Copy Gatekeeper Terminal Command
     ------------------------------------------------------------------------ */
  const copyBtn = document.getElementById('copy-cmd-btn');
  const copyLabel = document.getElementById('copy-cmd-label');
  const copyLive = document.getElementById('copy-live');
  const cmdEl = document.getElementById('gatekeeper-cmd');
  let copyResetTimer = null;

  if (copyBtn && cmdEl) {
    copyBtn.addEventListener('click', async () => {
      const text = cmdEl.textContent ? cmdEl.textContent.trim() : '';
      let ok = false;
      try {
        await navigator.clipboard.writeText(text);
        ok = true;
      } catch {
        try {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          ok = document.execCommand('copy');
          document.body.removeChild(ta);
        } catch {
          ok = false;
        }
      }
      if (ok) {
        copyBtn.setAttribute('data-copied', 'true');
        if (copyLabel) copyLabel.textContent = 'Copied!';
        if (copyLive) copyLive.textContent = 'Gatekeeper command copied to clipboard.';
        clearTimeout(copyResetTimer);
        copyResetTimer = setTimeout(() => {
          copyBtn.setAttribute('data-copied', 'false');
          if (copyLabel) copyLabel.textContent = 'Copy';
        }, 2200);
      }
    });
  }

  /* ------------------------------------------------------------------------
     6. Live GitHub Releases Fetch (updates version badge & .dmg links)
     ------------------------------------------------------------------------ */
  async function loadLatestRelease() {
    try {
      const res = await fetch(RELEASES_API, {
        headers: { Accept: 'application/vnd.github+json' },
      });
      if (!res.ok) return;
      const release = await res.json();
      const tag = typeof release.tag_name === 'string' ? release.tag_name : FALLBACK_VERSION;
      const assets = Array.isArray(release.assets) ? release.assets : [];
      const dmgAsset =
        assets.find((a) => typeof a.name === 'string' && /aarch64\.dmg$/i.test(a.name)) ||
        assets.find((a) => typeof a.name === 'string' && /\.dmg$/i.test(a.name));
      const dmgUrl = dmgAsset?.browser_download_url || release.html_url || FALLBACK_DMG;
      const dmgName = dmgAsset?.name || `KaraoCraft_${tag.replace(/^v/, '')}_aarch64.dmg`;

      document.querySelectorAll('[data-release-version]').forEach((el) => {
        el.textContent = tag;
      });
      document.querySelectorAll('[data-dmg-link]').forEach((el) => {
        el.setAttribute('href', dmgUrl);
      });
      document.querySelectorAll('[data-dmg-label]').forEach((el) => {
        el.textContent = `Download ${dmgName}`;
      });
      if (release.html_url) {
        document.querySelectorAll('[data-release-notes-link]').forEach((el) => {
          el.setAttribute('href', release.html_url);
        });
      }
      if (release.published_at) {
        const dt = new Date(release.published_at);
        if (!Number.isNaN(dt.getTime())) {
          const formatted = dt.toLocaleDateString('en-US', {
            year: 'numeric',
            month: 'short',
            day: 'numeric',
          });
          document.querySelectorAll('[data-release-date]').forEach((el) => {
            el.textContent = `Released ${formatted}`;
          });
        }
      }
    } catch {
      // Resilient fallback values already exist in markup
    }
  }

  loadLatestRelease();
})();
