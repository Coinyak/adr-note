import { defineConfig } from 'vitest/config';

/** 실제 모델을 부르는 평가만 실행한다. `npm test`와 CI는 이 설정을 쓰지 않는다. */
export default defineConfig({
  test: { include: ['evals/**/*.eval.ts'], environment: 'jsdom', globals: true },
});
