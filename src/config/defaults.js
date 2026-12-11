// Default demo rules. Editable from the Rules page; every run stores a snapshot of the rules it used.

export const DEFAULT_RULES = {
  version: 1,
  updatedAt: null,
  confidenceThreshold: 0.85,
  tolerancePct: 2.0,
  toleranceAbs: 100.0,
  toleranceMode: 'lesser', // 'lesser' = the smaller of % and $ allowance applies; 'greater' = the larger
  arithmeticTolerance: 0.01,
  accessorialAutoApproveCap: 250.0,
  flagPossibleDuplicates: true,
  checkRemitTo: true,
  closedPoAction: 'review', // 'review' | 'block'
  // BAL-01: compare each invoice with the PO's remaining balance across runs (approved runs use it up,
  // unresolved runs count as pending exposure). Tolerance is applied once to the PO total.
  poBalanceCheck: true,
  poBalanceTolerance: true,
  // FSC-01: fuel surcharge vs the vendor's fuel table on the public EIA weekly diesel price for the pickup week.
  // The billed rate (fuel ÷ linehaul) may exceed the table rate by up to this many percentage points.
  fuelSurchargeCheck: true,
  fuelSurchargeTolerancePts: 0.25,
  // AUD-01..05: carrier audit against the load's rate confirmation, BOL and POD in the (fictional) TMS.
  // Detention time documented on the BOL / POD is rounded up to this many minutes before comparing.
  carrierAuditCheck: true,
  detentionRoundingMinutes: 15,
  // Photos and scanned PDFs: read them with OCR (on this server), and send every OCR-read invoice to a person (EXT-05).
  ocrEnabled: true,
  ocrRequiresReview: true,
  poNumberPattern: '^PO-\\d{4}-\\d{5}$',
  vendorIdPattern: '^V-\\d{4}$',
  // Order matters: the first category whose keyword appears in the line description wins.
  chargeCategories: [
    { key: 'fuel_surcharge', label: 'Fuel surcharge', keywords: ['fuel', 'fsc'], comparedToPo: true },
    { key: 'detention', label: 'Detention', keywords: ['detention', 'wait time', 'waiting time'], comparedToPo: false },
    { key: 'layover', label: 'Layover', keywords: ['layover'], comparedToPo: false },
    { key: 'lumper', label: 'Lumper / unloading', keywords: ['lumper', 'unloading fee'], comparedToPo: false },
    { key: 'liftgate', label: 'Liftgate', keywords: ['liftgate', 'lift gate'], comparedToPo: false },
    { key: 'inside_delivery', label: 'Inside delivery', keywords: ['inside delivery'], comparedToPo: false },
    { key: 'stop_off', label: 'Stop-off', keywords: ['stop-off', 'stop off', 'extra stop'], comparedToPo: false },
    { key: 'chassis', label: 'Chassis', keywords: ['chassis'], comparedToPo: false },
    { key: 'pre_pull', label: 'Pre-pull', keywords: ['pre-pull', 'prepull', 'pre pull'], comparedToPo: false },
    { key: 'storage', label: 'Storage', keywords: ['storage'], comparedToPo: false },
    { key: 'tonu', label: 'Truck ordered not used', keywords: ['tonu', 'truck ordered not used'], comparedToPo: false },
    { key: 'limited_access', label: 'Limited access delivery', keywords: ['limited access', 'limited-access'], comparedToPo: false },
    { key: 'appointment', label: 'Appointment / notify', keywords: ['appointment', 'notify before delivery', 'notification fee'], comparedToPo: false },
    { key: 'residential', label: 'Residential delivery', keywords: ['residential'], comparedToPo: false },
    { key: 'redelivery', label: 'Redelivery', keywords: ['redelivery', 're-delivery', 'reconsignment'], comparedToPo: false },
    { key: 'hazmat', label: 'Hazardous materials', keywords: ['hazmat', 'hazardous'], comparedToPo: false },
    { key: 'driver_assist', label: 'Driver assist', keywords: ['driver assist', 'driver unload', 'driver load'], comparedToPo: false },
    { key: 'pallet_exchange', label: 'Pallet exchange', keywords: ['pallet exchange'], comparedToPo: false },
    { key: 'tolls', label: 'Tolls', keywords: ['toll'], comparedToPo: false },
    {
      key: 'base_freight',
      label: 'Base freight / linehaul',
      keywords: ['linehaul', 'line haul', 'base freight', 'base rate', 'flat rate', 'drayage', 'intermodal', 'final-mile', 'final mile', 'transportation charge', 'freight charge'],
      comparedToPo: true,
    },
  ],
};

export const EDITABLE_NUMBER_LIMITS = {
  confidenceThreshold: [0.5, 0.99],
  tolerancePct: [0, 25],
  toleranceAbs: [0, 10000],
  arithmeticTolerance: [0, 5],
  accessorialAutoApproveCap: [0, 10000],
  fuelSurchargeTolerancePts: [0, 5],
  detentionRoundingMinutes: [1, 60],
};
