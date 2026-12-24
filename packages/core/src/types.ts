// The shape every format parser maps its own result to. A field means the same thing in every
// format, and is `null` when the file doesn't carry it. Everything else a parser reads stays in
// `source`, typed by that parser.

export type Statement<Source = unknown, TransactionSource = unknown> = {
  account: Account
  /** CODA's sequence number, CAMT's `LglSeqNb`, MT940's `:28C:` */
  sequence: string | null
  created_at: string | null
  opening_balance: Balance | null
  closing_balance: Balance | null
  transactions: Transaction<TransactionSource>[]
  source: Source
}

export type Balance = {
  /** Whole number in thousandths, e.g.: `17752120` is 17752.120 */
  amount: number
  currency: string
  /** `'YYYY-MM-DD'` */
  date: string
}

export type Account = {
  number: string
  iban: string | null
  bic: string | null
  currency: string | null
}

export type Address = {
  lines: string[]
  /** ISO 3166 alpha-2 country code */
  country: string | null
}

export type Party = {
  name: string | null
  account: Account | null
  address: Address | null
  /** The party on whose behalf the payment was made, ISO 20022's `UltmtDbtr` or `UltmtCdtr` */
  ultimate: string | null
}

export type Communication =
  | { type: 'unstructured'; value: string }
  // `scheme` is open, because every country has its own: `'BE'` for `+++…+++`, `'RF'` for ISO
  // 11649, or e.g. the Norwegian `'KID'`
  | { type: 'structured'; scheme: string; reference: string }
  | { type: 'unknown'; value: string }

export type Transaction<Source = unknown> = {
  /** Whole number in thousandths, e.g.: `-9680` is -9.680. Negative amounts are debits. */
  amount: number
  currency: string
  status: 'booked' | 'pending'
  /** `'YYYY-MM-DD'` */
  booking_date: string | null
  /** `'YYYY-MM-DD'` */
  value_date: string | null
  bank_reference: string | null
  end_to_end_id: string | null
  mandate_id: string | null
  creditor_id: string | null
  code: {
    iso: { domain: string; family: string; subfamily: string } | null
    /** E.g. CODA's 8-digit transaction code */
    proprietary: { issuer: string | null; code: string } | null
  }
  purpose: string | null
  category_purpose: string | null
  return: {
    type: 'reject' | 'return' | 'refund' | 'reversal' | 'cancellation'
    reason: string | null
  } | null
  /** The amount in the currency it was sent in, when that's another currency than the account's */
  instructed_amount: { amount: number; currency: string; rate: number | null } | null
  counterparty: Party
  communication: Communication | null
  /** The parts of a batch, already included in `amount`: CODA's details, CAMT's `TxDtls` */
  details: Transaction<Source>[]
  source: Source
}
