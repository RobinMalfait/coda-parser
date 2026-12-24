# Architecture

```
packages/coda             @robinmalfait/coda-parser: Belgian CODA statements, read and written
packages/camt             @robinmalfait/camt-parser: ISO 20022 CAMT statements, read only for now
packages/csv              @robinmalfait/csv-parser: CSV exports, with the columns given or guessed
packages/mt940            @robinmalfait/mt940-parser: SWIFT MT940 statements
packages/bank-statements  @robinmalfait/bank-statements: everything in one package. Reads any
                          export, holds the presets and re-exports every parser (empty for now)
packages/core             @robinmalfait/bank-statement-core: the shared types and helpers
```

Each package is published on its own, with its own version, changelog and tags
(`@robinmalfait/coda-parser@1.1.0`). The repository only holds bank statement formats and how banks use them.
Parsers for anything else belong elsewhere.

## Packages depend in one direction

`core` depends on nothing. A format parser depends on `core` only. `bank-statements` depends on the
format parsers and `core`. So a parser can be used on its own, and installing `@robinmalfait/coda-parser` doesn't
pull in CAMT.

`bank-statements` is also the one package to install for everything. It re-exports every parser,
such as `import { coda, camt } from '@robinmalfait/bank-statements'`, and the core types. It depends
on the other packages instead of bundling their code, so an app that also installs `coda-parser`
gets one copy of it. `read` takes the formats to try as an option, all of them by default, so a
bundler leaves out the parsers an app doesn't pass.

The packages have no runtime dependencies outside this repository. XML, for CAMT and the inside of
an XLSX export, is read with a small reader of our own, because the parsers can't rely on the
browser's `DOMParser` and only need elements, attributes and text. ZIP files are unpacked with
`DecompressionStream`, which every browser, Node, Bun and Deno has.

- **A format parser** reads one format the way its specification describes it, and nothing else. It
  keeps every field the specification has, in its own types, and throws on what the specification
  doesn't allow. It doesn't know about banks.
- **A preset** knows how one bank uses a format: the columns of its CSV export, or a quirk on top of
  a standard format. A fix that only one bank needs goes in its preset, not in the parser. Presets
  live in `packages/bank-statements/src/presets/<country>/<bank>/`, such as `be/kbc/`, grouped by
  country because ING Belgium and ING Netherlands export different files. Banks that serve many
  countries, like Revolut and Wise, go in `intl/`.
- **Detection** in `bank-statements` works out the container, the encoding, the format and the bank
  of a file, parses it with the best match, and says how sure it is: `verified` when the balances
  add up, `likely` when a preset matched without balances to check, and `guess` when it inferred the
  columns of an unknown CSV.

## Shared types keep everything

The shared `Statement` and `Transaction` types come with `core`. Every format parser maps its own
result to them, so an app handles every format and bank the same way. A field means the same thing
in every format, named after its ISO 20022 concept in snake_case, and is `null` when the file
doesn't carry it. A field joins the shared types once two formats carry it. Everything else stays
reachable through `source`, the parser's own typed record, so nothing a parser reads is lost.

## Amounts

An amount is a whole number of thousandths of its currency, as a `number`: `-9680` is -9.68.
Floats can't represent most decimal fractions, so `0.1 + 0.2` would be `0.30000000000000004`.

- Thousandths, rather than each currency's minor unit, because no currency has more than 3 decimals
  in ISO 4217, and CODA writes 3 for every currency. So every currency is exact without a table of
  minor units, and an amount reads the same in every format.
- A `number` rather than a `bigint`, because statements fit and JSON can carry it: a whole number is
  exact up to 9 007 199 254 740 991, and CODA's largest amount, 15 digits, is below that. A format
  that allows longer amounts throws on one that isn't a safe integer instead of rounding it.
- Rates, percentages and quantities are regular decimal numbers, since they aren't money.

## Dates

A calendar date is a `'YYYY-MM-DD'` string. A date with a time is `'YYYY-MM-DDTHH:mm'`, and keeps
its offset only when the file has one: CODA doesn't specify a timezone, so none is made up. Unknown
dates are `null`, also when a file writes them as zeros or nines.

## Errors

A parser throws an `Error` that says what it expected, what it found, and where: the line of a text
format or the element of an XML one, such as `Expected a number, got "00000000000X000" on line 3`.
A file that doesn't add up, like totals that don't match its movements, throws too. A parser never
returns incomplete or wrong data instead.

## Tests and benchmarks

Tests sit next to the code they test (`index.test.ts`), and property tests in `*.property.test.ts`.
They take expected values from the specification and real files, never from the parser itself.
Generators write files from the specification's positions, so a wrong offset in the parser can't
also be in the test. Sample files live in `src/samples/` of their package, and real exports only
after they're anonymized.

Benchmarks (`*.bench.ts`) run with `pnpm bench` in a package, on real samples and on a year of
statements for a busy account.

## Tooling

A pnpm workspace. The root holds what every package shares: Prettier, TypeScript, Vitest, the
`devEngines` that pin pnpm, Node and Bun, and `tsconfig.base.json`, which each package's
`tsconfig.json` extends. `pnpm test`, `pnpm typecheck` and `pnpm build` run in every package.

`pnpm inspect` in the root detects the format and the preset of real files, and shows the parser's
own result next to the shared statements, or with `--sniff` only the format, the accounts and
how many statements and transactions there are. Until `read` exists, the script detects the format
itself, with each parser's `sniff` and with the CSV presets and `guess`. A parser's own
`pnpm inspect` runs the same script with its format.

A package's `tsconfig.build.json` only has the `ESNext` lib and no `types`, so the published code
can't use Node or DOM APIs by accident and works everywhere. Builds bundle each package with Bun and
write its types with `tsc`.

A package that others in the workspace import points its `exports` at its `src/` files, and its
`publishConfig.exports` at `dist/`, which pnpm swaps in when it publishes. Tests and type checks then
read each other's source directly, without building first.

## Releasing

Releases are manual, one package at a time. Bump its version, update its `CHANGELOG.md` in the
[Keep a Changelog](https://keepachangelog.com) format, then publish and tag it:

```sh
pnpm --filter @robinmalfait/coda-parser publish
git tag @robinmalfait/coda-parser@x.y.z
```

`publish` runs the package's `prepublishOnly`: the type check, the tests and the build.
