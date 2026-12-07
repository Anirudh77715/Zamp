// Fictional demo invoices: the sample PDF files in demo-invoices/ and the fresh invoices generated for
// each one-click demo run. Every company, address, PO and invoice number here is invented.

import { cents as c } from './invoicePdf.js';

export const VENDORS = {
  prairie: {
    name: 'Prairie Line Trucking LLC',
    lines: ['2210 County Road 9, Amarillo, TX 79118', 'Dispatch (806) 555-0142  |  MC 000000 (demo)'],
    color: '#1d4ed8',
    vendorId: 'V-1001',
    terms: 'Net 30',
    remit: ['Prairie Line Trucking LLC', 'PO Box 4417', 'Amarillo, TX 79105'],
  },
  harbor: {
    name: 'Harborview Drayage Inc.',
    lines: ['1650 Terminal Way, Suite 210, Long Beach, CA 90813', 'Ops (562) 555-0187  |  SCAC HVDX (demo)'],
    color: '#0f766e',
    vendorId: 'V-1002',
    terms: 'Net 15',
    remit: ['Harborview Drayage Inc.', '1650 Terminal Way, Suite 210', 'Long Beach, CA 90813'],
  },
  summit: {
    name: 'Summit Cold Chain Carriers',
    lines: ['8800 Ridge Freight Blvd, Denver, CO 80239', 'Billing desk (303) 555-0119  |  MC 000000 (demo)'],
    color: '#7c3aed',
    vendorId: 'V-1003',
    terms: 'Net 30',
    remit: ['Summit Cold Chain Carriers', '8800 Ridge Freight Blvd', 'Denver, CO 80239'],
  },
  bayou: {
    name: 'Bayou Crossdock & Cartage LLC',
    lines: ['310 Levee Industrial Dr, Baton Rouge, LA 70805', 'Dispatch (225) 555-0163  |  MC 000000 (demo)'],
    color: '#b45309',
    vendorId: 'V-1004',
    terms: 'Net 30',
    remit: ['Bayou Crossdock & Cartage LLC', '310 Levee Industrial Dr', 'Baton Rouge, LA 70805'],
  },
  redrock: {
    name: 'Redrock Intermodal Partners',
    lines: ['77 Railyard Ave, Phoenix, AZ 85009', 'Intermodal desk (602) 555-0134  |  demo'],
    color: '#9a3412',
    vendorId: 'V-1005',
    terms: 'Net 45',
    remit: ['Redrock Intermodal Partners', '77 Railyard Ave', 'Phoenix, AZ 85009'],
  },
};

function invoice(v, { title, invoiceNumber, date, po, poOpts, load, shipment, items, tax = 0, ...extra }) {
  return {
    title,
    vendor: { name: v.name, lines: v.lines, color: v.color },
    fields: [
      ['Invoice No.:', invoiceNumber || ''],
      ['Invoice Date:', date],
      ['Vendor ID:', v.vendorId],
      ['PO Number:', po, poOpts],
      ['Load / BOL #:', load || ''],
      ['Currency:', 'USD'],
      ['Terms:', v.terms],
    ],
    shipment,
    items,
    tax,
    remit: v.remit,
    ...extra,
  };
}

// --- invoice designs (one per scenario) -------------------------------------------------------------

