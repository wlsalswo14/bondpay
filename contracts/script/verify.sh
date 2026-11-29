#!/usr/bin/env bash
# Verify a contract on HSK Blockscout. The explorer rejects large standard-json payloads (HTTP 413),
# so we flatten, strip comments, and submit standard-json with metadata disabled (matches foundry.toml).
# Usage: script/verify.sh <ContractName> <address> <constructorArgsHex(no 0x)> <explorerHost>
#   explorerHost: testnet-explorer.hskchain.net (133) | hsk.blockscout.com (177)
set -euo pipefail
NAME=$1; ADDR=$2; ARGS=${3:-}; HOST=${4:-testnet-explorer.hskchain.net}
TMP=$(mktemp -d)
forge flatten "src/$NAME.sol" -o "$TMP/flat.sol" >/dev/null
python -I - "$TMP/flat.sol" "$TMP/std.json" <<'EOF'
import json, re, sys
src = open(sys.argv[1], encoding="utf-8").read()
src = re.sub(r"/\*.*?\*/", "", src, flags=re.S)
src = re.sub(r"(?m)^\s*//(?!\s*SPDX).*$", "", src)
src = re.sub(r"\n\s*\n+", "\n", src)
std = {"language": "Solidity", "sources": {"Flat.sol": {"content": src}},
       "settings": {"optimizer": {"enabled": True, "runs": 200}, "evmVersion": "cancun",
                    "metadata": {"bytecodeHash": "none", "appendCBOR": False},
                    "outputSelection": {"*": {"*": ["abi", "evm.bytecode", "evm.deployedBytecode", "metadata"]}}}}
json.dump(std, open(sys.argv[2], "w"))
EOF
RES=$(curl -s -X POST "https://$HOST/api?module=contract&action=verifysourcecode" \
  --form-string "codeformat=solidity-standard-json-input" \
  --form-string "contractaddress=$ADDR" \
  --form-string "contractname=Flat.sol:$NAME" \
  --form-string "compilerversion=v0.8.24+commit.e11b9ed9" \
  --form-string "constructorArguements=$ARGS" \
  -F "sourceCode=<$TMP/std.json")
echo "$RES"
GUID=$(echo "$RES" | python -I -c "import sys,json;print(json.load(sys.stdin).get('result',''))")
for i in $(seq 1 30); do
  S=$(curl -s "https://$HOST/api?module=contract&action=checkverifystatus&guid=$GUID")
  case "$S" in *Pending*) sleep 5 ;; *) echo "$S"; break ;; esac
done
rm -rf "$TMP"
