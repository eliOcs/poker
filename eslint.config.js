import { includeIgnoreFile } from "@eslint/compat";
import js from "@eslint/js";
import tseslint from "@typescript-eslint/eslint-plugin";
import tsParser from "@typescript-eslint/parser";
import prettierConfig from "eslint-config-prettier";
import globals from "globals";
import lit from "eslint-plugin-lit";
import playwright from "eslint-plugin-playwright";
import { fileURLToPath } from "node:url";

const gitignorePath = fileURLToPath(new URL(".gitignore", import.meta.url));

const noNull = {
  selector: "Literal[value=null]",
  message:
    "Prefer undefined for absent values. Use null only when an external API, DOM API, database, or file format requires it.",
};

const waitUntilOptionsAsMessage = {
  selector:
    'CallExpression[callee.name="waitUntil"] > ObjectExpression.arguments:nth-child(2)',
  message:
    "waitUntil(predicate, message, options) takes options third; as the second argument they are ignored.",
};

const noClasses = {
  selector: ":matches(ClassDeclaration, ClassExpression)",
  message: "Model state as plain objects and behavior as functions over them.",
};

export default [
  includeIgnoreFile(gitignorePath),
  js.configs.recommended,
  prettierConfig,
  {
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: "module",
      globals: {
        ...globals.node,
        ...globals.es2024,
      },
    },
    rules: {
      complexity: ["error", 10],
      eqeqeq: ["error", "smart"],
      "max-lines": [
        "error",
        { max: 500, skipBlankLines: true, skipComments: true },
      ],
    },
  },
  {
    files: ["src/**/*.js"],
    plugins: {
      "@typescript-eslint": tseslint,
    },
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        project: "./tsconfig.json",
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/no-base-to-string": "error",
      "@typescript-eslint/no-confusing-void-expression": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/no-unnecessary-type-assertion": "error",
      "@typescript-eslint/no-unnecessary-condition": "error",
      "@typescript-eslint/prefer-nullish-coalescing": "error",
      "@typescript-eslint/restrict-plus-operands": "error",
      "@typescript-eslint/restrict-template-expressions": [
        "error",
        {
          allowBoolean: false,
          allowNullish: false,
          allowNumber: true,
          allowRegExp: false,
        },
      ],
      "no-restricted-syntax": ["error", noNull],
    },
  },
  {
    files: ["src/backend/**/*.js", "src/shared/**/*.js"],
    rules: {
      "no-restricted-syntax": ["error", noNull, noClasses],
    },
  },
  {
    files: ["src/frontend/**/*.js"],
    ...lit.configs["flat/recommended"],
    languageOptions: {
      globals: {
        ...globals.browser,
        process: "readonly",
      },
    },
  },
  {
    files: ["test/frontend/**/*.js"],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.mocha,
        process: "readonly",
      },
    },
    rules: {
      "no-restricted-syntax": ["error", waitUntilOptionsAsMessage],
    },
  },
  {
    files: ["test/e2e/**/*.js", "test/ui-catalog/*.test.js"],
    ...playwright.configs["flat/recommended"],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.node,
      },
    },
  },
];
