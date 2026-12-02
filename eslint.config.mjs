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
        { selector: "CallExpression[callee.property.name='toFixed']", message: "Use the shared numeric formatter or decimal rounding library." }
      ]
    }
  },
  {
    files: ["app/**/*.{ts,tsx}", "components/**/*.{ts,tsx}", "lib/**/*.{ts,tsx}"],
    plugins: { fs: fsBoundaries },
    rules: { "fs/no-wildcard-select": "error" }
  },
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/exhaustive-deps": "off"
    }
  },
  globalIgnores([".next/**", ".next-*/**", "next-build/**", "node_modules/**", "coverage/**", ".claude/worktrees/**", ".worktrees/**", "audit-output/**"])
]);
