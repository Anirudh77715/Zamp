# Design notes: Freight Invoice Review Desk

This note explains how the PS-4 demo is built, the decisions behind it, what was traded off, and how it would grow into a production accounts-payable (AP) service. The README covers setup and the demo script.

## 1. The problem, restated

A US freight company receives carrier invoices as PDFs, phone photos, scans, EDI 210 files and spreadsheet statements. AP has to answer one question per invoice: **can this be paid as billed?** Getting it wrong costs money in two ways:

- **paying what should not be paid**: duplicates, charges above the PO or the signed rate, fuel above the contract table, detention the documents do not support;
- **holding what should be paid**: every false flag is a person's time and a carrier waiting.

So the goal is not to automate everything. It is to **approve the clean majority with evidence, and send everything else to a person with the reason already worked out.** When the app is unsure, it says so; it never fills a gap with a guess.

## 2. Architecture

```mermaid
flowchart LR
  subgraph Intake
    U[Upload / demo card] --> D[detectFormat<br/>from the bytes]
  end
  D -->|PDF| T[pdf.js text layer]
  D -->|photo / scan| O[Tesseract OCR]
  D -->|EDI 210| E[X12 reader]
  D -->|CSV / XLSX| S[statement reader]
  T --> P[parser: fields, line items,<br/>confidence, evidence]
  O --> P
  E --> F[structured fields<br/>+ segment evidence]
  S --> G[structured fields<br/>+ cell evidence]
  P --> C
  F --> C
  G --> C
  subgraph Checks [35 deterministic checks]
    C[EXT, DOC] --> V[VEN] --> DU[DUP] --> PO[PO] --> A[AMT, ACC, BAL, FSC, AUD]
  end
  A --> R[decision rule<br/>block > review > approve]
  R --> X[run record + audit trail<br/>JSON on disk]
  X --> UI[review screen<br/>reviewer action]
  UI --> X
```

| Layer | Choice | Why |
|---|---|---|
| Server | Plain Node.js `http`, no framework; the same API as one Netlify Function when hosted | One process, nothing to configure, starts anywhere Node 20+ runs. The API (`src/api.js`) is small and does not know which of the two runs it. |
| Storage | One JSON file per run, versioned rules file; one Netlify Blobs entry per run when hosted | Runs survive restarts and can be opened and diffed by hand. Local writes go to a temp file first, then a rename. |
| Extraction | pdf.js text and coordinates; Tesseract for images | Positions make evidence boxes possible. Both run locally, so invoice data never leaves the machine. |
| Rules | Plain functions over the extracted fields and the reference data | Every check returns the same shape: rule, values compared (each with its source), calculation and outcome. That shape is what the review screen and the audit trail show. |
| UI | Vanilla ES modules, no build step; three.js for the pipeline scene; pdf.js for the viewer | Nothing to compile. The 3D scene is decoration: the same stages are listed in text and announced to screen readers. |

## 3. Principles and how the code enforces them

| Principle | Mechanism |
|---|---|
| **Never invent a value** | A field that is not found is `not_found` or `missing` with `value: null`. Nothing downstream fills it in. The PO is never picked from partial matches; candidates are listed for the reviewer. OCR text is never corrected. |
| **Every value has a source** | Each field carries `evidence`: page and box (PDF, photo, scan), segment and element (EDI) or row and column (statement). Every compared value in a check carries a source chip: invoice, sample database, load documents, calculation, earlier run, rule setting, public reference. |
| **Uncertain means review** | Confidence below the threshold (85% by default) marks a field uncertain, and EXT-03 sends the invoice to review. An OCR value is capped by its lowest word confidence. Every OCR invoice also goes to review by EXT-05 unless the rules say otherwise. |
| **Deterministic decisions** | Duplicate, vendor, PO, arithmetic, tolerance, balance, fuel and carrier checks are code with fixed inputs. The same invoice with the same rules gives the same decision. |
| **One clear decision rule** | Blocked if any check blocks; otherwise review if any check needs review; otherwise approved. Each run stores the rule text and the snapshot of the rules it was decided with. |
| **Approval is not payment** | "Approved for payment" is a workflow status. Explanations and exports say that no payment was made. The app has no payment code. |
| **A checker that cannot run says so** | A check without its inputs (no confident PO, no pickup date, no load number) is recorded as *not evaluated* with the reason. It is never passed by default. |

