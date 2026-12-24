import { isDigit, ZERO } from './chars.ts'
import { quote } from './quote.ts'

// Dates don't have a timezone in statements, therefore they are strings instead of `Date`s, which could
// end up on a different day depending on the timezone.

// Returns `'YYYY-MM-DD'`, or throws when the date doesn't exist, e.g. the 30th of February
export function isoDate(year: number, month: number, day: number) {
  // Day 0 of the next month is the last day of this month. `Date.UTC` maps the years 0 to 99 to 1900
  // to 1999, so those are out of range as well.
  let lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    year < 1000 ||
    year > 9999 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > lastDay
  ) {
    throw new Error(`Expected a date, got year ${year}, month ${month} and day ${day}`)
  }

  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

export type DateFormat = {
  order: 'DMY' | 'MDY' | 'YMD'
  separator: '/' | '.' | '-'
}

// Exports write the day and the month with or without a leading zero, e.g. KBC writes `3/01/2026`
//
// E.g.: `parseDate('3/01/2026', { order: 'DMY', separator: '/' })` is `'2026-01-03'`
export function parseDate(value: string, { order, separator }: DateFormat) {
  let input = value.trim()
  let separatorChar = separator.charCodeAt(0)

  // The day, month and year in the order of the format, and how many digits each one has
  let fields = [0, 0, 0]
  let lengths = [0, 0, 0]
  let field = 0
  for (let i = 0; i < input.length; i++) {
    let char = input.charCodeAt(i)
    if (isDigit(char)) {
      fields[field] = fields[field] * 10 + (char - ZERO)
      lengths[field]++
    } else if (char === separatorChar && field < 2) {
      field++
    } else {
      throw new Error(`Expected a date like ${example(order, separator)}, got ${quote(value)}`)
    }
  }

  let get = (name: 'D' | 'M' | 'Y') => order.indexOf(name)
  let [day, month, year] = [get('D'), get('M'), get('Y')]
  if (
    field !== 2 ||
    lengths[day] < 1 ||
    lengths[day] > 2 ||
    lengths[month] < 1 ||
    lengths[month] > 2 ||
    lengths[year] !== 4
  ) {
    throw new Error(`Expected a date like ${example(order, separator)}, got ${quote(value)}`)
  }

  try {
    return isoDate(fields[year], fields[month], fields[day])
  } catch {
    throw new Error(`Expected a date like ${example(order, separator)}, got ${quote(value)}`)
  }
}

function example(order: DateFormat['order'], separator: DateFormat['separator']) {
  let fields = { D: 'DD', M: 'MM', Y: 'YYYY' }
  let result = ''
  for (let i = 0; i < order.length; i++) {
    if (i > 0) result += separator
    result += fields[order[i] as 'D' | 'M' | 'Y']
  }
  return result
}
