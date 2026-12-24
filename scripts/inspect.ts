// Detect the format and the bank of real files, and show what is inside
//
// pnpm inspect <files…>                      Detect the format and the bank
// pnpm inspect <files…> --format csv         Only read the files as coda, camt, mt940 or csv
// pnpm inspect <files…> --preset be/kbc/csv  Read the files with one preset
// pnpm inspect <files…> --account BE…        The account, for CSV exports without an account column
// pnpm inspect <files…> --currency EUR       The currency, for CSV exports without a currency column
// pnpm inspect <files…> --json               Show the result as JSON
//
// `read` in bank-statements doesn't exist yet, so this detects the format itself, the way the
// architecture describes detection.

import { readFileSync } from 'fs'
import path from 'path'
import { parseArgs, styleText } from 'util'
import { presets, type Preset } from '../packages/bank-statements/src/index.ts'
import { matchesFilename } from '../packages/bank-statements/src/presets/filename.ts'
import * as bunq from '../packages/bank-statements/src/presets/intl/bunq/mt940.ts'
import * as revolut from '../packages/bank-statements/src/presets/intl/revolut/mt940.ts'
import * as wise from '../packages/bank-statements/src/presets/intl/wise/mt940.ts'
import * as camt from '../packages/camt/src/index.ts'
import * as coda from '../packages/coda/src/index.ts'
import type { Balance, Communication, Statement, Transaction } from '../packages/core/src/index.ts'
import * as csv from '../packages/csv/src/index.ts'
import * as mt940 from '../packages/mt940/src/index.ts'

const FORMATS = ['coda', 'camt', 'mt940', 'csv'] as const
type Format = (typeof FORMATS)[number]

const CSV_PRESETS: Preset[] = Object.values(presets.be).map((bank) => bank.csv)

const MT940_PRESETS = [
  mt940Preset('intl/bunq/mt940', bunq),
  mt940Preset('intl/revolut/mt940', revolut),
  mt940Preset('intl/wise/mt940', wise),
]

function mt940Preset<T>(
  id: string,
  preset: {
    bank: { name: string; bic: string[] }
    parse: (text: string) => T
    toStatements: (parsed: T) => Statement[]
  }
) {
  return {
    id,
    bank: preset.bank,
    read(text: string) {
      let parsed = preset.parse(text)
      return { parsed, statements: preset.toStatements(parsed) }
    },
  }
}

type Result = {
  format: Format
  preset: { id: string; bank: string } | null
  confidence: 'verified' | 'likely' | 'guess'
  // Why the format and preset were picked, and what else matched
  reasons: string[]
  // What makes it less sure, such as balances that don't add up
  problems: string[]
  parsed: unknown
  // Or why there are none
  statements: Statement[] | string
}

type Node = { label: string; children?: Node[] }

let dim = (text: string) => styleText('dim', text)
let bold = (text: string) => styleText('bold', text)
let good = (text: string) => styleText('green', text)
let bad = (text: string) => styleText('red', text)
let warn = (text: string) => styleText('yellow', text)

let { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    format: { type: 'string' },
    preset: { type: 'string' },
    account: { type: 'string' },
    currency: { type: 'string' },
    json: { type: 'boolean', default: false },
  },
})

let format = values.format as Format | undefined
if (positionals.length === 0 || (format !== undefined && !FORMATS.includes(format))) {
  console.error(
    `Usage: pnpm inspect <files…> [--format ${FORMATS.join('|')}] [--preset <id>] [--account <number>] [--currency <code>] [--json]`
  )
  process.exit(1)
}

let ids = [...CSV_PRESETS, ...MT940_PRESETS].map((preset) => preset.id)
if (values.preset !== undefined && !ids.includes(values.preset)) {
  console.error(`Unknown preset "${values.preset}", expected one of: ${ids.join(', ')}`)
  process.exit(1)
}

let results: ({ file: string } & Result)[] = []

for (let file of positionals) {
  try {
    // pnpm runs scripts from the root of the package, `INIT_CWD` is where the command was executed
    let bytes = readFileSync(path.resolve(process.env.INIT_CWD ?? '.', file))
    results.push({ file, ...detect(path.basename(file), csv.decode(bytes)) })
  } catch (error) {
    process.exitCode = 1
    console.error(`${bad('✗')} ${bold(file)}\n  ${bad(message(error).replaceAll('\n', '\n  '))}\n`)
  }
}

