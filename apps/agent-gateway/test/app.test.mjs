import test from 'node:test';
import assert from 'node:assert/strict';

import { createRuntime, handleRequest } from '../src/app.mjs';
import { AgentError } from '../src/errors.mjs';
import { makeConfig, validWritePayload } from './helpers.mjs';

const createFakeFetch = payload => {
  /** @type {typeof fetch} */
  const fakeFetch = async () =>
    /** @type {any} */ ({
      ok: true,
      status: 200,
      async json() {
        return payload;
      },
    });

  return fakeFetch;
};

test('GET /agent/reads/health_check returns structured response', async () => {
  const runtime = await createRuntime({
    configOverride: makeConfig(),
    fetchImpl: createFakeFetch({}),
  });

  const result = await handleRequest(runtime, {
    method: 'GET',
    pathname: '/agent/reads/health_check',
    query: {},
    clientIp: '127.0.0.1',
  });

  assert.equal(result.status, 200);
  assert.equal(result.payload.ok, true);
  assert.equal(result.payload.read, 'health_check');
});

test('GET /agent/reads/list_pools proxies allowlisted upstream endpoint', async () => {
  const fakePayload = { pools: [{ id: 'pool-1' }] };
  const runtime = await createRuntime({
    configOverride: makeConfig(),
    fetchImpl: createFakeFetch(fakePayload),
  });

  const result = await handleRequest(runtime, {
    method: 'GET',
    pathname: '/agent/reads/list_pools',
    query: { limit: 5 },
    clientIp: '127.0.0.1',
  });

  assert.equal(result.status, 200);
  assert.equal(result.payload.ok, true);
  assert.equal(result.payload.read, 'list_pools');
  assert.deepEqual(result.payload.data.payload, fakePayload);
});

test('POST /agent/actions/prepare_supply returns prepare-only tx intent', async () => {
  const runtime = await createRuntime({
    configOverride: makeConfig(),
    fetchImpl: createFakeFetch({}),
  });

  const result = await handleRequest(runtime, {
    method: 'POST',
    pathname: '/agent/actions/prepare_supply',
    body: validWritePayload(),
    clientIp: '127.0.0.1',
  });

  assert.equal(result.status, 200);
  assert.equal(result.payload.ok, true);
  assert.equal(result.payload.action, 'prepare_supply');
  assert.equal(result.payload.txIntent.executionMode, 'prepare-only');
  assert.equal(result.payload.approval.required, true);
});

test('POST /agent/actions/prepare_repay enforces guardrails', async () => {
  const runtime = await createRuntime({
    configOverride: makeConfig({
      overrides: {
        guardrails: {
          maxNotionalUsd: 50,
        },
      },
    }),
    fetchImpl: createFakeFetch({}),
  });

  const payload = validWritePayload();
  payload.estimatedNotionalUsd = 100;

  await assert.rejects(
    () =>
      handleRequest(runtime, {
        method: 'POST',
        pathname: '/agent/actions/prepare_repay',
        body: payload,
        clientIp: '127.0.0.1',
      }),
    /** @param {unknown} error */ error => {
      assert.ok(error instanceof AgentError);
      assert.equal(error.code, 'MAX_NOTIONAL_EXCEEDED');
      return true;
    },
  );
});
