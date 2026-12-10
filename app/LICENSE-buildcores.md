# Licence of `parts.buildcores.json`

`app/parts.buildcores.json` is a separate dataset. It is **not** covered by the repository's MIT licence and is never merged into the MIT or CC BY files.

- **Licence:** Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International (CC BY-NC-SA 4.0). Legal code: <https://creativecommons.org/licenses/by-nc-sa/4.0/legalcode>. Summary: <https://creativecommons.org/licenses/by-nc-sa/4.0/>.
- **Source:** BuildCores OpenDB, <https://github.com/buildcores/buildcores-open-db>, licensed under CC BY-NC-SA 4.0 by BuildCores and its contributors (see the repository's `LICENSE.txt` and `NOTICE.md`).
- **Source release:** commit `d56f9467a8335966e4f7e692643d284f907dbe9f` (2026-12-04).
- **Credit:** Data from BuildCores OpenDB (https://github.com/buildcores/buildcores-open-db), licensed under CC BY-NC-SA 4.0. Source release: commit d56f946.
- **Changes:** kept only the GPU records whose chipset is a GPU in Pick Your AI's catalog (and whose memory size matches the catalog card), and the CPU and motherboard records of the catalog's hosts; kept a subset of their fields under new names; read 0 or empty values as unknown (`null`); added the catalog id each record maps to and a rights flag (`rights: "nc"`, `licence: "CC-BY-NC-SA-4.0"`) on every record. `app/parts-import.mjs` makes these changes and rebuilds the file.
- **Non-commercial:** Pick Your AI is non-commercial for now (owner decision, 2026-12-05). Commercial use needs a separate written grant from the rights holders (OpenDB `NOTICE.md`, "Commercial use"). If the project goes commercial, switch this data off (`NC_ALLOWED = false` in `app/rights.js`) or delete the file; the app works without it.
- **ShareAlike:** if you share an adaptation of this file, share it under CC BY-NC-SA 4.0 (or a compatible licence) with this credit.
- **No warranty:** the data is provided as is, as the licence states (section 5).

The code that reads this file (`app/parts.js`, `app/parts-import.mjs`, `app/parts.check.mjs`) is part of the repository and stays under its MIT licence.
