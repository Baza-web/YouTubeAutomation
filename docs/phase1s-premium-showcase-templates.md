# Phase 1S — Premium Listing Showcase Template Engine

## Implemented
- Added a reusable category template registry in `apps/api/src/render/listing-showcase-templates.ts`.
- Templates: Automotive Premiere, Property Signature, Luxury Atelier (jewelry), Tech Focus, Food Story, Business Stockroom and Marketplace Essential.
- Each template defines its own editorial kicker, accent color, panel color and visual sizing.
- The listing photo renderer now applies the selected category style to the listing-title panel and metadata.
- Listing price (when supplied by the intake manifest) and public city/district are displayed as secondary metadata; no new claims are generated.
- Marketplace Studio records and previews the template/category used for each rendered video.
- Category aliases map common marketplace labels (cars/vehicles, real estate, jewellery, restaurant/store) into the template registry; unknown types safely use Marketplace Essential.
- Existing seller-consent, brand-ownership, approved-source-image allowlist, file-signature and size checks remain in place.

## Not included yet
- Custom brand logo/font packages and per-business brand kits.
- Full car spec panels (year, make, model, mileage, transmission, fuel) and property feature cards; these require verified structured fields in the intake manifest.
- Separate title/feature/end-card scenes, transitions and soundtrack/voiceover.
- Google Drive upload, social scheduling and auto-publishing.
- Live render validation against a real campaign and configured Vercel Blob credentials.
