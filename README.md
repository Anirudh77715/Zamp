# Freight Invoice Review Desk (PS-4 demo)

A working end-to-end demo of accounts-payable invoice review for a US logistics and freight company.
Upload an invoice (a PDF, a phone photo or scan, an EDI 210 file, or a CSV / Excel statement), or pick a demo invoice. The app then:

1. reads the file: the PDF's text layer, OCR for photos and scans, or the structured values of an EDI 210 file or statement row;
2. extracts the invoice fields with a confidence score for each;
3. checks the invoice against sample vendor and purchase-order (PO) records with deterministic rules, including the PO balance left after earlier invoices on the same PO, the fuel surcharge against the real EIA weekly diesel price for the pickup week, and a carrier audit against the load's rate confirmation, bill of lading and proof of delivery;
4. records one of three decisions: **Approved for payment**, **Needs human review** or **Rejected / blocked**.

Every decision shows the rule that produced it, the values compared and where each value came from. A reviewer can then approve, reject or ask for more information, and the reason goes into the audit trail.

> **Demo only.** Every vendor, PO, load record and invoice here is fictional. The app does not connect to any accounting system and does not send payments. "Approved for payment" is a status inside this demo workflow only.
>
> **One real data source.** The weekly U.S. No 2 diesel retail price used by the fuel check (FSC-01) is real public data from the U.S. Energy Information Administration, stored with the app as a dated snapshot (release 12/01/2026, retrieved 12/07/2026). The vendor fuel tables that apply it are fictional.

---

## For reviewers

