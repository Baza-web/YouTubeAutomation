# Phase 3F — Human Studio preview return

## Changes
- The signed Human Studio task receiver now leaves a newly created creative brief in QUEUED state. It no longer reports DRAFT_READY merely because an IDEA record exists.
- The authenticated task status endpoint resolves the linked ContentItem and reports its real content status.
- A preview is considered ready only when the ContentItem assetPath is an HTTPS Vercel Blob public URL. Local paths and arbitrary hosts are never exposed.
- The status response includes ContentItem ID, topic, caption, status, mediaReady and safe preview URL metadata.
- The existing Sell Anything status sync can now mark its AI task completed only when the remote receiver reports DRAFT_READY (i.e. an eligible preview asset exists).
- Sell Anything AI Task Console displays a returned preview link when mediaReady is true.

## Important limitations
- This phase does not automatically run the script/render pipeline. It provides a safe return channel for a media asset once Human Studio's existing workflow has rendered and stored it.
- A creative brief is still QUEUED/IDEA until a Human Studio operator processes it.
- Only Vercel Blob public URLs are returned. Private assets require a future authenticated streaming proxy.
- No social publishing is triggered. Existing human approval is mandatory.
- Full round-trip testing requires both deployments, matching shared secrets, brand configuration and applicable database migrations.

## Domain
The Sell Anything project already has `sellanything.auralabos.tech` attached and verified in Vercel. Its current domain binding has no gitBranch, so it is not branch-specific. Keep the production domain binding intact; use Vercel preview URLs for branch previews until a separate preview subdomain is configured.
