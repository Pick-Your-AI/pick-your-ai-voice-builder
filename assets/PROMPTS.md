# Image Provenance — `Pick-Your-AI/pick-your-ai-voice-builder`

Recorded per [`pick-your-ai-brand-kit/imagery.md`](https://github.com/Pick-Your-AI/pick-your-ai-brand-kit/blob/main/imagery.md) and `github-showcase-skill` Option A icon workflow.

## `assets/icon.png`

- **Used in:** `docs/images/banner.png`, `docs/images/card.svg`, `assets/social-preview.png` (and repository showcase surfaces)
- **Date (UTC):** `2026-12-18T02:06:53Z`
- **Tool:** `codex exec` (`codex-cli 0.178.0`)
- **Model:** `gpt-6.2-astra` (as reported in Codex session rollout)
- **Seed:** `not supported`
- **Requested:** 1 image per invocation × 4 serial candidate slots (round 1)
- **Selected candidate:** `r1-slot-2` — session `01a286de-d136-7240-ba1b-fde033b4a968`, source `$CODEX_HOME/generated_images/01a286de-d136-7240-ba1b-fde033b4a968/exec-9d6db5b9-b86e-4183-b3a5-eceb115995b5.png`
- **Selection rationale:** First QA survivor with clean centred audio level bars linked to three stacked modular blocks and crisp spark above the centre bar (slot 1 rejected by OCR no-text; slots 3–4 also survived after slot 2).
- **Post-processing:** `showcase.py 1.0.0` (`ct-std-v1`) `content icon normalize --ground auto --strict --min-contrast 4.5 --ocr` (flat `#F0FDFA` background removed to transparent 1024 × 1024 RGBA, normalized inks `#0F766E` / `#B45309`, strict contrast and OCR verified)
- **Output SHA-256:** `88df0145c9d3d9f766f0d0dd2ff6214459796371f0dfeebd34b122a8aabfac20`
- **Output size:** `98047 B` (95.7 KB)
- **Alt text:** Illustration: flat geometric teal audio level bars linked to three stacked modular blocks with a single amber spark dot above the tallest bar.
- **Raw candidates storage:** Local operator scratch workspace outside git (never committed)

### Candidate Evaluation (Round 1)

| Slot      | Codex session ID                       | Source (`$CODEX_HOME`-relative)                                                                                   | Outcome                                        |
| --------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| r1-slot-1 | `01a286de-69c7-7af3-aba2-2e67016d88d9` | `$CODEX_HOME/generated_images/01a286de-69c7-7af3-aba2-2e67016d88d9/exec-93676527-2b7b-4e76-8a96-76ff3eac624f.png` | Rejected (`no-text:`)                          |
| r1-slot-2 | `01a286de-d136-7240-ba1b-fde033b4a968` | `$CODEX_HOME/generated_images/01a286de-d136-7240-ba1b-fde033b4a968/exec-9d6db5b9-b86e-4183-b3a5-eceb115995b5.png` | **Selected** (`qa=warn`, `98047 B` normalized) |
| r1-slot-3 | `01a286df-6e8d-73a2-942c-ddb3135a8ba1` | `$CODEX_HOME/generated_images/01a286df-6e8d-73a2-942c-ddb3135a8ba1/exec-65a586ad-863b-465d-a2e4-1970328d59d0.png` | Not selected (`qa=warn`, superseded by slot 2) |
| r1-slot-4 | `01a286df-e0ce-7703-a947-c9c24cd151ab` | `$CODEX_HOME/generated_images/01a286df-e0ce-7703-a947-c9c24cd151ab/exec-7b198dd9-d556-44b4-87ab-4e7fa6f199d6.png` | Not selected (`qa=warn`, superseded by slot 2) |

### Verbatim Prompt

```text
NEON NIGHT REPO ICON · Pick-Your-AI/pick-your-ai-voice-builder

Create one square 1024 × 1024 px image of a single repository glyph.
Use a simple geometric silhouette with a luminous outline and one accent spark.
Fill the entire background with one perfectly flat #F0FDFA colour: no vignette, texture, gradient, shadow or glow in the background. Keep the glyph inside the central 688 × 688 px square.
Size class WIDE: the glyph spans close to the full 688 px width and is about 430 to 560 px tall.

GLYPH: Speech level bars feeding a stack of modular blocks. On the left, five vertical rounded bars of different heights side by side like an audio level meter, tallest in the middle. On the right, three blank rounded-rectangle blocks stacked on top of each other like modular parts. One short straight line joins the meter to the middle block. Every shape is a thin continuous outline with no writing. Flat geometric shapes, even stroke weight, nothing else.
SPARK PLACEMENT: One small filled round dot just above the tallest level bar.
PALETTE: outline #0F766E, glow #14B8A6; one spark in #B45309.
The spark is the only filled shape and the only element in #B45309; keep the
glyph outline in #0F766E so the spark remains distinct at small sizes.

No text, letters, numbers, words, logos, brand marks, human figures or third-party IP.

Produce one image.
The lock pass renders assets/icon.png as a flat glyph in the family's light-surface
inks, without a tile or glow. Do not render the repository name in the image.
```
