// Small readers that the presets share. They read single values character by character, instead of
// with regular expressions.

export function consistsOf(value: string, accepts: (code: number) => boolean) {
  for (let i = 0; i < value.length; i++) {
    if (!accepts(value.charCodeAt(i))) return false
  }
  return true
}

export function isDigit(code: number) {
  return code >= ZERO && code <= NINE
}

export function isUppercase(code: number) {
  return code >= UPPERCASE_A && code <= UPPERCASE_Z
}

export function isAlphanumeric(code: number) {
  return isDigit(code) || isUppercase(code)
}

// An ISO 4217 currency code, e.g. `EUR`
export function isCurrency(value: string) {
  return value.length === 3 && consistsOf(value, isUppercase)
}

// The digits before and after the decimal separator, e.g. `17.98` is `['17', '98']`, or `null` when
// either part is empty or isn't digits
export function splitDecimal(value: string, separator: '.' | ',') {
  let index = value.indexOf(separator)
  let integers = value.slice(0, index)
  let decimals = value.slice(index + 1)
  if (
    index === -1 ||
    integers === '' ||
    decimals === '' ||
    !consistsOf(integers, isDigit) ||
    !consistsOf(decimals, isDigit)
  ) {
    return null
  }
  return [integers, decimals] as const
}

// Sets `values` on `target`, which the caller just created and owns. `Object.assign` would type a
// property it replaces as both the old and the new type.
export function update<T extends object, U extends object>(target: T, values: U) {
  return Object.assign(target, values) as Omit<T, keyof U> & U
}

// The MT940 parser also reads MT 942 interim transaction reports. These banks aren't known to export
// them, so what their presets know about the layout of a statement may not hold for a report.
export function onlyStatements<M extends { type: 'statement' | 'report' }>(messages: M[]) {
  return messages.map((message, i) => {
    if (message.type !== 'statement') {
      throw new Error(`Expected an MT 940 statement, got an MT 942 report in statement ${i + 1}`)
    }
    return message as Extract<M, { type: 'statement' }>
  })
}

const ZERO = 0x30
const NINE = 0x39
const UPPERCASE_A = 0x41
const UPPERCASE_Z = 0x5a
