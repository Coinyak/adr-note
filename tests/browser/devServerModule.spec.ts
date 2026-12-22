import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type Page } from '@playwright/test';
import { fetchDevServerModule } from './support/devServerModule';

async function startServer(listener: RequestListener) {
  const server = createServer(listener);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/module.js`,
    close: () => new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}

async function fetchThroughRoute(page: Page, url: string) {
  let outcome: { status: number; body: string } | { error: string } | undefined;
  await page.route(url, async route => {
    try {
      const { response, body } = await fetchDevServerModule(route);
      outcome = { status: response.status(), body };
    } catch (error) {
      outcome = { error: String(error) };
    }
    await route.fulfill({ status: 200, contentType: 'text/plain', body: 'done' });
  });
  await page.goto(url);
  return outcome;
}

test('a single connection reset is retried and the module is returned', async ({ page }) => {
  let requests = 0;
  const server = await startServer((request, response) => {
    requests += 1;
    if (requests === 1) request.socket.resetAndDestroy();
    else response.end('export const synthetic = true;');
  });
  try {
    expect(await fetchThroughRoute(page, server.url)).toEqual({ status: 200, body: 'export const synthetic = true;' });
    expect(requests).toBe(2);
  } finally {
    await server.close();
  }
});

test('repeated connection resets still fail after the retry limit', async ({ page }) => {
  let requests = 0;
  const server = await startServer(request => {
    requests += 1;
    request.socket.resetAndDestroy();
  });
  try {
    expect(await fetchThroughRoute(page, server.url)).toEqual({ error: expect.stringContaining('ECONNRESET') });
    expect(requests).toBe(3);
  } finally {
    await server.close();
  }
});

test('an HTTP error response is returned without a retry', async ({ page }) => {
  let requests = 0;
  const server = await startServer((_request, response) => {
    requests += 1;
    response.writeHead(500).end('synthetic transform failure');
  });
  try {
    expect(await fetchThroughRoute(page, server.url)).toEqual({ status: 500, body: 'synthetic transform failure' });
    expect(requests).toBe(1);
  } finally {
    await server.close();
  }
});

test('a network error other than a reset fails without a retry', async ({ page }) => {
  const server = await startServer((_request, response) => response.end());
  await server.close();
  const outcome = await fetchThroughRoute(page, server.url);
  expect(outcome).toEqual({ error: expect.stringContaining('ECONNREFUSED') });
  expect(outcome).toEqual({ error: expect.not.stringContaining('will retry') });
});
