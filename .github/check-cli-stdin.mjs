import assert from 'node:assert/strict';

const [, , provider, ...args] = process.argv;
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const stdin = Buffer.concat(chunks).toString('utf8');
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