if (values.json) {
  console.log(
    JSON.stringify(
      results.map(({ statements, ...result }) => ({
        ...result,
        // `parsed` already has what `source` holds
        statements: typeof statements === 'string' ? statements : statements.map(withoutSource),
      })),
      null,
      2
    )
  )
} else {
  for (let { file, ...result } of results) {
    console.log(`${good('✓')} ${bold(file)}`)
    print(resultNodes(result))
    console.log()
  }
}

function detect(name: string, text: string): Result {
  let mt940Preset = MT940_PRESETS.find(({ id }) => id === values.preset)
  if (mt940Preset) return readMT940(text, mt940Preset)
  let csvPreset = CSV_PRESETS.find(({ id }) => id === values.preset)
  if (csvPreset) return readCsv(name, text, csvPreset)

  // A forced format throws its own error
  if (format === 'mt940') return readMT940(text, undefined)
  if (format === 'coda') return readCoda(text)
  if (format === 'camt') return readCamt(text)
  if (format === 'csv') return readCsv(name, text, undefined)

  if (mt940.sniff(text)) return readMT940(text, undefined)

  // Every format that isn't the file's throws, so their errors say why nothing matched
  let errors = ['mt940: no :20: line followed by a :60F: or :60M: line']
  for (let [candidate, read] of [
    ['coda', readCoda],
    ['camt', readCamt],
    ['csv', (text: string) => readCsv(name, text, undefined)],
  ] as const) {
    try {
      return read(text)
    } catch (error) {
      errors.push(`${candidate}: ${message(error)}`)
    }
  }
  throw new Error(`Not a format that can be read:\n${errors.join('\n')}`)
}

// Until coda has `sniff`, a file is CODA when the parser reads it
function readCoda(text: string): Result {
  return {
    format: 'coda',
    preset: null,
    confidence: 'likely',
    reasons: ['the CODA parser read it, without shared statements to check the balances'],
    problems: [],
    parsed: coda.parse(text),
    statements: 'coda has no toStatements yet',
  }
}

// Until camt has `sniff`, a file is CAMT when the parser reads it
function readCamt(text: string): Result {
  let parsed = camt.parse(text)
  let statements = camt.toStatements(parsed)
  return {
    format: 'camt',
    preset: null,
    ...checked(statements, 'likely', ['the CAMT parser read it']),
    parsed,
    statements,
  }
}

function readMT940(text: string, forced: (typeof MT940_PRESETS)[number] | undefined): Result {
  // The sender's BIC is in front of the first message: in the SWIFT envelope, or in bunq's header
  // lines. Revolut writes neither, so it needs `--preset`.
  let start = text.indexOf(':20:')
  let head = text.slice(0, start === -1 ? 0 : start)
  let preset =
    forced ?? MT940_PRESETS.find(({ bank }) => bank.bic.some((bic) => head.includes(bic)))

  if (preset === undefined) {
    let parsed = mt940.parse(text)
    let statements = mt940.toStatements(parsed)
    return {
      format: 'mt940',
      preset: null,
      ...checked(statements, 'likely', ['sniff found MT940, no preset matched its sender']),
      parsed,
      statements,
    }
  }

  let { parsed, statements } = preset.read(text)
  return {
    format: 'mt940',
    preset: { id: preset.id, bank: preset.bank.name },
    ...checked(
      statements,
      'likely',
      forced ? ['--preset'] : [`sniff found MT940, sent by ${preset.bank.name}`]
    ),
    parsed,
    statements,
  }
}

function readCsv(name: string, text: string, forced: Preset | undefined): Result {
  let matches = forced
    ? [{ preset: forced, table: csv.parse(text, forced.options), filename: false }]
    : CSV_PRESETS.flatMap((preset) => {
        let table: csv.Table
        try {
          table = csv.parse(text, preset.options)
        } catch {
          return []
        }
        if (!preset.match.headers.some((header) => sameCells(header, table.header))) return []
        let { filename } = preset.match
        return [
          { preset, table, filename: filename !== undefined && matchesFilename(filename, name) },
        ]
      })

  // Banks that share a header, such as BNP Paribas Fortis and Fintro, differ in their file names
  matches.sort((a, z) => Number(z.filename) - Number(a.filename))

  let options = { account: values.account, currency: values.currency }
  let [best, ...others] = matches
  if (best) {
    let reasons = [
      forced ? '--preset' : best.filename ? 'its header and file name match' : 'its header matches',
      ...others.map(({ preset }) => `${preset.id} matches as well`),
    ]
    return {
      format: 'csv',
      preset: { id: best.preset.id, bank: best.preset.bank.name },
      confidence: 'likely',
      reasons,
      problems: [],
      parsed: best.table,
      statements: statementsOrError(() => csv.toStatements(best.table, options)),
    }
  }

  let guess = csv.guess(text)
  let table = csv.parse(text, guess.options)
  return {
    format: 'csv',
    preset: null,
    confidence: 'guess',
    reasons: [
      'no preset matched its header, so guess inferred the columns',
      ...guess.assumed.map((setting) => `assumed the Belgian ${setting} format`),
      `options ${JSON.stringify(guess.options)}`,
    ],
    problems: [],
    parsed: table,
    statements: statementsOrError(() => csv.toStatements(table, options)),
  }
}

