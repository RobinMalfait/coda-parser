import { bench, do_not_optimize, run, summary } from 'mitata'
import { guess, parse, type Options } from './index.ts'

// A KBC export of a busy account: about 20,000 movements in a year
let header =
  'Rekeningnummer;Rubrieknaam;Naam;Munt;Afschriftnummer;Datum;Omschrijving;Valuta;Bedrag;Saldo;credit;debet;rekeningnummer tegenpartij;BIC tegenpartij;Naam tegenpartij;Adres tegenpartij;gestructureerde mededeling;Vrije mededeling'
let rows = Array.from({ length: 20_000 }, (_, i) => {
  let day = `${(i % 28) + 1}/${String((i % 12) + 1).padStart(2, '0')}/2026`
  let amount = i % 3 === 0 ? `1.${String(i % 1000).padStart(3, '0')},50` : `-${i % 500},25`
  let [credit, debit] = i % 3 === 0 ? [amount, ''] : ['', amount]
  return `BE68539007547034;Zichtrekening;JAN PEETERS;EUR;  0202600${i % 10};${day};EUROPESE OVERSCHRIJVING NAAR          ${i};${day};${amount};3.103,39;${credit};${debit};BE71 0961 2345 6769;GKCCBEBB;"Bedrijf; NV";Kerkstraat 1 1000 Brussel;+++090/9337/55493+++;Factuur ${i}`
})
let year = [header, ...rows].join('\r\n')

let options: Options = {
  delimiter: ';',
  decimal: ',',
  date: { order: 'DMY', separator: '/' },
  columns: {
    account: 'Rekeningnummer',
    currency: 'Munt',
    statement: 'Afschriftnummer',
    booking_date: 'Datum',
    value_date: 'Valuta',
    amount: 'Bedrag',
    balance: 'Saldo',
    counterparty_name: 'Naam tegenpartij',
    counterparty_account: 'rekeningnummer tegenpartij',
    counterparty_bic: 'BIC tegenpartij',
    counterparty_address: ['Adres tegenpartij'],
    description: 'Omschrijving',
    communication: 'Vrije mededeling',
    structured_communication: 'gestructureerde mededeling',
  },
}

let megabytes = (year.length / 1024 / 1024).toFixed(2)
summary(() => {
  bench(`a year (${megabytes} MB): parse`, () => do_not_optimize(parse(year, options)))
  bench(`a year (${megabytes} MB): guess`, () => do_not_optimize(guess(year)))
})

await run()
