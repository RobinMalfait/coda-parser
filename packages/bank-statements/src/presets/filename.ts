const HASH = 0x23
const DIGIT_0 = 0x30
const DIGIT_9 = 0x39

// A preset's file name pattern: `#` is any digit, and every other character is itself, such as
// `export_BE##############_########_####.csv` for KBC
export function matchesFilename(pattern: string, name: string) {
  if (pattern.length !== name.length) return false
  for (let i = 0; i < pattern.length; i++) {
    let expected = pattern.charCodeAt(i)
    let code = name.charCodeAt(i)
    if (expected === HASH ? code < DIGIT_0 || code > DIGIT_9 : code !== expected) return false
  }
  return true
}