function sameCells(a: string[], b: string[]) {
  return a.length === b.length && a.every((cell, i) => cell === b[i])
}

function statementsOrError(map: () => Statement[]) {
  try {
    return map()
  } catch (error) {
    return `${message(error)}, pass --account or --currency`
  }
}

// `verified` when every statement has both balances and its transactions add up to them. The
// parsers throw on a file that doesn't add up where its format says it must, which CAMT doesn't.
function checked(
  statements: Statement[],
  otherwise: Result['confidence'],
  reasons: string[]
): Pick<Result, 'confidence' | 'reasons' | 'problems'> {
  let problems: string[] = []
  let complete = statements.length > 0
  for (let [i, statement] of statements.entries()) {
    let { opening_balance: opening, closing_balance: closing } = statement
    if (opening === null || closing === null) {
      complete = false
      continue
    }
    let expected = statement.transactions.reduce(
      (total, { amount }) => total + amount,
      opening.amount
    )
    if (expected !== closing.amount) {
      problems.push(
        `statement ${i + 1} doesn't add up: the opening balance and the transactions make ${decimal(expected)}, the closing balance is ${decimal(closing.amount)}`
      )
    }
  }

  if (problems.length > 0) return { confidence: otherwise, reasons, problems }
  if (!complete) {
    return { confidence: otherwise, reasons: [...reasons, 'no balances to check'], problems }
  }
  return { confidence: 'verified', reasons: [...reasons, 'the balances add up'], problems }
}

function message(error: unknown) {
  return error instanceof Error ? error.message : `${error}`
}

function withoutSource({ source, transactions, ...statement }: Statement) {
  function strip({ source, details, ...transaction }: Transaction): object {
    return { ...transaction, details: details.map(strip) }
  }
  return { ...statement, transactions: transactions.map(strip) }
}

function print(nodes: Node[], prefix = '') {
  for (let [i, node] of nodes.entries()) {
    let last = i === nodes.length - 1
    console.log(`${dim(prefix + (last ? '└─ ' : '├─ '))}${node.label}`)
    print(node.children ?? [], prefix + (last ? '   ' : '│  '))
  }
}

function join(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join('  ')
}

// Amounts are in thousandths
function decimal(value: number) {
  return (value / 1_000).toLocaleString('en', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 3,
  })
}

function amount(value: number) {
  let formatted = decimal(value)
  return value < 0 ? bad(formatted) : good(`+${formatted}`)
}

function resultNodes({
  format,
  preset,
  confidence,
  reasons,
  problems,
  parsed,
  statements,
}: Result): Node[] {
  let color = { verified: good, likely: warn, guess: bad }[confidence]
  return [
    { label: join(dim('format'), bold(format)) },
    {
      label: join(dim('preset'), preset ? `${preset.bank} ${dim(`(${preset.id})`)}` : dim('none')),
    },
    {
      label: join(dim('confidence'), color(confidence)),
      children: [
        ...reasons.map((reason) => ({ label: dim(reason) })),
        ...problems.map((problem) => ({ label: bad(problem) })),
      ],
    },
    {
      label: join(dim('parsed'), dim(preset ? `by ${preset.id}` : `by the ${format} parser`)),
      children: valueNodes(parsed),
    },
    typeof statements === 'string'
      ? { label: join(dim('statements'), warn(statements)) }
      : {
          label: join(dim('statements'), dim(`${statements.length}`)),
          children: statements.map(statementNode),
        },
  ]
}

// The parser's own result, whatever its shape. Numbers in fields named like amounts are thousandths.
function valueNodes(value: unknown): Node[] {
  if (Array.isArray(value)) {
    return value.map((item, i) => fieldNode(`${i + 1}`, item)).filter((node) => node !== null)
  }
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value)
      .map(([key, item]) => fieldNode(key, item))
      .filter((node) => node !== null)
  }
  return [{ label: `${value}` }]
}

