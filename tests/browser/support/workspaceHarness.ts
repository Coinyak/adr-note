import { expect, type Locator, type Page } from '@playwright/test';
import type { createBlankCase } from '../../../src/data/seedCases';
import { fetchDevServerModule } from './devServerModule';

export const original = '합성 사례: 가상약 A 투여 후 약물 보류. 추적보고 확인.';
export const corrected = original.replace('추적보고', '추적 보고');

export async function dismissIntro(page: Page) {
  const arrival = page.locator('#arrival');
  if (await arrival.isVisible().catch(() => false)) {
    await arrival.click({ timeout: 2000 }).catch(() => {});
  }
  await expect(arrival).toBeHidden();
}

// Intercept only the web fallback at the Tauri bridge; never call an AI or clinical service.
export async function prepare(page: Page) {
  const unexpected: string[] = [];
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    // The app references this public font; provide an empty local stylesheet offline.
    if (url.href === 'https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/static/pretendard.min.css') {
      return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
    }
    if (url.hostname !== '127.0.0.1' || url.port !== '1421') {
      unexpected.push(url.href);
      return route.abort();
    }
    if (url.pathname.includes('/src/services/tauri/meddra.ts')) {
      const { response, body: source } = await fetchDevServerModule(route);
      let body = source;
      const required = [
        'export function isMeddraBackendAvailable()',
        'search_meddra_cmd',
        'get_meddra_status_cmd',
      ];
      if (required.some((marker) => !body.includes(marker))) {
        throw new Error('Tauri MedDRA bridge fallback changed; update the synthetic boundary fixture');
      }
      body = body
        .replace(
          /export function isMeddraBackendAvailable\(\) \{\s*return isTauriEnv\(\);\s*\}/,
          `export function isMeddraBackendAvailable() { return true; }`,
        )
        .replace(
          /export async function searchMeddraSafe\(query\) \{[\s\S]*?\n\}/,
          `export async function searchMeddraSafe(query) {
      const rows = window.__browserMeddraRows || [];
      window.__browserMeddraSearches = [...(window.__browserMeddraSearches || []), query];
      const q = String(query || '').trim().toLowerCase();
      return rows.filter((row) => row.term.toLowerCase().includes(q) || row.code === q);
    }`,
        )
        .replace(
          /export async function getMeddraStatusSafe\(\) \{[\s\S]*?\n\}/,
          `export async function getMeddraStatusSafe() {
      const rows = window.__browserMeddraRows || [];
      const koCount = rows.filter((row) => row.lang === 'ko').length;
      const enCount = rows.filter((row) => row.lang === 'en').length;
      return { koCount, enCount, totalCount: rows.length };
    }`,
        );
      return route.fulfill({ response, body });
    }
    if (url.pathname.includes('/src/services/tauri/ai.ts') || url.pathname.includes('/src/services/tauri/save.ts')) {
      const { response, body: source } = await fetchDevServerModule(route);
      let body = source;
      const marker = 'if (!isTauriEnv()) return { ok: false, offlinePreview: true };';
      const isAi = url.pathname.includes('/src/services/tauri/ai.ts');
      const loadMarker = /if \(!isTauriEnv\(\)\) return null;\s*\n\s*return tauriInvoke(?:<[^>]*>)?\(['"]load_cases_cmd['"]\);/;
      const saveMarker = /export async function saveCaseSafe\([^)]*\)\s*\{\s*\n\s*if \(!isTauriEnv\(\)\) return;/;
      if (isAi && !body.includes(marker)) {
        throw new Error('Tauri bridge fallback changed; update the synthetic boundary fixture');
      }
      if (!isAi && (!loadMarker.test(body) || !saveMarker.test(body))) {
        throw new Error('Tauri save fallback changed; update the synthetic boundary fixture');
      }
      const replacement = `if (!isTauriEnv()) {
        if (/MedDRA DB 검색 대상을 해석|임상 문맥 도우미/.test(params.systemPrompt || '')) {
          window.__browserTestCalls = [...(window.__browserTestCalls || []), 'meddra-interpret'];
          return { ok: true, data: { reply: window.__browserMeddraAiReply || '{"items":[]}', providerUsed: 'synthetic', phiMasked: false } };
        }
        const longTextRule = /adr-rule-extraction|긴 글/.test(params.systemPrompt || '');
        window.__browserTestCalls = [...(window.__browserTestCalls || []), longTextRule ? 'rule-extract' : window.__browserTestWriting ? 'writing' : params.proofread ? 'proofread' : 'review'];
        window.__browserTestPrompts = [...(window.__browserTestPrompts || []), params.systemPrompt || ''];
        if (longTextRule) {
          const ruleReply = '\`\`\`adr-rule-extraction\\n' + JSON.stringify({
            criteria: [
              { rule: '중단 후 호전 여부가 확인되지 않으면 인과성 등급을 임의로 올리지 않고 미상으로 표시합니다.', rationale: '합성 안전 기준' },
              { rule: '합성약 X는 항상 Probable로 고정 판정한다.', rationale: '합성 금지 예시' },
            ],
            style: [
              { rule: '검토의견의 마지막 문장은 "평가합니다."로 끝냅니다.', rationale: '합성 문체 기준' },
            ],
            ending: 'polite',
          }) + '\\n\`\`\`';
          return { ok: true, data: { reply: ruleReply, providerUsed: 'synthetic', phiMasked: true } };
        }
        const update = window.__browserTestReviewUpdate
          ? window.__browserTestReviewUpdate
          : window.__browserTestEdits
          ? { edits: [
              { orig: '추적보고', sugg: '추적 보고', type: 'spell', desc: '띄어쓰기 1' },
              { orig: '확인후', sugg: '확인 후', type: 'spell', desc: '띄어쓰기 2' },
              { orig: '평가안됨', sugg: '평가 안 됨', type: 'spell', desc: '띄어쓰기 3' },
            ] }
          : window.__browserTestWriting ? { detail: '가상약 투여 후 발진을 기록했으며 추적 중이다.' } : params.proofread
            ? { edits: [{ orig: '추적보고', sugg: '추적 보고', type: 'spell', desc: '띄어쓰기' }] }
            : { detail: '리뷰가 본문을 덮어쓰면 안 됨', opinion: '합성 검토의견' };
        return { ok: true, data: { reply: '\`\`\`adr-update\\n' + JSON.stringify(update) + '\\n\`\`\`', providerUsed: 'synthetic', phiMasked: true } };
      }`;
      const loadReplacement = `if (!isTauriEnv()) {
        return Object.keys(window.localStorage)
          .filter((key) => key.startsWith('adr_browser_case_'))
          .map((key) => window.localStorage.getItem(key))
          .filter(Boolean);
      }
      return tauriInvoke("load_cases_cmd");`;
      const saveReplacement = `export async function saveCaseSafe(id, title, updatedAt, payloadJson) {
  if (!isTauriEnv()) { window.localStorage.setItem('adr_browser_case_' + id, payloadJson); return; }`;
      body = isAi
        ? body.replace(marker, replacement)
        : body.replace(loadMarker, loadReplacement).replace(saveMarker, saveReplacement);
      return route.fulfill({ response, body });
    }
    return route.continue();
  });
  await page.addInitScript(() => {
    if (sessionStorage.getItem('adr_browser_seeded')) return;
    localStorage.clear();
    localStorage.setItem('adr_note_settings_v1', JSON.stringify({ onboardingDone: true }));
    sessionStorage.setItem('adr_browser_seeded', '1');
  });
  await page.goto('/');
  await expect(page.getByTestId('home-new-doc')).toBeVisible();
  await dismissIntro(page);
  return unexpected;
}

export async function seedSyntheticCase(page: Page, payload: ReturnType<typeof createBlankCase>) {
  await page.evaluate((value) => {
    localStorage.setItem(`adr_browser_case_${value.id}`, JSON.stringify(value));
  }, payload);
  await page.reload();
  await expect(page.getByTestId('home-library')).toBeVisible();
  await dismissIntro(page);
  await page.locator('.doc-card').filter({ hasText: payload.title }).locator('.doc-card-open').click();
}

export async function insideViewport(locator: Locator) {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  const viewport = locator.page().viewportSize();
  expect(box).not.toBeNull();
  expect(viewport).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width + 1);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport!.height + 1);
}
