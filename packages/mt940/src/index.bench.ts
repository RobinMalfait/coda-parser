import { bench, do_not_optimize, run, summary } from 'mitata'
import { parse } from './index.ts'

// There are no real samples yet, so this is roughly a year of daily statements for a busy account:
// 365 statements of 40 statement lines each, in the structured layout Dutch banks use
let balance = 0
let year = Array.from({ length: 365 }, (_, day) => {
  let date = new Date(Date.UTC(2026, 0, day + 1)).toISOString().slice(2, 10).replaceAll('-', '')
  let opening = balance
  let lines = Array.from({ length: 40 }, (_, i) => {
    let amount = ((day * 40 + i) % 997) * 137 + 1
    let credit = i % 3 === 0
    balance += credit ? amount : -amount
    return [
      `:61:${date}${date.slice(2)}${credit ? 'C' : 'D'}${Math.floor(amount / 100)},${`${amount % 100}`.padStart(2, '0')}NTRFNONREF//${day}-${i}`,
      `:86:/TRTP/SEPA OVERBOEKING/IBAN/NL91ABNA0417164300/BIC/ABNANL2A/NAME/`,
      `COUNTERPARTY ${i}/EREF/E2E-${day}-${i}/REMI/INVOICE ${day * 40 + i} OF THE`,
      `MONTH`,
    ].join('\n')
  })
  let mark = (value: number) => `${value < 0 ? 'D' : 'C'}${date}EUR`
  let format = (value: number) =>
    `${Math.floor(Math.abs(value) / 100)},${`${Math.abs(value) % 100}`.padStart(2, '0')}`
  return [
    '{1:F01ABNANL2AAXXX0000000000}{2:I940ABNANL2AXXXXN}{4:',
    `:20:${date}`,
    ':25:NL91ABNA0417164300',
    `:28C:${day + 1}/1`,
    `:60F:${mark(opening)}${format(opening)}`,
    ...lines,
    `:62F:${mark(balance)}${format(balance)}`,
    `:64:${mark(balance)}${format(balance)}`,
    '-}',
  ].join('\r\n')
}).join('\r\n')

let megabytes = (year.length / 1024 / 1024).toFixed(2)

summary(() => {
  bench(`year (${megabytes} MB): parse`, () => do_not_optimize(parse(year)))
  bench(`year (${megabytes} MB): parse + JSON.stringify`, () =>
    do_not_optimize(JSON.stringify(parse(year)))
  )
})

await run()
