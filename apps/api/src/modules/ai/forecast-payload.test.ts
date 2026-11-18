import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildForecastAiPayload } from './forecast-payload';

describe('Task 11B forecast request payload', () => {
  it('preserves the legacy request shape but overrides unsupported zero imputation', () => {
    const payload = buildForecastAiPayload(
      [{ productId: 'p1', quantity: 3, soldAt: '2026-01-01T10:00:00Z' }],
      { missingDatePolicy: 'impute_zero' }
    );
    assert.equal(payload.missingDatePolicy, 'exclude');
    assert.equal(payload.observationEvidence, undefined);
    assert.equal(payload.forecastHorizonDays, 7);
    assert.equal(payload.windowDays, 7);
    assert.equal(payload.runEvaluation, true);
    assert.equal(payload.evalHorizonDays, 7);
  });

  it('does not fabricate completeness evidence from recorded sales', () => {
    const sales = [{ productId: 'p1', quantity: 3, soldAt: '2026-01-01T10:00:00Z' }];
    const payload = buildForecastAiPayload(sales, {});
    assert.deepEqual(payload.sales, sales);
    assert.equal('observationEvidence' in payload, false);
    assert.equal(payload.missingDatePolicy, 'exclude');
  });

  it('forwards stable sale and transaction identities plus movement signals', () => {
    const sales = [{
      id: 'item-1', transactionId: 'transaction-1', productId: 'p1',
      quantity: 2, soldAt: '2026-01-01T10:00:00Z',
    }];
    const stockEvents = [{
      id: 'event-1', productId: 'p1', eventType: 'SALE', quantity: 2,
      createdAt: '2026-01-01T10:00:01Z',
    }];
    const payload = buildForecastAiPayload(sales, {}, stockEvents);

    assert.deepEqual(payload.sales, sales);
    assert.deepEqual(payload.stockEvents, stockEvents);
    assert.equal(payload.observationEvidence, undefined);
    assert.equal(payload.missingDatePolicy, 'exclude');
  });
});