| | |
|---|---|
| **Run it** | `npm install`, then `npm start`, then open http://127.0.0.1:5180 ([Quick start](#quick-start)) |
| **Check it** | `npm run test:all`: static checks, 99 unit tests and 146 end-to-end checks on a throwaway server. Your own history is not touched. `npm run accuracy` scores extraction on five invoice layouts that are not the demo's. |
| **Host it** | Ready for Netlify: import the repository, and the build settings come from `netlify.toml` ([Deploy to Netlify](#deploy-to-netlify)) |
| **Demo it** | [5-minute demo script](#5-minute-demo-script). The four required scenarios are the first four cards on the dashboard. |
| **Why it is built this way** | [docs/DESIGN.md](docs/DESIGN.md): architecture, principles, trade-offs, the path to production, and where AI fits |

| Dashboard | Review screen |
|---|---|
| ![Dashboard with the 3D pipeline, scenario cards and run history](docs/screenshots/dashboard.jpg) | ![Amount mismatch run: the decision, the checks that triggered it and how it was made](docs/screenshots/review.jpg) |
| **Phone photo read with OCR** | **EDI 210 viewer** |
| ![Phone photo with OCR boxes and word confidence on each value](docs/screenshots/ocr-photo.jpg) | ![EDI 210 segments, with the element each field came from marked](docs/screenshots/edi.jpg) |

### How the brief is covered

| Brief asks for | Where it is |
|---|---|
| A working end-to-end demo, not a mockup | Upload any supported file or click a scenario card. The server reads the file, runs every check and stores the run (`src/pipeline/run.js`). |
| Realistic sample data, clearly labeled as fictional | `src/data/` and `demo-invoices/`. Every screen and export says it is demo data. |
| No connection to real accounting or payments | No outbound calls while processing. "Approved for payment" is a workflow status; the dashboard, the explanation and the audit export all say no payment was made. |
| Visible processing stages | Seven stages, live in the 3D scene and in the stage list, also announced to screen readers |
| Extracted fields with confidence | **Extracted fields** table: value, confidence and where it was read. Click a field to highlight it on the document. |
| Vendor and PO matching | VEN-01 to VEN-04 and PO-01 to PO-05 (`src/pipeline/checks.js`) |
| Configurable rules, with the calculation shown | **Rules** page (versioned). Each check shows its inputs, their sources and the arithmetic. |
| Three outcomes | Approved for payment, Needs human review, Rejected / blocked (`src/pipeline/decide.js`) |
| Reviewer actions with reasons | **Reviewer action**: approve, reject or request more info, with a required reason. Approving a blocked run needs an extra confirmation. |
| Audit trail | **Audit trail** on every run, and **Export JSON** |
| Happy path, duplicate, amount mismatch, missing info | The first four scenario cards; demo steps 2 to 5 |
| Logistics charges, and whether each is in the PO comparison | **Line items & PO**: each line says whether it is compared to the PO. Which charge types count is a rule setting. |
| Missing, unreadable or ambiguous information goes to a person | EXT-02 and EXT-03, PO candidates listed but never picked, checks recorded as *not evaluated* instead of passed |
| A "How this decision was made" explanation | On every run, in plain English, with the deciding checks first |
| Dashboard with search and filters | Search by vendor, invoice #, run ID or file name; filter by status and vendor |
| Local persistence | JSON files under `data/`, written atomically (Netlify Blobs when hosted) |
| Graceful errors | Refused files get a reason (wrong type, too large, damaged); a file that opens badly becomes a review, not a crash |
| Clear setup, organized code, verified scenarios | [Quick start](#quick-start), [Project layout](#project-layout), [Verification](#verification) |

### Beyond the brief

- **PO balance across invoices (BAL-01):** catches a PO billed in parts, where each part passes on its own.
- **Fuel surcharge against the real EIA diesel price (FSC-01)** for the pickup week.
- **Carrier audit (AUD-01 to AUD-05)** against the load's rate confirmation, bill of lading and proof of delivery.
- **Other invoice formats:** phone photos and scans (local OCR, always reviewed), EDI 210 files and CSV / Excel statements, with evidence for each value.
- **Isolated demo sessions**, so a live demo can be replayed without tripping the duplicate check.
- **Hardened local server:** content security policy, path checks, strict input validation, upload size limit, clean shutdown.
- **Static checks and a CI workflow** for Linux and Windows on Node 20 and 22.
- **Netlify hosting** with the same API code: one function, Netlify Blobs for storage, and safe numbering when several function instances run at once.

---

## Quick start

Requirements: **Node.js 20 or newer** (tested on Node 22). No database or API keys are needed.

```powershell
cd zamp_ps4_invoice
```
```powershell
npm install
```
```powershell
npm start
```

Then open **http://127.0.0.1:5180**.

The first start processes one "earlier submission" invoice, so the duplicate scenario has a run to match against. Runs are saved under `data/` and survive restarts.

| Command | What it does |
|---|---|
| `npm start` | Starts the app on http://127.0.0.1:5180 |
| `npm run dev` | The same, restarting when a server file changes |
| `npm run test:all` | Runs `check`, `test` and `verify` in that order |
| `npm run check` | Static checks: every JavaScript file parses, the data files are valid JSON, every demo sample file exists, and vendor, PO and load references are consistent (111 checks) |
| `npm test` | Unit tests for the parser, money, dates, normalization, the decision rule, the PO balance ledger, the fuel-index check, the carrier audit, format detection, the ZIP/XLSX, CSV and EDI 210 readers, statement mapping, OCR on the sample photo and scan, the five benchmark layouts, and the Netlify mode with two function instances sharing one stand-in Blobs store (99 tests) |
| `npm run accuracy` | Extraction benchmark: reads the five fictional invoices in `test/fixtures/layouts/` (made by other generators than the demo invoices) and compares every field and line amount with the correct values in `expected.json`. It reports fields right, fields right and not flagged as uncertain, values filled in for fields the invoice does not print (must be 0), and line-item tables exactly right. |
| `npm run verify` | Starts a throwaway server on port 5199 with a temporary data folder. It runs every scenario, upload error, reviewer action, cumulative-PO case, fuel-index case, carrier-audit case, other-format and OCR case, rules change, server-hardening case and persistence check end to end (146 checks). Your own history is not touched. |
| `npm run refresh-diesel` | Fetches the EIA weekly diesel history page, checks it (at least 52 Monday-dated weeks, plausible prices, not older than the stored data) and updates `src/data/eia_diesel_weekly.json`, keeping the latest 104 weeks. Add `-- --dry-run` to report without writing. This is the only command that goes online. |
| `npm run make-invoices` | Writes any missing sample PDFs in `demo-invoices/` (pdfkit). Existing files keep their bytes; add `-- --force` to rewrite all. |
| `npm run make-format-samples` | Writes any missing samples of the other formats in `demo-invoices/`: an EDI 210 file (2 invoices), a CSV and an Excel statement (3 each), a phone photo and a scanned PDF. Existing files are never rewritten. |
| `npm run build:netlify` | Builds `dist/` for Netlify: the app, the two vendored libraries, the sample files and a `_headers` file with the security headers. Netlify runs it on each deploy. |

Optional environment variables:

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `5180` | HTTP port |
| `HOST` | `127.0.0.1` | Bind address. Local only by default. |
| `STAGE_DELAY_MS` | `550` | Pause between pipeline stages so the live view can be followed. Set it to `0` for instant runs. Also read on Netlify. |
| `DATA_DIR` | `./data` | Where runs, uploaded files and rules are stored |
| `OCR_PSM` | `4` | Tesseract page segmentation mode for photos and scans (4 = one column of text of variable sizes) |

PowerShell example: `$env:PORT=8080; npm start`

---

## Deploy to Netlify

The repository is ready for Netlify. `netlify.toml` holds the build settings, the API runs as one Netlify Function, and runs, uploaded files and rules are kept in Netlify Blobs. No environment variables, API keys or database are needed.

1. Push the project to GitHub. This folder is the repository root.
2. In Netlify, choose **Add new project → Import an existing project**, connect GitHub and pick the repository.
3. Keep the build settings Netlify reads from `netlify.toml`: build command `npm run build:netlify`, publish directory `dist`, functions in `netlify/functions`. Node 22 comes from `.nvmrc`. Deploy.
4. Open the site. The first request processes the "earlier submission" invoice, as the first `npm start` does, so the first page load takes a few seconds longer.

Later pushes to the branch redeploy the site. The Blobs store keeps its history across deploys.

| | Local (`npm start`) | Netlify |
|---|---|---|
| Page and sample files | served by `server.js` | `dist/`, built on each deploy, with the same security headers in `dist/_headers` |
| API | `server.js` | `netlify/functions/api.mjs` at `/api/*`, running the same API code (`src/api.js`) |
| Storage | JSON files under `data/` | Netlify Blobs store `invoice-desk`: one entry per run and per uploaded file, plus the rules and the counters |
| Upload limit | 15 MB | 4 MB. Netlify caps a function request at 6 MB, and a file is base64-encoded on the way. |
| Processing | in the server process | in the function, after it has answered, through `context.waitUntil`. The page polls the run as it does locally. |
| History | your local `data/` folder | its own history, which starts empty. Local runs are not uploaded. |

Good to know:

- **The site is public.** Anyone with the link can run demos, upload files, record reviewer actions, change the rules and reset the demo history. There is no sign-in. Use fictional files only. If the site should not be open, turn on password protection in the Netlify site settings, if your plan includes it.
- **Several function instances can run at once.** Run IDs, demo sessions and generated invoice numbers are reserved with conditional writes on one counters entry, so two people clicking at the same moment never get the same number, and every instance reads the same history.
- **Time limit.** Netlify stops a function after 60 seconds. A run normally takes a few seconds; OCR on the sample photo took about 6 seconds in testing. If a run is cut off anyway, the next request after 90 seconds marks it **failed**, sends it to a person and records the reason in the audit trail. It never stays "processing".
- **Reset demo data** clears the hosted history and seeds it again. Run numbers continue from where they were, so an old link never opens a different invoice.
- **Function logs** may show a pdf.js warning that `@napi-rs/canvas` cannot be loaded. It is harmless: reading PDF text and OCR on scanned PDFs do not use it.
- **Adding a dependency?** Add it to `included_files` in `netlify.toml` too. That list names every file the function loads at run time, so the bundle is complete even where Netlify's file tracing misses something (the OCR WebAssembly and language model, the pdf.js fonts).
- **Usage.** Each run is a few function calls plus the page's polling. If you share the link widely, keep an eye on the function and Blobs usage in your Netlify account.

---

## 5-minute demo script

1. **Dashboard (30 s).** Show the 3D pipeline: seven gates, one decision. Point out the run history, the search and filters, and the note that approval is a workflow status, not a payment.
2. **Happy path (60 s).** Each scenario card shows its expected outcome and why before you run it. Click **Happy path**. It generates a fresh invoice number in its own demo session, so you can click it as often as you like. Watch the seven stages complete live. The result is **Approved for payment**. Open "How this decision was made": the freight charges are $3.70 above the PO, inside the $65.55 allowance. Click any extracted field to highlight where it was read on the PDF. In **Line items & PO**, each charge line says whether it is included in the PO comparison: base freight and fuel surcharge are; detention is an accessorial checked against the contract schedule.
3. **Duplicate (40 s).** Go back and click **Duplicate**. The result is **Rejected / blocked** by DUP-01, with a link to the earlier run that already holds this vendor and invoice number. The "RESUBMITTED" stamp on the PDF is ignored because rotated text is never read as a field.
4. **Amount mismatch (60 s).** Click **Amount mismatch**. The result is **Needs human review**. The tolerance bar and calculation show the exact numbers: compared charges $4,845.00 against PO $4,446.00 is +$399.00 (8.97%). Allowed is the smaller of 2% and $100, which is $88.92, so the invoice is over by $310.08.
5. **Missing / unclear info (60 s).** Click **Missing / unclear info**. The invoice number is blank, so it is reported missing and not invented. The PO number is smudged and is read as "PO-2026-0485" at 45% confidence. The app lists the two open POs that could fit and does not pick one. Because no PO was confidently matched, the PO amount check is greyed out as not run.
6. **Reviewer action and audit (40 s).** In **Reviewer action**, choose Approve or Request more info, type a reason, and click **Record action**. The system decision is kept, and the current status and audit trail update. Click **Export JSON** to download the full audit record.
7. **Split PO overrun (60 s).** Click **Run (2 invoices)** on the Split PO card. Part 1 ($1,611.00 of freight + fuel on PO-2026-04817) is approved. Part 2 ($1,842.00) would bring the PO to $3,453.00 against $3,277.50 authorized, so **BAL-01** sends it to review: $175.50 over the PO, $109.95 beyond the $65.55 tolerance. The **PO balance across runs** card shows the original PO amount, the earlier approved run (with a link), pending exposure, the remaining balance before and after, the tolerance, and the detention lines with their contract checks. Approve it with a reason: the flag stays on record and the audit trail shows the status change and the PO effect.
8. **Fuel above diesel index (45 s).** Click **Fuel above diesel index**. The invoice matches PO-2026-04884 exactly, so AMT-05 passes. But FSC-01 reads the pickup date (12/01/2026), looks up the real EIA diesel price for that week ($5.474 for the week of 11/30) and applies Summit's fuel table: 9.5% of linehaul, $199.50. The invoice bills 14% ($294.00), so it is $94.50 above the table and goes to review. The **Fuel surcharge vs EIA diesel index** card shows the weekly price line with the pickup week marked, the table bands for the actual price and for the billed rate, and the source and release date of the data.
9. **Carrier audit (60 s).** Click **Detention not on POD**. The PO, the contract rate and the fuel table all pass. But the **Carrier audit: load documents** card shows load LD-93305's signed rate confirmation, bill of lading and proof of delivery side by side, and the detention line against the POD: the truck was at the receiver 08:10 to 11:30 (3 h 20 min), 2 h are free, so 1.5 h is billable after rounding up to 15 minutes. The invoice bills 3 h, so AUD-05 sends $120.00 to review. The bar shows free time, documented time and the hours billed beyond the documents. Then click **Linehaul above rate confirmation**: the invoice is under its PO estimate, yet $150.00 above the $1,700.00 the carrier signed for (+$18.75 fuel), which only AUD-02 catches.
10. **Other formats (60 s).** In **Other formats**, click **Run (2 invoices)** on the **EDI 210 interchange** card: one interchange becomes two runs, one per invoice. Invoice 1 is approved; invoice 2 goes to review by AUD-03. The viewer shows the EDI segments, and clicking a field marks the element it came from (B302 for the invoice number, B307 for the total). Then run **Phone photo (OCR)**: the photo is read with OCR on this server, each value is boxed on the image with its OCR word confidence, and the run goes to review by EXT-05, because a person must confirm values read from an image. The CSV and Excel statement cards work the same way as EDI: one run per row, each value tied to its cell.
11. **Rules (30 s).** Open **Rules**. Change the tolerance or switch a charge type into the PO comparison, then save as v2. New runs use v2, and old runs keep the rules snapshot they were decided with.

The other cards are **Fuel slightly over PO** (approved: +$18.60 inside a $29.26 tolerance, and the 19.5% rate matches Harborview's table for diesel at $6.292 in the pickup week), **Detention on contract** (approved: 2.5 h × $80 on Summit's schedule, checked apart from the PO), **Pickup date differs from BOL** (review by AUD-03: the invoice says 11/02, the BOL 11/24; at the BOL week the fuel table gives 13.5% = $178.20, $79.20 less than billed), **POD exception** (review by AUD-04: 22 of 24 pallets delivered, 2 refused) and **Vendor on hold** (blocked by VEN-03). Amount mismatch is also flagged by AUD-02 ($350.00 above the signed rate confirmation), and Missing / unclear info by AUD-01 (no load number, so no documents are pulled). You can also upload any file from **Sample data**: the PDFs, the phone photo, the scanned PDF, the EDI file and the statements. The edge-case PDF with no text and no page image goes to review by EXT-01, because there is nothing to read.

---

## How it works

```
File ──► 1 Document received  type from the file's bytes (PDF, JPEG/PNG, EDI 210, CSV, XLSX), SHA-256 fingerprint
     ──► 2 Fields extracted   PDF text layer · OCR (photos, scans) · EDI elements · statement cells
                              → labeled fields with confidence + evidence
     ──► 3 Vendor verified    vendor master: ID, name, status, remit-to
     ──► 4 Duplicate check    earlier runs: vendor + invoice #, same file / transaction / row, look-alikes
     ──► 5 PO matched         PO records: exists, vendor, open, currency, load ref
     ──► 6 Amounts checked    line math, subtotal, total, PO tolerance, PO balance across runs, accessorials,
                              fuel vs EIA diesel index, carrier audit vs the load documents
     ──► 7 Decision recorded  block > review > approve
```

**Decision rule:** Blocked if any check blocks. Otherwise Needs human review if any check needs review. Otherwise Approved for payment.

### Where values come from

Every compared value carries a colored source chip, so extracted data is never confused with reference data:

- **From invoice**: extracted from the uploaded file, with where it was found: page, text snippet and highlight box (PDF, photo, scan), segment and element (EDI 210), or row, column and header (statement).
- **Sample database**: the fictional vendor master and POs in `src/data/`.
- **Load documents**: the fictional sample TMS in `src/data/loads.json`: rate confirmations, bills of lading, proofs of delivery and terminal gate records.
- **System calculation**: computed by the rules engine. Money is handled in integer cents.
- **Earlier run**: from the run history stored on this machine.
- **Rule setting**: from the configurable demo rules.
- **Public reference**: real public data, used only as a reference index. Today that is the EIA weekly diesel price.

### Extraction (no guessing)

- Text and positions come from the PDF's own text layer through pdf.js. Lines and cells are rebuilt from coordinates.
- A field is read from the cell to the right of its label, or from the cell below it (stacked header boxes). Several values on one line separated by " | " are read one by one, and a value stops at the next "Label:" on the same line. The vendor name is the largest text in the letterhead and is cross-checked against the remit-to block.
- A heading is never taken as a value: invoice, PO and load references must contain a digit, so the "DATE" heading of the next box cannot become an invoice number.
- Confidence: a labeled value is 97%; a value found only under a general label ("Date", "Invoice:") is 90% and says so. A value that is blank, malformed or partial drops below the 85% threshold and is marked **uncertain** or **missing**. A missing value stays empty and is never filled in.
- A PO number in another numbering scheme (for example "7719035") is a clean read; PO-01 then reports that it matches no PO and is not in this company's format. A near miss of the company format ("PO-2026-0485", one digit short) stays uncertain.
- The charge table is found from its header (Description / Charge / Item, with Amount / Charge / Total / Ext. Amount); summary rows printed under it are not read as charges. Subtotal is optional, because many carrier invoices print none; payments and credits printed on the invoice are read too.
- The pickup or ship date (optional) is read from a "Picked up", "Pick-up date", "Ship date", "Shipped" or "Departed" label. A delivery date is never used in its place.
- Rotated text (watermarks, stamps, handwritten notes) is ignored and listed in the extraction notes.
- A PDF with no text layer is read with OCR from its page image (see below). A PDF with neither text nor a page image goes to review by EXT-01; nothing is guessed.

### Invoice formats

The file type is decided from the file's bytes, not its name. Each format is read without guessing, and every value keeps a pointer to where it was found.

| Format | How it is read | Evidence shown | Notes |
|---|---|---|---|
| **PDF with text** | pdf.js text layer and coordinates | page, text, box on the page | the original path |
| **Phone photo** (JPEG, PNG) | OCR with Tesseract (tesseract.js, English model) on this server; the photo is scaled to Letter width and its skew measured | box on the image + the lowest OCR word confidence in the value | every OCR run goes to review by **EXT-05** by default |
| **Scanned PDF** (page image, no text) | OCR of the largest image on each page (up to 3 pages), placed with the image's position on the page | box on the page + OCR word confidence | as for photos |
| **EDI 210** (X12 motor carrier freight invoice) | ISA/GS/ST envelopes checked; B3, N9, G62, N1/N3/N4, ITD, LX/L0/L1/L5, L3 mapped to the invoice fields | segment number and element (e.g. B302) | one run per ST*210 transaction |
| **CSV statement** | header row found in the first 10 rows (invoice # and total columns required); delimiter and encoding detected | row, column and header of the cell | one run per invoice row; a totals row is skipped |
| **Excel statement** (.xlsx) | first sheet with data, read from the workbook XML; dates only from date-formatted cells | row, column and header of the cell | one run per invoice row; .xls is refused with a "save as .xlsx" message |

- **OCR never corrects anything.** A value OCR reads goes through the same parser as a PDF. Its confidence is capped by the lowest word confidence in it, so a doubtful character (0/O, 1/l, 5/S) makes the field **uncertain**. A person must compare OCR values with the image before approval (EXT-05). On the Rules page, EXT-05 can be set to info, and OCR can be turned off (photos and scans then go to review by EXT-01 with no values).
- **Structured formats are taken as written.** EDI elements and statement cells are read at 99% confidence, because nothing is read off a page. A blank element or cell is **missing**, a value that does not parse is **uncertain**, and a statement charge column with only an amount (no quantity or rate) is kept as an amount and not filled in.
- **One file, several invoices.** An EDI interchange or a statement becomes one run per invoice, each with its own checks and decision. The file is stored once, with the first run. Each run records its place in the file ("EDI transaction 2 of 2", "statement row 4") and links to the others. DUP-02 compares a fingerprint of the transaction or row, so a re-sent file is caught invoice by invoice.
- **Refused with a reason:** HEIC photos (save as JPEG), GIF, WebP, TIFF, BMP, .xls, Word, PowerPoint, ZIP archives, EDI messages other than 210, and text files that are neither EDI nor CSV.

### Checks

| ID | Check | If it fails |
|---|---|---|
| DOC-01 / DOC-02 | File type is supported / file opens (for EDI: envelope and control counts) | Rejected upload / review |
| EXT-01 | Document has readable values (text layer, OCR, EDI elements or statement cells) | Review |
| EXT-02 | Required fields are present | Review |
| EXT-03 | Extracted values are confident (≥ threshold) | Review |
| EXT-04 | Line items were read | Review |
| EXT-05 | Values read from an image (OCR) are confirmed by a person | Review (configurable to info); passes for text PDFs, EDI and statements |
| VEN-01 | Vendor exists in the vendor master | Review |
| VEN-02 | Vendor name matches the vendor record | Review |
| VEN-03 | Vendor is active | **Block** |
| VEN-04 | Remit-to address matches the vendor master | Review |
| DUP-01 | Not a duplicate (same vendor + normalized invoice #) | **Block** (review if the invoice # is missing, since the check cannot be done) |
| DUP-02 | Same file (SHA-256) not processed before; for EDI and statements, the same transaction or row | **Block** |
| DUP-03 | No look-alike (same vendor, date and total, different #) | Review |
| PO-01 | PO found. Never auto-selected: candidates are listed for the reviewer. | Review |
| PO-02 | PO belongs to this vendor | Review |
| PO-03 | PO is open | Review (configurable to block) |
| PO-04 | Currency matches the PO | Review |
| PO-05 | Load reference matches the PO | Review |
| AMT-01 | Each line: quantity × rate = amount | Review |
| AMT-02 | Lines add up to the subtotal (not evaluated when no subtotal is printed) | Review |
| AMT-03 | Subtotal, or the line items when no subtotal is printed, plus tax minus payments and credits = total due. When the total is higher by exactly one line's amount, it says that charge may have been billed twice. | Review |
| AMT-04 | Printed freight and accessorial totals match the lines (a freight total may include the fuel surcharge or leave it out) | Review |
| AMT-05 | Charges compared to the PO are within tolerance | Review |
| AMT-06 | Charge types are on the PO | Review |
| AMT-07 | Every charge type is recognized | Review |
| ACC-01 | Accessorials match the vendor's contract schedule (rate, max qty) | Review |
| ACC-02 | Total accessorials are within the auto-approval cap | Review |
| BAL-01 | PO-covered charges, added to those already approved on the same PO, stay within the PO amount + tolerance | Review (also when pending runs could overcommit the PO) |
| FSC-01 | Fuel ÷ linehaul is within the vendor's fuel table rate (+ tolerance) for the EIA diesel price of the pickup week | Review |
| AUD-01 | The load / BOL number matches a load record for the same carrier, with its documents | Review (the rest of the audit is then not evaluated) |
| AUD-02 | Linehaul is not above the signed rate confirmation | Review |
| AUD-03 | Pickup date equals the BOL ship date | Review (info if no pickup date is printed) |
| AUD-04 | Signed proof of delivery, all pieces delivered, no exceptions | Review |
| AUD-05 | Every accessorial is backed by the load documents | Review |

**Tolerance (AMT-05):** allowed = the smaller (or larger, if configured) of *tolerance % × PO amount* and *the dollar cap*. Only charge types marked "compared to PO" count; by default those are base freight and fuel surcharge. Accessorials such as detention, layover, lumper, liftgate and chassis are checked separately by ACC-01 and ACC-02.

### Cumulative PO balance (BAL-01)

A PO can be billed in parts. Before approval, BAL-01 adds this invoice's **PO-covered** charges to the PO-covered charges of runs **already approved** on the same PO and compares the total with the PO amount plus the tolerance. The tolerance (same % / $ rule as AMT-05) is applied **once per PO**, not once per invoice.

- **PO-covered** means the charge types compared to the PO (base freight and fuel by default), plus any accessorial the matched PO lists as its own line. Other accessorials, such as detention, stay on the vendor-contract checks (ACC-01 / ACC-02) and never use PO balance.
- How other runs on the same PO count:

| Status of the other run | How it counts |
|---|---|
| Approved for payment (by the system or a reviewer) | Uses PO balance |
| Needs human review · More info requested · Processing | Pending exposure: shown, not subtracted. The invoice goes to review if pending runs could overcommit the PO, or if a pending amount is unknown. |
| Rejected / blocked | Not counted |
| Same invoice as an earlier run (vendor + invoice number, or the same file) | Counted once, under the first run |
| PO not confirmed (uncertain PO number, listed only as a candidate) | Pending exposure at most, never consumption |

- **Result.** If approving would pass the limit, the invoice goes to **Needs human review**. The check shows the overage, the earlier runs (with links) and the full calculation. A legitimate partial invoice that fits passes.
- **No double flag.** If this is the only invoice on the PO and it is over on its own, AMT-05 already flags it, so BAL-01 records info only.
- **Never guessed.** BAL-01 is recorded as not evaluated, with the reason, when the PO is not confidently matched, when the invoice is a duplicate (it is not counted twice), when no charge lines were read, or when the rule is off.
- **Overrides.** A reviewer can approve a flagged invoice with a reason. The system decision and its BAL-01 flag stay on record. The audit trail records the reviewer, reason, time, the status change and the PO position after the approval. The approved amount then uses PO balance.
- **Scope.** Uploads, the seeded run and the Duplicate scenario share the **main history**. Each generated one-click demo runs in an **isolated demo session** (DS-0001, ...) whose duplicate and balance checks only see that session. Uploads are still checked for duplicates against every run, sessions included.
- **Older runs.** Runs decided before BAL-01 existed keep their original decision. Their review screen shows the PO position **computed now**, labeled as not part of the decision.
- **Configurable.** On the Rules page: turn BAL-01 off, or stop applying the tolerance to the cumulative total.

### Fuel surcharge vs EIA diesel index (FSC-01)

Carriers set fuel surcharges from a public diesel index. AMT-05 only compares the fuel line with the PO estimate, so a fuel line that matches the PO can still be above what the contract allows for that week. FSC-01 checks it against the index:

1. **Pickup week.** The pickup date printed on the invoice gives the EIA survey week: the Monday on or before it.
2. **Index price.** The real EIA weekly U.S. No 2 diesel retail price for that week (series `PET.EMD_EPD2D_PTE_NUS_DPG.W`), from the stored snapshot.
3. **Table rate.** The vendor's fuel table (fictional, in the vendor master) is a percent of linehaul: anchor rate at an anchor price, plus 0.5% for each full $0.05 the price is above the anchor, minus 0.5% for each band below it.
4. **Compare.** Billed fuel ÷ linehaul may be up to 0.25 percentage points above the table rate (editable, 0 to 5). Above that goes to review. Billing below the table is allowed.

Example (Fuel above diesel index): pickup 12/01/2026, week of 11/30, $5.474/gal. Summit's table is 14.0% at $5.90, so the band is floor((5.474 − 5.90) ÷ 0.05) = −9, and the rate is 14.0% − 4.5% = 9.5%: $199.50 on $2,100.00 of linehaul. The invoice bills $294.00 (14%), $94.50 above the table.

- **Never guessed.** FSC-01 is not evaluated, and says why, when no pickup date is printed or it is unclear, the vendor is not verified or has no fuel table, there is no fuel or linehaul line, the week is not in the snapshot, or the rule is off. The invoice date and neighbouring weeks are never used instead. AMT-05 still compares the fuel line with the PO.
- **Auditable.** Each run stores the week, price, snapshot release date, table and the weeks around the pickup, and the audit trail records the public reference data used. A later snapshot refresh does not change past runs.
- **Offline by default.** Processing never goes online. `npm run refresh-diesel` updates the snapshot when you choose to; the stored values matched EIA's live page exactly when this was last checked (0 of 61 weeks revised).

### Carrier audit against the load documents (AUD-01 to AUD-05)

A freight auditor does not stop at the PO: the PO is an estimate made before the load moved. What the carrier agreed to is on the signed **rate confirmation**, and what happened is on the **bill of lading** (BOL) and **proof of delivery** (POD). The carrier audit pulls the load record by the load / BOL number printed on the invoice and checks the invoice against those documents. The records are fictional, in a sample TMS file (`src/data/loads.json`).

| Check | Compares | Example scenario |
|---|---|---|
| AUD-01 | Load / BOL number on the invoice → load record of the same carrier, with its documents | Missing / unclear info: the number is blank, so nothing is pulled |
| AUD-02 | Billed linehaul ↔ linehaul on the signed rate confirmation. Billing less (a partial) is allowed. Fuel billed as a percent of linehaul is shown as the knock-on amount. | Linehaul above rate confirmation: $1,850.00 billed, $1,700.00 agreed |
| AUD-03 | Pickup date on the invoice ↔ BOL ship date. If they differ, the fuel table is worked out again at the BOL week. | Pickup date differs from BOL: 11/02 vs 11/24, $79.20 of fuel |
| AUD-04 | Signed POD, dated on or after shipping, all pieces delivered, no exceptions | POD exception: 22 of 24 pallets, 2 refused |
| AUD-05 | Each accessorial ↔ its proof | Detention not on POD: 3 h billed, 1.5 h documented |

- **Accessorial proof.** Detention = time on site (BOL times at the shipper, POD times at the receiver) minus the free time on the rate confirmation, rounded up to the rule's increment (15 minutes by default). The detention line must say which facility; if it doesn't, it is not matched to either. Chassis days = calendar days from the terminal out-gate to the in-gate. A liftgate needs a note on the BOL; a lumper needs a receipt. Any other accessorial has no supporting record, so it goes to review. ACC-01 still checks the rate against the contract schedule; AUD-05 checks the quantity against what happened.
- **Never guessed.** No load number, an unclear one, a load that is not in the TMS or belongs to another carrier → AUD-01 review, and AUD-02 to AUD-05 are not evaluated rather than filled in. An unsigned rate confirmation or POD, or a missing document, is a finding (review).
- **Auditable.** Each run keeps a copy of the load record it used. The review screen shows the three documents side by side with the check result on each, a time bar for each detention line, and the amount not supported. The audit trail records which documents were used.
- **Configurable.** On the Rules page: turn the carrier audit off (AUD-01 to AUD-05 are then recorded as not evaluated) or change the detention rounding (1 to 60 whole minutes).

The **Rules** page lets you edit the confidence threshold, tolerance %, dollar cap and mode, arithmetic tolerance, accessorial cap, closed-PO action, the look-alike flag, the remit-to check, the two BAL-01 switches, the FSC-01 switch and fuel tolerance, the carrier audit switch and detention rounding, the two OCR switches (read photos and scans with OCR; send every OCR-read invoice to review), and which charge types are compared to the PO. ID formats are shown there read-only. Defaults are in `src/config/defaults.js`. Each save creates a new rules version, and every run stores the snapshot it was decided with.

---

## Project layout

```
server.js                    local HTTP server: static files, the API, data/ on disk (Node built-ins only)
netlify.toml                 Netlify build settings and the files the function needs at run time
netlify/functions/api.mjs    Netlify Function: the same API at /api/*, stored in Netlify Blobs
src/
  api.js                     the REST API, shared by server.js and the Netlify function
  http.js                    security headers, content security policy, error helpers
  paths.js                   app and module file paths (also after Netlify bundles the function)
  netlifyHandler.js          Netlify adapter: Request in, Response out, background work through waitUntil
  intake/detect.js           file type from the bytes; refusals with a reason
  intake/edi210.js           X12 210 reader: envelopes, control numbers, field and line mapping
  intake/statement.js        CSV / Excel statements: header detection, column mapping, one invoice per row
  intake/csv.js, xlsx.js, zip.js   CSV (RFC 4180), XLSX and ZIP readers/writers (Node built-ins only)
  intake/image.js            JPEG/PNG size and orientation
  pipeline/extract.js        pdf.js text + coordinates, rotated-text filter
  pipeline/ocr.js            Tesseract OCR for photos and scanned PDFs, OCR confidence on fields
  pipeline/parse.js          field extraction, confidence, evidence boxes, line-item table
  pipeline/checks.js         every deterministic rule (EXT, VEN, DUP, PO, AMT, ACC, BAL)
  pipeline/ledger.js         PO balance ledger: which runs consume, are pending or are not counted
  pipeline/fuel.js           FSC-01: pickup week, EIA lookup, vendor fuel-table bands
  pipeline/audit.js          AUD-01..05: carrier audit against the rate confirmation, BOL, POD and gate records
  pipeline/status.js         current-status and label helpers
  pipeline/decide.js         decision rule + plain-English explanation
  pipeline/run.js            staged runner, audit trail, reviewer actions
  store.js                   in-memory store, saved locally as JSON files (data/runs, data/uploads, rules, meta + demo counters)
  blobStore.js               the same store saved in Netlify Blobs, with conditional writes for the counters
  demo/catalog.js            fictional invoice designs, sample files, generated one-click invoices
  demo/invoicePdf.js         pdfkit renderer for the fictional invoice PDFs
  demo/formats.js            EDI 210, CSV and Excel versions of the fictional invoices
  config/defaults.js         default rules and editable limits
  data/*.json                fictional vendor master (with fuel tables), POs, demo scenarios
  data/loads.json            fictional sample TMS: one load record per load (rate confirmation, BOL, POD)
  data/eia_diesel_weekly.json  REAL public EIA weekly diesel prices (dated snapshot)
public/                      single-page app (no build step)
  js/three/pipelineScene.js  three.js pipeline visualization
  js/pdfView.js              pdf.js viewer with field highlight overlays
  js/docView.js              photo viewer with OCR boxes; EDI segment and statement cell viewers
  js/views/*.js              dashboard, run detail, rules, sample data
demo-invoices/               fictional demo files (scripts/make-demo-invoices.js, scripts/make-format-samples.js)
scripts/check.js             static checks (syntax, data files, sample files, references)
scripts/run-tests.js         runs every test/*.test.js with node:test
scripts/verify-scenarios.js  end-to-end verification
scripts/refresh-diesel.js    refreshes the EIA snapshot (only when run by hand)
scripts/build-netlify.js     builds dist/ for Netlify (page, vendored libraries, samples, _headers)
scripts/accuracy.js          extraction benchmark on test/fixtures/layouts (npm run accuracy)
scripts/make-layout-fixtures.js  writes two of the benchmark invoices (stacked labels, label columns)
test/                        unit tests (node:test); test/netlify.test.js runs the Netlify mode
test/fixtures/layouts/       five fictional invoices in layouts unlike the demo's, with expected.json
docs/DESIGN.md               design notes: architecture, trade-offs, production path, where AI fits
docs/screenshots/            screenshots used in this README
.github/workflows/ci.yml     check, test and verify on Linux and Windows, Node 20 and 22
```

### API

The same API runs locally and on Netlify. `GET /api/meta` (upload limit and whether the app is hosted) · `GET /api/runs` · `POST /api/runs` (JSON `{demoId}` returns `{id, ids, sessionId}`; or the raw file as the body with `X-File-Name`, any supported format, returns `{id, ids, format}` with one id per invoice in the file) · `GET /api/runs/:id` · `GET /api/runs/:id/po-position` (live PO balance) · `GET /api/runs/:id/file` (the file as received; `/pdf` is kept as an alias) · `GET /api/runs/:id/audit` (JSON download) · `POST /api/runs/:id/actions` · `GET|PUT /api/rules` · `POST /api/rules/reset` · `POST /api/demo/reset` · `GET /api/reference` · `GET /api/health`

### Data and reset

Runs are JSON files in `data/runs/`, and uploaded files are in `data/uploads/` (one per file; the invoices of an EDI file or statement point to the file stored with the first run). Generated demo invoices are stored with their run like any upload. Demo session IDs and generated invoice numbers come from counters in `data/meta.json` and are never reused, and every new number is checked against the history and the sample files. **Reset demo data** on the dashboard clears the history and re-seeds the earlier submission. Deleting the `data/` folder does the same on the next start. On Netlify the same records are entries in the Blobs store `invoice-desk` (`runs/<id>`, `uploads/<id>.<ext>`, `rules`, `meta`).

---

## Security and privacy

This is a demo, but it is built not to be a liability where it runs.

- **Local only by default.** The server binds to 127.0.0.1 and warns at start if `HOST` is set to anything else. There is no sign-in, so do not expose it to a network. The Netlify version is public by design (see [Deploy to Netlify](#deploy-to-netlify)), so put only fictional files into it.
- **No outside services while processing.** Locally, processing, OCR included, runs on this computer. On Netlify it runs in the site's own function, and files are stored only in the site's Blobs store. The only command that goes online is `npm run refresh-diesel`, and only when you run it.
- **Browser protections.** The page is sent with a content security policy (scripts only from this site, plus the import map by its hash), `nosniff`, `no-referrer` and a restrictive permissions policy, locally and on Netlify. All values shown in the page are escaped.
- **Input limits.** Uploads are capped at 15 MB (4 MB on Netlify) and JSON bodies at 16 KB. Static file paths are checked to stay inside their folder (`public/`, `demo-invoices/` and the two vendored libraries). Rule changes are validated field by field and refused with a reason.
- **Files are typed by content.** The file type comes from its bytes, not its name or the browser's claim. Uploaded files are served back with a safe download name.

## Verification

Last run of `npm run test:all`: `npm run check` **111/111**, `npm test` **99/99**, `npm run verify` **146/146**.

**Extraction on layouts that are not the demo's** (`npm run accuracy`, five fictional carrier invoices, 80 fields):

| | Fields right | Line-item tables right | Values filled in for fields not printed |
|---|---|---|---|
| Before the parser work | 25 of 48 on the first three (52%) | 1 of 3 | 0 |
| Two new layouts, measured before any change for them | 25 of 32 (78%), one heading read as an invoice number | 2 of 2 | 0 |
| Now | 80 of 80 | 5 of 5 | 0 |

All five layouts have now been used to improve the parser, so the last row is not a measure of layouts it has never seen; a new layout is the honest test. On these invoices the checks also caught a real billing error: the Blue Ridge invoice adds its fuel surcharge twice, and AMT-03 reports the $280.80 difference and names the line.

The end-to-end run covers:

- the seed run;
- the four required scenarios and the vendor-on-hold bonus;
- a Happy Path replay approved again with a new invoice number in a new session;
- the fuel, detention and split-PO scenarios, including the $175.50 overage, the run link and detention kept apart;
- the fuel-index check: the pickup date read with evidence, the EIA week and price for each scenario, the $94.50 over-table review on an invoice that matches its PO, the reference data in the audit trail, not evaluated when only a delivery date is printed, and the FSC-01 switch and tolerance limits;
- the carrier audit: all five checks passing on the happy path with the documents in the audit trail, AUD-02 on the amount mismatch, AUD-01 with nothing pulled when the load number is blank, each of the four carrier scenarios flagged by its own check only (with the exact amounts), the detention rounding setting and its limits, and the carrier audit switch;
- cumulative PO balance in the main history: a legitimate partial, an overage, a rejected run no longer counted, pending exposure, a reviewer override with its audit fields, and a duplicate not counted twice;
- the other formats: the EDI 210 demo (two runs from one file, approved and AUD-03, segment and element evidence, the file stored once and served for both, the sibling link), the CSV statement (approved, AUD-02, AUD-04, cell evidence, amount-only charges kept as amounts) and the Excel statement (approved, FSC-01, AUD-05, dates from date-formatted cells), the sample EDI file uploaded and then re-sent (both invoices blocked as duplicates), and a 214 status message and a CSV without invoice columns refused;
- OCR: the phone photo (read by OCR, every value boxed on the image, the invoice number read, review by EXT-05) and the scanned PDF (review by EXT-05), the OCR switches (EXT-05 as info; OCR off gives no values and review by EXT-01);
- the PDF with no text and no page image (review by EXT-01);
- a re-uploaded identical file, and a downloaded generated invoice re-uploaded (still caught as a duplicate);
- refused text, HEIC, GIF and empty uploads; a damaged PDF and a damaged PNG recorded as review by DOC-02;
- reviewer actions, including the override needed to approve a blocked run;
- audit export;
- rules versioning and validation, including the BAL-01, FSC-01, carrier audit and OCR switches (switches must be true or false);
- server hardening: a path-traversal attempt (403), a malformed URL (400), the security headers, JSON bodies that are not objects or do not parse (400), an upload over 15 MB (413), and a non-ASCII file name served back safely;
- persistence.

The scenarios were also run by hand in the browser at desktop and phone widths. That pass covered the one-click demos, upload by drag and drop, the reviewer actions and the audit trail.

The Netlify mode was checked three ways:

- **`test/netlify.test.js`** (part of `npm test`) runs two API instances over one shared stand-in for Netlify Blobs: the history seeded once, simultaneous demo clicks getting different run IDs, a run polled from the other instance, a duplicate upload blocked and its file served back, the EDI sibling runs, the 4 MB limit, rules and reviewer actions shared between instances, a cut-off run marked failed and sent to review, and a reset that keeps the numbering.
- **The real function bundle**, built with Netlify's bundler (`@netlify/zip-it-and-ship-it` 16.7), was unzipped outside the project and called the way Netlify calls it: the Blobs client, pdf.js, pdfkit and OCR (photo and scanned PDF) all load from the bundle, and the demo, split-PO, OCR and Excel statement runs give the expected decisions.
- **In the browser**, against a local stand-in that serves `dist/` and sends `/api/*` to the Netlify handler: seeding, the 4 MB upload text, and a live Amount mismatch run ending in **Needs human review**.

## Limitations

- **OCR is a first read, not a final one.** Accuracy depends on the photo (light, angle, focus, resolution). Every OCR run goes to a person by default, and values are never corrected. English only; up to 3 pages per scanned PDF; HEIC photos must be exported as JPEG first.
- **EDI 210 subset.** The common segments of the X12 210 (004010-style) are mapped. Other segments are shown in the viewer but not used, and no acknowledgement (997/999) is sent back.
- **Statements** need an invoice number and a total column. Columns are mapped from common header names; an unusual header is shown as "not used" rather than guessed. Only the first sheet with data is read.
- The parser targets common invoice layouts: labels with values to the right or below, values separated by " | ", and a charge table with a description column and an amount column. It is measured on five layouts (`npm run accuracy`), which is a small sample: layouts it cannot read go to review and are never guessed.
- The PO balance comes only from runs in this demo's own history. There is no real AP ledger, PO amendments are not modeled (a reviewer override with a reason stands in for one), and all amounts are USD.
- The diesel index is a stored snapshot. A pickup newer than its latest week is not evaluated until `npm run refresh-diesel` is run. Vendor fuel tables use one simple band shape (percent of linehaul); real contracts also use cents per mile and other indexes.
- The load documents are structured records in a sample TMS file, not scanned BOL or POD images, and each invoice is matched to one load. A real audit would also read the documents themselves and handle multi-stop and consolidated loads.
- No authentication: local only by default, and open to anyone with the link on Netlify. The reviewer name is free text.
- On Netlify, uploads are limited to 4 MB and a run must finish within the function's 60-second limit. Netlify Blobs is a key-value store, not a database: a new function instance reads the whole history once, which suits a demo's hundreds of runs, not a real AP volume.
- Sample data is fictional, except the public EIA diesel prices. Nothing is sent to any external system, and no payment is ever made.
