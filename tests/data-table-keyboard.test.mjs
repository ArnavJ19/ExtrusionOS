import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
require("tsx/cjs");
const Module = require("node:module");
const originalLoad = Module._load;
Module._load = function(request, parent, isMain) {
  if (request === "@/components/ui/empty-state") return { EmptyState: () => null };
  if (request === "@/components/ui/error-state") return { ErrorState: () => null };
  if (request === "@/components/ui/loading-skeleton") return { TableLoadingSkeleton: () => null };
  if (request === "@/lib/utils/cn") return { cn: (...values) => values.filter(Boolean).join(" ") };
  if (request === "./sortable-column-header") return { SortableColumnHeader: () => null };
  return originalLoad(request, parent, isMain);
};
const { DataTable } = require("../components/data/data-table.tsx");
Module._load = originalLoad;

test("desktop table retains row semantics and both layouts use native activation buttons", () => {
  let opens = 0;
  const tree = DataTable({ rows: [{ id: "order-1" }], columns: [{ id: "id", header: "Order", accessor: row => row.id }], getRowId: row => row.id, onRowClick: () => opens++, emptyTitle: "Empty", emptyDescription: "Empty" });
  const rows = [];
  const mobileButtons = [];
  function visit(element) {
    if (!element || typeof element !== "object") return;
    if (element.type === "tr" && element.props?.onClick) rows.push(element);
    if (element.type === "button" && element.props?.onClick) mobileButtons.push(element);
    const children = element.props?.children;
    for (const child of Array.isArray(children) ? children.flat(Infinity) : [children]) visit(child);
  }
  visit(tree);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].props.role, undefined);
  assert.equal(mobileButtons.length, 2);
  for (const button of mobileButtons) {
    assert.equal(button.props.type, "button");
    button.props.onClick();
  }
  assert.equal(opens, 2);
});
