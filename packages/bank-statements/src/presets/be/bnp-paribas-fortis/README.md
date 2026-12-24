# BNP Paribas Fortis

**Unverified**: no real export has confirmed these columns yet. The header and the file name
`CSV_YYYY-MM-DD-HH.MM.csv` come from [bank2ynab](https://github.com/bank2ynab/bank2ynab), which says
`;` and dates as `DD/MM/YYYY`. The decimal comma is an assumption.

Open:

- `Status` and `Reden van weigering` say whether a payment was refused. A refused payment shouldn't
  count towards the balance, which the shared statements will have to handle. They stay in `cells`
  for now.
- `Tegenpartij` looks like the counterparty's account, next to `Naam van de tegenpartij`.
- An older export had other columns:
  `Volgnummer;Uitvoeringsdatum;Valutadatum;Bedrag;Valuta rekening;TEGENPARTIJ VAN DE VERRICHTING;Details;Rekeningnummer`.
- The French and English headers.

## Documentation

BNP Paribas Fortis publishes no description of the columns. Its [Easy Banking Web guide](https://www.bnpparibasfortis.be/rsc/contrib/document/1-Website/1-Daily/Individual/BNP/Brochures/EBWQuickstartguide_FR.pdf) only mentions an export to Excel or PDF.