## 4. Decisions and trade-offs

**A rule-based parser instead of a machine-learning extractor.** The parser reads labels and columns from text positions. It is predictable, explainable and needs no model, but it only knows common layouts. A layout it cannot read produces missing or uncertain fields, which go to review. For a demo whose main promise is "no guessing", that is the right failure mode. Section 6 describes where a model would help.

**Integer cents everywhere.** Amounts are parsed to cents once and all arithmetic is on integers, so tolerances such as "$65.55" compare exactly.

**Tolerance applies to the charges the PO covers.** By default base freight and fuel are compared with the PO. Accessorials (detention, layover, lumper) are checked against the carrier's contract schedule instead (ACC-01/02), and against the load documents (AUD-05). This mirrors how freight is bought: the PO estimates the move, and accessorials depend on what happened.

**The PO balance is tracked across invoices (BAL-01).** A PO billed in parts is a common source of overpayment, because each part can pass on its own. The ledger counts approved runs as consumed, pending runs as exposure and rejected runs as nothing. It applies the tolerance once per PO, not once per invoice.

**Fuel is checked against a real public index (FSC-01).** Fuel matching the PO estimate can still be above what the contract allows for the pickup week. The EIA weekly diesel price is stored as a dated snapshot, so processing stays offline and past decisions are reproducible.

**The invoice is audited against the load documents (AUD-01 to AUD-05).** The rate confirmation, bill of lading and proof of delivery are what a freight auditor uses. Here they come from a fictional TMS file. The checks catch what the PO cannot: a linehaul above the signed rate, a pickup date that differs from the BOL, a POD exception, and detention the timestamps do not support.

**Demo sessions are isolated.** One-click demos generate a fresh invoice number in their own session, so they can be replayed during a live demo without tripping the duplicate check. Uploads share one main history, as a real AP inbox would.

**OCR runs locally and always asks for a person.** Tesseract is slower and less accurate than a hosted service, but invoice images never leave the machine and nothing needs an API key. OCR output is treated as a first read: values are boxed on the image with their word confidence, and the invoice goes to review.

**JSON files instead of a database.** This is fine for one reviewer on one machine and makes the demo self-contained. It is not built for concurrent writers (see section 5).

**One store, two backends, for hosting on Netlify.** The API works on an in-memory store with save hooks. Locally the hooks write JSON files; on Netlify they write to Netlify Blobs, so the local app and the hosted one run the same code. Blobs is a key-value store without transactions, and several function instances can serve the same site at once, so:

- whatever must be unique (run IDs, demo sessions, generated invoice numbers, the one-time seed) is reserved with a compare-and-swap on one counters entry, conditional on its ETag, before it is used;
- each run is its own entry, written in order, and each request first reads only the entries whose ETag changed;
- a reset never lowers the run counter, so an old link cannot open a different invoice.

**Processing after the response, within a time limit.** Locally the server keeps running the pipeline after it answers, and the page polls. On Netlify the function does the same through `context.waitUntil`, but it is stopped after 60 seconds. A run cut off that way is marked failed and sent to review by the next request after 90 seconds, with the reason in the audit trail, instead of staying "processing". Uploads are limited to 4 MB there, because Netlify caps a function request at 6 MB and base64-encodes binary bodies.

## 5. From demo to production

