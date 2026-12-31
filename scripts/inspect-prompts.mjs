// 개발용 합성 입력 전용. Vite로 현재 작업 트리의 TS를 읽고 로컬 파일이나 모델을 입력으로 받지 않는다.
import { createServer } from 'vite';

const [choice, ...rest] = process.argv.slice(2);
const names = ['single', 'map', 'extract', 'opinion', 'recheck', 'opinionFix', 'write', 'edit', 'readOnly', 'pairs'];
if ((choice && !names.includes(choice)) || rest.length) {
  console.error('Usage: npm run inspect:prompts -- ' + names.join(' | '));
  process.exitCode = 2;
} else {
  const vite = await createServer({
    configFile: false, envFile: false, publicDir: false,
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const { inspect } = await vite.ssrLoadModule('/scripts/replay-review.mjs');
    const result = await inspect(choice);
    console.log(result);
  } finally {
    await vite.close();
  }
}
