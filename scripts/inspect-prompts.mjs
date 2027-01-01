// 개발용 합성 입력 전용. Vite로 현재 작업 트리의 TS를 읽고 로컬 파일이나 모델을 입력으로 받지 않는다.
import { createServer } from 'vite';
import { pathToFileURL } from 'node:url';
import { evaluatePairObservations, formatPairPolicyReport } from './pair-policy.mjs';

export async function withReplay(run) {
  const vite = await createServer({
    configFile: false, envFile: false, publicDir: false,
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    return await run(await vite.ssrLoadModule('/scripts/replay-review.mjs'));
  } finally {
    await vite.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = process.argv.slice(2);
  const strict = args.includes('--strict');
  const positional = args.filter((arg) => arg !== '--strict');
  const [choice, ...rest] = positional;
  const names = ['single', 'map', 'extract', 'opinion', 'recheck', 'opinionFix', 'write', 'edit', 'readOnly', 'pairs', 'pairs-policy'];
  if ((choice && !names.includes(choice)) || rest.length || (strict && choice !== 'pairs-policy')) {
    console.error('Usage: npm run inspect:prompts -- ' + names.join(' | ') + ' [--strict with pairs-policy]');
    process.exitCode = 2;
  } else {
    await withReplay(async ({ inspect, observePairs }) => {
      if (choice === 'pairs-policy') {
        const evaluation = evaluatePairObservations(await observePairs());
        console.log(formatPairPolicyReport(evaluation));
        if (!evaluation.ok) process.exitCode = 1;
      } else console.log(await inspect(choice));
    });
  }
}