export const SPECS = {
  happyPath: ({ invoiceNumber, date }) =>
    invoice(VENDORS.prairie, {
      title: `${invoiceNumber} happy path`,
      invoiceNumber,
      date,
      po: 'PO-2026-04817',
      load: 'LD-88412',
      shipment: ['Origin: Dallas, TX', 'Destination: Memphis, TN', 'Picked up 11/18/2026, delivered 11/19/2026'],
      items: [
        { desc: "Linehaul Dallas TX to Memphis TN, 53' dry van", qty: 1, rate: c(2850), acc: false },
        { desc: 'Fuel surcharge (FSC table, week of 11/16)', qty: 1, rate: c(431.2), acc: false },
        { desc: 'Detention at consignee (beyond 2 free hours)', qty: 1.5, rate: c(75), acc: true },
      ],
    }),

  harborOriginal: ({ invoiceNumber, date, stamp }) =>
    invoice(VENDORS.harbor, {
      title: `${invoiceNumber} drayage`,
      invoiceNumber,
      date,
      po: 'PO-2026-04822',
      load: 'CN-MSKU7731042',
      shipment: ['Origin: Port of Long Beach, CA', 'Destination: Ontario, CA', 'Picked up 11/09/2026, delivered 11/09/2026'],
      items: [
        { desc: "Drayage POLB to Ontario CA, 40' container", qty: 1, rate: c(1180), acc: false },
        { desc: 'Fuel surcharge (18%)', qty: 1, rate: c(212.4), acc: false },
        { desc: 'Chassis rental', qty: 2, rate: c(45), acc: true },
      ],
      ...(stamp ? { stamp } : {}),
    }),

  amountMismatch: ({ invoiceNumber, date }) =>
    invoice(VENDORS.summit, {
      title: `${invoiceNumber} over PO`,
      invoiceNumber,
      date,
      po: 'PO-2026-04839',
      load: 'LD-90155',
      shipment: ['Origin: Greeley, CO', 'Destination: Kansas City, MO', 'Picked up 11/20/2026, delivered 11/21/2026'],
      items: [
        { desc: 'Linehaul reefer Greeley CO to Kansas City MO', qty: 1, rate: c(4250), acc: false },
        { desc: 'Fuel surcharge (14%)', qty: 1, rate: c(595), acc: false },
        { desc: 'Detention at shipper (beyond 2 free hours)', qty: 2, rate: c(80), acc: true },
      ],
    }),

  missingInfo: ({ date }) =>
    invoice(VENDORS.bayou, {
      title: 'missing invoice number',
      invoiceNumber: '',
      date,
      po: 'PO-2026-0485',
      poOpts: { blot: true },
      load: '',
      shipment: ['Origin: Baton Rouge, LA', 'Destination: see delivery receipt', 'Delivered 11/25/2026'],
      items: [
        { desc: 'Final-mile delivery from Baton Rouge LA', qty: 1, rate: c(640), acc: false },
        { desc: 'Fuel surcharge (14%)', qty: 1, rate: c(89.6), acc: false },
        { desc: 'Liftgate service at delivery', qty: 1, rate: c(95), acc: true },
      ],
      handNote: 'PO # smudged - pls match',
    }),

  vendorOnHold: ({ invoiceNumber, date }) =>
    invoice(VENDORS.redrock, {
      title: `${invoiceNumber} vendor on hold`,
      invoiceNumber,
      date,
      po: 'PO-2026-04870',
      load: 'IM-55120',
      shipment: ['Origin: Phoenix, AZ rail ramp', 'Destination: Chicago, IL rail ramp', 'Departed 11/19/2026, arrived 11/22/2026'],
      items: [
        { desc: "Intermodal Phoenix AZ to Chicago IL, 53' container", qty: 1, rate: c(2640), acc: false },
        { desc: 'Fuel surcharge (12%)', qty: 1, rate: c(316.8), acc: false },
      ],
    }),

  // PO-2026-04878 authorizes $1,240.00 drayage + $223.20 fuel (18% estimate) = $1,463.20.
  // Pickup 11/03: EIA diesel for the week of 11/02 was $6.292, so Harborview's (fictional) table gives 19.5%.
  // Fuel is $18.60 over its PO line, inside the $29.26 tolerance, and matches the diesel-index table (FSC-01).
  fuelWithinTolerance: ({ invoiceNumber, date }) =>
    invoice(VENDORS.harbor, {
      title: `${invoiceNumber} fuel within tolerance`,
      invoiceNumber,
      date,
      po: 'PO-2026-04878',
      load: 'CN-TGHU5528190',
      shipment: ['Origin: Port of Long Beach, CA', 'Destination: Fontana, CA', 'Picked up 11/03/2026, delivered 11/03/2026'],
      items: [
        { desc: "Drayage POLB to Fontana CA, 40' container", qty: 1, rate: c(1240), acc: false },
        { desc: 'Fuel surcharge (19.5%, EIA week of 11/02)', qty: 1, rate: c(241.8), acc: false },
      ],
    }),

  // PO-2026-04881 authorizes $2,400.00 linehaul + $336.00 fuel = $2,736.00 (no accessorials on the PO).
  // Detention 2.5 h x $80 = $200.00: on Summit's schedule ($80/h, max 4 h) and under the $250 cap.
  // Pickup 11/17: EIA week of 11/16 ($5.937) -> Summit's table 14%, matching the fuel line.
  detentionWithinSchedule: ({ invoiceNumber, date }) =>
    invoice(VENDORS.summit, {
      title: `${invoiceNumber} detention within schedule`,
      invoiceNumber,
      date,
      po: 'PO-2026-04881',
      load: 'LD-92040',
      shipment: ['Origin: Greeley, CO', 'Destination: Omaha, NE', 'Picked up 11/17/2026, delivered 11/18/2026'],
      items: [
        { desc: 'Linehaul reefer Greeley CO to Omaha NE', qty: 1, rate: c(2400), acc: false },
        { desc: 'Fuel surcharge (14%)', qty: 1, rate: c(336), acc: false },
        { desc: 'Detention at receiver (beyond 2 free hours)', qty: 2.5, rate: c(80), acc: true },
      ],
    }),

  // Split billing on PO-2026-04817 ($3,277.50): part 1 = $1,611.00, part 2 = $1,842.00 of PO-covered
  // charges. Each fits on its own; together they are $3,453.00, $175.50 over the PO.
  splitPart1: ({ invoiceNumber, date }) =>
    invoice(VENDORS.prairie, {
      title: `${invoiceNumber} split PO part 1`,
      invoiceNumber,
      date,
      po: 'PO-2026-04817',
      load: 'LD-88412',
      shipment: ['Origin: Dallas, TX', 'Destination: Memphis, TN', 'Picked up 11/18/2026', 'Partial billing for load LD-88412 (1 of 2)'],
      items: [
        { desc: 'Linehaul Dallas TX to Memphis TN, partial billing 1 of 2', qty: 1, rate: c(1400), acc: false },
        { desc: 'Fuel surcharge (FSC table), partial 1 of 2', qty: 1, rate: c(211), acc: false },
        { desc: 'Detention at shipper (beyond 2 free hours)', qty: 1.5, rate: c(75), acc: true },
      ],
    }),
  splitPart2: ({ invoiceNumber, date }) =>
    invoice(VENDORS.prairie, {
      title: `${invoiceNumber} split PO part 2`,
      invoiceNumber,
      date,
      po: 'PO-2026-04817',
      load: 'LD-88412',
      shipment: ['Origin: Dallas, TX', 'Destination: Memphis, TN', 'Picked up 11/18/2026', 'Partial billing for load LD-88412 (2 of 2)'],
      items: [
        { desc: 'Linehaul Dallas TX to Memphis TN, partial billing 2 of 2', qty: 1, rate: c(1600), acc: false },
        { desc: 'Fuel surcharge (FSC table), partial 2 of 2', qty: 1, rate: c(242), acc: false },
        { desc: 'Detention at consignee (beyond 2 free hours)', qty: 1.5, rate: c(75), acc: true },
      ],
    }),

  // PO-2026-04884 authorizes $2,100.00 linehaul + $294.00 fuel (14% estimate) = $2,394.00, and the invoice
  // matches the PO exactly. But pickup was 12/01: EIA diesel for the week of 11/30 was $5.474, so Summit's
  // (fictional) table gives 9.5% = $199.50. The fuel line is $94.50 above the diesel-index table (FSC-01).
  fuelAboveIndex: ({ invoiceNumber, date }) =>
    invoice(VENDORS.summit, {
      title: `${invoiceNumber} fuel above diesel index`,
      invoiceNumber,
      date,
      po: 'PO-2026-04884',
      load: 'LD-92277',
      shipment: ['Origin: Greeley, CO', 'Destination: Sioux Falls, SD', 'Picked up 12/01/2026, delivered 12/02/2026'],
      items: [
        { desc: 'Linehaul reefer Greeley CO to Sioux Falls SD', qty: 1, rate: c(2100), acc: false },
        { desc: 'Fuel surcharge (14%)', qty: 1, rate: c(294), acc: false },
      ],
    }),

  // --- carrier audit (AUD-01..05) against the load documents in src/data/loads.json --------------------

  // PO-2026-04887 estimated $1,850.00 linehaul, but the signed rate confirmation RC-93118 agreed $1,700.00.
  // The invoice bills the PO estimate: under the PO, but $150.00 above the rate confirmation (+$18.75 fuel).
  rateConOverbill: ({ invoiceNumber, date }) =>
    invoice(VENDORS.prairie, {
      title: `${invoiceNumber} linehaul above rate confirmation`,
      invoiceNumber,
      date,
      po: 'PO-2026-04887',
      load: 'LD-93118',
      shipment: ['Origin: Fort Worth, TX', 'Destination: Tulsa, OK', 'Picked up 11/24/2026, delivered 11/24/2026'],
      items: [
        { desc: "Linehaul Fort Worth TX to Tulsa OK, 53' dry van", qty: 1, rate: c(1850), acc: false },
        { desc: 'Fuel surcharge (12.5%, EIA week of 11/23)', qty: 1, rate: c(231.25), acc: false },
      ],
    }),

  // Detention 3 h at the receiver, but the POD shows 08:10 to 11:30 (3 h 20 min) with 2 h free:
  // 1.5 h billable after rounding up to 15 min. $120.00 of the $240.00 detention is not supported.
  detentionUnsupported: ({ invoiceNumber, date }) =>
    invoice(VENDORS.summit, {
      title: `${invoiceNumber} detention not on POD`,
      invoiceNumber,
      date,
      po: 'PO-2026-04890',
      load: 'LD-93305',
      shipment: ['Origin: Greeley, CO', 'Destination: Cheyenne, WY', 'Picked up 11/30/2026, delivered 11/30/2026'],
      items: [
        { desc: 'Linehaul reefer Greeley CO to Cheyenne WY', qty: 1, rate: c(1450), acc: false },
        { desc: 'Fuel surcharge (9.5%, EIA week of 11/30)', qty: 1, rate: c(137.75), acc: false },
        { desc: 'Detention at receiver (beyond 2 free hours)', qty: 3, rate: c(80), acc: true },
      ],
    }),

  // The invoice prints pickup 11/02 (EIA week of 11/02, $6.292 -> 19.5% fuel), but the BOL / delivery order
  // shows the container left the terminal 11/24 (week of 11/23, $5.695 -> 13.5% = $178.20): $79.20 of fuel.
  pickupDateMismatch: ({ invoiceNumber, date }) =>
    invoice(VENDORS.harbor, {
      title: `${invoiceNumber} pickup date differs from BOL`,
      invoiceNumber,
      date,
      po: 'PO-2026-04893',
      load: 'CN-MRKU4410277',
      shipment: ['Origin: Port of Long Beach, CA', 'Destination: Riverside, CA', 'Picked up 11/02/2026, delivered 11/02/2026'],
      items: [
        { desc: "Drayage POLB to Riverside CA, 40' container", qty: 1, rate: c(1320), acc: false },
        { desc: 'Fuel surcharge (19.5%, EIA week of 11/02)', qty: 1, rate: c(257.4), acc: false },
      ],
    }),

  // Clean invoice, matching the PO and the rate confirmation, but the POD notes 2 of 24 pallets refused.
  podException: ({ invoiceNumber, date }) =>
    invoice(VENDORS.prairie, {
      title: `${invoiceNumber} POD exception`,
      invoiceNumber,
      date,
      po: 'PO-2026-04896',
      load: 'LD-93460',
      shipment: ['Origin: Dallas, TX', 'Destination: Shreveport, LA', 'Picked up 11/25/2026, delivered 11/25/2026'],
      items: [
        { desc: "Linehaul Dallas TX to Shreveport LA, 53' dry van", qty: 1, rate: c(1280), acc: false },
        { desc: 'Fuel surcharge (12.5%, EIA week of 11/23)', qty: 1, rate: c(160), acc: false },
      ],
    }),
};

