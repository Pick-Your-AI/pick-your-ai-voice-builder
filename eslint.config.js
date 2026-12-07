import js from '@eslint/js';
import globals from 'globals';

// Same rules as pick-your-ai-website applies to its JavaScript and to demo/** (now app/**).
export default [
  {
    ignores: [
      'contracts/v1',
      'dist',
      '.cloudflare',
      'worker/node_modules',
      'worker/dist',
      'worker/.cloudflare',
    ],
  },
  js.configs.recommended,
  {
    files: ['**/*.{js,mjs}'],
    languageOptions: { ecmaVersion: 2023, sourceType: 'module', globals: { ...globals.node } },
  },
  {
    // Browser modules of the voice builder (app/server.mjs and the *.mjs scripts stay Node).
    // ES2025 for JSON module imports (`with { type: 'json' }`) of the app's data files.
    files: ['app/**/*.{js,mjs}'],
    languageOptions: { ecmaVersion: 2025 },
  },
  {
    files: ['app/**/*.js'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: ['app/**/mic-worklet.js'],
    languageOptions: { globals: { ...globals.audioWorklet } },
  },
  {
    files: ['worker/src/**/*.js'],
    languageOptions: { ecmaVersion: 2025, globals: { ...globals.serviceworker } },
  },
];