function fieldNode(key: string, value: unknown): Node | null {
  if (value === null || value === undefined || value === '') return null
  if (Array.isArray(value) && value.length === 0) return null

  if (typeof value === 'number' && isAmountField(key))
    return { label: join(dim(key), decimal(value)) }
  if (isAmount(value)) return { label: join(dim(key), decimal(value.value), value.currency) }
  if (Array.isArray(value) && value.every((item) => typeof item !== 'object' || item === null)) {
    return { label: join(dim(key), value.map((item) => JSON.stringify(item)).join(', ')) }
  }
  if (typeof value === 'object') {
    let children = valueNodes(value)
    return children.length === 0 ? null : { label: dim(key), children }
  }
  return { label: join(dim(key), `${value}`.replaceAll('\n', ', ')) }
}

function isAmountField(key: string) {
  return (
    ['amount', 'balance', 'sum', 'total'].includes(key) ||
    key.endsWith('_amount') ||
    key.endsWith('_balance')
  )
}

// CAMT's amounts, which carry their currency
function isAmount(value: unknown): value is { value: number; currency: string } {
  if (typeof value !== 'object' || value === null) return false
  let keys = Object.keys(value)
  return (
    keys.length === 2 &&
    'value' in value &&
    typeof value.value === 'number' &&
    'currency' in value &&
    typeof value.currency === 'string'
  )
}

function statementNode(statement: Statement): Node {
  let { account } = statement
  return {
    label: join(
      bold(account.iban ?? account.number),
      account.currency,
      account.bic && dim(account.bic),
      statement.sequence && dim(`sequence ${statement.sequence}`),
      statement.created_at && dim(`created ${statement.created_at}`)
    ),
    children: [
      balanceNode('Opening balance', statement.opening_balance),
      ...statement.transactions.map(transactionNode),
      balanceNode('Closing balance', statement.closing_balance),
    ],
  }
}

function balanceNode(name: string, balance: Balance | null): Node {
  if (balance === null) return { label: join(name, dim('none')) }
  return { label: join(name, amount(balance.amount), balance.currency, dim(balance.date)) }
}

function transactionNode(transaction: Transaction): Node {
  let { counterparty, code } = transaction
  let account = counterparty.account
  let fields: [string, string | null][] = [
    ['value date', transaction.value_date],
    [
      'counterparty',
      join(counterparty.name, account && (account.iban ?? account.number), account?.bic) || null,
    ],
    [
      'address',
      counterparty.address && join(...counterparty.address.lines, counterparty.address.country),
    ],
    ['ultimate', counterparty.ultimate],
    ['communication', transaction.communication && communication(transaction.communication)],
    ['iso code', code.iso && `${code.iso.domain}/${code.iso.family}/${code.iso.subfamily}`],
    ['code', code.proprietary && join(code.proprietary.issuer, code.proprietary.code)],
    ['bank reference', transaction.bank_reference],
    ['end to end id', transaction.end_to_end_id],
    ['mandate id', transaction.mandate_id],
    ['creditor id', transaction.creditor_id],
    ['purpose', transaction.purpose],
    ['category purpose', transaction.category_purpose],
    ['return', transaction.return && join(transaction.return.type, transaction.return.reason)],
    [
      'instructed amount',
      transaction.instructed_amount &&
        join(
          decimal(transaction.instructed_amount.amount),
          transaction.instructed_amount.currency,
          transaction.instructed_amount.rate !== null &&
            `rate ${transaction.instructed_amount.rate}`
        ),
    ],
  ]

  return {
    label: join(
      amount(transaction.amount),
      transaction.currency,
      dim(transaction.booking_date ?? 'no booking date'),
      transaction.status === 'pending' && warn('pending')
    ),
    children: [
      ...fields.flatMap(([name, value]) =>
        value === null ? [] : [{ label: join(dim(name), value) }]
      ),
      ...transaction.details.map(transactionNode),
    ],
  }
}

function communication(communication: Communication) {
  switch (communication.type) {
    case 'unstructured':
      return communication.value === '' ? dim('""') : communication.value.replaceAll('\n', ', ')
    case 'structured':
      return `${communication.reference} ${dim(`(${communication.scheme})`)}`
    case 'unknown':
      return `${bad('unknown')} ${communication.value}`
    default: {
      communication satisfies never
      throw new Error(`Unexpected communication: ${communication}`)
    }
  }
}
