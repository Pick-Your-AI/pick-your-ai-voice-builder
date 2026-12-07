// Theme before first paint: the stored choice, else the system's preference (app.js #theme).
// Kept in an external script so production CSP can enforce strict `script-src 'self'`.
try {
  document.documentElement.dataset.theme =
    localStorage.getItem('vb.theme') ||
    (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
} catch {
  document.documentElement.dataset.theme = 'dark';
}
