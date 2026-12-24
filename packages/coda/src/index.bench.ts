import { readFileSync } from 'fs'
import { bench, do_not_optimize, run, summary } from 'mitata'
import { parse, toStatements } from './index.ts'

// Sample 4 is corrupt
let samples = [1, 2, 3, 5, 6, 7, 8]
  .map((i) => readFileSync(new URL(`./samples/sample${i}.cod`, import.meta.url), 'utf8').trim())
  .join('\n')

// Roughly a year of statements for a busy account
let large = Array.from({ length: 100 }, () => samples).join('\n')

// A movement for each kind of structured communication
let structured = [
  100, 101, 102, 103, 105, 106, 108, 111, 113, 114, 115, 121, 122, 123, 124, 125, 126, 127,
]
  .map((code, i) => {
    let id = `${i + 1}`.padStart(4, '0') + '0000'
    return [
      `21${id}${'REF'.padEnd(21)}0000000000000000251214001500001${code}${'0'.repeat(50)}25121400001 0`,
      `22${id}${'0'.repeat(53)}${' '.repeat(62)}1 0`,
      `23${id}${' '.repeat(72)}${'0'.repeat(43)}0 0`,
    ].join('\n')
  })
  .join('\n')
let [header, oldBalance] = samples.split('\n')
let newBalance = `8${oldBalance.slice(2, 64)}`.padEnd(128)
let trailer = `9${' '.repeat(15)}000056${'0'.repeat(30)}${' '.repeat(75)}2`
let communications = Array.from({ length: 100 }, () =>
  [header, oldBalance, structured, newBalance, trailer].join('\n')
).join('\n')

for (let [name, contents] of Object.entries({ samples: large, structured: communications })) {
  let megabytes = (contents.length / 1024 / 1024).toFixed(2)

  summary(() => {
    bench(`${name} (${megabytes} MB): parse`, () => do_not_optimize(parse(contents)))
    bench(`${name} (${megabytes} MB): parse + toStatements`, () =>
      do_not_optimize(toStatements(parse(contents)))
    )

    // Descriptions could be computed lazily, this reads every field
    bench(`${name} (${megabytes} MB): parse + JSON.stringify`, () =>
      do_not_optimize(JSON.stringify(parse(contents)))
    )
  })
}

await run()
