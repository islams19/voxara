// Applies the saved (or system) colour theme before first paint.
// This file is intentionally tiny and synchronous to avoid a flash of the wrong theme.
(function () {
  try {
    var saved = localStorage.getItem('voxara.prefs.v1');
    var theme = saved ? JSON.parse(saved).theme : null;
    if (theme !== 'light' && theme !== 'dark') {
      theme = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    }
    document.documentElement.dataset.theme = theme;
  } catch (error) {
    document.documentElement.dataset.theme = 'dark';
  }
})();
