// Detect the format and the bank of real files, and show what is inside
//
// pnpm inspect <files…>                      Detect the format and the bank
// pnpm inspect <files…> --format csv         Only read the files as coda, camt, mt940 or csv
// pnpm inspect <files…> --preset be/kbc/csv  Read the files with one preset
// pnpm inspect <files…> --account BE…        The account, for CSV exports without an account column
// pnpm inspect <files…> --currency EUR       The currency, for CSV exports without a currency column
// pnpm inspect <files…> --sniff              Only the format, the accounts and how many statements there are
// pnpm inspect <files…> --json               Show the result as JSON
//
// `read` in bank-statements doesn't exist yet, so this detects the format itself, the way the
// architecture describes detection.

import { readFileSync } from 'fs'
import path from 'path'
import { parseArgs, stripVTControlCharacters, styleText } from 'util'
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

// How far down a CSV preset's header can be. Belfius writes 12 lines of filters above it.
const HEADER_LINES = 50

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

type Node = { label: string; value?: string; children?: Node[] }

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
    sniff: { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
  },
})

let format = values.format as Format | undefined
if (positionals.length === 0 || (format !== undefined && !FORMATS.includes(format))) {
  console.error(
    `Usage: pnpm inspect <files…> [--format ${FORMATS.join('|')}] [--preset <id>] [--account <number>] [--currency <code>] [--sniff] [--json]`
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
    results.push({ file, ...detect(path.basename(file), decode(bytes)) })
  } catch (error) {
    process.exitCode = 1
    console.error(
      `${bad('✗')} ${bold(file)}\n  ${bad(escape(message(error)).replaceAll('\n', '\n  '))}\n`
    )
  }
}

if (values.json) {
  console.log(
    JSON.stringify(
      results.map(({ statements, parsed, ...result }) =>
        typeof statements === 'string'
          ? { ...result, ...(values.sniff ? {} : { parsed }), statements }
          : values.sniff
            ? { ...result, ...summary(statements) }
            : { ...result, parsed, statements: statements.map(withoutSource) }
      ),
      null,
      2
    )
  )
} else {
  for (let { file, ...result } of results) {
    console.log(`${good('✓')} ${bold(file)}`)
    print(resultNodes(escape(result)))
    console.log()
  }
}

// XML can be UTF-16, which its byte order mark says. The other formats are UTF-8 or Windows-1252.
function decode(bytes: Uint8Array) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes)
  return csv.decode(bytes)
}

// Text from the file is shown with its control characters escaped, so a description can't clear the
// terminal or style what comes after it, as `\x1b[2J` would
function escape<T>(value: T): T {
  if (typeof value === 'string') {
    return value.replace(
      /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g,
      (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
    ) as T
  }
  if (Array.isArray(value)) return value.map(escape) as T
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, escape(item)])) as T
  }
  return value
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
  if (coda.sniff(text)) return readCoda(text)
  if (camt.sniff(text)) return readCamt(text)

  try {
    return readCsv(name, text, undefined)
  } catch (error) {
    throw new Error(
      [
        'Not a format that can be read:',
        'mt940: no :20: line followed by a :60F:, :60M: or :34F: line',
        'coda: no header record 0 on the first line',
        'camt: no Document with a BkToCstmrStmt or BkToCstmrAcctRpt element',
        `csv: ${message(error)}`,
      ].join('\n')
    )
  }
}

function readCoda(text: string): Result {
  let parsed = coda.parse(text)
  let statements = coda.toStatements(parsed)
  return {
    format: 'coda',
    preset: null,
    ...checked(statements, 'likely', ['sniff found CODA']),
    parsed,
    statements,
  }
}

function readCamt(text: string): Result {
  let parsed = camt.parse(text)
  let statements = camt.toStatements(parsed)
  let found = parsed.type === 'statement' ? 'a camt.053 statement' : 'a camt.052 report'
  return {
    format: 'camt',
    preset: null,
    ...checked(statements, 'likely', [`sniff found ${found}`]),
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
      ...checked(
        statements,
        'likely',
        [`sniff found ${messageTypes(parsed)}, no preset matched its sender`],
        countsEveryEntry
      ),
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
      forced ? ['--preset'] : [`sniff found MT940, sent by ${preset.bank.name}`],
      countsEveryEntry
    ),
    parsed,
    statements,
  }
}

