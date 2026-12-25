# Architecture

```
packages/coda             @robinmalfait/coda-parser: Belgian CODA statements, read and written
packages/camt             @robinmalfait/camt-parser: ISO 20022 CAMT statements and reports, read only
                          for now
packages/csv              @robinmalfait/csv-parser: CSV exports, with the columns given or guessed
packages/mt940            @robinmalfait/mt940-parser: SWIFT MT940 statements and MT942 interim
                          reports
packages/bank-statements  @robinmalfait/bank-statements: the presets for now, and later everything
                          in one package that reads any export
packages/core             @robinmalfait/bank-statement-core: the shared types and helpers
scripts/inspect.ts        pnpm inspect: detects the format and the preset of real files
```

Each package is released on its own, with its own version, changelog and tags
(`@robinmalfait/coda-parser@1.1.0`). None is published under these names yet: the CODA parser is on
npm as `coda-parser`, up to 1.0.1 from before the rename, and the other packages are private. The
repository only holds bank statement formats and how banks use them. Parsers for anything else
belong elsewhere.

## Packages depend in one direction

`core` depends on nothing. A format parser depends on `core` only. `bank-statements` depends on the
format parsers and `core`, for now only on `csv-parser` and `mt940-parser` because only those have
presets. So a parser can be used on its own, and installing `@robinmalfait/coda-parser` doesn't pull
in CAMT.

Planned, not built yet: `bank-statements` becomes the one package to install for everything. It
re-exports every parser, such as `import { coda, camt } from '@robinmalfait/bank-statements'`, and
the core types, and has a `read` that detects the format of a file. It depends on the other packages
instead of bundling their code, so an app that also installs `coda-parser` gets one copy of it.
`read` takes the formats to try as an option, all of them by default, so a bundler leaves out the
parsers an app doesn't pass. Today the package only exports `presets`.

The packages have no runtime dependencies outside this repository. CAMT's XML is read with a small
reader of our own in `packages/camt/src/xml.ts`, because the parsers can't rely on the browser's
`DOMParser` and only need elements, attributes and text. Reading XLSX and ZIP exports is planned:
the same XML reader for the inside of an XLSX file, and `DecompressionStream`, which every browser,
Node, Bun and Deno has, to unpack it.

- **A format parser** reads one format the way its specification describes it, and nothing else. It
  keeps every field the specification has, in its own types, and throws on what the specification
  doesn't allow. It doesn't know about banks.
- **A preset** knows how one bank uses a format: the columns of its CSV export, or a quirk on top of
  a standard format. A fix that only one bank needs goes in its preset, not in the parser. Presets
  live in `packages/bank-statements/src/presets/<country>/<bank>/`, such as `be/kbc/`, grouped by
  country because ING Belgium and ING Netherlands export different files. Banks that serve many
  countries, like Revolut and Wise, go in `intl/`. A CSV preset is data, a `Preset` with the header
  and the options for `csv-parser`. An MT940 preset is code, a `parse` and `toStatements` that wrap
  the MT940 parser's, and isn't exported from the package yet.
- **Detection** works out the format and the bank of a file, parses it with the best match, and says
  how sure it is: `verified` when the balances add up in one currency, or when the totals of an MT942
  report, which has no balances, count every entry in it, `likely` when a preset matched without
  balances to check, and `guess` when it inferred the columns of an unknown CSV. It lives in
  `scripts/inspect.ts` until `read` exists, which will also work out the container and the encoding.

## Shared types keep everything

The shared `Statement` and `Transaction` types come with `core`. Every format parser maps its own
result to them, so an app handles every format and bank the same way. A field means the same thing
in every format, named after its ISO 20022 concept in snake_case, and is `null` when the file
doesn't carry it. A field joins the shared types once two formats carry it. Everything else stays
reachable through `source`, the parser's own typed record, so nothing a parser reads is lost.

The shared transactions are the booked ones, which add up from the opening balance to the closing
balance, so an app can book them as they are. Pending entries stay in `source`. A value that has a
written form and an electronic one, such as an IBAN or an ISO 11649 creditor reference, is in the
electronic one: `BE68539007547034`, not `BE68 5390 0754 7034`.

