# Phase 1P — Listing-to-Video Production Studio

## Delivered in this increment
- New protected Human Studio page: `/brands/sell-anything/marketplace-studio`.
- Page is tenant-scoped to the signed-in account and the dedicated `sell-anything` brand.
- Reads marketplace campaign drafts whose topics use the Sell Anything integration idempotency prefix.
- Parses the campaign media manifest and displays listing details, image references, seller consent timestamp/status, creative brief, prohibited visual disclosures and Drive upload status.
- Dashboard counts campaign drafts, image references, Drive uploads and published-from-intake (always zero for this intake path).
- Human review state is clearly shown; links back to original public listing are available.
- Empty state explains when integration has not yet delivered campaigns.

## Boundaries
- This is a production brief and source-media preview workspace, not a finished video renderer.
- It does not download external media, create files in Google Drive, render MP4 files, schedule posts or publish.
- The current intake payload only supports up to 12 public listing image references; actual video-file transfer is not implemented.
- Existing Human Studio render/approval pipeline remains separate; a Human Studio operator must manually take the brief into the existing production workflow.
- No database migration required.

## Next integration steps
1. Deploy this page and confirm tenant access.
2. Configure matching webhook secrets in both Vercel projects and verify signed transfer/replay tests.
3. Connect the Sell Anything brand to its own authorized Google Drive account and select the dedicated root folder.
4. Implement controlled media import to Drive with host allowlisting, MIME/size checks, hashes and duplicate handling.
5. Add a dedicated render adapter that turns approved media into vertical video/carousel assets; require editor review before approval/publishing.
