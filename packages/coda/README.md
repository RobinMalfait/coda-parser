# CODA (`.cod`) parser

Parses Belgian bank statements in the [CODA 2.7](./resources/standard-coda-2.7-en.pdf) format.

```ts
import { parse } from '@robinmalfait/coda-parser'

// A file can contain multiple statements
for (let statement of parse(contents)) {
  console.log(statement.account.number, statement.balance.new?.balance)

  for (let movement of statement.movements) {
    console.log(movement.amount / 1000, movement.counterparty.name)

    // When a movement is a total, `details` contains the movements it consists of. Their amounts are
    // already included in `movement.amount`.
    console.log(movement.details)

    // Communications are `unstructured`, `structured` or `unknown`
    if (movement.communication.type === 'structured' && movement.communication.code === 127) {
      console.log(movement.communication.mandate_reference)
    }
  }
}
```

### Shared statements

`toStatements` maps parsed statements to the `Statement` and `Transaction` types of [`@robinmalfait/bank-statement-core`](https://github.com/RobinMalfait/bank-statements/tree/main/packages/core), which every parser in this repository returns. An app can then handle CODA, CAMT, MT940 and CSV files the same way:

```ts
import { parse, toStatements } from '@robinmalfait/coda-parser'

for (let statement of toStatements(parse(contents))) {
  statement.account.iban // 'BE68539007547034'

  for (let transaction of statement.transactions) {
    transaction.counterparty.account?.iban // 'NL91ABNA0417164300', or `null` when it isn't an IBAN
    transaction.communication // { type: 'structured', scheme: 'BE', reference: '111050940656' }
    transaction.source // the movement, with everything CODA has
  }
}
```

The movements become the transactions, because they add up to the new balance, and their details become each transaction's `details`. An IBAN, a structured communication and a creditor reference are only filled in when their check digits are valid. Everything else CODA has, such as a card payment or a securities transaction, stays in `source`.

`sniff` tells whether a text looks like a CODA file, without parsing it:

```ts
import { sniff } from '@robinmalfait/coda-parser'

sniff(contents) // true
```

### Dates

Dates are strings, because CODA doesn't specify a timezone. They are `null` when the date is unknown:

```ts
movement.value_date // '2025-12-24'
communication.date // '2025-12-24T10:30', e.g. for card payments
```

### Errors

`parse` throws when a file doesn't follow the specification, instead of returning incomplete or incorrect data. The error contains the line number:

```
Expected a number, got "00000000000X000" on line 3
```

This includes files that are incomplete: the number of records, the totals and the new balance have to match the movements.

### Browser

There are no dependencies on Node or the DOM, so this works in the browser as well:

```ts
let [file] = input.files
let statements = parse(await file.text())
```

### Amounts

Amounts are whole numbers in thousandths, because CODA uses 3 decimals. This way you can add and compare them without rounding errors. Divide by 1000 to display them:

```ts
movement.amount // -9680
movement.amount / 1000 // -9.68
```

Rates, percentages and quantities are regular decimal numbers. The only exception is the `coupon_amount` in the structured communication `011`, which has 6 decimals and is a decimal number as well.

### Creating a `.cod` file

`stringify` is the inverse of `parse`, it returns the contents of a `.cod` file:

```ts
import { parse, stringify } from '@robinmalfait/coda-parser'

let contents = stringify(parse(original))
```

The trailer record (number of records, totals and the multiple file code) is always calculated from the movements and the order of the statements. Values that don't fit in the file throw an error. The new balance is not, so it throws when you change the movements without updating the new balance.

The result contains the same data, but is not guaranteed to be identical to the original file: `parse` ignores padding, repeated spaces and empty records, so these can be different.

## Development

```sh
pnpm test
pnpm typecheck
pnpm bench

# Check what is inside real files
pnpm inspect path/to/file.cod path/to/other.cod
pnpm --silent inspect path/to/file.cod --json
```

## Inspiration / reference implementations:

- https://github.com/wimverstuyf/php-coda-parser
- https://github.com/bn3t/coda-rs
