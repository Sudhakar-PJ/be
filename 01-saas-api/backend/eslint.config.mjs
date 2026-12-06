import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
        },
      ],
      "@typescript-eslint/explicit-function-return-type": "off",
      "@typescript-eslint/no-explicit-any": "warn",
      "no-console": "warn",
    },
  },
  {
    // k6 scripts run in k6's JS runtime, not Node: its globals, and console is the test log.
    files: ["tests/load/k6/**/*.js"],
    languageOptions: {
      sourceType: "module",
      globals: {
        __ENV: "readonly",
        __VU: "readonly",
        __ITER: "readonly",
        open: "readonly",
        console: "readonly",
      },
    },
    rules: { "no-console": "off" },
  },
  {
    // Plain Node scripts used by the load test (webhook receiver).
    files: ["tests/load/**/*.mjs"],
    languageOptions: {
      sourceType: "module",
      globals: {
        process: "readonly",
        console: "readonly",
        setTimeout: "readonly",
        setInterval: "readonly",
        clearTimeout: "readonly",
      },
    },
    rules: { "no-console": "off" },
  },
  {
    ignores: ["dist/**", "node_modules/**", "coverage/**", "migrations/**"],
  },
);
