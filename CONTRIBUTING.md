# Contributing to SQLens

Thank you for your interest in contributing! Here's how you can help.

## Getting Started

You need Node.js 24 (22.22 or later also works) and VS Code 1.103 or later.

1. Fork the repository
2. Clone your fork:
   ```bash
   git clone https://github.com/<your-username>/sqlens.git
   cd sqlens
   ```
3. Install dependencies:
   ```bash
   npm install
   ```
4. Build and watch for changes:
   ```bash
   npm run watch
   ```

## Development Workflow

### Running the Extension

1. Open the project in VS Code
2. Press **F5** to launch the Extension Development Host
3. Open a PHP file to test (`test-project/` has safe and unsafe examples)

### Running Tests

```bash
npm test
```

`npm test` compiles the tests to `out/` and runs them inside a VS Code that it downloads (on Linux without a display:
`xvfb-run -a npm test`). `VSCODE_TEST_VERSION=1.103.0 npm test` runs them in the oldest supported version.

Nothing in `src/analysis/` imports `vscode`, nor does most of `src/db/`, so most tests are plain unit tests: a piece of
PHP, the analyzer, an assertion on the result.

### Linting & Type Checking

```bash
npm run lint
npm run check-types
```

## Submitting Changes

1. Create a feature branch: `git checkout -b feature/my-feature`
2. Make your changes
3. Ensure all checks pass: `npm run compile` and `npm test`
4. Commit with a clear message
5. Push and open a Pull Request

## Reporting Issues

- Use GitHub Issues
- Include VS Code version, extension version, and steps to reproduce
- Attach a minimal PHP file that demonstrates the problem if possible

## Code Style

- TypeScript with strict mode
- ESLint rules are enforced (see `eslint.config.mjs`)
- Follow existing patterns in the codebase

## Adding Framework Support

To add a new PHP framework:

1. Add its functions and methods in `src/analysis/phpAst.ts`
2. Add its id to `sqlens.frameworks` in `package.json`, and to the table in the README
3. If it has its own ways to read input or to escape a value, add them to `src/analysis/coreBuiltins.ts`
4. Add test cases in `src/test/phpAst.test.ts`
5. Add an example to `test-project/`

## Adding Analysis Rules

Rules live in `src/analysis/rules/`. Each category has its own file:

- `securityRules.ts` - SQL injection, unsafe functions
- `safetyRules.ts` - Destructive operations without guards
- `performanceRules.ts` - Query optimization issues
- `correctnessRules.ts` - SQL semantic errors
- `bestPracticeRules.ts` - Code quality recommendations

1. Add the rule to `RULE_CATALOG` in `ruleTypes.ts` and implement the check in the file of its category. `ruleSql.ts`
   splits the statement into tokens and clauses, `ruleColumns.ts` knows tables and columns, `rulePhp.ts` reads the
   PHP around the call. Use them instead of a regular expression over the statement: text in quotes and comments must
   not match.
2. Add tests for what must be reported, and for similar statements that must **not** be.
3. Add the rule to the [rule reference](README.md#rule-reference) in the README.

Rule names are part of the public interface (`sqlens.disabledRules`, `// sqlens-ignore-next-line RULE`), so existing ones
are never renamed.

## Changing the Data-Flow Analysis

The engine (`src/analysis/core*.ts`) decides whether input reaches a statement. A change that finds one more injection
easily adds false errors somewhere else, so test both sides: `src/test/coreFlowPaths.test.ts` is a list of short PHP
programs with the expected result, and a new one takes one line.

## Documentation and Translations

The English `README.md` is the reference. Translations are in `docs/i18n/README.<language>.md`, screenshots in
`docs/images/`. They are not part of the packaged extension; the Marketplace loads the images from GitHub. When you
change the README, update the translations you can, and name the others in your pull request.

## License

By contributing, you agree that your contributions will be licensed under the MIT License.
