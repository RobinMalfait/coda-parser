# Bank statement core

The types and helpers that every parser in this repository shares. Not published yet.

```ts
import { parseDate, parseDecimalAmount, isValidIban } from '@robinmalfait/bank-statement-core'
import { parseStructuredCommunication } from '@robinmalfait/bank-statement-core/be'

parseDecimalAmount('-1.234,56', { decimal: ',' }) // -1234560, in thousandths
parseDate('3/01/2026', { order: 'DMY', separator: '/' }) // '2026-01-03'
isValidIban('BE68539007547034') // true
parseStructuredCommunication('+++111/0509/40656+++') // '111050940656'
```

Every format parser maps its result to `Statement` and `Transaction`. A field means the same thing in
every format, and is `null` when the file doesn't carry it. What a format has beyond these is in
`source`, typed by that format's parser.

What's specific to one country goes in a subpath of its own, such as `/be` for Belgium.
