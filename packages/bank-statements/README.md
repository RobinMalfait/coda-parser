# Bank statements

Not usable yet. This package will read a bank statement export from any supported bank, detect its format and bank, and return its statements in one shape for every format.

It also holds the presets: how specific banks use a format, such as the columns of their CSV exports. Presets are grouped by country, then bank, in `src/presets/<country>/<bank>/`, such as `be/kbc/`. Banks that serve many countries, such as Revolut and Wise, go in `src/presets/intl/`. Each bank folder has one file per format the bank exports, and sample files for its tests.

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

Each preset's README says where its columns come from and what's still open. A real export, with
its names, account numbers and communications replaced, is what turns a preset into a verified one.
