# Phase 1O — Sell Anything media and Drive bridge

## Built
- Sell Anything transfer now includes up to 12 ordered public listing image references, alt text and sort order.
- Campaign includes a creative brief for a vertical short-form video concept, carousel storyboard, caption adaptation and thumbnail concept.
- Human Studio receiver validates and stores the media manifest with the campaign draft in ContentItem.scriptText. The campaign enters as IDEA only.
- Listing URL, public listing metadata, seller consent timestamp and no-private-contact policy are retained in the manifest.
- The receiver reports the number of media references received.

## Drive status — not yet uploaded
This phase does not claim to upload files into Google Drive. The current Human Studio codebase already supports per-brand Google Drive connections and folder selection, but a brand-specific Drive connection and folder must be authorized and configured. The receiver stores public image references as a manifest; it does not download arbitrary URLs or copy files into Drive. This avoids untrusted URL fetches and cross-brand asset leakage.

## Proposed dedicated Drive structure
Sell Anything.lk/
- 00_Brand_Guidelines/
- 01_Listing_Media_Inbox/
  - 2027/
    - 01_January/ through 12_December/
      - Products/
      - Vehicles/
      - Property/
      - Services/
      - Jobs/
      - Businesses/
- 02_Creative_Production/
- 03_Approval_Ready/
- 04_Published/
- 05_Campaign_Reports/

## Activation steps
1. In Human Studio, open the Sell Anything.lk brand and connect the authorized Google Drive account.
2. Create the dedicated folder tree above in the brand's Drive and select the root folder in the brand's Drive folder picker.
3. Confirm the brand's Google Drive connection is active and that it has access only to the intended folder.
4. Configure matching webhook secrets in both Vercel projects.
5. Transfer a test listing with seller consent. Confirm the media manifest and image references appear in the IDEA record.
6. Human Studio operator manually downloads/imports approved assets into the selected Drive folders and creates creative assets; do not publish until a separate human approval.

## Media handling policy
- Listing must be PUBLISHED at transfer time and seller consent must be recorded.
- Only public listing image URLs are sent; no seller phone, private address, private chat or account data.
- Maximum 12 images per listing campaign. Video upload is not included in this increment.
- No automatic remote URL download is performed by the receiver.
- No Drive write or social publish occurs automatically.
