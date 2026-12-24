import type { Options } from '@robinmalfait/csv-parser'

// How one bank uses a format, as data, so detection can score every preset against a file
export type Preset = {
  id: string
  bank: { name: string; country: string; bic: string[] }
  format: 'csv'
  match: {
    // The header row, once per language the bank exports in
    headers: string[][]
    // `#` is any digit, see `matchesFilename`
    filename?: string
  }
  options: Options
}
