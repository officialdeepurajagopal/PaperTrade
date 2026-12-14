import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createPaper, PaperError } from '../src/services/paper.js';
import { addInstrument, getInstrument } from '../src/services/universe.js';

function setup(costs = { commissionFixed: '0', commissionPct: '0', commissionMin: '0', spreadBps: '0', slippageBps: '0', stampDutyPct: '1' }) {
  const db = openDb(':memory:');
  addInstrument(db, { ticker: 'AAA', name: 'Alpha plc' });
  addInstrument(db, { ticker: 'NOD', name: 'No Duty plc', stampDuty: false });
  const paper = createPaper({ db, getInstrument: (id) => getInstrument(db, id), clock: () => '2026-12-09T12:00:00.000Z' });
  paper.updateSettings({ startingCash: '10000', costs });
  return { db, paper };
}

test('open position deducts cost incl. stamp duty from cash', () => {
  const { paper } = setup();
  const p = paper.open({ instrumentId: 'XDUB:AAA', qty: '100', entryPrice: '20', entryAt: '2026-12-09T10:00:00Z' });
  assert.equal(p.entry_cost_eur, '2020.00');
  assert.equal(paper.cash(), '7980.00');
});

test('cannot spend more simulated cash than available', () => {
  const { paper } = setup();
  assert.throws(() => paper.open({ instrumentId: 'XDUB:AAA', qty: '1000', entryPrice: '20' }), PaperError);
  assert.equal(paper.cash(), '10000.00');
});

test('editing recomputes cost and cash', () => {
  const { paper } = setup();
  const p = paper.open({ instrumentId: 'XDUB:NOD', qty: '100', entryPrice: '10' });
  assert.equal(paper.cash(), '9000.00');
  paper.edit(p.id, { qty: '50', entryPrice: '12', notes: 'fixed typo' });
  assert.equal(paper.cash(), '9400.00');
  assert.equal(paper.get(p.id).notes, 'fixed typo');
});

test('full close books realized P/L and restores cash', () => {
  const { paper } = setup();
  const p = paper.open({ instrumentId: 'XDUB:AAA', qty: '100', entryPrice: '10', entryAt: '2026-12-01T10:00:00Z' });
  const c = paper.close(p.id, { exitPrice: '12', exitAt: '2026-12-05T10:00:00Z' });
  assert.equal(c.status, 'closed');
  assert.equal(c.exit_proceeds_eur, '1200.00');
  assert.equal(c.realized_pl_eur, '190.00'); // 1200 − (1000 + 10 duty)
  assert.equal(paper.cash(), '10190.00');
  assert.throws(() => paper.close(p.id, { exitPrice: '12' }), /already closed/);
  assert.throws(() => paper.edit(p.id, { qty: 1 }), /Only open/);
});

test('partial close splits cost basis exactly', () => {
  const { paper } = setup();
  const p = paper.open({ instrumentId: 'XDUB:AAA', qty: '3', entryPrice: '10', entryAt: '2026-12-01T10:00:00Z' }); // cost 30.30
  const closed = paper.close(p.id, { qty: '1', exitPrice: '11', exitAt: '2026-12-02T10:00:00Z' });
  const rest = paper.get(p.id);
  assert.equal(closed.entry_cost_eur, '10.10');
  assert.equal(rest.entry_cost_eur, '20.20');
  assert.equal(rest.qty, '2');
  assert.equal(closed.realized_pl_eur, '0.90');
  assert.equal(paper.cash(), '9980.70'); // 10000 − 30.30 + 11.00 (no stamp duty on sales)
  assert.throws(() => paper.close(p.id, { qty: '5', exitPrice: '11' }), /Cannot close 5/);
});

test('exit before entry is rejected', () => {
  const { paper } = setup();
  const p = paper.open({ instrumentId: 'XDUB:AAA', qty: '1', entryPrice: '10', entryAt: '2026-12-05T10:00:00Z' });
  assert.throws(() => paper.close(p.id, { exitPrice: '10', exitAt: '2026-12-01T10:00:00Z' }), /before entry/);
});

test('summary values open positions; stale prices flagged; missing prices excluded', () => {
  const { paper } = setup();
  const a = paper.open({ instrumentId: 'XDUB:AAA', qty: '100', entryPrice: '10' });
  paper.open({ instrumentId: 'XDUB:NOD', qty: '10', entryPrice: '10' });
  const prices = new Map([
    ['XDUB:AAA', { price: 11, asOf: '2026-12-09T11:00:00Z', freshness: { status: 'stale', usable: false, label: 'Stale' } }],
  ]);
  const s = paper.summary(prices);
  assert.equal(s.open.length, 2);
  const va = s.open.find((p) => p.id === a.id).valuation;
  assert.equal(va.stale, true);
  assert.equal(va.unrealizedEur, '90.00');
  assert.equal(s.staleValuedPositions, 1);
  assert.equal(s.unvaluedPositions, 1);
  assert.equal(s.cashEur, '8890.00');
  assert.equal(s.portfolioValueEur, '9990.00'); // cash + AAA net value 1100 (NOD excluded)
});

test('delete restores cash and is logged', () => {
  const { paper } = setup();
  const p = paper.open({ instrumentId: 'XDUB:NOD', qty: '10', entryPrice: '10' });
  paper.remove(p.id);
  assert.equal(paper.cash(), '10000.00');
  const acts = paper.activity().map((a) => a.action);
  assert.deepEqual(acts.slice(0, 2), ['delete', 'open']);
});

test('unknown instrument and bad dates are rejected', () => {
  const { paper } = setup();
  assert.throws(() => paper.open({ instrumentId: 'XDUB:ZZZ', qty: 1, entryPrice: 1 }), /Unknown instrument/);
  assert.throws(() => paper.open({ instrumentId: 'XDUB:AAA', qty: 1, entryPrice: 1, entryAt: 'not a date' }), /valid date/);
});
