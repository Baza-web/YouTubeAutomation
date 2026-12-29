# Phase 1R — Real listing photo-to-video renderer

## Implemented
- Added `renderListingPhotoVideo` in `apps/api/src/render/listing-photo-video.ts` using the existing FFmpeg runtime.
- Accepts 1–8 seller-approved images (max 8 MB each, 32 MB total), builds a 30 fps MP4 with crop-to-fill and slow zoom/pan motion, and supports vertical 9:16, square 1:1 and landscape 16:9.
- Adds a readable listing-title overlay, H.264 encoding and fast-start MP4 output.
- Uploads finished MP4 to Vercel Blob when `BLOB_READ_WRITE_TOKEN` is configured.
- Marketplace Studio adds a Render listing photos action, aspect-ratio selector and inline video preview.
- Server action validates brand ownership, campaign state, seller consent and no-publishing policy; only fetches HTTPS image references from the approved Vercel Blob host or the marketplace's own host; rejects redirects, unexpected MIME types, invalid image signatures and oversized files.
- Generated URL and render metadata are recorded in the campaign manifest. Output remains a private workflow draft awaiting human review; no publishing occurs.

## Limitations
- This is deterministic FFmpeg photo motion, not generative AI image-to-video. It does not synthesize new vehicle angles or invent details.
- It renders one selected aspect ratio per run. No voiceover/music track or separate branded title cards yet.
- Google Drive upload is not included; output is stored in Vercel Blob when configured.
- A real render test requires valid public listing images and `BLOB_READ_WRITE_TOKEN`; no test video is claimed here.
