import path from 'node:path';

// Vitest's JSON reporter uses Jest-compatible per-file assertionResults in v3/v4.
export function validateVitestReport(report, targets, root = process.cwd()) {
  if (!Array.isArray(report?.testResults)) throw new Error('Invalid Vitest JSON report: testResults is missing');
  const normalize = value => {
    const normalized = path.resolve(root, value).replaceAll('\\', '/');
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
  };
  const results = new Map(report.testResults.map(result => [normalize(result.name), result]));
  for (const target of targets) {
    const result = results.get(normalize(target));
    if (!result) throw new Error(`Test target missing from Vitest report: ${target}`);
    if (!Array.isArray(result.assertionResults)) throw new Error(`Invalid Vitest report for ${target}: assertionResults is missing`);
    const runnable = result.assertionResults.filter(test => test.status === 'passed' || test.status === 'failed').length;
    if (!runnable) throw new Error(`Test target has no runnable tests: ${target}`);
  }
}