// MT940, MT942, or both when a file has statements and interim transaction reports
function messageTypes(messages: mt940.Message[]) {
  let types = new Set(messages.map(({ type }) => (type === 'statement' ? 'MT940' : 'MT942')))
  return [...types].sort().join(' and ')
}

// An MT 942 has no balances to check. The parser checked its :90D: and :90C: totals against its
// entries and floor limits, so when the totals count as many entries as the message has, every entry
// is in it.
function countsEveryEntry({ source }: Statement) {
  let message = source as mt940.Message
  if (message.type !== 'report') return false
  let { debit_entries: debits, credit_entries: credits, transactions } = message
  return debits !== null && credits !== null && debits.count + credits.count === transactions.length
}

function readCsv(name: string, text: string, forced: Preset | undefined): Result {
  let errors: string[] = []
  let matches = forced
    ? [{ preset: forced, table: csv.parse(text, forced.options), filename: false }]
    : CSV_PRESETS.flatMap((preset) => {
        // Only a preset whose header is in the file reads every row, and its errors are kept: a file
        // of a known bank that doesn't parse shouldn't be guessed instead
        if (!preset.match.headers.some((header) => hasHeader(text, header, preset))) return []
        let table: csv.Table
        try {
          table = csv.parse(text, preset.options)
        } catch (error) {
          errors.push(`${preset.id} matches the header, but: ${message(error)}`)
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

  if (errors.length > 0) throw new Error(errors.join('\n'))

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

// Whether one of the first lines is the header. Banks don't quote a delimiter or a line break in their
// header, so splitting the line is enough to tell, before `csv.parse` reads every row.
function hasHeader(text: string, header: string[], { options }: Preset) {
  let start = 0
  for (let n = 0; n < HEADER_LINES && start < text.length; n++) {
    let end = start
    while (end < text.length && text[end] !== '\n' && text[end] !== '\r') end++
    let cells = text
      .slice(start, end)
      .split(options.delimiter)
      .map((cell) => {
        let trimmed = cell.trim()
        return trimmed.startsWith('"') && trimmed.endsWith('"')
          ? trimmed.slice(1, -1).trim()
          : trimmed
      })
    if (sameCells(header, cells)) return true
    start = text[end] === '\r' && text[end + 1] === '\n' ? end + 2 : end + 1
  }
  return false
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

// `verified` when every statement has both balances and its transactions add up to them, or has no
// balances but totals that count every entry, as an MT 942 can. The parsers already throw on a file
// that doesn't add up, except where they can't check it, such as a CAMT statement of several pages or
// in several currencies.
function checked(
  statements: Statement[],
  otherwise: Result['confidence'],
  reasons: string[],
  countsEveryEntry: (statement: Statement) => boolean = () => false
): Pick<Result, 'confidence' | 'reasons' | 'problems'> {
  let problems: string[] = []
  let complete = statements.length > 0
  let checks = new Set<string>()
  for (let [i, statement] of statements.entries()) {
    let { opening_balance: opening, closing_balance: closing } = statement
    if (opening === null || closing === null) {
      if (countsEveryEntry(statement)) {
        checks.add('the :90D: and :90C: totals count every entry')
      } else {
        complete = false
      }
      continue
    }
    checks.add('the balances add up')

    // Amounts in different currencies can't be added up
    let currencies = new Set([
      opening.currency,
      closing.currency,
      ...statement.transactions.map(({ currency }) => currency),
    ])
    if (currencies.size > 1) {
      problems.push(
        `statement ${i + 1} can't be checked: its balances and transactions are in ${[...currencies].join(', ')}`
      )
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
  return { confidence: 'verified', reasons: [...reasons, ...checks], problems }
}

function message(error: unknown) {
  return error instanceof Error ? error.message : `${error}`
}

function summary(statements: Statement[]) {
  let accounts = new Map(statements.map(({ account }) => [JSON.stringify(account), account]))
  return {
    accounts: [...accounts.values()],
    statement_count: statements.length,
    transaction_count: statements.reduce(
      (total, { transactions }) => total + transactions.length,
      0
    ),
  }
}

// `parsed` already has what `source` holds
function withoutSource({ source, transactions, ...statement }: Statement) {
  function strip({ source, details, ...transaction }: Transaction): object {
    return { ...transaction, details: details.map(strip) }
  }
  return { ...statement, transactions: transactions.map(strip) }
}

// The values of siblings start in one column, so they read as a table
function print(nodes: Node[], prefix = '') {
  let width = Math.max(
    0,
    ...nodes.filter((node) => node.value !== undefined).map((node) => visible(node.label))
  )
  for (let [i, node] of nodes.entries()) {
    let last = i === nodes.length - 1
    let line =
      node.value === undefined
        ? node.label
        : `${node.label}${' '.repeat(width - visible(node.label) + 2)}${node.value}`
    console.log(`${dim(prefix + (last ? '└─ ' : '├─ '))}${line}`)
    print(node.children ?? [], prefix + (last ? '   ' : '│  '))
  }
}

function visible(text: string) {
  return stripVTControlCharacters(text).length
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
    { label: dim('format'), value: bold(format) },
    {
      label: dim('preset'),
      value: preset ? `${preset.bank} ${dim(`(${preset.id})`)}` : dim('none'),
    },
    {
      label: dim('confidence'),
      value: color(confidence),
      children: [
        ...reasons.map((reason) => ({ label: dim(reason) })),
        ...problems.map((problem) => ({ label: bad(problem) })),
      ],
    },
    !values.sniff && {
      label: dim('parsed'),
      value: dim(preset ? `by ${preset.id}` : `by the ${format} parser`),
      children: valueNodes(parsed),
    },
    ...(typeof statements === 'string'
      ? [{ label: dim('statements'), value: warn(statements) }]
      : values.sniff
        ? summaryNodes(summary(statements))
        : [
            {
              label: dim('statements'),
              value: dim(`${statements.length}`),
              children: statements.map(statementNode),
            },
          ]),
  ].filter((node) => node !== false)
}

function summaryNodes({
  accounts,
  statement_count,
  transaction_count,
}: ReturnType<typeof summary>): Node[] {
  return [
    {
      label: dim('accounts'),
      value: dim(`${accounts.length}`),
      children: accounts.map((account) => ({
        label: join(
          bold(account.iban ?? account.number),
          account.currency,
          account.bic && dim(account.bic)
        ),
      })),
    },
    { label: dim('statements'), value: `${statement_count}` },
    { label: dim('transactions'), value: `${transaction_count}` },
  ]
}

// The parser's own result, whatever its shape. Numbers in fields named like amounts are thousandths,
// like MT942's floor limits for debits and credits.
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
    return { label: dim(key), value: decimal(value) }
  if (isAmount(value)) return { label: dim(key), value: join(decimal(value.value), value.currency) }
  if (Array.isArray(value) && value.every((item) => typeof item !== 'object' || item === null)) {
    return { label: dim(key), value: value.map((item) => JSON.stringify(item)).join(', ') }
  }
  if (typeof value === 'object') {
    let children = valueNodes(value)
    return children.length === 0 ? null : { label: dim(key), children }
  }
  return { label: dim(key), value: `${value}`.replaceAll('\n', ', ') }
}

function isAmountField(key: string) {
  return (
    ['amount', 'balance', 'sum', 'total', 'debit', 'credit'].includes(key) ||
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
  if (balance === null) return { label: name, value: dim('none') }
  return { label: name, value: join(amount(balance.amount), balance.currency, dim(balance.date)) }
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
      dim(transaction.booking_date ?? 'no booking date')
    ),
    children: [
      ...fields.flatMap(([name, value]) => (value === null ? [] : [{ label: dim(name), value }])),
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
