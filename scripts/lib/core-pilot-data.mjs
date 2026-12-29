import { z } from "zod";

const code = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/);
const text = z.string().trim().min(1).max(200);
const timestamp = z.iso.datetime({ offset: true });
const date = z.iso.date();
const units = z.enum(["kg", "m", "piece", "set", "lot", "box"]);
const roles = z.enum(["owner", "admin", "sales_manager", "sales", "production_manager", "production", "dispatch_manager",
  "dispatch", "accounts", "quality", "viewer", "factory_manager", "inventory_manager", "dealer_admin", "dealer_staff"]);
const decimal = scale => z.string().regex(new RegExp(`^(?:0|[1-9]\\d{0,11})(?:\\.\\d{1,${scale}})?$`));
const positive = amount => amount.refine(value => /[1-9]/.test(value), "Must be greater than zero");
const quantity = positive(decimal(3));
const money = decimal(2);
const record = shape => z.strictObject({ id: code, ...shape });
const rows = item => z.array(item).max(5000);
const masters = item => rows(item).min(1);
const party = record({ code, name: text });
const documentLineFields = { id: code, unit: units, quantity, remainingQuantity: decimal(3), unitRateInr: positive(money), taxRuleId: code };
const profileLine = z.strictObject({ ...documentLineFields, kind: z.literal("profile"), profileId: code });
const purchaseLine = z.discriminatedUnion("kind", [
  profileLine,
  z.strictObject({ ...documentLineFields, kind: z.literal("metal"), alloyId: code }),
  z.strictObject({ ...documentLineFields, kind: z.literal("item"), itemRef: code }),
]);
const document = partyKey => record({
  number: code,
  [partyKey]: code,
  documentDate: date,
  recordedAt: timestamp,
  lines: z.array(partyKey === "customerId" ? profileLine : purchaseLine).min(1).max(500),
  totalInr: positive(money),
});
const balance = partyKey => record({
  number: code,
  [partyKey]: code,
  recordedAt: timestamp,
  documentDate: date,
  dueDate: date,
  originalInr: positive(money),
  postedInr: money,
  outstandingInr: money,
});

const dataset = z.strictObject({
  schemaVersion: z.literal(1),
  datasetKind: z.enum(["synthetic", "prepared"]),
  companyRef: code,
  siteRef: code,
  cutoffAt: timestamp,
  openingControls: z.strictObject({
    stockKg: decimal(3), wipKg: decimal(3), receivablesInr: money, payablesInr: money,
    customerAdvancesInr: money, supplierAdvancesInr: money,
  }),
  customers: masters(party),
  vendors: masters(party),
  alloys: masters(record({ code, reference: code })),
  profiles: masters(record({ code, alloyId: code, drawingRevision: code, kgPerM: quantity })),
  machines: masters(record({ code, workCentre: code })),
  dies: masters(record({ code, profileId: code, machineId: code, approvalRef: code })),
  shifts: masters(record({ code, machineId: code, startsAt: timestamp, endsAt: timestamp })),
  taxRules: masters(record({ code, ratePercent: decimal(3), authorityRef: code })),
  priceLists: masters(record({ code, profileId: code, unit: units, priceInr: positive(money), effectiveFrom: date })),
  openingStock: rows(record({
    warehouse: code, lot: code, custodyRef: code, alloyId: code, profileId: code.optional(),
    ownerKind: z.enum(["company", "customer", "supplier"]), ownerId: code, unit: units,
    quantity, weightKg: quantity, measuredAt: timestamp,
  })),
  wip: rows(record({
    lot: code, custodyRef: code, orderId: code, profileId: code, machineId: code, quantityKg: quantity, measuredAt: timestamp,
  })),
  openOrders: rows(document("customerId")),
  purchaseOrders: rows(document("vendorId")),
  receivables: rows(balance("customerId")),
  payables: rows(balance("vendorId")),
  advances: rows(record({
    reference: code, partyKind: z.enum(["customer", "supplier"]), partyId: code,
    recordedAt: timestamp, originalInr: positive(money), appliedInr: money, outstandingInr: money,
  })),
  staffRoles: masters(record({ login: z.email(), role: roles, workspace: code })),
  approvalLimits: masters(record({
    kind: z.enum(["discount", "price_override", "payment", "concession"]),
    makerId: code, checkerId: code, minimumInr: money, maximumInr: positive(money), effectiveFrom: date, policyRef: code,
  })),
  calibrationRecords: rows(record({
    instrument: code, machineId: code, certificateRef: code, verifiedById: code, verifiedAt: timestamp, expiresAt: timestamp,
  })),
  approvedProcedures: rows(record({
    procedure: code, revision: code, machineId: code, documentRef: code,
    approvedById: code, ownerId: code, approvedAt: timestamp,
  })),
});

