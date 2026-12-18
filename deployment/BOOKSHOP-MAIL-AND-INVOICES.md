# Bookshop: supplier mail and invoice checks

Base: the existing Netlify release branch, `codex/trial-preview`, at
`bee779de795572f12f728b2f4c02322024838498`. Review the candidate in
a preview with synthetic accounts before promoting it. No changes are
required to the shop password, the Supabase database, or Google permissions.

- Manual supplier scans now handle batches of configured supplier addresses
  and return possible order references for review. Hebrew accents, quotes
  and spacing are normalised. A sender must match the order's saved
  supplier address. A product match is a suggestion; an ambiguous result
  changes no order. A clear status message with one exact order reference
  may still record dispatch or readiness. Email never marks goods received.
- The scheduled Netlify function is off by default and never reads mail in a
  preview. Set `BOOKSHOP_SUPPLIER_MAIL_SCHEDULE=enabled` for Netlify production
  functions only, after checking the existing authorised accounts and
  verifying the preview. Runs rotate accounts every 15 minutes (about once
  per hour with four connected accounts), and process one bounded page from
  one group per run. Wait for a real run in Netlify and verify a manual scan
  using a safe example before saying the integration is live. Remove the
  flag to stop new scheduled scans; manual scan remains available. No
  credentials, subjects or mail bodies are written to function logs.
- In Supplier inbox, a manager opening a matching email can pick one PDF or invoice image and review its rows in the Delivery desk reader without saving or sending anything. Files with the same name are kept separate by Gmail message and part identifier. The reader validates the chosen file type and size.
- The browser now extracts an invoice before uploading the original to
  shared storage. The original is stored only when creating the reviewed
  checklist. The Download original invoice link remains private.
- Previously scanned emails are not reprocessed automatically: that avoids
  replaying old status changes against live orders. Search by supplier when
  reviewing past cases. Real inbox behavior and specific invoice layouts
  still need validation against authorised inputs.

Check with `npm test` and `node tools/build-netlify.mjs`. The browser
check uses synthetic data; run `node tools/check-hosted-browser.mjs --gmail`
with Playwright and Chromium installed, configurable with
`BOOKSHOP_PLAYWRIGHT_PATH` and `BOOKSHOP_CHROMIUM`.