| Area | In the demo | In production |
|---|---|---|
| Intake | Upload, demo cards | Email inbox and carrier portals for documents; AS2, VAN or SFTP for EDI 210, with 997 acknowledgements; statements from portals |
| Reference data | Fictional JSON files | Read-only connectors to the ERP (vendor master, POs, receipts, payment status) and the TMS (loads, rate confirmations, BOL and POD images) |
| Processing | In-process queue, one worker (on Netlify, the function that received the file) | Durable queue, idempotent workers, retries, dead-letter queue for files that cannot be read |
| Storage | JSON files and local uploads, or Netlify Blobs when hosted | Relational database for runs and the PO ledger, with row locks on the ledger; object storage for originals, with retention rules |
| Access | Local only, or a public Netlify link; no sign-in, free-text reviewer name | SSO, role-based access, approval limits by amount, separation of duties (whoever sets the rules cannot approve their own exceptions) |
| Actions | Status change plus audit entry | Post approved invoices to the ERP payables queue (still not paying them); send "request more info" to the carrier from a template |
| Rules | Versioned JSON | The same versioning, plus per-carrier and per-customer rule sets, change approval, and a backtest of a rule change against past invoices before it goes live |
| Monitoring | None | Straight-through rate, exception rate by check, time to decision, reviewer overrides by check (a sign a rule is too strict), dollars held for duplicates, overbilling and unsupported accessorials |

## 6. Where AI fits, and where it should not

The decisions here are deterministic on purpose: an AP decision has to be explainable to a controller and an auditor, and repeatable. AI is most useful in the steps around them:

- **Reading new layouts.** A vision-language model could extract fields from layouts the parser does not know. Each value must point to where it was read, and the deterministic checks validate it. A value whose location cannot be verified is uncertain and goes to review, the same rule as today.
- **Classifying unfamiliar charge descriptions.** "Redelivery fee - consignee closed" could be mapped to a charge category, with the suggestion shown to the reviewer instead of applied automatically.
- **Drafting the follow-up.** For "request more info", draft the email to the carrier from the failing checks: which document is missing, which amount is not supported.
- **Explaining patterns across runs.** For example, which carriers trip AUD-05 most often, and by how much.

In every case the model proposes and the rules decide. A model is never the reason an invoice is approved.

## 7. Testing

| Layer | What runs | Command |
|---|---|---|
| Static | Every JavaScript file parses; data files are valid JSON; every demo sample exists; vendor, PO and load references are consistent | `npm run check` |
| Unit | Parser, dates and money, decision rule, PO ledger, fuel table, carrier audit, format detection, ZIP/XLSX/CSV/EDI readers, statement mapping, OCR on the sample photo and scan; the Netlify mode with two instances sharing one stand-in Blobs store | `npm test` |
| End to end | A throwaway server with a temporary data folder; every scenario, upload error, reviewer action, rule change, format and server-hardening case through the HTTP API | `npm run verify` |
| Extraction accuracy | Five fictional invoices from other generators than the demo's, with correct values for every field and line: fields right, fields right and not flagged, values filled in for fields not printed (must stay 0), tables exactly right | `npm run accuracy` |

The demo invoices were made by the same code that the parser was first tested on, so passing them says little about other layouts. The accuracy benchmark is the guard against that. Each layout was first measured as it was, and then the parser was improved for it in general terms (values separated by " | ", stacked labels, a "Charge" amount column, summary rows under the table), never by matching that one file. The most serious bug it found was a confident wrong value: a "DATE" box heading read as the invoice number at 97%. Reference fields now need a digit, and a heading is never taken as a value.

`npm run test:all` runs all three. A GitHub Actions workflow (`.github/workflows/ci.yml`) runs them on Linux and Windows with Node 20 and 22, then builds the Netlify site.

## 8. Known limits

- The parser targets common invoice layouts, measured on five of them; others go to review.
- OCR accuracy depends on the image, and is English only.
- Only the common EDI 210 segments are mapped, and no acknowledgement is sent.
- The PO ledger only knows this demo's own history; there is no real AP ledger and no PO amendments.
- No sign-in: local only by default, public when hosted on Netlify. Hosted uploads are limited to 4 MB and each run to the function's 60 seconds.
