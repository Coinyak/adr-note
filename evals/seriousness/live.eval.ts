import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { runSeriousnessCase, SERIOUSNESS_CASES, type AskModel, type Variant } from './harness';
import { formatRate, scoreRows, type RowResult } from './score';

/**
 * 실제 모델로 누락과 과잉을 잰다. 외부 호출이 생기므로 CI에서 돌리지 않는다.
 * 답변은 프롬프트별로 저장해, 프롬프트가 같은 다른 커밋은 새 호출 없이 같은 답변으로 채점한다.
 */
const command = JSON.parse(process.env.ADR_EVAL_COMMAND ?? '[]') as string[];
const model = process.env.ADR_EVAL_MODEL ?? 'unnamed';
const repeats = Number(process.env.ADR_EVAL_REPEATS ?? '1');
const variants = (process.env.ADR_EVAL_VARIANTS ?? 'short').split(',') as Variant[];
const only = process.env.ADR_EVAL_CASES?.split(',');
const maxCalls = Number(process.env.ADR_EVAL_MAX_CALLS ?? '0');
const store = process.env.ADR_EVAL_STORE ?? '.artifacts/evals/seriousness';

/** 앱 백엔드가 리뷰 시스템 프롬프트 끝에 붙이는 문구. 베껴 두면 어긋나므로 원본에서 읽는다. */
const streamBrief = JSON.parse(
  readFileSync('src-tauri/src/llm/request/providers.rs', 'utf8').match(/STREAM_REVIEW_BRIEF: &str = (".*");/)![1],
) as string;

let liveCalls = 0;

function runCommand(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command[0], command.slice(1), { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    let errors = '';
    child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk: Buffer) => { errors += chunk.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(output) : reject(new Error(`모델 명령 실패(${code}): ${errors.slice(0, 300)}`))));
    child.stdin.end(prompt);
  });
}

function askFor(round: number): AskModel {
  return async ({ systemPrompt, userPrompt, reasoningEffort, injectStreamReviewBrief }) => {
    const system = injectStreamReviewBrief ? `${systemPrompt}${streamBrief}` : systemPrompt;
    const prompt = JSON.stringify({ systemPrompt: system, userPrompt, reasoningEffort });
    const key = createHash('sha256').update(`${model}\n${round}\n${prompt}`).digest('hex').slice(0, 24);
    const file = join(store, 'replies', `${key}.txt`);
    if (existsSync(file)) return readFileSync(file, 'utf8');
    if (command.length === 0 || liveCalls >= maxCalls) throw new Error('저장된 답변이 없고 허용한 호출 횟수를 넘었습니다.');
    liveCalls += 1;
    const reply = await runCommand(prompt);
    writeFileSync(file, reply, 'utf8');
    return reply;
  };
}

test('실제 모델의 중대성 누락과 과잉을 잰다', async () => {
  mkdirSync(join(store, 'replies'), { recursive: true });
  const cases = SERIOUSNESS_CASES.filter((item) => !only || only.includes(item.id));
  const rows: RowResult[] = [];
  for (const variant of variants) {
    for (let round = 1; round <= repeats; round += 1) {
      for (const item of cases) rows.push(...await runSeriousnessCase(item, variant, askFor(round)));
    }
  }
  const lines = variants.flatMap((variant) => (['ai', 'final'] as const).map((stage) => {
    const scored = rows.filter((row) => row.variant === variant);
    const score = scoreRows(scored, stage);
    const undecided = scored.filter((row) => row[stage] === 'undecided').length;
    // 긴 원문은 여러 AI 답변을 앱이 검증하며 합친 행이라 순수한 AI 답변이 아니다.
    const label = stage === 'final' ? '최종 표' : variant === 'long' ? '검증을 거친 AI 행' : 'AI 답변';
    return `${model} ${variant} ${label}: 놓침 ${formatRate(score.missed)} ${score.missed.ids.join(' ')} | 잘못 올림 ${formatRate(score.overcalled)} ${score.overcalled.ids.join(' ')} | 미정 ${undecided}/${scored.length}`;
  }));
  const report = [`새 호출 ${liveCalls}회`, ...lines].join('\n');
  // 일부 사례만 다시 재도 전체 결과를 덮어쓰지 않는다.
  const name = `${model.replace(/[^\w.-]/g, '_')}${only ? '-partial' : ''}`;
  writeFileSync(join(store, `report-${name}.txt`), report, 'utf8');
  writeFileSync(join(store, `rows-${name}.json`), JSON.stringify(rows, null, 2), 'utf8');
  console.log(report);
  expect(rows.length).toBeGreaterThan(0);
}, 0);
