import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSitesWorker, type SitesEnv } from '../src/sites.js';

// Synthetic placeholders only. Tests never contact Yazio or use real env vars.
const env: SitesEnv = { YAZIO_USERNAME: 'example-user', YAZIO_PASSWORD: 'example-password', YAZIO_OWNER_EMAIL: 'owner@example.test' };
const owner = { 'oai-authenticated-user-id': 'test-owner', 'oai-authenticated-user-email': 'owner@example.test' };
const json = (body: unknown, status = 200) => Response.json(body, { status });
const token = { token_type: 'bearer', access_token: 'mock-access', refresh_token: 'mock-refresh', expires_in: 3600 };
function makeRequest(method: string, params: unknown = {}, headers: Record<string, string> = owner) {
  return new Request('https://site.example.test/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
}
async function invoke(worker: ReturnType<typeof createSitesWorker>, method: string, params: unknown = {}, config = env, headers = owner) {
  const response = await worker.fetch(makeRequest(method, params, headers), config);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response.json() as Promise<any>;
}

const neverFetch = async () => { assert.fail('Unexpected outbound request'); };

test('Sites can discover and list upstream tools before credentials are configured', async () => {
  const worker = createSitesWorker(neverFetch);
  const discovery = await invoke(worker, 'server/discover', {}, {}, {});
  assert.deepEqual(discovery.result.supportedVersions, ['2026-07-28']);
  assert.ok(discovery.result.capabilities.tools);
  assert.match(discovery.result.instructions, /explicit request/);
  const listed = await invoke(worker, 'tools/list', {}, {}, {});
  const tools = new Map<string, any>(listed.result.tools.map((tool: any) => [tool.name, tool]));
  assert.equal(tools.size, 54);
  for (const name of ['get_user_consumed_items', 'search_products', 'create_user_recipe', 'add_user_consumed_item']) assert.ok(tools.has(name));
  assert.equal(tools.get('search_products').annotations.readOnlyHint, true);
  assert.equal(tools.get('add_user_consumed_item').annotations.readOnlyHint, false);
  assert.equal(tools.get('delete_user_recipe').annotations.destructiveHint, true);
  assert.equal(tools.get('add_user_consumed_item').inputSchema.type, 'object');
});

test('unconfigured or unauthorized calls fail closed without contacting Yazio', async () => {
  let requests = 0;
  const worker = createSitesWorker(async () => { requests++; return json({}); });
  for (const [config, headers] of [
    [{}, owner], [env, {}], [env, { 'oai-authenticated-user-email': env.YAZIO_OWNER_EMAIL! }],
    [env, { ...owner, 'oai-authenticated-user-email': 'other@example.test' }],
  ] as [SitesEnv, Record<string, string>][]) {
    const response = await invoke(worker, 'tools/call', { name: 'get_user', arguments: {} }, config, headers);
    assert.equal(response.result.isError, true);
  }
  assert.equal(requests, 0);
});

test('authenticated read calls the upstream API with private runtime credentials', async () => {
  const requests: { path: string; method: string; data?: any; headers: Headers }[] = [];
  const worker = createSitesWorker(async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    assert.equal(url.origin, 'https://yzapi.yazio.com');
    assert.equal(init?.redirect, 'manual');
    requests.push({ path: url.pathname, method: init?.method ?? 'GET', data: init?.body ? JSON.parse(String(init.body)) : undefined, headers });
    if (url.pathname.endsWith('/oauth/token')) return json(token);
    return json({ id: 'mock-user', name: 'Mock User' });
  });
  const response = await invoke(worker, 'tools/call', { name: 'get_user', arguments: {} });
  assert.notEqual(response.result.isError, true);
  assert.match(response.result.content[0].text, /Mock User/);
  assert.equal(requests[0].data.username, env.YAZIO_USERNAME);
  assert.equal(requests[0].data.password, env.YAZIO_PASSWORD);
  assert.equal(requests[1].headers.get('authorization'), 'Bearer mock-access');
  assert.ok(!JSON.stringify(response).includes('example-password'));
  assert.ok(!JSON.stringify(response).includes('mock-access'));
});

test('authenticated write preserves existing tool validation and request body', async () => {
  const writes: any[] = [];
  const worker = createSitesWorker(async (input, init) => {
    const url = String(input);
    if (url.endsWith('/oauth/token')) return json(token);
    assert.equal(init?.method, 'POST');
    assert.ok(url.endsWith('/user/consumed-items'));
    writes.push(JSON.parse(String(init?.body)));
    return new Response(null, { status: 204 });
  });
  const invalid = await invoke(worker, 'tools/call', { name: 'add_user_consumed_item', arguments: { amount: 'invalid' } });
  assert.ok(invalid.error || invalid.result.isError);
  assert.equal(writes.length, 0);
  const response = await invoke(worker, 'tools/call', { name: 'add_user_consumed_item', arguments: {
    product_id: '9dd69912-becf-11e6-8839-e0071b8a8723', amount: 125, date: '2026-01-15', daytime: 'lunch',
  } });
  assert.notEqual(response.result.isError, true);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].products[0].amount, 125);
  assert.equal(writes[0].products[0].daytime, 'lunch');
});

