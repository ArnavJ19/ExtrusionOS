// Stores and purchase records for Book 6: sites, racks, bundles, stores items, counts, transfers, customer metal, purchase orders. Made-up names only.
// Run after seed-quality.mjs. Written through the app's own commands wherever there is one.
import { insert, loadState, q, rows, sql, uid } from "./local.mjs";
const s = loadState(), U = k => s.users[k].id, C = s.company, problems = [];
const day = n => { const d = new Date(Date.now() + 5.5 * 36e5); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const at = (n, time) => new Date(`${day(n)}T${time}:00+05:30`).toISOString(), j = v => `${q(JSON.stringify(v))}::jsonb`;
const note = (what, e) => problems.push(`${what}: ${e.message.split("\n").find(l => /ERROR/.test(l))?.slice(0, 300) ?? e.message.slice(0, 200)}`);
const call = (who, fn, ...a) => { try { return rows(`select public.${fn}(${a.join(",")}) r`, { as: U(who) })[0]?.r; } catch (e) { note(`${fn} ${a[0]}`, e); } };
const cmd = (who, fn, command, payload) => call(who, fn, q(command), j(payload));
const put = (table, r, o = {}) => { try { sql(insert(table, { company_id: C, ...r }), o); } catch (e) { note(`${table} ${r.bundle_number ?? r.item_code ?? r.batch_number ?? ""}`, e); } };
const put2 = (table, r) => { try { sql(insert(table, { company_id: C, ...r }).replace("public.private.", "private."), { replica: true }); } catch (e) { note(table, e); } };
const act = (who, fn, mutation) => { const request_id = crypto.randomUUID(), p = cmd(who, fn, "preview", { request_id, mutation }); return p && cmd(who, fn, "commit", { request_id, fingerprint: p.fingerprint }); };
const one = (t, where, col = "id") => rows(`select ${col} v from ${t} where ${where} limit 1`)[0]?.v;
const vendor = name => one("vendors", `vendor_name=${q(name)}`), profile = c => uid(`profile:${c}`);

// Two sites and their racks.
put("branches", { id: uid("site:main"), branch_name: "Main factory", branch_type: "factory", city: "Pune", state: "Maharashtra" });
put("branches", { id: uid("site:counter"), branch_name: "Market Yard counter", branch_type: "depot", city: "Pune", state: "Maharashtra" });
for (const [site, code, name] of [["main", "A-01", "Rack A-01"], ["main", "A-02", "Rack A-02"], ["main", "B-01", "Rack B-01"], ["main", "STG-1", "Staging 1"], ["counter", "C-01", "Counter rack C-01"]]) cmd("stores", "stock_workspace_command", "rack", { site: uid(`site:${site}`), code, name });
const rack = code => one("inventory_locations", `location_code=${q(code)}`);

// Finished bundles: free, held, old, a saw offcut, one 7% heavier than its length says.
const kgm = Object.fromEntries(rows("select profile_code c, section_weight_kg_per_m w from aluminium_profiles").map(r => [r.c, Number(r.w)]));
const bundle = (n, code, pieces, len, where, age, more = {}) => { const { heavy = 1, site = "main", ...rest } = more;
  put("profile_stock_batches", { id: uid(`fg:${n}`), profile_id: profile(code), finish: "mill_finish", length_m: pieces * len, piece_length_m: len, quantity_pieces: pieces, total_weight_kg: +(kgm[code] * pieces * len * heavy).toFixed(3), bundle_number: n, alloy: "6063", temper: "T6",
    ...(where ? { stock_location_id: rack(where), location: one("inventory_locations", `location_code=${q(where)}`, "location_name") } : {}), branch_id: uid(`site:${site}`), origin_type: "opening_balance", qc_status: "released", status: "available", created_at: at(-age, "11:00"), ...rest }); };
bundle("FG-1001", "DX-101", 40, 6, "A-01", 12); bundle("FG-1002", "DX-101", 40, 6, "A-01", 12); bundle("FG-1003", "DX-102", 50, 6, "A-01", 20); bundle("FG-1004", "DX-401", 60, 6, "A-02", 45);
bundle("FG-1005", "DX-401", 60, 6, "A-02", 45); bundle("FG-1006", "DX-501", 24, 4, "A-02", 100); bundle("FG-1007", "DX-601", 80, 6, "B-01", 200); bundle("FG-1008", "DX-103", 50, 6, "B-01", 8, { heavy: 1.07 });
bundle("FG-1009", "DX-501", 20, 4, "B-01", 6, { qc_status: "on_hold" }); bundle("FG-1010", "DX-102", 30, 6, null, 1); bundle("FG-1011", "DX-601", 30, 6, "B-01", 30); bundle("FG-1012", "DX-601", 20, 6, "B-01", 30);
bundle("FG-1013", "DX-701", 40, 6, "A-01", 25); bundle("FG-1014", "DX-701", 40, 6, "A-01", 25); bundle("OFF-2201", "DX-401", 12, 1.8, "B-01", 9, { origin_type: "cutting_remnant", origin_reference: "CUT-2026-0031" });

// Stores items with three months of use.
const item = (key, code, name, cat, unit, reorder, loc, inward, daily, rate) => {
  put("inventory_items", { id: uid(`item:${key}`), item_code: code, item_name: name, item_category: cat, unit, reorder_level: reorder, location: loc });
  const move = (type, qty, d, text) => { try { sql(`update public.inventory_items set current_stock=current_stock${type.endsWith("in") ? "+" : "-"}${qty} where id=${q(uid(`item:${key}`))}; ${insert("inventory_movements", { company_id: C, id: uid(`mv:${key}:${type}:${d}`), inventory_item_id: uid(`item:${key}`), movement_type: type, quantity: qty, unit, rate, movement_date: day(d), notes: text, created_by: U("stores"), created_at: at(d, "10:00") })}`); } catch (e) { note(`movement ${key}`, e); } };
  move("purchase_in", inward, -95, "Purchase challan"); for (let d = -88; d < 0; d += 8) if (daily) move("production_issue", +(daily * 8).toFixed(2), d, "Issued to the floor");
};
item("blade", "SAW-BLADE-500", "Saw blade 500 mm", "hardware", "piece", 4, "Store shelf 3", 25, 0.25, 6800); item("film", "PKG-STRETCH-FILM", "Stretch film roll 500 mm", "packing_material", "roll", 30, "Store shelf 1", 260, 2.5, 420);
item("powder", "PWD-RAL9016", "Powder RAL 9016 white", "powder_coating_material", "kg", 100, "Powder room", 900, 9, 310); item("oil", "HYD-OIL-68", "Hydraulic oil 68", "hardware", "litre", 200, "Oil store", 1000, 4, 145);
item("gloves", "GLOVE-HEAT", "Heat gloves, pair", "hardware", "pair", 20, "Store shelf 2", 84, 0.75, 260); item("bolt", "BOLT-M16", "Bolt M16 x 60", "hardware", "piece", 50, "Store shelf 4", 400, 0, 18);

// Packing materials kept by packing: one agrees with stores, one does not.
put("packaging_materials", { id: uid("pm:film"), material_code: "STRETCH-FILM", material_name: "Stretch film roll 500 mm", material_type: "stretch_film", unit: "roll", current_stock: 40, reorder_level: 30, consumption_rate: 1 }, { replica: true });
put("packaging_materials", { id: uid("pm:paper"), material_code: "PAPER-LD", material_name: "Interleaving paper", material_type: "paper", unit: "kg", current_stock: 85, reorder_level: 40, consumption_rate: 1 }, { replica: true });

// Reorder: two items have a lead time, one has an approved point that is already reached.
cmd("stores", "ap_reorder", "save_lead", { source: "inventory_items", id: uid("item:film"), lead_days: 7, safety_days: 4 });
const film = (cmd("stores", "ap_reorder", "suggestions", { page: 1, search: "STRETCH", show: "all", kind: "inventory" })?.rows ?? [])[0];
if (film) cmd("stores", "ap_reorder", "approve", { source: "inventory_items", id: uid("item:film"), min_level: Math.max(60, Math.ceil(film.suggested_min ?? 0)), reorder_qty: 80, reason: "Supplier sells full cartons of 80" });
// One correction waits for a second person.
const stock = k => Number(one("inventory_items", `id=${q(uid(`item:${k}`))}`, "current_stock"));
cmd("stores", "ap_stock", "request_adjustment", { request_id: crypto.randomUUID(), item_id: uid("item:gloves"), direction: "out", quantity: 2, expected_stock: stock("gloves"), reason: "Two pairs torn, thrown away on the shelf check" });

// Blind count of rack A-01: schedule only; the lessons open it.
cmd("stores", "stock_workspace_command", "schedule", { rack: rack("A-01"), interval: 7, priority: "high_value", due: day(0) });
cmd("stores", "stock_workspace_command", "schedule", { rack: rack("B-01"), interval: 30, priority: "standard", due: day(6) });

// A warehouse transfer that has reached the counter, and the counter itself.
cmd("owner", "inventory_authority_command", "retail.designate", { site_id: uid("site:counter"), label: "Market Yard retail counter", note: "Opened for cut lengths" });
act("stores", "specialist_command", { action: "transfer.request", to_location_id: rack("C-01"), batch_ids: [uid("fg:FG-1011"), uid("fg:FG-1012")], planned_date: day(0), note: "Partition channel for the counter" });

// Customer metal: an agreement, an accepted receipt and one loan that waits for the owner.
act("accounts", "specialist_command", { action: "toll.define", customer_id: uid("customer:suryoday"), material_spec: "6063 billets, 6 inch", alloy: "6063", permitted_mixing: false, allowed_loss_percent: 3, conversion_rate_per_kg: 62, billing_basis: "output_kg", note: "Job-work agreement signed" });
act("owner", "specialist_command", { action: "toll.approve", id: one("toll_agreements", "true"), note: "Terms agreed with the customer" });
act("stores", "specialist_command", { action: "toll.receive", customer_id: uid("customer:suryoday"), received_kg: 2000, challan_ref: "JW-118", location: "Billet yard, bay 4", heat_ref: "H-5521", alloy: "6063", note: "24 billets, seal intact" });
act("quality", "specialist_command", { action: "toll.inspect", receipt_id: one("toll_receipts", "true"), decision: "accepted", note: "Certificate checked" });

// Purchase orders: one open and priced lower before, one open for paper, one draft.
const po = (who, name, d, lines, more = {}) => cmd(who, "purchase_lifecycle_command", "order.create", { idempotency_key: crypto.randomUUID(), vendor_id: vendor(name), order_date: day(d), expected_freight_amount: 0, expected_discount_amount: 0, freight_tolerance: 0.01, discount_tolerance: 0.01, total_tolerance: 0.01, lines: lines.map(([description, specification, unit, quantity, rate]) => ({ description, specification, unit, quantity, rate, gst_percent: 18, rate_tolerance: 0.01, tax_tolerance: 0.01 })), ...more });
put("vendors", { id: uid("vendor:packco"), vendor_name: "Suraksha Packaging", vendor_type: "packing_supplier", city: "Pune", state: "Maharashtra", contact_person: "Demo Contact", phone: "9800000231", gst_registration: "unregistered" });
put("vendors", { id: uid("vendor:hardco"), vendor_name: "Unnati Industrial Stores", vendor_type: "hardware_supplier", city: "Pune", state: "Maharashtra", contact_person: "Demo Contact", phone: "9800000232", gst_registration: "unregistered" });
const issue = o => o && cmd("accounts", "purchase_lifecycle_command", "order.issue", { purchase_order_id: o.id });
issue(po("accounts", "Suraksha Packaging", -40, [["Stretch film roll 500 mm", "23 micron, 500 mm, full cartons", "piece", 80, 400]]));
const paper = po("accounts", "Suraksha Packaging", -2, [["Interleaving paper", "80 gsm, plain, 1 m reel", "kg", 200, 96]]); issue(paper);
if (paper) cmd("stores", "purchase_lifecycle_command", "receipt.record", { idempotency_key: crypto.randomUUID(), purchase_order_id: paper.id, receipt_date: day(-1), reference: "GRN-0091", lines: [{ purchase_order_line_id: one("purchase_order_lines", `purchase_order_id=${q(paper.id)}`), received_quantity: 200, accepted_quantity: 200, rejected_quantity: 0, held_quantity: 0, note: "Dry, full reels" }] });
issue(po("accounts", "Unnati Industrial Stores", -6, [["Saw blade 500 mm", "500 x 4 x 32, 120 teeth", "piece", 10, 6800]]));
po("accounts", "Unnati Industrial Stores", 0, [["Heat gloves, pair", "Kevlar, 14 inch, size 10", "piece", 40, 260]]);

// Supplier payments need a release by the owner.
cmd("owner", "fs_authority", "save_rule", { transaction_type: "payment", min_amount: 0, max_amount: null, approver_roles: ["owner", "admin"], second_approver_from: null, second_approver_roles: null, reason: "Owner releases supplier payments" });

// A comparison with two offers.
const ask = uid("cmp:film"); cmd("accounts", "supplier_comparison_command", "request.create", { id: ask, title: "Powder RAL 9016 for January", specification: "Polyester powder, RAL 9016, gloss 80, test certificate with every batch", unit: "kg", quantity: 500, required_by: day(20) });
const offer = (k, name, rate, ref, days, more = {}) => cmd("accounts", "supplier_comparison_command", "offer.create", { id: uid(`offer:${k}`), request_id: ask, document_id: null, vendor_id: vendor(name), source_reference: ref, offered_quantity: 500, unit: "kg", unit_rate: rate, freight_mode: "included", freight_amount: null, gst_percent: 18, freight_gst_percent: 18, delivery_date: day(days), valid_until: day(15), payment_terms: "30 days", specification_matches: true, exclusions: "", ...more });
offer("a", "Rang Powder Supplies", 312, "Quotation RP-220", 10);

// Old billet lots from the first lists: one equals a purchased lot, one has no billets.
const legacy = (n, kg, d) => put2("private.billet_batches", { id: uid(`legacy:${n}`), batch_number: n, supplier_id: vendor("Narmada Billets"), alloy: "6063", temper: "F", diameter_mm: 152.4, length_mm: 700, total_weight_kg: kg, available_weight_kg: kg, received_date: day(d), status: "available" });
legacy("OLD-B-014", 620, -160); legacy("OLD-B-015", 275, -150);

// Safety equipment given out.
[["Ramesh Yadav", "heat_gloves", "10", 30, "operator"], ["Suresh Patil", "helmet", "M", 365, "prodmanager"]].forEach(([, item, size, days, k]) => cmd("stores", "ap_floor", "ppe_issue", { employee_user_id: U(k), item, size, quantity: 1, replace_after_days: days }));
cmd("stores", "ap_floor", "ppe_issue", { employee_name: "Contract helper 1", item: "safety_shoes", size: "8", quantity: 1, replace_after_days: 180 });

// An approved supplier bill that can be paid.
put("expense_ledger", { id: uid("exp:1"), expense_number: "EXP-2026-0101", expense_category: "consumables", vendor_id: vendor("Suraksha Packaging"), vendor_name_snapshot: "Suraksha Packaging", description: "Stretch film, 80 rolls", quantity: 80, unit: "roll", rate: 400, base_amount: 32000, tax_amount: 5760, total_amount: 37760, amount_paid: 0, balance_amount: 37760, payment_status: "unpaid", invoice_number: "SP-771", invoice_date: day(-30), due_date: day(4), approval_status: "approved", approved_by: U("owner"), approved_at: at(-28, "12:00"), created_by: U("accounts") }, { replica: true });
if (problems.length) { console.log(problems.join("\n")); process.exitCode = 1; }
console.log(rows("select (select count(*) from profile_stock_batches) bundles,(select count(*) from inventory_locations where location_type='warehouse') racks,(select string_agg(item_code||' '||current_stock,', ') from inventory_items where item_code !~ '^(RM|SCRAP)') items,(select string_agg(po_number||' '||status,', ') from purchase_orders) pos,(select count(*) from purchase_requisitions) reqs,(select count(*) from reorder_policies) reorder,(select string_agg(status,',') from stock_transfers) transfers,(select count(*) from toll_receipts) toll,(select count(*) from supplier_comparison_offers) offers,(select count(*) from stock_adjustment_requests) corr"));
