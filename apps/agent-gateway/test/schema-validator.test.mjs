import test from 'node:test';
import assert from 'node:assert/strict';

import { SchemaRegistry } from '../src/schema-registry.mjs';
import { validateAgainstSchema } from '../src/schema-validator.mjs';

test('schema validator accepts valid health response', async () => {
  const registry = new SchemaRegistry();
  const schema = await registry.get('agent/schemas/reads/health.response.schema.json');

  const result = validateAgainstSchema(schema, {
    ok: true,
    requestId: 'abc12345',
    read: 'health_check',
    data: {
      status: 'ok',
      service: 'svc',
      version: '1.0.0',
      time: new Date().toISOString(),
      templateMode: true,
      manifestLoaded: true,
      capabilitiesLoaded: true,
    },
  });

  assert.equal(result.valid, true);
});

test('schema validator rejects unexpected property when additionalProperties is false', async () => {
  const registry = new SchemaRegistry();
  const schema = await registry.get('agent/schemas/reads/health.request.schema.json');

  const result = validateAgainstSchema(schema, {
    unexpected: 'value',
  });

  assert.equal(result.valid, false);
  assert.match(result.errors[0].message, /Unexpected property/);
});
