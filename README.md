# CODA (`.cod`) parser

Parses Belgian bank statements in the [CODA 2.7](./resources/standard-coda-2.7-en.pdf) format.

```ts
import { parse } from 'coda-parser'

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

### Amounts

Amounts are whole numbers in thousandths, because CODA uses 3 decimals. This way you can add and compare them without rounding errors. Divide by 1000 to display them:

```ts
movement.amount // -9680
movement.amount / 1000 // -9.68
```

Rates, percentages and quantities are regular decimal numbers. The only exception is the `coupon_amount` in the structured communication `011`, which has 6 decimals and is a decimal number as well.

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
