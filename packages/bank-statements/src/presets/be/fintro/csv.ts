import type { Preset } from '../../types.ts'
import { csv as bnpParibasFortis } from '../bnp-paribas-fortis/csv.ts'

// Fintro is a brand of BNP Paribas Fortis, and its online banking exports the same file
export const csv: Preset = {
  id: 'be/fintro/csv',
  bank: { name: 'Fintro', country: 'BE', bic: ['GEBABEBB'] },
  format: 'csv',
  match: bnpParibasFortis.match,
  options: bnpParibasFortis.options,
}
