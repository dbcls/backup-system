import js from "@eslint/js"
import stylistic from "@stylistic/eslint-plugin"
import { defineConfig, globalIgnores } from "eslint/config"
import reactHooks from "eslint-plugin-react-hooks"
import tseslint from "typescript-eslint"

export default defineConfig([
  globalIgnores([
    "build/",
    ".react-router/",
    "node_modules/",
  ]),
  {
    files: ["**/*.{js,ts,tsx}"],
    extends: [
      js.configs.recommended,
      ...tseslint.configs.strictTypeChecked,
      ...tseslint.configs.stylisticTypeChecked,
      stylistic.configs.customize({
        indent: 2,
        quotes: "double",
        semi: false,
        jsx: true,
        braceStyle: "1tbs",
        arrowParens: true,
      }),
    ],
    languageOptions: {
      parserOptions: {
        // eslint.config.js is JavaScript and therefore outside tsconfig's include.
        projectService: { allowDefaultProject: ["eslint.config.js"] },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", {
        argsIgnorePattern: "^_",
        varsIgnorePattern: "^_",
        ignoreRestSiblings: true,
      }],
      "@typescript-eslint/restrict-template-expressions": ["error", {
        allowNumber: true,
      }],
      // A loader responds with a `Response`: a redirect and a 404 are thrown so
      // that the code after them is unreachable by construction.
      "@typescript-eslint/only-throw-error": ["error", {
        allow: [{ from: "lib", name: "Response" }],
      }],
      // With `verbatimModuleSyntax`, `import { type X } from "m"` is emitted as
      // `import {} from "m"`, which loads `m` into the script for nothing.
      "@typescript-eslint/no-import-type-side-effects": "error",
    },
  },
  {
    files: ["app/**/*.tsx"],
    extends: [reactHooks.configs.flat.recommended],
  },
])
