import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const packageVersion = JSON.parse(readFileSync('package.json', 'utf8')).version;
const tauriConfigVersion = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8')).version;
const tauriVersion = tauriConfigVersion.endsWith('.json')
  ? JSON.parse(readFileSync(resolve('src-tauri', tauriConfigVersion), 'utf8')).version
  : tauriConfigVersion;
const cargo = readFileSync('src-tauri/Cargo.toml', 'utf8');
const cargoVersion = cargo.match(/^\[package\][\s\S]*?^version\s*=\s*"([^"]+)"/m)?.[1];
const bridgeSource = readFileSync('src/services/tauri/settings.ts', 'utf8');
const bridgeFallbackVersion = bridgeSource.match(
  /export const APP_FALLBACK_VERSION\s*=.*?:\s*'([^']+)'/,
)?.[1];
assert.equal(tauriVersion, packageVersion, 'Tauri and package versions differ');
assert.equal(cargoVersion, packageVersion, 'Cargo and package versions differ');
assert.equal(
  bridgeFallbackVersion,
  packageVersion,
  'tauri settings APP_FALLBACK_VERSION and package versions differ',
);
assert.equal(process.argv[2], `v${packageVersion}`, 'Release tag and bundled version differ');
console.log(`Release version verified: ${packageVersion}`);
