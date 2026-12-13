# Free photo editing — Phase 0 (2026-12-13)

Request: "install https://github.com/SamurAIGPT/resale-photo-enhancer and give phase 0 for free photo
editing for my website".

## What that repository is, and why it is not installed

Downloaded to `/home/user/SamurAIGPT/resale-photo-enhancer` (commit `fe252f1`) and read, never run.

- **No licence file.** Without a licence nobody may copy its code, so none of it goes into this project.
- **Not a skill.** It is a whole separate Next.js website with its own Google sign-in, Stripe credit
  packs and database — it would clash with this site's sign-in, billing and data.
- **Not free.** Every edit is a paid call to MuAPI's `nano-banana-2-edit` image model (12 credits per
  photo) and needs a `MUAPIAPP_API_KEY`. Its background "templates" are pictures on MuAPI's own servers.

The idea is worth keeping: *pick a scene, cut the product out, place it on a clean background*. That
can be rebuilt with free, properly licensed parts.

## The free design

Everything below costs nothing per photo.

| Step | How | Cost | Licence |
| --- | --- | --- | --- |
| Crop, straighten, square / 4:5 / 9:16 frames | In the browser (canvas) | Free | Ours |
| Light, contrast, colour, warmth, sharpen | In the browser (canvas filters) | Free | Ours |
| Cut the product out of its background | A small segmentation model run **in the visitor's own browser** with `@huggingface/transformers` (on `onnxruntime-web`) — the phone or computer does the work, not a paid service | Free (one model download per device, then cached) | Apache-2.0 / MIT; the model itself must also be MIT or Apache — checked in Phase 1 (RMBG-1.4 is non-commercial and is **not** allowed) |
| Clean backgrounds: white, soft grey, brand colour, gradient, "on a table" with a soft shadow | Drawn by us behind the cut-out | Free | Ours |
| Brand logo / watermark | Drawn by us | Free | Ours |
| Save | Stored in this site's own Vercel Blob storage, the same place videos go now | Within the current plan | — |

Not used: `@imgly/background-removal` (its own licence, AGPL-style for commercial use).

**Optional, paid, later:** AI-made scenes ("on marble with flowers") are the one thing that cannot be
free. If wanted, they would use Higgsfield, which this site already has (17.56 credits), and would
always show the price and ask before spending.

## Rules it keeps

- Your photos in Google Drive are only read, never moved, changed or deleted — an edited photo is saved
  as a new copy in the site's own storage.
- Nothing is posted by the editor; posting still goes through the approval step.
- Each brand only sees and edits its own photos (same brand/account checks as the rest of the site).
- No invented product facts on images (no prices, gem types or weights unless you type them).

## Proposed phases

- **Phase 1 — basic editor (free, no AI):** a "Photos" tab on a brand page; pick a photo from the
  brand's Drive folder or upload one; crop to square/4:5/9:16, light/colour sliders, white or brand
  background fill, logo; save a copy. Before/after view. Works on a phone.
- **Phase 2 — background cut-out (free, AI in the browser):** one button removes the background; choose
  white, gradient, brand colour or "table + shadow"; batch a whole folder.
- **Phase 3 — use the photos:** send an edited photo to an Instagram/Facebook image post (through
  approval) or download it for the shop website.
- **Phase 4 (optional, paid):** AI scenes through Higgsfield, with the price shown first.

## Open question for the owner

