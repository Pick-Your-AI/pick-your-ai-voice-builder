// Theme and detail level before first paint: the stored theme, else the system's preference
// (app.js #theme); simple or advanced (app.js #advanced), remembered, simple by default.
// Kept in an external script so production CSP can enforce strict `script-src 'self'`.
try {
  document.documentElement.dataset.theme =
    localStorage.getItem('vb.theme') ||
    (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  document.documentElement.dataset.mode =
    localStorage.getItem('vb.mode') === 'advanced' ? 'advanced' : 'simple';
} catch {
  document.documentElement.dataset.theme = 'dark';
  document.documentElement.dataset.mode = 'simple';
}
