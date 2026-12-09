(function () {
  try {
    var stored = localStorage.getItem('karaocraft_theme');
    var pref = stored === 'light' || stored === 'dark' ? stored : 'system';
    var systemDark =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-color-scheme: dark)').matches;
    var isDark = pref === 'dark' || (pref === 'system' && systemDark);

    var colorSchemeMeta = document.querySelector('meta[name="color-scheme"]');
    if (colorSchemeMeta) {
      colorSchemeMeta.setAttribute('content', pref === 'system' ? 'light dark' : pref);
    }

    var themeColorMeta = document.querySelector('meta[name="theme-color"]');
    if (themeColorMeta) {
      themeColorMeta.setAttribute('content', isDark ? '#181a1b' : '#7c3aed');
    }

    document.documentElement.classList.toggle('dark', isDark);
    document.documentElement.classList.toggle('light', pref === 'light');
  } catch (e) {
    // Ignore storage or DOM errors during early theme init
  }
})();
