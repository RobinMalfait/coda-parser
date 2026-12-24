import { ASTERISK, isDigit, PLUS, SLASH } from './chars.ts'

// Belgian structured communication ("gestructureerde mededeling", OGM-VCS): 10 digits followed by
// 2 check digits, the first 10 digits modulo 97, or 97 when that is 0. Written as
// `+++123/4567/89002+++`, with `***` instead of `+++`, or as the 12 digits alone.
//
// Returns the 12 digits, or `null` when the value isn't a valid structured communication.
//
// E.g.: `parseStructuredCommunication('+++111/0509/40656+++')` is `'111050940656'`
export function parseStructuredCommunication(value: string) {
  let input = value.trim()
  let start = 0
  let end = input.length

  // The same 3 characters on both sides, or none at all
  let delimiter = input.charCodeAt(0)
  if (delimiter === PLUS || delimiter === ASTERISK) {
    for (let i = 0; i < 3; i++) {
      if (input.charCodeAt(i) !== delimiter || input.charCodeAt(end - 1 - i) !== delimiter) {
        return null
      }
    }
    start = 3
    end -= 3
  }

  // The slashes are optional, but only after the 3rd and the 7th digit
  let digits = ''
  for (let i = start; i < end; i++) {
    let char = input.charCodeAt(i)
    if (isDigit(char)) {
      digits += input[i]
    } else if (
      char === SLASH &&
      (digits.length === 3 || digits.length === 7) &&
      input.charCodeAt(i - 1) !== SLASH
    ) {
      continue
    } else {
      return null
    }
  }
  if (digits.length !== 12) return null

  let check = Number(digits.slice(0, 10)) % 97 || 97
  return Number(digits.slice(10)) === check ? digits : null
}

// E.g.: `formatStructuredCommunication('111050940656')` is `'+++111/0509/40656+++'`
export function formatStructuredCommunication(digits: string) {
  if (parseStructuredCommunication(digits) !== digits) {
    throw new Error(`Expected a structured communication, got "${digits}"`)
  }
  return `+++${digits.slice(0, 3)}/${digits.slice(3, 7)}/${digits.slice(7)}+++`
}
