# BondPay contracts (Foundry)

```bash
# dependencies (not vendored)
forge install --no-git foundry-rs/forge-std OpenZeppelin/openzeppelin-contracts@v5.1.0 Uniswap/v3-core@0.8
forge test
forge test --match-contract ForkMainnet --fork-url https://mainnet.hsk.xyz -vv
```

- `src/BondVault.sol` — bonds, seller-signed quotes/deliveries (EIP-712), permissionless settle / claimTimeout, strikes, timelocked withdrawals
- `src/OracleGuard.sol` — 8-decimal prices from AggregatorV3 (APRO) or HSKSwap V3 TWAP; USD→HSK conversion
- `src/MockAggregator.sol` — testnet-only feed updated by the keeper
- `script/Deploy.s.sol` — `ORACLE_MODE=twap|mock`, writes `../shared/deployments/<chainId>.json`
- `script/verify.sh` — Blockscout verification (flatten + strip comments; avoids HTTP 413)
- `export-abi.mjs` — writes ABIs to `../shared/abi/`

Compiled with `bytecode_hash = "none"`, `cbor_metadata = false` so comment-stripped flattened source verifies byte-for-byte.
