import { spawnSync } from 'child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'
import { expect, it } from 'vitest'

// Runs `pnpm inspect` on a copy of a sample, changed the way a test needs
function inspect(sample: string, change: (text: string) => string | Uint8Array, ...args: string[]) {
  let file = path.join(mkdtempSync(path.join(tmpdir(), 'inspect-')), path.basename(sample))
  writeFileSync(file, change(readFileSync(sample, 'utf-8')))
  let { stdout, stderr, status } = spawnSync(
    process.execPath,
    [path.join(import.meta.dirname, 'inspect.ts'), file, ...args],
    { encoding: 'utf-8' }
  )
  return { stdout, stderr, status }
}

let camt = 'packages/camt/src/samples/febelfin.xml'
let kbc =
  'packages/bank-statements/src/presets/be/kbc/samples/export_BE57734001234535_20260115_0930.csv'

it('should only verify balances in one currency', () => {
  let { stdout } = inspect(
    camt,
    (text) =>
      text.replace(
        '<Ntry>\n        <Amt Ccy="EUR">29214.47</Amt>',
        '<Ntry>\n        <Amt Ccy="USD">29214.47</Amt>'
      ),
    '--sniff',
    '--json'
  )

  expect(JSON.parse(stdout)[0]).toMatchObject({
    confidence: 'likely',
    problems: ["statement 1 can't be checked: its balances and transactions are in EUR, USD"],
  })
})

it("should show a known bank's error instead of guessing the columns", () => {
  let { stderr, status } = inspect(kbc, (text) =>
    text.replace(';-12,40;3.087,60;', ';BROKEN;3.087,60;')
  )

  expect(status).toBe(1)
  expect(stderr).toContain(
    'be/kbc/csv matches the header, but: Expected an amount, got "BROKEN" in column "Bedrag" on line 2'
  )
})

it('should escape the control characters of the file', () => {
  let { stdout } = inspect(kbc, (text) =>
    text.replace('BETALING VIA', 'BETALING \x1b[2J\x1b[31mVIA\x9b31m')
  )

  // Without a terminal, inspect doesn't style its own output either
  expect(stdout).not.toMatch(/[\x1b\x9b]/)
  expect(stdout).toContain('BETALING \\u001b[2J\\u001b[31mVIA\\u009b31m')
})

it('should read XML in UTF-16', () => {
  let { stdout } = inspect(
    camt,
    (text) =>
      Buffer.concat([
        Buffer.from([0xff, 0xfe]),
        Buffer.from(text.replace('UTF-8', 'UTF-16'), 'utf16le'),
      ]),
    '--sniff',
    '--json'
  )

  expect(JSON.parse(stdout)[0]).toMatchObject({ format: 'camt', confidence: 'verified' })
})

// genkgo/camt's report has no balances, as intraday reports often don't
it('should read a camt.052 report without balances as likely', () => {
  let { stdout } = inspect(
    'packages/camt/src/samples/genkgo/camt052.v8.xml',
    (text) => text,
    '--sniff',
    '--json'
  )

  expect(JSON.parse(stdout)[0]).toMatchObject({
    format: 'camt',
    confidence: 'likely',
    reasons: ['sniff found a camt.052 report', 'no balances to check'],
    transaction_count: 1,
  })
})

it('should detect the preset of every CSV sample', () => {
  let root = 'packages/bank-statements/src/presets/be'
  for (let bank of readdirSync(root)) {
    let samples = path.join(root, bank, 'samples')
    if (!existsSync(samples)) continue
    for (let sample of readdirSync(samples, { withFileTypes: true }).filter((s) => s.isFile())) {
      let { stdout } = inspect(path.join(samples, sample.name), (text) => text, '--sniff', '--json')
      expect(JSON.parse(stdout)[0]).toMatchObject({ preset: { id: `be/${bank}/csv` } })
    }
  }
})
