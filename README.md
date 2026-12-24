# CODA (`.cod`) parser

Parses Belgian bank statements in the [CODA 2.7](./resources/standard-coda-2.7-en.pdf) format.

```ts
import { parse } from 'coda-parser'

// A file can contain multiple statements
for (let statement of parse(contents)) {
  console.log(statement.account.number, statement.balance.new?.balance)

  for (let movement of statement.movements) {
    console.log(movement.amount, movement.counterparty.name)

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