test('upstream failures do not expose credentials or body in tool errors', async () => {
  const worker = createSitesWorker(async (input) => String(input).endsWith('/oauth/token') ? json(token) : json({ error: 'PRIVATE_DIARY_CONTENT' }, 500));
  const response = await invoke(worker, 'tools/call', { name: 'get_user', arguments: {} });
  assert.equal(response.result.isError, true);
  assert.ok(!JSON.stringify(response).includes('PRIVATE_DIARY_CONTENT'));
  assert.match(response.result.content[0].text, /data endpoint returned HTTP 500/);
  assert.ok(!JSON.stringify(response).includes('example-password'));
});

test('invalid methods, browser origin, invalid JSON, large bodies and routes are rejected', async () => {
  const worker = createSitesWorker(neverFetch);
  const r = await invoke(worker, 'arbitrary/method');
  assert.equal(r.error.code, -32601);
  const crossOrigin = await worker.fetch(makeRequest('tools/call', { name: 'get_user' }, { ...owner, Origin: 'https://evil.example.test' }), env);
  assert.equal(crossOrigin.status, 403);
  const invalid = await worker.fetch(new Request('https://site.example.test/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{invalid' }), env);
  assert.equal(invalid.status, 400);
  const large = await worker.fetch(new Request('https://site.example.test/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'x'.repeat(262145) }), env);
  assert.equal(large.status, 413);
  assert.equal((await worker.fetch(new Request('https://site.example.test/mcp'), env)).status, 405);
  assert.equal((await worker.fetch(new Request('https://site.example.test/missing'), env)).status, 404);
});

test('create recipe uses the same upstream tool implementation and sends one recipe', async () => {
  const writes: any[] = [];
  const worker = createSitesWorker(async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith('/oauth/token')) return json(token);
    if (path.includes('/products/')) return json({ name: 'Mock product', producer: null, base_unit: 'g', nutrients: { 'energy.energy': 2 } });
    assert.ok(path.endsWith('/user/recipes'));
    writes.push(JSON.parse(String(init?.body)));
    return new Response(null, { status: 204 });
  });
  const response = await invoke(worker, 'tools/call', { name: 'create_user_recipe', arguments: {
    name: 'Mock recipe', portion_count: 2, ingredients: [
      { product_id: '9dd69912-becf-11e6-8839-e0071b8a8723', amount: 100 },
      { product_id: '9dd69912-becf-11e6-8839-e0071b8a8724', amount: 200 },
    ],
  } });
  assert.notEqual(response.result.isError, true);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].portion_count, 2);
  assert.equal(writes[0].nutrients['energy.energy'], 300);
});


test('authentication errors identify status without disclosing response bodies', async () => {
  const worker = createSitesWorker(async () => json({ error: 'PRIVATE_TOKEN_ERROR' }, 401));
  const response = await invoke(worker, 'tools/call', { name: 'get_user', arguments: {} });
  assert.equal(response.result.isError, true);
  assert.match(response.result.content[0].text, /authentication endpoint returned HTTP 401/);
  assert.ok(!JSON.stringify(response).includes('PRIVATE_TOKEN_ERROR'));
});

test('network failures never disclose the original exception', async () => {
  const worker = createSitesWorker(async () => { throw new Error('PRIVATE_NETWORK_DETAIL'); });
  const response = await invoke(worker, 'tools/call', { name: 'get_user', arguments: {} });
  assert.equal(response.result.isError, true);
  assert.match(response.result.content[0].text, /Could not reach the Yazio authentication endpoint/);
  assert.ok(!JSON.stringify(response).includes('PRIVATE_NETWORK_DETAIL'));
});


test('redirect responses are never followed and are reported by status', async () => {
  const worker = createSitesWorker(async (_input, options) => {
    assert.equal(options?.redirect, 'manual');
    return new Response(null, { status: 302, headers: { Location: 'https://other.example.test/' } });
  });
  const response = await invoke(worker, 'tools/call', { name: 'get_user', arguments: {} });
  assert.equal(response.result.isError, true);
  assert.match(response.result.content[0].text, /authentication endpoint returned HTTP 302/);
  assert.ok(!JSON.stringify(response).includes('other.example.test'));
});
