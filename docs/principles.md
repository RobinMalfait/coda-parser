# Engineering principles

People book their accounts with what these parsers return: a silent bug here is a wrong balance
sheet. A parser that throws is better than one that guesses.

## 1. Keep it stupid simple

- Solve today's problem. No speculative features, options or extension points "for later".
- No abstraction until it earns its keep. Duplicating three lines is cheaper than the wrong
  abstraction.
- A new package is a new format, or code that two packages share. Code moves to `core` once a second
  package needs it, not before.
- Don't add a dependency for something trivial. Do add one for something hard. Stable releases only.
  The parsers run in every browser and server, so they don't depend on Node or DOM APIs.

## 2. Comments explain _why_, nothing else

A comment that describes _what_ the code does is a second copy of the code that nobody tests, and it
will drift out of sync. Better names and types instead. Only write a comment when the reason behind
the code is important and can't be read from the code itself:

```ts
// ❌ Describes the code.
// Pad the line to 128 characters.

// ✅ Explains a decision you would otherwise undo.
// Some tools strip trailing whitespace, but every record is 128 characters long
```

A parser does quote its specification next to the zone it reads: the record, the positions and what
the specification says the values mean. That's the source you check the code against, so it's a
reference rather than a copy of the code:

```ts
// Old balance sign:
//
// 0 = credit
// 1 = debit
```

Code that implements a known algorithm names it, and the standard it comes from, so it can be looked
up instead of worked out from the code:

```ts
// ISO 7064 MOD 97-10: with every letter written as a number (A = 10, …, Z = 35), the IBAN read as
// one number leaves 1 when divided by 97.
```

## 3. Make invalid states unrepresentable

- Model data with **discriminated unions**, not bags of optional fields. A communication is
  `unstructured`, `structured` or `unknown`, and each one carries exactly the fields that belong to
  it.
- Switches over a finite set of our own values are **exhaustive**:

  ```ts
  default: {
    communication satisfies never
    throw new Error(`Unexpected communication: ${communication}`)
  }
  ```

- Switches over what's in a file can't be exhaustive, because a file can contain anything. They
  throw on what the specification doesn't allow, with the line or element where it is.

## 4. Parse, don't validate

A file is the only thing that enters these packages. Each parser reads it once, into values that are
valid by construction: an amount is a whole number, a date is a real calendar date, an IBAN passed
its check. Nothing after the parser checks them again.

The parsers are written by hand instead of with a schema library, because they follow a
specification's exact positions and codes, and they have to stay fast and free of dependencies.

## 5. Money is never a float

Amounts are whole numbers in thousandths, as a `number`, together with their currency. See
[architecture](./architecture.md#amounts).

## 6. Time is explicit

- Distinguish **calendar dates** (a booking date, a value date: no time, no timezone) from
  **instants** (when a file was created, with its offset). Don't use a `Date` at midnight to mean "a
  day": it ends up on another day in another timezone.
- Dates are ISO strings, `'2026-12-24'`. A time without a timezone, as CODA writes them, stays
  `'2026-12-24T10:30'`, without one made up.

## 7. Tests prove behavior

- Parsers get property-based tests with [fast-check](https://fast-check.dev): "every field that's
  written is parsed exactly once" is worth more than ten examples.
- A test never works out its expected value the way the code does: a copy of a wrong algorithm
  agrees with it. Take expected values from outside, such as the specification's positions and
  examples or real files, and state properties every right answer has:

  ```ts
  // ❌ Reads the zone at the parser's own offsets.
  let amount = line.slice(32, 47)

  // ✅ Writes the record from the 1-based positions in the specification.
  record({ 1: '2', 2: '1', 3: '0001', 7: '0000', 32: '0', 33: '000000000009680', … })
  ```

- Broken files fail loudly: random input either parses or throws our error with a position, never a
  `TypeError`, a hang, or a silently wrong amount.
- Each test must make sense in isolation. No `beforeEach`/`afterEach`, avoid mocks.
- Bug fixes start with a failing regression test, linked to the issue if there is one. Never link a
  pull request from a test.
- Parsers have benchmarks with [mitata](https://github.com/evanwashere/mitata), on real samples and on
  a year of statements. A change that makes them slower says why.

## 8. Data stays with its owner

- The packages never log, send or store anything. What a file contains goes back to whoever called
  them, and nowhere else.
- An error quotes the zone it couldn't read, because that's what someone needs to fix the file. An
  app that logs errors should know that this is financial data.
- Never commit a real export. Sample files from real banks go through the anonymize script first,
  which replaces names, account numbers and communications with fake ones that still pass their
  checks.

## 9. Output is data, not text

The packages return codes and values, not sentences. The descriptions of codes, such as CODA's
transaction types, are in English as the specification's English version has them, and an app
translates by code. Detection reads the column names banks use in Dutch, French, English and German.
