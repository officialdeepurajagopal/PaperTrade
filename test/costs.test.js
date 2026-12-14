import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateBuy, estimateSell, calculate, CalcError, fillPrice, toEur } from '../src/lib/costs.js';
import { toStr } from '../src/lib/money.js';

const ZERO = { commissionFixed: '0', commissionPct: '0', commissionMin: '0', spreadBps: '0', slippageBps: '0', stampDutyPct: '0' };

test('buy with no costs equals qty × price', () => {
  const b = estimateBuy({ qty: '100', price: '12.345', costs: ZERO, stampDuty: false });
  assert.equal(b.grossEur, '1234.50');
  assert.equal(b.totalCostEur, '1234.50');
});

test('Irish stamp duty 1% on buys only', () => {
  const costs = { ...ZERO, stampDutyPct: '1' };
  const b = estimateBuy({ qty: 200, price: '5.00', costs, stampDuty: true });
  assert.equal(b.stampDutyEur, '10.00');
  assert.equal(b.totalCostEur, '1010.00');
  const s = estimateSell({ qty: 200, price: '5.00', costs });
  assert.equal(s.netProceedsEur, '1000.00');
  const noDuty = estimateBuy({ qty: 200, price: '5.00', costs, stampDuty: false });
  assert.equal(noDuty.stampDutyEur, '0.00');
});

test('commission: fixed + percentage with minimum', () => {
  const costs = { ...ZERO, commissionFixed: '1.50', commissionPct: '0.1', commissionMin: '5' };
  // gross 1000 → 1.50 + 1.00 = 2.50 < min 5 → 5
  assert.equal(estimateBuy({ qty: 100, price: 10, costs, stampDuty: false }).commissionEur, '5.00');
  // gross 10000 → 1.50 + 10 = 11.50
  assert.equal(estimateBuy({ qty: 1000, price: 10, costs, stampDuty: false }).commissionEur, '11.50');
});

test('spread and slippage move fills against the trader', () => {
  const costs = { ...ZERO, spreadBps: '20', slippageBps: '5' }; // 10 + 5 = 15 bps per side
  assert.equal(toStr(fillPrice('buy', '10', costs)), '10.015');
  assert.equal(toStr(fillPrice('sell', '10', costs)), '9.985');
  const b = estimateBuy({ qty: 1000, price: 10, costs, stampDuty: false });
  assert.equal(b.grossEur, '10015.00');
  assert.equal(b.spreadSlippageEur, '15.00');
  const s = estimateSell({ qty: 1000, price: 10, costs });
  assert.equal(s.netProceedsEur, '9985.00');
  assert.equal(s.spreadSlippageEur, '15.00');
});

test('round trip at the same price loses exactly the configured costs', () => {
  const costs = { commissionFixed: '2', commissionPct: '0', commissionMin: '0', spreadBps: '10', slippageBps: '0', stampDutyPct: '1' };
  const r = calculate({ qty: 500, entryPrice: '4.00', exitPrice: '4.00', costs, stampDuty: true });
  // buy fill 4.002 → 2001.00 + 2 comm + 20.01 duty = 2023.01 ; sell fill 3.998 → 1999.00 − 2 = 1997.00
  assert.equal(r.buy.totalCostEur, '2023.01');
  assert.equal(r.exit.netProceedsEur, '1997.00');
  assert.equal(r.exit.plEur, '-26.01');
  assert.equal(r.exit.plPct, '-1.29');
});

test('calculator: missing current price is reported, not zero', () => {
  const r = calculate({ qty: 10, entryPrice: '3', currentPrice: null, costs: ZERO, stampDuty: false });
  assert.equal(r.current.available, false);
  assert.match(r.current.reason, /No valid latest price/);
  assert.equal(r.exit.available, false);
  assert.equal(r.rewardToRisk, undefined);
});

test('calculator: exit/stop scenarios and reward:risk', () => {
  const r = calculate({ qty: 100, entryPrice: '10', currentPrice: '10.5', exitPrice: '12', stopPrice: '9', costs: ZERO, stampDuty: false });
  assert.equal(r.current.plEur, '50.00');
  assert.equal(r.current.plPct, '5.00');
  assert.equal(r.exit.plEur, '200.00');
  assert.equal(r.stop.plEur, '-100.00');
  assert.equal(r.rewardToRisk, '2.00');
});

test('input validation', () => {
  assert.throws(() => estimateBuy({ qty: 0, price: 1 }), CalcError);
  assert.throws(() => estimateBuy({ qty: 1.5, price: 1 }), /whole number/);
  assert.throws(() => estimateBuy({ qty: 10, price: -1 }), CalcError);
  assert.throws(() => estimateBuy({ qty: 10, price: 'abc' }), CalcError);
  assert.throws(() => estimateBuy({ qty: 10, price: 1, costs: { spreadBps: '-1' } }), /non-negative/);
});

test('currency conversion: GBX pence, GBP with rate, missing rate fails loudly', () => {
  assert.equal(toStr(toEur('1000', 'GBX', { rate: '1.20' }).eur), '12.00');
  const b = estimateBuy({ qty: 100, price: '2.50', currency: 'GBP', fx: { rate: '1.18', date: '2026-12-11', source: 'test' }, costs: ZERO, stampDuty: false });
  assert.equal(b.grossEur, '295.00');
  assert.equal(b.conversion.rate, '1.18');
  assert.throws(() => estimateBuy({ qty: 100, price: '2.50', currency: 'USD', fx: null, costs: ZERO }), /No exchange rate/);
  const r = calculate({ qty: 1, entryPrice: '1', currency: 'USD', fx: { rate: '0.9', date: 'd', source: 's' }, costs: ZERO, stampDuty: false });
  assert.ok(r.assumptions.some((a) => a.includes('USD converted to EUR at 0.9')));
});
