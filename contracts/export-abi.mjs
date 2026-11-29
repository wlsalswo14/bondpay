import { readFileSync, writeFileSync } from "node:fs";
for (const n of ["BondVault", "OracleGuard", "MockAggregator"]) {
  const j = JSON.parse(readFileSync(`out/${n}.sol/${n}.json`, "utf8"));
  writeFileSync(`../shared/abi/${n}.json`, JSON.stringify(j.abi, null, 2));
  console.log(n, j.abi.length, "entries");
}