"My website" — is that **this site** (edit photos for the brands' posts here), or the **Baza Boutique
shop website** (product listing photos)? Phases 1–2 are the same either way; Phase 3 changes.

## Update (2026-12-13): two more repositories reviewed and installed

**PhotoCraft** (github.com/storytold/photocraft): a free, open-source (MIT or Apache-2.0) Photoshop-style
editor written in Rust, which also runs in a browser via WebAssembly. Early alpha, but layers, masks,
adjustment layers, brushes, text and real PSD files work. We did not build it from source (a very large
Rust workspace); we host the project's official web build, `photocraft-web-0.24.6.zip`, checked against
the release's SHA256SUMS, unchanged except for one file the zip was missing (see
`apps/web/public/photocraft/LOCAL-CHANGES.txt`). It is the **Pro editor** mode, loaded only when the
visitor presses Start (about 35 MB the first time). Its only outside addresses are help-menu links; it
sends nothing anywhere. Licence and notices are kept beside it (LICENSE-MIT, LICENSE-APACHE, NOTICE,
ATTRIBUTION.md). The ArtCraft name and logo inside it are the authors' trademark and appear only as part
of their unmodified app.

**Product Image Studio** (github.com/rodneyzhang4marine-oss/product-image-studio, MIT): a browser
product-photo editor (React). Its editor was adapted into the **Product studio** mode: cutout for plain
backgrounds, shadow clean-up, crop, rotate, image tuning, text boxes, callouts, size lines, alignment
and spacing guides, undo/redo, PNG/JPG export. Its optional server (batch folder processing with `sharp`)
was not copied. It runs inside a shadow root so its styles and ours stay separate. Licence in
`apps/web/app/photo-editor/product-studio/LICENSE-product-image-studio`.

All three modes are free: no paid service, no API key, nothing uploaded.

## Update (2026-12-13): AI tools

`codegramdev/awesome-ai-image-tools` was reviewed. It is a list of links to commercial websites, with no code or models, so it cannot be installed, and most of the sites it lists charge per image. The categories it lists (background removal, object erase, upscaling) were built instead as the **AI tools** mode, using free open models that run in the browser:

| Tool | Model | Licence | First download |
| --- | --- | --- | --- |
| Remove background | IS-Net general-use (rembg release), fp16 weights | Apache-2.0 | 91 MB |
| Erase objects | MI-GAN 512 (IOPaint), exported to ONNX | MIT | 27 MB |
| Upscale 2x / 4x | ESRGAN-medium (UpscalerJS) | MIT | 3 MB each |

Runtimes: onnxruntime-web 1.31.1 (MIT) and TensorFlow.js 4.22.0 (Apache-2.0), self-hosted. Nothing is sent to a server, and the tools keep working on later visits because the models stay in the browser's cache.

## Update (2026-12-13): PhotoLab and open-photo-ai

Both were reviewed and neither was copied. PhotoLab is a GPL-3 Python desktop app and open-photo-ai is an AGPL-3 Rust desktop app, so their code cannot go into this closed, paid site. Their features were rebuilt with permissively licensed models:

| Tool | Model | Licence | First download |
| --- | --- | --- | --- |
| Fix lighting | IAT exposure + low-light | Apache-2.0 | under 1 MB |
| Auto colour | none (percentile stretch) | own code | none |
| Colorize | Zhang et al. SIGGRAPH17, fp16 weights | BSD-2 | 68 MB |
| Blur / B&W background | reuses IS-Net mask | Apache-2.0 | already cached |
| Upscale 2x / 4x | Real-ESRGAN general x4v3 (replaces ESRGAN-medium) | BSD-3 | 2.5 MB |
| Looks (Quick edit) | CSSgram recipes, computed per pixel | MIT | none |

TensorFlow.js was removed. Only onnxruntime-web remains as the AI runtime.

## Update (2026-12-13): jewellery focus

The editor is mainly used for jewellery, so it now leads with jewellery tools (`app/photo-editor/jewellery.ts`, own code):

- Quick edit has a Jewellery section with three controls:
  - Metal (auto, silver & platinum, gold, rose gold), using white balance from the backdrop;
  - Sparkle;
  - White background, which grows over the smooth backdrop from the edge and includes ring holes.
- AI tools opens on **Jewellery shot**:
  - cut-out, metal colour and sparkle;
  - centred square or 4:5 on a plain colour;
  - a soft shadow or a reflection.
