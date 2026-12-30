#!/usr/bin/env bash
# Everything CI checks on one version of Node.
set -euo pipefail

echo "Node $(node --version)"
npm ci
npm run lint
npm test
npm run build

# Install the packed package the way a user would, and run it.
try="$(mktemp -d)"
npm pack --silent
mv ./*.tgz "$try/repochurn.tgz"
cd "$try"
npm init -y > /dev/null
npm install --silent ./repochurn.tgz
npx repochurn --version
npx repochurn-cli expressjs/express --since 6mo
node --input-type=module -e 'import { analyze } from "repochurn-cli"; if (typeof analyze !== "function") process.exit(1)'
