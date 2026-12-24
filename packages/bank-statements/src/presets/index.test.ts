import { guess, parse, toStatements } from '@robinmalfait/csv-parser'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { presets, type Preset } from '../index.ts'
import { matchesFilename } from './filename.ts'

let all: Preset[] = Object.values(presets.be).map((bank) => bank.csv)

function samples(preset: Preset) {
  let folder = new URL(`./${preset.id.split('/').slice(0, 2).join('/')}/samples/`, import.meta.url)
  try {
    return readdirSync(folder).map((name) => ({ name, file: readFileSync(new URL(name, folder)) }))
  } catch {
    return []
  }
}

describe.each(all.map((preset) => [preset.id, preset] as const))('%s', (id, preset) => {
  it('lives in the folder of its id', () => {
    let [country, bank, format] = id.split('/')
    expect(existsSync(new URL(`./${country}/${bank}/${format}.ts`, import.meta.url))).toBe(true)
    expect(format).toBe(preset.format)
    expect(country.toUpperCase()).toBe(preset.bank.country)
  })

  it('names only columns of its headers', () => {
    let { amount, counterparty_address = [], ...rest } = preset.options.columns
    let names = [
      ...(typeof amount === 'string' ? [amount] : [amount.credit, amount.debit]),
      ...counterparty_address,
      ...Object.values(rest),
    ]
    for (let header of preset.match.headers) {
      expect(header).toEqual(expect.arrayContaining(names))
    }
  })

  it.each(samples(preset).map(({ name, file }) => [name, file] as const))(
    'has a sample %s with its headers and file name',
    (name, file) => {
      expect(preset.match.headers).toContainEqual(parse(file, preset.options).header)
      if (preset.match.filename) expect(matchesFilename(preset.match.filename, name)).toBe(true)
    }
  )

  // Exports without an account or a currency column get them from the caller
  it.each(samples(preset).map(({ name, file }) => [name, file] as const))(
    'has a sample %s that maps to statements',
    (_, file) => {
      let table = parse(file, preset.options)
      let statements = toStatements(table, { account: 'BE68539007547034', currency: 'EUR' })
      expect(
        statements.flatMap((statement) => statement.transactions.map((row) => row.source))
      ).toEqual(table.transactions)
    }
  )

  // The presets are the best test of `guess` there is: files laid out the way banks do
  it.each(samples(preset).map(({ name, file }) => [name, file] as const))(
    'has a sample %s that guess reads the same',
    (_, file) => {
      let expected = parse(file, preset.options).transactions
      let actual = parse(file, guess(file).options).transactions
      let money = ({ line, booking_date, amount }: (typeof expected)[number]) => ({
        line,
        booking_date,
        amount,
      })
      expect(actual.map(money)).toEqual(expected.map(money))
    }
  )
})

it('matches a file name digit by digit', () => {
  let pattern = 'CSV_####-##-##-##.##.csv'

  expect(matchesFilename(pattern, 'CSV_2026-01-15-09.30.csv')).toBe(true)
  expect(matchesFilename(pattern, 'CSV_2026-01-15-09.3.csv')).toBe(false)
  expect(matchesFilename(pattern, 'CSV_2026-01-15-09x30.csv')).toBe(false)
  expect(matchesFilename(pattern, 'CSV_2026-01-1a-09.30.csv')).toBe(false)
  expect(matchesFilename(pattern, 'CSV_2026-01-15-09.30.csv.csv')).toBe(false)
})

it('has a unique id for every preset', () => {
  expect(new Set(all.map((preset) => preset.id)).size).toBe(all.length)
})