## Amounts

An amount is a whole number of thousandths of its currency, as a `number`: `-9680` is -9.68.
Floats can't represent most decimal fractions, so `0.1 + 0.2` would be `0.30000000000000004`.

- Thousandths, rather than each currency's minor unit, because no currency has more than 3 decimals
  in ISO 4217, and CODA writes 3 for every currency. So every currency is exact without a table of
  minor units, and an amount reads the same in every format.
- A `number` rather than a `bigint`, because statements fit and JSON can carry it: a whole number is
  exact up to 9 007 199 254 740 991, and CODA's largest amount, 15 digits, is below that. A format
  that allows longer amounts throws on one that isn't a safe integer instead of rounding it.
- Zero is `0`, never `-0`, so a debit is `0 - amount` instead of `-amount`. `-0` compares equal to
  `0` with `===`, but not with `Object.is` or a test's `toEqual`, so a zero debit would read
  differently from the same zero in another format.
- Rates, percentages and quantities are regular decimal numbers, since they aren't money.

## Dates

A calendar date is a `'YYYY-MM-DD'` string. A date with a time is `'YYYY-MM-DDTHH:mm'`, and keeps
its offset only when the file has one: CODA doesn't specify a timezone, so none is made up. Unknown
dates are `null`, also when a file writes them as zeros or nines.

A statement's `created_at` is a calendar date in every format, the day as the file writes it,
because CODA only has the date. CAMT's time and offset stay in `source`.

## Errors

A parser throws an `Error` that says what it expected, what it found, and where: the line of a text
format or the element of an XML one, such as `Expected a number, got "00000000000X000" on line 3`.
The error quotes only the zone it couldn't read, with core's `quote`, which cuts it to 40
characters: a whole record or `:86:` field is someone's payments, and the line already says where it
is. A file that doesn't add up, like totals that don't match its movements, throws too. A parser never
returns incomplete or wrong data instead.

## Tests and benchmarks

Tests sit next to the code they test (`index.test.ts`), and property tests in `*.property.test.ts`.
They take expected values from the specification and real files, never from the parser itself.
Generators write files from the specification's positions, so a wrong offset in the parser can't
also be in the test. Sample files live in `src/samples/` of a parser's package, and in `samples/` of
a preset's folder. They're made up, or real exports whose names, account numbers and communications
were replaced by hand. A script that does this is planned.

Benchmarks (`*.bench.ts`) run with `pnpm bench` in a parser's package, on real samples and on a year
of statements for a busy account.

## Tooling

A pnpm workspace. The root holds what every package shares: Prettier, TypeScript, Vitest, the
`devEngines` that pin pnpm, Node and Bun, and `tsconfig.base.json`, which each package's
`tsconfig.json` extends. `pnpm test`, `pnpm typecheck` and `pnpm build` run in every package that
has them: `bank-statements` isn't built, because it isn't published yet. `pnpm test` also runs the
tests in `scripts/`.

`pnpm inspect` in the root detects the format and the preset of real files, and shows the parser's
own result next to the shared statements, or with `--sniff` only the format, the accounts and
how many statements and transactions there are. Until `read` exists, the script detects the format
itself, with each parser's `sniff` and with the CSV and MT940 presets and `guess`. The
`pnpm inspect` of `camt`, `csv` and `mt940` runs the same script with `--format`. `coda` has its
own `scripts/inspect.ts`, which shows what the CODA parser read as a tree.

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

A package can only be published after the packages it depends on. Every parser depends on
`bank-statement-core`, which is still private and unpublished, so `publish` fails with
`ERR_PNPM_PRIVATE_WORKSPACE_DEPENDENCY`, also for `coda-parser`, until core is published first.

`publish` runs the package's `prepublishOnly`: the type check, the tests and the build. Only
`coda-parser` has one so far, so add it to a package before its first release. The tags so far are
`v1.0.0` and `v1.0.1`, from before the monorepo, when `coda-parser` was the only package.
