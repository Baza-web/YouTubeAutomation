# Phase 1Q — Marketplace video draft generation

## Implemented
- Added a protected server action that starts the existing Human Studio content pipeline from a received Sell Anything campaign.
- Validates ownership of the `sell-anything` brand, campaign topic prefix, campaign status IDEA, seller consent, non-publishing policy and enabled destination platform.
- Builds a prompt from the public listing title, description, price, negotiability, city/district and seller-approved caption. It explicitly prohibits invented product facts and private contact disclosures.
- Runs the existing pipeline intake → script generation → render → submit for approval. The resulting video appears in the normal Human Studio review queue.
- Added a Generate video draft control to each eligible IDEA campaign in the Marketplace Studio.
- The output is a generated marketplace video draft using the existing Human Studio renderer and its configured assets/providers; it is not yet a guaranteed animation made from the listing's actual photos. Listing image references remain available as production references.
- No automatic publishing or Drive upload is triggered.

## Requirements / limitations
- Human Studio brand must have a working AI/script provider, renderer dependencies, storage and an enabled destination platform.
- Paid AI video generation is not forced on; the existing per-brand AI video setting and provider configuration govern that capability.
- If renderer credentials are absent, the action reports the underlying pipeline failure and does not publish.
- Actual photo-to-video motion, source-image import to Drive, voiceover language selection, and 9:16/1:1 multi-export are follow-up work.
- No database migration required.