// --- sample files in demo-invoices/ (scripts/make-demo-invoices.js) -----------------------------------

export const STATIC_INVOICES = [
  { file: 'PLT-58213_prairie-line_happy-path.pdf', spec: SPECS.happyPath({ invoiceNumber: 'PLT-58213', date: '11/21/2026' }) },
  { file: 'HVD-77120_harborview_original.pdf', spec: SPECS.harborOriginal({ invoiceNumber: 'HVD-77120', date: '11/12/2026' }) },
  {
    file: 'HVD-77120_harborview_resubmitted.pdf',
    spec: SPECS.harborOriginal({ invoiceNumber: 'HVD-77120', date: '11/26/2026', stamp: { text: 'RESUBMITTED - 2ND NOTICE', color: '#b91c1c' } }),
  },
  { file: 'SCC-2026-1184_summit-cold-chain_over-po.pdf', spec: SPECS.amountMismatch({ invoiceNumber: 'SCC-2026-1184', date: '11/24/2026' }) },
  { file: 'bayou-crossdock_missing-invoice-number.pdf', spec: SPECS.missingInfo({ date: '11/28/2026' }) },
  { file: 'RIP-30411_redrock_vendor-on-hold.pdf', spec: SPECS.vendorOnHold({ invoiceNumber: 'RIP-30411', date: '11/23/2026' }) },
  { file: 'HVD-77954_harborview_fuel-within-tolerance.pdf', spec: SPECS.fuelWithinTolerance({ invoiceNumber: 'HVD-77954', date: '11/30/2026' }) },
  { file: 'SCC-2026-1207_summit-cold-chain_detention-within-schedule.pdf', spec: SPECS.detentionWithinSchedule({ invoiceNumber: 'SCC-2026-1207', date: '12/01/2026' }) },
  { file: 'PLT-58301_prairie-line_split-po-part-1.pdf', spec: SPECS.splitPart1({ invoiceNumber: 'PLT-58301', date: '11/22/2026' }) },
  { file: 'PLT-58302_prairie-line_split-po-part-2.pdf', spec: SPECS.splitPart2({ invoiceNumber: 'PLT-58302', date: '11/29/2026' }) },
  { file: 'SCC-2026-1219_summit-cold-chain_fuel-above-index.pdf', spec: SPECS.fuelAboveIndex({ invoiceNumber: 'SCC-2026-1219', date: '12/03/2026' }) },
  { file: 'PLT-58377_prairie-line_linehaul-above-rate-con.pdf', spec: SPECS.rateConOverbill({ invoiceNumber: 'PLT-58377', date: '11/27/2026' }) },
  { file: 'SCC-2026-1226_summit-cold-chain_detention-not-on-pod.pdf', spec: SPECS.detentionUnsupported({ invoiceNumber: 'SCC-2026-1226', date: '12/02/2026' }) },
  { file: 'HVD-78310_harborview_pickup-date-differs-from-bol.pdf', spec: SPECS.pickupDateMismatch({ invoiceNumber: 'HVD-78310', date: '11/26/2026' }) },
  { file: 'PLT-58392_prairie-line_pod-exception.pdf', spec: SPECS.podException({ invoiceNumber: 'PLT-58392', date: '11/28/2026' }) },
];

