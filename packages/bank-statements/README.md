# Bank statements

Not usable yet. This package will read a bank statement export from any supported bank, detect its format and bank, and return its statements in one shape for every format.

It also holds the presets: how specific banks use a format, such as the columns of their CSV exports. Presets are grouped by country, then bank, in `src/presets/<country>/<bank>/`, such as `be/kbc/`. Banks that serve many countries, such as Revolut and Wise, go in `src/presets/intl/`. Each bank folder has one file per format the bank exports, and sample files for its tests.
