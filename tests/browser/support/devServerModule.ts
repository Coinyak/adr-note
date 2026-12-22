import type { Route } from '@playwright/test';

// Playwright reuses keep-alive sockets that the dev server may be closing at that moment.
// maxRetries repeats the request only for ECONNRESET; every other failure surfaces immediately.
const CONNECTION_RESET_RETRIES = 2;

export async function fetchDevServerModule(route: Route) {
  const response = await route.fetch({ maxRetries: CONNECTION_RESET_RETRIES });
  return { response, body: await response.text() };
}