// --- fresh invoices for one-click demo runs ---------------------------------------------------------

// Generated numbers use their own ranges so they never collide with the sample files above.
export const NUMBER_FORMATS = {
  prairie: (s) => `PLT-7${String(s).padStart(4, '0')}`,
  summit: (s) => `SCC-2026-${5000 + s}`,
  harbor: (s) => `HVD-8${String(s).padStart(4, '0')}`,
  redrock: (s) => `RIP-6${String(s).padStart(4, '0')}`,
};

const GENERATED = {
  'happy-path': [{ spec: SPECS.happyPath, numbers: 'prairie', slug: 'prairie-line_happy-path' }],
  'amount-mismatch': [{ spec: SPECS.amountMismatch, numbers: 'summit', slug: 'summit-cold-chain_over-po' }],
  'missing-info': [{ spec: SPECS.missingInfo, numbers: null, slug: 'bayou-crossdock_missing-invoice-number' }],
  'vendor-on-hold': [{ spec: SPECS.vendorOnHold, numbers: 'redrock', slug: 'redrock_vendor-on-hold' }],
  'fuel-within-tolerance': [{ spec: SPECS.fuelWithinTolerance, numbers: 'harbor', slug: 'harborview_fuel-within-tolerance' }],
  'detention-within-schedule': [{ spec: SPECS.detentionWithinSchedule, numbers: 'summit', slug: 'summit-cold-chain_detention' }],
  'fuel-above-index': [{ spec: SPECS.fuelAboveIndex, numbers: 'summit', slug: 'summit-cold-chain_fuel-above-index' }],
  'rate-con-overbill': [{ spec: SPECS.rateConOverbill, numbers: 'prairie', slug: 'prairie-line_linehaul-above-rate-con' }],
  'detention-unsupported': [{ spec: SPECS.detentionUnsupported, numbers: 'summit', slug: 'summit-cold-chain_detention-not-on-pod' }],
  'pickup-date-mismatch': [{ spec: SPECS.pickupDateMismatch, numbers: 'harbor', slug: 'harborview_pickup-date-differs-from-bol' }],
  'pod-exception': [{ spec: SPECS.podException, numbers: 'prairie', slug: 'prairie-line_pod-exception' }],
  'split-po-overrun': [
    { spec: SPECS.splitPart1, numbers: 'prairie', slug: 'prairie-line_split-po-part-1', part: 'part 1 of 2' },
    { spec: SPECS.splitPart2, numbers: 'prairie', slug: 'prairie-line_split-po-part-2', part: 'part 2 of 2' },
  ],
};

export function isGeneratedScenario(id) {
  return Object.prototype.hasOwnProperty.call(GENERATED, id);
}

/** How many fresh invoice numbers one click of a generated scenario uses (the hosted demo reserves them up front). */
export function generatedInvoiceNumberCount(id) {
  return isGeneratedScenario(id) ? GENERATED[id].filter((p) => p.numbers).length : 0;
}

/**
 * Builds the invoice(s) for one demo click.
 * @param allocate (format) => unique invoice number (the server checks it against the history)
 * @param date     invoice date to print, MM/DD/YYYY
 */
export function buildDemoInvoices(scenarioId, { allocate, date, sessionId }) {
  const plan = GENERATED[scenarioId];
  if (!plan) return null;
  return plan.map((p) => {
    const invoiceNumber = p.numbers ? allocate(NUMBER_FORMATS[p.numbers]) : '';
    const spec = { ...p.spec({ invoiceNumber, date }), footerNote: `Generated for isolated demo session ${sessionId}.` };
    return { spec, invoiceNumber, part: p.part || null, fileName: `${invoiceNumber || sessionId}_${p.slug}.pdf` };
  });
}
