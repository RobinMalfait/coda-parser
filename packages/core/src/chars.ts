export const TAB = 0x09
export const LINE_BREAK = 0x0a
export const CARRIAGE_RETURN = 0x0d
export const SPACE = 0x20
export const ASTERISK = 0x2a
export const PLUS = 0x2b
export const COMMA = 0x2c
export const DASH = 0x2d
export const DOT = 0x2e
export const SLASH = 0x2f
export const ZERO = 0x30
export const NINE = 0x39
export const UPPER_A = 0x41
export const UPPER_F = 0x46
export const UPPER_R = 0x52
export const UPPER_Z = 0x5a
export const LOWER_A = 0x61
export const LOWER_Z = 0x7a
export const NO_BREAK_SPACE = 0xa0
export const NARROW_NO_BREAK_SPACE = 0x202f
export const LOWERCASE_BIT = 0x20

export function isDigit(char: number) {
  return char >= ZERO && char <= NINE
}

export function isUpperLetter(char: number) {
  return char >= UPPER_A && char <= UPPER_Z
}

export function isWhitespace(char: number) {
  return (
    char === SPACE ||
    char === TAB ||
    char === LINE_BREAK ||
    char === CARRIAGE_RETURN ||
    char === NO_BREAK_SPACE ||
    char === NARROW_NO_BREAK_SPACE
  )
}
