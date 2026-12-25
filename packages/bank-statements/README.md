# Bank statements

Not published yet. For now this package holds the presets: how specific banks use a format, such as the columns of their CSV exports. Later it will also have `read`, which reads a bank statement export from any supported bank, detects its format and bank, and returns its statements in one shape for every format. `read` doesn't exist yet: until it does, `pnpm inspect` in the root of the repository detects the format and the preset of a file.

Presets are grouped by country, then bank, in `src/presets/<country>/<bank>/`, such as `be/kbc/`. Banks that serve many countries, such as Revolut and Wise, go in `src/presets/intl/`. Each bank folder has one file per format the bank exports, a README and, for most CSV presets, sample files for its tests in `samples/`.

```ts
import { parse } from '@robinmalfait/csv-parser'
import { presets } from '@robinmalfait/bank-statements'

let { transactions } = parse(bytes, presets.be.kbc.csv.options)
```

| Preset                      | Sure?                                           |
| --------------------------- | ----------------------------------------------- |
| `be/kbc/csv`                | verified against the header of an export        |
| `be/belfius/csv`            | unverified                                      |
| `be/bnp-paribas-fortis/csv` | unverified                                      |
| `be/fintro/csv`             | unverified, the same file as BNP Paribas Fortis |
| `be/ing/csv`                | unverified                                      |
| `be/keytrade/csv`           | unverified                                      |
| `be/triodos/csv`            | unverified                                      |
| `be/crelan/csv`             | unverified                                      |
| `intl/bunq/mt940`           | unverified                                      |
| `intl/revolut/mt940`        | unverified                                      |
| `intl/wise/mt940`           | unverified                                      |

The CSV presets are data, exported as `presets.be`. The MT940 presets are a `parse` and a `toStatements` around those of `@robinmalfait/mt940-parser`, for how each bank's export differs from the specification and lays out `:86:`. They throw on an MT942 report, which none of these banks is known to export. They aren't exported from the package yet, only imported from their files by `pnpm inspect`.

Each preset's README says where its columns come from and what's still open. A real export, with
its names, account numbers and communications replaced, is what turns a preset into a verified one.
