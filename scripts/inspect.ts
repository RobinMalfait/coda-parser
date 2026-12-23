// Parse real files, and show what is inside
//
// pnpm inspect <files…>          Show a tree
// pnpm inspect <files…> --json   Show the parsed result as JSON

import { readFileSync } from 'fs'
import path from 'path'
import { parseArgs, styleText } from 'util'
import { parse, type Communication, type Movement, type Statement } from '../src/index.ts'

// The amounts in structured communications, every other number can be shown as-is
const AMOUNTS = new Set([
  'amount',
  'amount_of_interest',
  'basic_amount',
  'denomination',
  'deposit_amount',
  'equivalent_currency_account',
  'equivalent_eur',
  'foreign_tax_rate',
  'gross_amount_currency_account',
  'gross_amount_original_currency',
  'new_balance',
  'nominal_value',
  'old_balance',
  'original_amount',
  'original_amount_customer',
  'total',
  'unit_price',
])

type Node = { label: string; children?: Node[] }

let dim = (text: string) => styleText('dim', text)
let bold = (text: string) => styleText('bold', text)
let good = (text: string) => styleText('green', text)
let bad = (text: string) => styleText('red', text)

let { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { json: { type: 'boolean', default: false } },
})

if (positionals.length === 0) {
  console.error('Usage: pnpm inspect <files…> [--json]')
  process.exit(1)
}

let results: { file: string; statements: Statement[] }[] = []

for (let file of positionals) {
  try {
    // pnpm runs scripts from the root of the package, `INIT_CWD` is where the command was executed
    let bytes = readFileSync(path.resolve(process.env.INIT_CWD ?? '.', file))
    results.push({ file, statements: parse(decode(bytes)) })
  } catch (error) {
    process.exitCode = 1
    console.error(
      `${bad('✗')} ${bold(file)}\n  ${bad(error instanceof Error ? error.message : `${error}`)}\n`
    )
  }
}

if (values.json) {
  console.log(JSON.stringify(results, null, 2))
} else {
  for (let { file, statements } of results) {
    let count = `${statements.length} ${statements.length === 1 ? 'statement' : 'statements'}`
    console.log(`${good('✓')} ${bold(file)} ${dim(`(${count})`)}`)
    print(statements.map(statementNode))
    console.log()
  }
}

// Not every bank uses UTF-8
function decode(bytes: Uint8Array) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('windows-1252').decode(bytes)
  }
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

function date(value: Date | null) {
  return value?.toISOString().slice(0, 10) ?? 'unknown date'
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

function statementNode({ account, balance, ...statement }: Statement): Node {
  let children: Node[] = [
    { label: join('Old balance', amount(balance.old.balance), dim(date(balance.old.date))) },
    ...statement.movements.map(movementNode),
  ]

  if (balance.new === null) {
    children.push({ label: join('New balance', dim('none')) })
  } else {
    let total = statement.movements.reduce((total, movement) => total + movement.amount, 0)
    let difference = balance.new.balance - balance.old.balance - total

    children.push({
      label: join(
        'New balance',
        amount(balance.new.balance),
        dim(date(balance.new.date)),
        difference === 0
          ? good('✓ matches the movements')
          : bad(`✗ off by ${decimal(difference)} compared to the movements`)
      ),
    })
  }

  for (let { text } of statement.free_communications) {
    children.push({ label: join('Message', text) })
  }

  return {
    label: join(
      bold(date(statement.header.date)),
      account.number,
      account.currency,
      account.name !== '' && dim(account.name)
    ),
    children,
  }
}

function movementNode(movement: Movement): Node {
  let { transaction_code: code, counterparty } = movement

  return {
    label: join(
      dim(`${movement.sequence}.${movement.detail_sequence}`),
      amount(movement.amount),
      dim(date(movement.value_date ?? movement.entry_date)),
      `${code.family_description} › ${code.transaction_description}`
    ),
    children: [
      ...(counterparty.name !== '' || counterparty.account.number !== ''
        ? [{ label: join(dim('counterparty'), counterparty.name, counterparty.account.number) }]
        : []),
      ...communicationNodes('communication', movement.communication),
      ...movement.information.flatMap((information) =>
        communicationNodes('information', information.communication)
      ),
      ...movement.details.map(movementNode),
    ],
  }
}

function communicationNodes(name: string, communication: Communication): Node[] {
  switch (communication.type) {
    case 'unstructured': {
      if (communication.value === '') return []
      return [{ label: join(dim(name), communication.value) }]
    }

    case 'structured': {
      let { type, code, code_description, ...fields } = communication
      return [
        {
          label: join(dim(name), `${code_description} ${dim(`(${code})`)}`),
          children: fieldNodes(fields),
        },
      ]
    }

    case 'unknown': {
      return [
        { label: join(dim(name), bad(`unknown type ${communication.code}`), communication.value) },
      ]
    }

    default: {
      communication satisfies never
      return []
    }
  }
}

function fieldNodes(fields: object): Node[] {
  return Object.entries(fields).flatMap(([key, value]): Node[] => {
    if (value === null || value === '') return []
    if (value instanceof Date) return [{ label: join(dim(key), date(value)) }]
    if (AMOUNTS.has(key)) return [{ label: join(dim(key), decimal(value)) }]
    if (typeof value === 'object') return [{ label: dim(key), children: fieldNodes(value) }]
    return [{ label: join(dim(key), `${value}`.replaceAll('\n', ', ')) }]
  })
}