const canonical = value => value.trim().toUpperCase();
const at = value => Date.parse(value);
const minor = (value, scale = 2) => {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole + fraction.padEnd(scale, "0"));
};
const rounded = (numerator, denominator) => (numerator + denominator / 2n) / denominator;
const businessDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" });

export function validateCorePilotData(input) {
  const parsed = dataset.safeParse(input);
  if (!parsed.success) return { issues: parsed.error.issues.map(issue => ({ path: issue.path.join("."), message: issue.message })) };

  const data = parsed.data;
  const issues = [];
  const cutoff = at(data.cutoffAt);
  const cutoffDate = businessDate.format(cutoff);
  const tables = new Map();
  const issue = (path, message) => issues.push({ path, message });
  const each = (table, check) => data[table].forEach((row, index) => check(row, `${table}.${index}`));

  function unique(table, key, select = row => row[key]) {
    const seen = new Set();
    each(table, (row, path) => {
      const value = canonical(select(row));
      if (seen.has(value)) issue(`${path}.${key}`, "Duplicate reference");
      seen.add(value);
    });
  }

  function ref(table, id, path) {
    const entry = tables.get(table).get(canonical(id));
    if (!entry) issue(path, `Reference is missing from ${table}`);
    return entry;
  }

  function beforeCutoff(value, path) {
    if (at(value) > cutoff) issue(path, "Evidence is later than the cutover instant");
  }

  function effectiveDate(value, path) {
    if (value > cutoffDate) issue(path, "Date is later than the Indian cutover business date");
  }

  for (const [key, value] of Object.entries(data)) {
    if (!Array.isArray(value)) continue;
    unique(key, "id");
    tables.set(key, new Map(value.map(row => [canonical(row.id), row])));
  }
  for (const table of ["customers", "vendors", "alloys", "profiles", "machines", "dies", "taxRules"]) unique(table, "code");
  unique("shifts", "startsAt", row => `${row.machineId}|${at(row.startsAt)}`);
  unique("priceLists", "code", row => [row.code, row.profileId, row.unit, row.effectiveFrom].join("|"));
  for (const table of ["openOrders", "purchaseOrders", "receivables", "payables"]) unique(table, "number");
  unique("advances", "reference");
  unique("staffRoles", "login");
  unique("calibrationRecords", "instrument");
  unique("approvedProcedures", "procedure");

  each("profiles", (row, path) => ref("alloys", row.alloyId, `${path}.alloyId`));
  each("dies", (row, path) => {
    ref("profiles", row.profileId, `${path}.profileId`);
    ref("machines", row.machineId, `${path}.machineId`);
  });
  each("shifts", (row, path) => {
    ref("machines", row.machineId, `${path}.machineId`);
    if (at(row.startsAt) >= at(row.endsAt)) issue(`${path}.endsAt`, "Shift end must follow shift start");
  });
  each("taxRules", (row, path) => {
    if (minor(row.ratePercent, 3) > 100_000n) issue(`${path}.ratePercent`, "Tax rate exceeds 100%");
  });
  each("priceLists", (row, path) => {
    ref("profiles", row.profileId, `${path}.profileId`);
    effectiveDate(row.effectiveFrom, `${path}.effectiveFrom`);
  });

  const custody = new Set();
  function countCustody(row, path) {
    const key = canonical(row.custodyRef);
    if (custody.has(key)) issue(`${path}.custodyRef`, "Physical custody is counted more than once");
    custody.add(key);
    beforeCutoff(row.measuredAt, `${path}.measuredAt`);
  }
  each("openingStock", (row, path) => {
    countCustody(row, path);
    ref("alloys", row.alloyId, `${path}.alloyId`);
    if (row.profileId) {
      const profile = ref("profiles", row.profileId, `${path}.profileId`);
      if (profile && canonical(profile.alloyId) !== canonical(row.alloyId)) issue(`${path}.alloyId`, "Alloy conflicts with the profile master");
    }
    if (row.ownerKind === "company") {
      if (canonical(row.ownerId) !== canonical(data.companyRef)) issue(`${path}.ownerId`, "Stock belongs to a different company");
    } else {
      ref(row.ownerKind === "customer" ? "customers" : "vendors", row.ownerId, `${path}.ownerId`);
    }
    if (row.unit === "kg" && minor(row.quantity, 3) !== minor(row.weightKg, 3)) issue(`${path}.quantity`, "Kilogram quantity differs from recorded weight");
    if (["piece", "set", "box", "lot"].includes(row.unit) && minor(row.quantity, 3) % 1000n !== 0n) issue(`${path}.quantity`, "Counted units must be whole");
  });
  each("wip", (row, path) => {
    countCustody(row, path);
    const order = ref("openOrders", row.orderId, `${path}.orderId`);
    ref("profiles", row.profileId, `${path}.profileId`);
    ref("machines", row.machineId, `${path}.machineId`);
    if (order && !order.lines.some(line => canonical(line.profileId) === canonical(row.profileId))) issue(`${path}.profileId`, "Profile is absent from the linked order");
  });

  function datedDocument(row, path) {
    beforeCutoff(row.recordedAt, `${path}.recordedAt`);
    effectiveDate(row.documentDate, `${path}.documentDate`);
    if (row.documentDate > businessDate.format(at(row.recordedAt))) issue(`${path}.documentDate`, "Document date follows its recording date");
  }
  function checkDocument(table, partyKey, parties) {
    each(table, (row, path) => {
      datedDocument(row, path);
      ref(parties, row[partyKey], `${path}.${partyKey}`);
      let total = 0n;
      let hasEveryTaxRule = true;
      let hasOpenLine = false;
      const linesSeen = new Set();
      row.lines.forEach((line, index) => {
        const linePath = `${path}.lines.${index}`;
        const lineId = canonical(line.id);
        if (linesSeen.has(lineId)) issue(`${linePath}.id`, "Duplicate line identity within document");
        linesSeen.add(lineId);
        if (line.kind === "profile") ref("profiles", line.profileId, `${linePath}.profileId`);
        if (line.kind === "metal") ref("alloys", line.alloyId, `${linePath}.alloyId`);
        const ordered = minor(line.quantity, 3);
        const remaining = minor(line.remainingQuantity, 3);
        if (remaining > 0n) hasOpenLine = true;
        if (remaining > ordered) issue(`${linePath}.remainingQuantity`, "Open quantity exceeds the original quantity");
        if (["piece", "set", "box", "lot"].includes(line.unit) && (ordered % 1000n !== 0n || remaining % 1000n !== 0n)) issue(`${linePath}.quantity`, "Counted units must be whole");
        const taxable = rounded(ordered * minor(line.unitRateInr), 1000n);
        const taxRule = ref("taxRules", line.taxRuleId, `${linePath}.taxRuleId`);
        if (taxRule) total += taxable + rounded(taxable * minor(taxRule.ratePercent, 3), 100_000n);
        else hasEveryTaxRule = false;
      });
      if (!hasOpenLine) issue(`${path}.lines`, "Opening order needs at least one remaining quantity");
      if (hasEveryTaxRule && total !== minor(row.totalInr)) issue(`${path}.totalInr`, "Document total differs from line values and tax");
    });
  }
  checkDocument("openOrders", "customerId", "customers");
  checkDocument("purchaseOrders", "vendorId", "vendors");

  function checkBalance(original, posted, outstanding, path) {
    if (minor(original) - minor(posted) !== minor(outstanding)) issue(`${path}.outstandingInr`, "Outstanding balance differs from original less posted amounts");
  }
  function checkSubledger(table, partyKey, parties) {
    each(table, (row, path) => {
      datedDocument(row, path);
      ref(parties, row[partyKey], `${path}.${partyKey}`);
      if (row.dueDate < row.documentDate) issue(`${path}.dueDate`, "Due date is earlier than the document date");
      checkBalance(row.originalInr, row.postedInr, row.outstandingInr, path);
    });
  }
  checkSubledger("receivables", "customerId", "customers");
  checkSubledger("payables", "vendorId", "vendors");
  each("advances", (row, path) => {
    ref(row.partyKind === "customer" ? "customers" : "vendors", row.partyId, `${path}.partyId`);
    beforeCutoff(row.recordedAt, `${path}.recordedAt`);
    checkBalance(row.originalInr, row.appliedInr, row.outstandingInr, path);
  });

  each("approvalLimits", (row, path) => {
    ref("staffRoles", row.makerId, `${path}.makerId`);
    const checker = ref("staffRoles", row.checkerId, `${path}.checkerId`);
    if (canonical(row.makerId) === canonical(row.checkerId)) issue(`${path}.checkerId`, "Maker and checker must be different staff");
    if (checker && ["viewer", "dealer_admin", "dealer_staff"].includes(checker.role)) issue(`${path}.checkerId`, "Approver must be an internal staff role with approval authority");
    if (minor(row.maximumInr) < minor(row.minimumInr)) issue(`${path}.maximumInr`, "Authority limit is below the minimum");
    effectiveDate(row.effectiveFrom, `${path}.effectiveFrom`);
  });
  each("calibrationRecords", (row, path) => {
    ref("machines", row.machineId, `${path}.machineId`);
    ref("staffRoles", row.verifiedById, `${path}.verifiedById`);
    beforeCutoff(row.verifiedAt, `${path}.verifiedAt`);
    if (at(row.expiresAt) <= cutoff) issue(`${path}.expiresAt`, "Calibration has expired at cutover");
  });
  each("approvedProcedures", (row, path) => {
    ref("machines", row.machineId, `${path}.machineId`);
    ref("staffRoles", row.ownerId, `${path}.ownerId`);
    ref("staffRoles", row.approvedById, `${path}.approvedById`);
    beforeCutoff(row.approvedAt, `${path}.approvedAt`);
  });

  const checkControl = (key, records, field, scale = 2) => {
    const actual = records.reduce((total, row) => total + minor(row[field], scale), 0n);
    if (actual !== minor(data.openingControls[key], scale)) issue(`openingControls.${key}`, "Control total differs from detail records");
  };
  checkControl("stockKg", data.openingStock, "weightKg", 3);
  checkControl("wipKg", data.wip, "quantityKg", 3);
  checkControl("receivablesInr", data.receivables, "outstandingInr");
  checkControl("payablesInr", data.payables, "outstandingInr");
  checkControl("customerAdvancesInr", data.advances.filter(row => row.partyKind === "customer"), "outstandingInr");
  checkControl("supplierAdvancesInr", data.advances.filter(row => row.partyKind === "supplier"), "outstandingInr");
  return { issues, counts: Object.fromEntries([...tables.keys()].map(table => [table, data[table].length])) };
}
