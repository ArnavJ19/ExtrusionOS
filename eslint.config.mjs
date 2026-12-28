import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";
import fsBoundaries from "./scripts/eslint/fs-boundaries.mjs";

export default defineConfig([
  ...nextVitals,
  ...nextTypescript,
  {
    files: ["app/**/*.{ts,tsx}", "components/**/*.{ts,tsx}"],
    plugins: { fs: fsBoundaries },
    rules: {
      "fs/no-client-table-writes": "error",
      "no-restricted-syntax": ["error",
        { selector: "CallExpression[callee.object.name='Math'][callee.property.name='round']", message: "Use the shared decimal rounding library." },
        { selector: "CallExpression[callee.property.name='toFixed']", message: "Use the shared numeric formatter or decimal rounding library." },
        { selector: "Property[key.name='style'][value.value='currency']", message: "Format money with formatMoney or formatCurrency from lib/utils/format (FS-133)." },
        { selector: "TemplateLiteral:has(> TemplateElement[value.raw=/(₹|INR|Rs\\.) ?$/]):has(> CallExpression[callee.property.name='toLocaleString'])", message: "Format money with formatMoney or formatCurrency from lib/utils/format (FS-133)." },
        { selector: "BinaryExpression[operator='*'][right.value=100] > BinaryExpression.left[operator='/']", message: "Work out a percentage with lib/calculations/share or lib/calculations/costing (FS-133)." }
      ]
    }
  },
  {
    files: ["app/**/*.{ts,tsx}", "components/**/*.{ts,tsx}", "lib/**/*.{ts,tsx}"],
    plugins: { fs: fsBoundaries },
    rules: { "fs/no-wildcard-select": "error" }
  },
  {
    // The door and window configurator is still being developed separately, and its links are corrected there.
    files: ["app/**/*.tsx", "components/**/*.tsx"],
    ignores: ["app/(dashboard)/systems-configurator/**", "app/portal/configurator/**"],
    plugins: { fs: fsBoundaries },
    rules: { "fs/page-links": "error" }
  },
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/exhaustive-deps": "off"
    }
  },
  {
    // FS-133: screens of the costing and MIS workstream compute nothing themselves. Ratios come from
    // lib/calculations/costing (shared half-up rounding) and money from lib/utils/format.
    files: ["components/modules/costing/**/*.tsx", "app/(dashboard)/insights/costing/**/*.tsx", "app/(dashboard)/insights/mis/**/*.tsx", "lib/reports/mis-pack.ts", "lib/pdf/mis-pack-pdf.ts"],
    rules: {
      "no-restricted-syntax": ["error",
        { selector: "CallExpression[callee.object.name='Math'][callee.property.name='round']", message: "Round in lib/calculations (FS-133), not in a screen." },
        { selector: "CallExpression[callee.property.name='toFixed']", message: "Format with lib/utils/format or lib/reports/mis-pack (FS-133)." }]
    }
  },
  globalIgnores([".next/**", ".next-*/**", "next-build/**", "node_modules/**", "coverage/**", "test-results/**", ".claude/worktrees/**", ".worktrees/**", "types/database.generated.ts", "audit-output/**"])
]);
