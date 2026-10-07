'use strict';
// Node test harness for VQ POS pure logic (app.js exposes Logic via module.exports)
const assert = require('assert');
const L = require('./app.js');

let pass = 0;
function eq(actual, expected, label){
  assert.strictEqual(actual, expected, `${label}: expected ${expected}, got ${actual}`);
  pass++;
  console.log(`  ✓ ${label} = ${actual}`);
}

// ---- Test 1: bill with per-line discount + bill % discount + exclusive GST (multi-rate)
console.log('Test 1: exclusive GST, line disc + 10% bill disc, mixed rates');
const bill1 = L.computeBill([
  { qty:2, price:100, discountPct:10, discountAmt:0, gstRate:18 },
  { qty:1, price:50,  discountPct:0,  discountAmt:0, gstRate:5  },
], { type:'pct', value:10 }, 'exclusive');
eq(bill1.subtotal, 250, 'subtotal');
eq(bill1.lineDiscountTotal, 20, 'lineDiscountTotal');
eq(bill1.billDiscountAmt, 23, 'billDiscountAmt');
eq(bill1.lines[0].discNet, 162, 'line A discNet');
eq(bill1.lines[0].gst, 29.16, 'line A gst 18%');
eq(bill1.lines[0].lineTotal, 191.16, 'line A total');
eq(bill1.lines[1].discNet, 45, 'line B discNet');
eq(bill1.lines[1].gst, 2.25, 'line B gst 5%');
eq(bill1.lines[1].lineTotal, 47.25, 'line B total');
eq(bill1.totalGst, 31.41, 'totalGst');
eq(bill1.grandTotal, 238.41, 'grandTotal');
eq(bill1.gstByRate['18'].gst, 29.16, 'gstByRate 18%');
eq(bill1.gstByRate['5'].taxable, 45, 'gstByRate 5% taxable');
eq(bill1.lines[0].cgst, 14.58, 'line A CGST (half)');
eq(bill1.lines[0].sgst, 14.58, 'line A SGST (half)');

// ---- Test 2: GST-inclusive price back-out
console.log('Test 2: inclusive GST (₹118 incl 18% → taxable 100, gst 18)');
const bill2 = L.computeBill([{ qty:1, price:118, gstRate:18 }], null, 'inclusive');
eq(bill2.lines[0].taxable, 100, 'inclusive taxable');
eq(bill2.lines[0].gst, 18, 'inclusive gst');
eq(bill2.grandTotal, 118, 'inclusive grandTotal unchanged');
eq(bill2.totalGst, 18, 'inclusive totalGst');

// ---- Test 3: flat ₹ bill discount, capped at subtotal
console.log('Test 3: flat ₹ discount capped');
const bill3 = L.computeBill([{ qty:1, price:40, gstRate:0 }], { type:'flat', value:100 }, 'exclusive');
eq(bill3.billDiscountAmt, 40, 'flat discount capped at net');
eq(bill3.grandTotal, 0, 'grandTotal zero');

// ---- Test 4: cash change calc
console.log('Test 4: cash tender/change');
eq(L.calcChange(500, 238.41), 261.59, 'change for 500 tendered');
eq(L.calcChange(200, 238.41), -38.41, 'negative change = still owed');

// ---- Test 5: full sale flow — stock decrement + daily report
console.log('Test 5: applySaleToState + dailyReport');
const st = {
  orderSeq: 1,
  products: [
    { id:'p1', name:'Chai', price:20, gstRate:5, stock:10, lowAt:3 },
    { id:'p2', name:'Choco', price:100, gstRate:18, stock:5, lowAt:2 },
  ],
  sales: [], settings:{ currency:'₹' }, users:[]
};
const b = L.computeBill([
  { qty:2, price:20, gstRate:5 }, { qty:1, price:100, gstRate:18 }
], null, 'exclusive');
// chai: 40 + 2 = 42 ; choco: 100 + 18 = 118 ; total 160
eq(b.grandTotal, 160, 'sale bill total');
const r1 = L.applySaleToState(st, {
  items:[{productId:'p1',qty:2,name:'Chai',lineTotal:42},{productId:'p2',qty:1,name:'Choco',lineTotal:118}], payments:[{method:'cash',amount:160}],
  subtotal:b.subtotal, lineDiscountTotal:0, billDiscountAmt:0, taxMode:'exclusive',
  taxableBase:b.taxableBase, gstByRate:b.gstByRate, totalGst:b.totalGst, total:b.grandTotal,
  customer:{name:'Test'}, cashier:'Owner'
});
eq(r1.state.products[0].stock, 8, 'chai stock 10→8');
eq(r1.state.products[1].stock, 4, 'choco stock 5→4');
eq(r1.sale.orderNo, 'VQ-0001', 'order number sequence');
eq(r1.state.orderSeq, 2, 'orderSeq incremented');

// second sale, split payment, different day check not needed — same day
const b2 = L.computeBill([{ qty:5, price:20, gstRate:5 }], { type:'pct', value:10 }, 'exclusive');
// 100 − 10 = 90 ; gst 4.5 ; total 94.5
const r2s = L.applySaleToState(r1.state, {
  items:[{productId:'p1',qty:5,name:'Chai',lineTotal:94.5}], payments:[{method:'cash',amount:50},{method:'upi',amount:44.5}],
  subtotal:b2.subtotal, lineDiscountTotal:0, billDiscountAmt:b2.billDiscountAmt, taxMode:'exclusive',
  taxableBase:b2.taxableBase, gstByRate:b2.gstByRate, totalGst:b2.totalGst, total:b2.grandTotal,
  customer:{}, cashier:'Owner'
});
eq(r2s.state.products[0].stock, 3, 'chai stock 8→3');
eq(r2s.sale.orderNo, 'VQ-0002', 'second order number');

const rep = L.dailyReport(r2s.state.sales, L.todayStr());
eq(rep.bills, 2, 'report: 2 bills');
eq(rep.gross, 254.5, 'report: gross 160+94.5');
eq(rep.gst, 24.5, 'report: gst 20+4.5');
eq(rep.net, 230, 'report: net = gross − gst');
eq(rep.itemsSold, 8, 'report: items sold 3+5');
eq(rep.byPayment.cash, 210, 'report: cash 160+50');
eq(rep.byPayment.upi, 44.5, 'report: upi 44.5');
eq(rep.topProducts[0].name, 'Chai', 'report: top product');
eq(rep.topProducts[0].qty, 7, 'report: top product qty');
eq(rep.gstByRate['5'].gst, 6.5, 'report: 5% gst collected');
eq(rep.gstByRate['18'].gst, 18, 'report: 18% gst collected');

// ---- Test 6: stock underflow warning
console.log('Test 6: oversell warning');
const r3 = L.applySaleToState(r2s.state, {
  items:[{productId:'p2',qty:99}], payments:[{method:'card',amount:1}],
  total:1, customer:{}, cashier:'Owner', subtotal:1, gstByRate:{}, totalGst:0
});
eq(r3.state.products[1].stock, 0, 'stock floored at 0');
eq(r3.warnings.length > 0, true, 'oversell warning emitted');

console.log(`\nALL ${pass} assertions passed.`);
