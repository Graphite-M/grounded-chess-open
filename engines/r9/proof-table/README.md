# R9 endgame proof table

`generator.cpp` independently builds the KQK/KRK distance-to-mate table by retrograde propagation from legal checkmates. It uses only the C++ standard library. The output is the main web app runtime file `apps/web/public/r9/tablice.bin` (163,840 bytes; SHA-256 `da9935862f1ccf1e2fdb3dc12783a7245ea7837a0ae9734be992cdaf1c0b37e8`).

Run `python3 engines/r9/proof-table/verify-table.py` from the repository root to compile the generator in a temporary directory and compare the result with the main web app's runtime table. The source is first-party and Apache-2.0; see the R9 notice and `licenses/R9-First-Party-Apache-2.0.txt`.
