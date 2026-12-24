import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // The Cloudflare Worker is its own project (Workers runtime, own tsconfig).
    "worker/**",
    // Electron shell uses CommonJS require().
    "desktop/**",
    "scripts/**",
    "integrations/**",
    // Team Think V2 is its own project (Go programs and their web pages).
    "teamthink-v2/**",
  ]),
]);

export default eslintConfig;
