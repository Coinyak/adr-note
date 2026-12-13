import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';

const [, , provider, ...args] = process.argv;
if (provider === 'codex' && args[0] === 'login') {
  const state = process.env.ADR_TEST_LOGIN_STATE;
  if (args[1] === 'status' && state && !existsSync(state)) process.exit(1);
  if (args[1] !== 'status' && state) writeFileSync(state, 'logged in');
  console.log('Logged in with ChatGPT (test fixture)');
  process.exit(0);
}
if (provider === 'codex' && args.includes('app-server')) {
  let buffer = '';
  for await (const chunk of process.stdin) {
    buffer += chunk.toString('utf8');
    if (buffer.includes('"method":"model/list"')) {
      console.log(JSON.stringify({ id: 2, result: { data: [{ model: 'gpt-6.2-sol' }, { model: 'gpt-6.2-astra' }] } }));
      break;
    }
  }
  process.exit(0);
}
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const stdin = Buffer.concat(chunks).toString('utf8');
if (provider === 'codex' && stdin.includes('CLI cancel smoke')) {
  writeFileSync(process.env.ADR_TEST_CLI_PID, String(process.pid));
  setInterval(() => {}, 1000);
  await new Promise(() => {});
}
assert(stdin.includes('합성 검사\n\n[사용자 요청]\nWindows CLI test % ! & | "quoted"'));
assert(!args.some((arg) => arg.includes('Windows CLI test')));
switch (provider) {
  case 'codex':
    assert.equal(args.at(-1), '-');
    break;
  case 'claude':
    assert(args.includes('-p'));
    assert(args.includes('--strict-mcp-config'));
    break;
  case 'gemini':
    assert.deepEqual(args.slice(-2), ['-p', 'Follow the request supplied on standard input.']);
    break;
  default:
    assert.fail('Unknown fixture provider');
}
console.log('adr-' + provider + '-cli-ok');
