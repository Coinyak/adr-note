// Verifies a Tauri updater signature against the public key embedded in the app.
// Mirrors the `minisign_verify` checks in `src-tauri/src/app_update.rs`: the file
// signature, the trusted-comment signature, and the signed version binding.
import { readFileSync } from 'node:fs';
import { createHash, createPublicKey, verify } from 'node:crypto';

const fail = (message) => {
  console.error(`::error::${message}`);
  process.exit(1);
};
const [artifactPath, expectedVersion] = process.argv.slice(2);
if (!artifactPath || !expectedVersion) fail('usage: verify-update-signature.mjs <artifact> <version>');
const publicKeyB64 = (process.env.ADR_UPDATER_PUBLIC_KEY ?? '').trim();
if (!publicKeyB64) fail('ADR_UPDATER_PUBLIC_KEY is not set');

const keyLines = Buffer.from(publicKeyB64, 'base64').toString('utf8').split('\n').map((line) => line.trim());
const keyBox = Buffer.from(keyLines[1] ?? '', 'base64');
if (keyBox.length !== 42) fail('public key must decode to 42 bytes');
const keyAlgorithm = keyBox.subarray(0, 2).toString('latin1');
if (keyAlgorithm !== 'Ed' && keyAlgorithm !== 'ED') fail(`unsupported public key algorithm ${keyAlgorithm}`);
const keyId = keyBox.subarray(2, 10);
const rawKey = keyBox.subarray(10, 42);
const publicKey = createPublicKey({
  key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), rawKey]),
  format: 'der',
  type: 'spki',
});

const signatureText = Buffer.from(readFileSync(`${artifactPath}.sig`, 'utf8').trim(), 'base64').toString('utf8');
const lines = signatureText.split('\n').map((line) => line.trimEnd());
if (lines.length < 4) fail('signature file is incomplete');
const signatureBox = Buffer.from(lines[1], 'base64');
if (signatureBox.length !== 74) fail('signature must decode to 74 bytes');
if (!signatureBox.subarray(2, 10).equals(keyId)) fail('signature was made with a different key');
if (!lines[2].startsWith('trusted comment: ')) fail('signature has no trusted comment');
const trustedComment = lines[2].slice('trusted comment: '.length);
const globalSignature = Buffer.from(lines[3], 'base64');
if (globalSignature.length !== 64) fail('global signature must decode to 64 bytes');

const fileBytes = readFileSync(artifactPath);
const signedBytes = signatureBox.subarray(0, 2).toString('latin1') === 'ED'
  ? createHash('blake2b512').update(fileBytes).digest()
  : fileBytes;
const signature = signatureBox.subarray(10);
if (!verify(null, signedBytes, publicKey, signature)) fail('artifact signature does not match the public key');
if (!verify(null, Buffer.concat([signature, Buffer.from(trustedComment, 'utf8')]), publicKey, globalSignature)) {
  fail('trusted comment signature does not match the public key');
}
if (!trustedComment.split('\t').includes(`version:${expectedVersion}`)) {
  fail(`signature is not bound to version ${expectedVersion}`);
}
console.log(`Verified ${artifactPath} for version ${expectedVersion}`);
