import test from 'node:test';
import assert from 'node:assert/strict';

import { AgentError } from '../src/errors.mjs';
import { enforceWriteGuardrails } from '../src/guardrails.mjs';
import { SessionLedger } from '../src/session-ledger.mjs';
import { makeConfig, validWritePayload } from './helpers.mjs';

test('guardrails reject writes to non-allowlisted contracts', () => {
  const config = makeConfig();
  const ledger = new SessionLedger();
  const payload = validWritePayload();
  payload.targetContract = '0x9999999999999999999999999999999999999999';

  assert.throws(
    () =>
      enforceWriteGuardrails({
        actionName: 'prepare_supply',
        payload,
        config,
        sessionLedger: ledger,
      }),
    /** @param {unknown} error */ error => {
      assert.ok(error instanceof AgentError);
      assert.equal(error.code, 'CONTRACT_NOT_ALLOWLISTED');
      return true;
    },
  );
});

test('guardrails enforce session notional cap across repeated writes', () => {
  const config = makeConfig({
    overrides: {
      guardrails: {
        maxSessionNotionalUsd: 150,
      },
    },
  });
  const ledger = new SessionLedger();

  enforceWriteGuardrails({
    actionName: 'prepare_supply',
    payload: validWritePayload(),
    config,
    sessionLedger: ledger,
  });

  const second = validWritePayload();
  second.estimatedNotionalUsd = 100;

  assert.throws(
    () =>
      enforceWriteGuardrails({
        actionName: 'prepare_repay',
        payload: second,
        config,
        sessionLedger: ledger,
      }),
    /Session notional cap exceeded/,
  );
});
