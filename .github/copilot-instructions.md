# SQLens: notes for coding assistants

SQLens is a VS Code extension (TypeScript, bundled with esbuild) that finds SQL in PHP files, checks it for injection
and other mistakes, and can run a read-only preview or EXPLAIN on a database. [CONTRIBUTING.md](../CONTRIBUTING.md)
describes the setup; this file describes what is easy to get wrong.

## Where things are

- `src/analysis/phpParse.ts` parses PHP that is being edited, so often broken, without ever hanging.
- `src/analysis/phpAst.ts` finds the calls that run SQL and puts their statement together.
- `src/analysis/core*.ts` is the data-flow engine: `coreFlow.ts` walks the program, `coreValue.ts` and `coreArray.ts`
  say what is known about a value, `coreState.ts` holds the variables, `coreBuiltins.ts` lists what PHP functions do.
- `src/analysis/rules/` holds the rules, one file per category.
- `src/analysis/suppression.ts` reads the `sqlens-ignore` comments.
- `src/db/` is everything that talks to a database: the statement guard, parameter binding, TLS, drivers.
- `src/providers/`, `src/ui/` and `src/extension.ts` are the VS Code side.

`src/analysis/` and most of `src/db/` do not import `vscode`, so they can be tested without an editor. Keep it that way.

## Rules of the code base

- An `error` means that input reaches the SQL. When the code does not say, report less: a false error costs more trust
  than a missing hint.
- Every rule and every change of the engine needs a test for the code that must be reported and one for similar code
  that must not be.
- Rule names, setting names and command ids are public. Do not rename them.
- Nothing may run SQL that `src/db/sqlGuard.ts` has not checked, and values are bound, never put into the text.
- The analysis runs while people type. No regular expression may backtrack on long input, and work per document is limited.
- Comments say why, in plain English. No emoji in code or messages; the severity marks of the hover and the Explain view are
  the only ones in the interface.

## Before you finish

```bash
npm run compile   # types, lint, bundle
npm test          # unit tests and tests inside VS Code
```
