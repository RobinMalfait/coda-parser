import {
  isDigit,
  isUpperLetter,
  isWhitespace,
  LOWER_A,
  LOWER_Z,
  LOWERCASE_BIT,
  UPPER_A,
  UPPER_F,
  UPPER_R,
  ZERO,
} from './chars.ts'

// E.g.: `normalizeIban('be68 5390 0754 7034')` is `'BE68539007547034'`
export function normalizeIban(value: string) {
  let result = ''
  for (let i = 0; i < value.length; i++) {
    let char = value.charCodeAt(i)
    if (isWhitespace(char)) continue
    result +=
      char >= LOWER_A && char <= LOWER_Z ? String.fromCharCode(char ^ LOWERCASE_BIT) : value[i]
  }
  return result
}

// ISO 13616: a country code, 2 check digits and at most 30 letters or digits. The length per country
// isn't checked, so an IBAN of a country that doesn't exist with valid check digits passes.
export function isValidIban(value: string) {
  return (
    isUpperLetter(value.charCodeAt(0)) &&
    isUpperLetter(value.charCodeAt(1)) &&
    isCheckedReference(value, 30)
  )
}

// ISO 11649 structured creditor reference: `RF`, 2 check digits and at most 21 letters or digits
//
// E.g.: `isValidCreditorReference('RF18539007547034')` is `true`
export function isValidCreditorReference(value: string) {
  return (
    value.charCodeAt(0) === UPPER_R &&
    value.charCodeAt(1) === UPPER_F &&
    isCheckedReference(value, 21)
  )
}

// After the 2 letters: 2 check digits, then 1 to `maxLength` upper case letters or digits, which pass
// ISO 7064 MOD 97-10 with the first 4 characters moved to the end
function isCheckedReference(value: string, maxLength: number) {
  if (value.length < 5 || value.length > 4 + maxLength) return false
  if (!isDigit(value.charCodeAt(2)) || !isDigit(value.charCodeAt(3))) return false

  // The check digits are 98 minus the remainder of the value with `00` as its check digits, so
  // they're 02 to 98. `00`, `01` and `99` pass the check below as well, just like `97`, `98` and `02`.
  let check = (value.charCodeAt(2) - ZERO) * 10 + (value.charCodeAt(3) - ZERO)
  if (check < 2 || check > 98) return false

  // ISO 7064 MOD 97-10: with every letter written as a number (A = 10, …, Z = 35), the value read as
  // one number leaves 1 when divided by 97. It's computed one character at a time, because the number
  // is far too large for a `number`.
  let remainder = 0
  for (let n = 0; n < value.length; n++) {
    let char = value.charCodeAt((n + 4) % value.length)
    if (isDigit(char)) {
      remainder = (remainder * 10 + (char - ZERO)) % 97
    } else if (isUpperLetter(char)) {
      remainder = (remainder * 100 + (char - UPPER_A + 10)) % 97
    } else {
      return false
    }
  }
  return remainder === 1
}
