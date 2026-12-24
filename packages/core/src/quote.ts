// An error quotes the zone it couldn't read, so someone can fix the file. A zone can be a whole
// `:86:` with thousands of lines of someone's payments, so the quote is cut to its start, which is
// enough to find it in the file.
//
// E.g.: `quote('/NAME/Jan Peeters/REMI/Invoice 2025-001 for December')` is
// `'"/NAME/Jan Peeters/REMI/Invoice 2025-001 …"'`
export function quote(value: string) {
  return JSON.stringify(value.length > MAX_LENGTH ? `${value.slice(0, MAX_LENGTH)}…` : value)
}

const MAX_LENGTH = 40
