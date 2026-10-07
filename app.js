'use strict';
/* ============================================================
   VQ POS — simple offline retail POS (Square-for-Retail style)
   Single-page app, all data in localStorage. No backend.
   ============================================================ */

/* ---------------- Pure logic (no DOM — unit-testable) ---------------- */
function r2(n){ return Math.round((Number(n) + Number.EPSILON) * 100) / 100; }

/**
 * Compute a bill.
 * lines: [{qty, price, discountPct?, discountAmt?, gstRate}]
 * billDiscount: {type:'pct'|'flat', value} | null
 * taxMode: 'exclusive' | 'inclusive'
 */
function computeBill(lines, billDiscount, taxMode){
  const detail = lines.map(l => {
    const gross = r2(l.qty * l.price);
    let ld = 0;
    if (l.discountPct) ld += gross * (l.discountPct / 100);
    if (l.discountAmt) ld += l.discountAmt;
    ld = r2(Math.min(ld, gross));
    return { qty:l.qty, price:l.price, gstRate:l.gstRate||0, gross, lineDiscount:ld, net:r2(gross-ld) };
  });
  const subtotal = r2(detail.reduce((s,d)=>s+d.gross,0));
  const lineDiscountTotal = r2(detail.reduce((s,d)=>s+d.lineDiscount,0));
  const netSubtotal = r2(subtotal - lineDiscountTotal);
  let billDiscountAmt = 0;
  if (billDiscount && billDiscount.value > 0){
    billDiscountAmt = billDiscount.type === 'pct'
      ? netSubtotal * billDiscount.value / 100
      : billDiscount.value;
    billDiscountAmt = r2(Math.min(billDiscountAmt, netSubtotal));
  }
  const factor = netSubtotal > 0 ? (netSubtotal - billDiscountAmt) / netSubtotal : 0;

  const gstByRate = {};
  let totalGst = 0, taxableBase = 0, grandTotal = 0;
  const out = detail.map(d => {
    const discNet = r2(d.net * factor);
    let taxable, gst;
    if (taxMode === 'inclusive'){
      const div = 1 + d.gstRate/100;
      taxable = r2(discNet / div);
      gst = r2(discNet - taxable);
    } else {
      taxable = discNet;
      gst = r2(taxable * d.gstRate/100);
    }
    totalGst = r2(totalGst + gst);
    taxableBase = r2(taxableBase + taxable);
    const lineTotal = taxMode === 'inclusive' ? discNet : r2(discNet + gst);
    grandTotal = r2(grandTotal + lineTotal);
    const key = String(d.gstRate);
    if (!gstByRate[key]) gstByRate[key] = { taxable:0, gst:0 };
    gstByRate[key].taxable = r2(gstByRate[key].taxable + taxable);
    gstByRate[key].gst = r2(gstByRate[key].gst + gst);
    return Object.assign({}, d, { discNet, taxable, gst,
      cgst:r2(gst/2), sgst:r2(gst/2), lineTotal });
  });
  return { lines:out, subtotal, lineDiscountTotal, billDiscountAmt,
           taxableBase, gstByRate, totalGst:r2(totalGst), grandTotal };
}

/** Cash change (can be negative = still owed). */
function calcChange(tendered, total){ return r2(Number(tendered||0) - Number(total||0)); }

/**
 * Apply a completed sale to state: decrement stock, append sale, bump seq.
 * sale.items: [{productId, qty}]
 * Returns { state, warnings } (pure — caller persists).
 */
function applySaleToState(state, sale){
  const prods = state.products.map(p => Object.assign({}, p));
  const warnings = [];
  for (const it of sale.items){
    const p = prods.find(x => x.id === it.productId);
    if (!p){ warnings.push('Unknown product id ' + it.productId); continue; }
    if (p.stock < it.qty) warnings.push(p.name + ': only ' + p.stock + ' in stock, sold ' + it.qty);
    p.stock = Math.max(0, p.stock - it.qty);
  }
  const orderNo = 'VQ-' + String(state.orderSeq).padStart(4,'0');
  const saleRec = Object.assign({}, sale, { id:'s'+Date.now()+Math.floor(Math.random()*999), orderNo, ts:Date.now() });
  const newState = Object.assign({}, state, {
    products: prods,
    sales: state.sales.concat([saleRec]),
    orderSeq: state.orderSeq + 1
  });
  return { state:newState, sale:saleRec, warnings };
}

/** Daily report for a local date string 'YYYY-MM-DD'. */
function dailyReport(sales, dateStr){
  const day = sales.filter(s => toLocalDateStr(s.ts) === dateStr);
  const gross = r2(day.reduce((s,x)=>s+x.total,0));
  const gst = r2(day.reduce((s,x)=>s+(x.totalGst||0),0));
  const itemsSold = day.reduce((s,x)=>s+x.items.reduce((a,i)=>a+i.qty,0),0);
  const discounts = r2(day.reduce((s,x)=>s+(x.billDiscountAmt||0)+(x.lineDiscountTotal||0),0));
  const byPayment = {};
  day.forEach(x => (x.payments||[]).forEach(p => {
    byPayment[p.method] = r2((byPayment[p.method]||0) + p.amount);
  }));
  const prodMap = {};
  day.forEach(x => x.items.forEach(i => {
    if (!prodMap[i.name]) prodMap[i.name] = { name:i.name, qty:0, revenue:0 };
    prodMap[i.name].qty += i.qty;
    prodMap[i.name].revenue = r2(prodMap[i.name].revenue + i.lineTotal);
  }));
  const topProducts = Object.values(prodMap).sort((a,b)=>b.qty-a.qty).slice(0,10);
  const gstByRate = {};
  day.forEach(x => Object.entries(x.gstByRate||{}).forEach(([rate,g]) => {
    if (!gstByRate[rate]) gstByRate[rate] = { taxable:0, gst:0 };
    gstByRate[rate].taxable = r2(gstByRate[rate].taxable + g.taxable);
    gstByRate[rate].gst = r2(gstByRate[rate].gst + g.gst);
  }));
  return { date:dateStr, bills:day.length, gross, gst, net:r2(gross-gst),
           itemsSold, discounts, byPayment, topProducts, gstByRate, sales:day };
}

function toLocalDateStr(ts){
  const d = new Date(ts);
  const m = String(d.getMonth()+1).padStart(2,'0');
  const dd = String(d.getDate()).padStart(2,'0');
  return d.getFullYear()+'-'+m+'-'+dd;
}
function todayStr(){ return toLocalDateStr(Date.now()); }
function money(n, sym){ return (sym||'₹') + Number(n||0).toFixed(2); }
function uid(prefix){ return (prefix||'p') + Date.now().toString(36) + Math.floor(Math.random()*9999); }

const Logic = { r2, computeBill, calcChange, applySaleToState, dailyReport,
                toLocalDateStr, todayStr, money, uid };
if (typeof module !== 'undefined' && module.exports) module.exports = Logic;

/* ---------------- State (localStorage, memory fallback) ---------------- */
const LS_KEY = 'vqpos_v1';
let memStore = null;
function lsGet(){
  try { if (typeof localStorage !== 'undefined') return localStorage.getItem(LS_KEY); } catch(e){}
  return memStore;
}
function lsSet(v){
  try { if (typeof localStorage !== 'undefined'){ localStorage.setItem(LS_KEY, v); return; } } catch(e){}
  memStore = v;
}
let DB = null;   // {products, sales, settings, users, orderSeq}
let cart = [];   // [{productId, qty, discountPct, discountAmt}]
let currentUser = null;
let pinBuffer = '';
let activeCategory = 'All';
let billDiscType = 'pct';
let taxMode = 'exclusive';
let payMethod = 'cash';
let splitRows = [];
let lastBill = null;   // computed bill preview for current cart
let lastSale = null;   // last completed sale (for receipt)

function defaultState(){
  return {
    orderSeq: 1,
    users: [
      { name:'Owner',   pin:'1234', role:'owner' },
      { name:'Cashier', pin:'1111', role:'cashier' }
    ],
    settings: {
      storeName:'My Store', address:'', phone:'', gstin:'',
      currency:'₹', defaultGst:18
    },
    products: [
      { id:uid('p'), name:'Basmati Rice 1kg',  sku:'GRO-001', category:'Grocery',   price:145, gstRate:5,  stock:40, lowAt:5 },
      { id:uid('p'), name:'Whole Wheat Atta 5kg', sku:'GRO-002', category:'Grocery', price:289, gstRate:5,  stock:25, lowAt:5 },
      { id:uid('p'), name:'Masala Chai 250g',  sku:'BEV-001', category:'Beverages', price:160, gstRate:5,  stock:30, lowAt:5 },
      { id:uid('p'), name:'Cold Coffee 300ml', sku:'BEV-002', category:'Beverages', price:60,  gstRate:12, stock:50, lowAt:8 },
      { id:uid('p'), name:'Potato Chips 150g', sku:'SNK-001', category:'Snacks',    price:35,  gstRate:12, stock:100, lowAt:15 },
      { id:uid('p'), name:'Chocolate Bar 100g',sku:'SNK-002', category:'Snacks',    price:99,  gstRate:18, stock:60, lowAt:10 },
      { id:uid('p'), name:'Notebook A4 200pg', sku:'STN-001', category:'Stationery',price:85,  gstRate:12, stock:45, lowAt:8 },
      { id:uid('p'), name:'Ball Pen (Blue)',   sku:'STN-002', category:'Stationery',price:15,  gstRate:12, stock:200, lowAt:20 }
    ],
    sales: []
  };
}
function loadState(){
  const raw = lsGet();
  if (raw){ try { DB = JSON.parse(raw); return; } catch(e){} }
  DB = defaultState();
  saveState();
}
function saveState(){ lsSet(JSON.stringify(DB)); }
function findProduct(id){ return DB.products.find(p=>p.id===id); }
function categories(){
  const cats = [...new Set(DB.products.map(p=>p.category||'General'))].sort();
  return ['All', ...cats];
}

/* ---------------- Auth (PIN, owner/cashier roles) ---------------- */
function pinPress(k){
  const disp = document.getElementById('pin-display');
  const msg = document.getElementById('login-msg');
  if (k === 'C') pinBuffer = '';
  else if (k === '⌫') pinBuffer = pinBuffer.slice(0,-1);
  else if (pinBuffer.length < 8) pinBuffer += k;
  disp.textContent = '•'.repeat(Math.max(pinBuffer.length,1)) ;
  msg.textContent = '';
  if (pinBuffer.length >= 4){
    const u = DB.users.find(x => x.pin === pinBuffer);
    if (u){ login(u); return; }
    if (pinBuffer.length >= 8){ msg.textContent = 'Wrong PIN'; pinBuffer=''; disp.textContent='••••'; }
  }
}
function login(u){
  currentUser = u; pinBuffer = '';
  document.getElementById('login-overlay').classList.add('hidden');
  document.getElementById('app').classList.remove('hidden');
  document.getElementById('user-badge').textContent = u.name + ' · ' + u.role;
  document.querySelectorAll('.owner-only').forEach(el => {
    el.style.display = (u.role === 'owner') ? '' : 'none';
  });
  showScreen('sale');
  tickClock(); setInterval(tickClock, 1000);
}
function logout(){ location.reload(); }
function tickClock(){
  const el = document.getElementById('clock');
  if (el) el.textContent = new Date().toLocaleString('en-IN',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'});
}

/* ---------------- Screen navigation ---------------- */
function showScreen(name){
  ['sale','catalog','reports','settings'].forEach(s => {
    document.getElementById('screen-'+s).classList.toggle('hidden', s!==name);
    document.getElementById('tab-'+s).classList.toggle('active', s===name);
  });
  if (name==='sale') renderTiles();
  if (name==='catalog') renderCatalog();
  if (name==='reports') renderReports();
  if (name==='settings') loadSettingsForm();
}

/* ---------------- Sale screen: tiles ---------------- */
function renderTiles(){
  const q = (document.getElementById('tile-search').value||'').toLowerCase();
  const tabs = document.getElementById('cat-tabs');
  tabs.innerHTML = categories().map(c =>
    '<button class="cat-tab'+(c===activeCategory?' active':'')+'" onclick="setCategory(\''+c.replace(/'/g,"\\'")+'\')">'+esc(c)+'</button>'
  ).join('');
  const grid = document.getElementById('tile-grid');
  const list = DB.products.filter(p => {
    const okCat = activeCategory==='All' || (p.category||'General')===activeCategory;
    const okQ = !q || p.name.toLowerCase().includes(q) || (p.sku||'').toLowerCase().includes(q);
    return okCat && okQ;
  });
  if (!list.length){ grid.innerHTML = '<div class="empty-tiles">No products found. Add products in 📦 Catalog.</div>'; return; }
  grid.innerHTML = list.map(p => {
    const out = p.stock <= 0;
    const low = !out && p.stock <= (p.lowAt||5);
    return '<div class="tile'+(out?' out':'')+'" onclick="tileTap(\''+p.id+'\')" title="'+esc(p.name)+'">'
      + (low ? '<span class="t-low">LOW</span>' : '')
      + '<div class="t-name">'+esc(p.name)+'</div>'
      + '<div class="t-price">'+money(p.price, DB.settings.currency)+'</div>'
      + '<div class="t-stock">'+(out?'Out of stock':('Stock: '+p.stock))+'</div>'
      + '</div>';
  }).join('');
}
function setCategory(c){ activeCategory = c; renderTiles(); }
function tileTap(id){
  const p = findProduct(id);
  if (!p || p.stock <= 0) return;
  const line = cart.find(l => l.productId === id);
  const inCart = line ? line.qty : 0;
  if (inCart >= p.stock){ alert('Only '+p.stock+' in stock for '+p.name); return; }
  if (line) line.qty++;
  else cart.push({ productId:id, qty:1, discountPct:0, discountAmt:0 });
  renderCart();
}
function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

/* ---------------- Cart ---------------- */
function cartLinesForBill(){
  return cart.map(l => {
    const p = findProduct(l.productId);
    return { qty:l.qty, price:p.price, discountPct:l.discountPct||0, discountAmt:l.discountAmt||0, gstRate:p.gstRate||0 };
  });
}
function renderCart(){
  const box = document.getElementById('cart-lines');
  if (!cart.length){
    box.innerHTML = '<div class="cart-empty">Tap a product tile to add it to the bill.</div>';
  } else {
    box.innerHTML = cart.map((l,i) => {
      const p = findProduct(l.productId);
      const gross = r2(l.qty * p.price);
      const discLbl = (l.discountPct||l.discountAmt)
        ? ' <span class="cl-disc" onclick="editLineDiscount('+i+')">−'+(l.discountPct?l.discountPct+'%':'')+(l.discountAmt?money(l.discountAmt,DB.settings.currency):'')+'</span>' : '';
      return '<div class="cart-line">'
        + '<div class="cl-info"><div class="cl-name">'+esc(p.name)+'</div>'
        + '<div class="cl-price">'+money(p.price,DB.settings.currency)+' × GST '+p.gstRate+'%'+discLbl
        + ' <span class="cl-disc" onclick="editLineDiscount('+i+')">[disc]</span></div></div>'
        + '<div class="qty"><button onclick="chQty('+i+',-1)">−</button><span>'+l.qty+'</span><button onclick="chQty('+i+',1)">+</button></div>'
        + '<div class="cl-total">'+money(gross,DB.settings.currency)+'</div>'
        + '<button class="cl-x" onclick="rmLine('+i+')">✕</button></div>';
    }).join('');
  }
  const billDiscount = { type:billDiscType, value:Number(document.getElementById('bill-disc').value||0) };
  lastBill = computeBill(cartLinesForBill(), billDiscount, taxMode);
  const b = lastBill, cur = DB.settings.currency;
  const gstRows = Object.entries(b.gstByRate).filter(([,g])=>g.gst>0).map(([rate,g]) =>
    '<div class="tot-row"><span>GST '+rate+'% (CGST '+money(g.gst/2,cur)+' + SGST '+money(g.gst/2,cur)+')</span><span>'+money(g.gst,cur)+'</span></div>'
  ).join('');
  document.getElementById('cart-totals').innerHTML =
      '<div class="tot-row"><span>Subtotal</span><span>'+money(b.subtotal,cur)+'</span></div>'
    + (b.lineDiscountTotal>0 ? '<div class="tot-row"><span>Line discounts</span><span class="neg">−'+money(b.lineDiscountTotal,cur)+'</span></div>' : '')
    + (b.billDiscountAmt>0 ? '<div class="tot-row"><span>Bill discount</span><span class="neg">−'+money(b.billDiscountAmt,cur)+'</span></div>' : '')
    + gstRows
    + (b.totalGst>0 && taxMode==='inclusive' ? '<div class="tot-row"><span style="color:var(--muted)">(incl. GST of '+money(b.totalGst,cur)+')</span></div>' : '')
    + '<div class="tot-row grand"><span>Total</span><span>'+money(b.grandTotal,cur)+'</span></div>';
  document.getElementById('charge-btn').textContent = 'Charge ' + money(b.grandTotal,cur);
  document.getElementById('disc-type-pct').classList.toggle('active', billDiscType==='pct');
  document.getElementById('disc-type-flat').classList.toggle('active', billDiscType==='flat');
  document.getElementById('tax-excl').classList.toggle('active', taxMode==='exclusive');
  document.getElementById('tax-incl').classList.toggle('active', taxMode==='inclusive');
}
function chQty(i,d){
  const l = cart[i]; if (!l) return;
  const p = findProduct(l.productId);
  if (d>0 && l.qty >= p.stock){ alert('Only '+p.stock+' in stock for '+p.name); return; }
  l.qty += d;
  if (l.qty <= 0) cart.splice(i,1);
  renderCart();
}
function rmLine(i){ cart.splice(i,1); renderCart(); }
function clearCart(){ cart = []; document.getElementById('bill-disc').value = 0; renderCart(); }
function editLineDiscount(i){
  const l = cart[i]; if (!l) return;
  const v = prompt('Line discount for '+findProduct(l.productId).name+' — enter like "10%" or "25" (₹):', l.discountPct ? l.discountPct+'%' : (l.discountAmt||''));
  if (v === null) return;
  l.discountPct = 0; l.discountAmt = 0;
  const t = v.trim();
  if (t.endsWith('%')) l.discountPct = Math.min(100, Math.max(0, Number(t.slice(0,-1))||0));
  else l.discountAmt = Math.max(0, Number(t)||0);
  renderCart();
}
function setBillDiscType(t){ billDiscType = t; renderCart(); }
function setTaxMode(m){ taxMode = m; renderCart(); }

/* ---------------- Checkout ---------------- */
function openCheckout(){
  if (!cart.length){ alert('Cart is empty.'); return; }
  renderCart();
  document.getElementById('co-total').textContent = money(lastBill.grandTotal, DB.settings.currency);
  setPayMethod('cash');
  document.getElementById('checkout-modal').classList.remove('hidden');
}
function closeCheckout(){ document.getElementById('checkout-modal').classList.add('hidden'); }
function setPayMethod(m){
  payMethod = m;
  ['cash','card','upi','split'].forEach(x => {
    document.getElementById('pay-'+x).classList.toggle('hidden', x!==m);
  });
  document.querySelectorAll('.pay-tab').forEach((b,i) => b.classList.toggle('active', ['cash','card','upi','split'][i]===m));
  if (m==='cash'){ document.getElementById('cash-tendered').value=''; renderCashChange(); }
  if (m==='split'){ splitRows = [{method:'cash', amount:0},{method:'upi', amount:0}]; renderSplitRows(); }
}
function addDenom(d){
  const el = document.getElementById('cash-tendered');
  el.value = r2(Number(el.value||0) + d);
  renderCashChange();
}
function exactCash(){
  document.getElementById('cash-tendered').value = lastBill.grandTotal;
  renderCashChange();
}
function renderCashChange(){
  const t = Number(document.getElementById('cash-tendered').value||0);
  const ch = calcChange(t, lastBill.grandTotal);
  const el = document.getElementById('cash-change');
  el.textContent = money(ch, DB.settings.currency);
  el.classList.toggle('under', ch < 0);
}
function renderSplitRows(){
  document.getElementById('split-rows').innerHTML = splitRows.map((r,i) =>
    '<div class="split-row"><select onchange="splitRows['+i+'].method=this.value">'
    + ['cash','card','upi'].map(m=>'<option value="'+m+'"'+(r.method===m?' selected':'')+'>'+m.toUpperCase()+'</option>').join('')
    + '</select><input class="input" type="number" min="0" placeholder="Amount" value="'+(r.amount||'')+'" oninput="splitRows['+i+'].amount=Number(this.value||0);renderSplitRemaining()">'
    + '<button class="btn small" onclick="splitRows.splice('+i+',1);renderSplitRows()">✕</button></div>'
  ).join('');
  renderSplitRemaining();
}
function addSplitRow(){ splitRows.push({method:'cash', amount:0}); renderSplitRows(); }
function renderSplitRemaining(){
  const paid = r2(splitRows.reduce((s,r)=>s+Number(r.amount||0),0));
  const rem = r2(lastBill.grandTotal - paid);
  const el = document.getElementById('split-remaining');
  el.textContent = money(rem, DB.settings.currency);
  el.classList.toggle('under', rem !== 0);
}
function splitPaidTotal(){ return r2(splitRows.reduce((s,r)=>s+Number(r.amount||0),0)); }

function completeSale(){
  renderCart();
  const b = lastBill, cur = DB.settings.currency;
  let payments = [], change = 0, ref = '';
  if (payMethod === 'cash'){
    const tendered = Number(document.getElementById('cash-tendered').value||0);
    if (tendered < b.grandTotal){ alert('Tendered amount is less than the total.'); return; }
    change = calcChange(tendered, b.grandTotal);
    payments = [{ method:'cash', amount:b.grandTotal, tendered, change }];
  } else if (payMethod === 'card'){
    ref = document.getElementById('card-ref').value.trim();
    payments = [{ method:'card', amount:b.grandTotal, ref }];
  } else if (payMethod === 'upi'){
    ref = document.getElementById('upi-ref').value.trim();
    payments = [{ method:'upi', amount:b.grandTotal, ref }];
  } else {
    if (splitPaidTotal() !== b.grandTotal){ alert('Split amounts must add up to the total.'); return; }
    payments = splitRows.filter(r=>r.amount>0).map(r=>({method:r.method, amount:r2(r.amount)}));
  }
  const items = cart.map((l,i) => {
    const p = findProduct(l.productId);
    const bl = b.lines[i];
    return { productId:p.id, name:p.name, sku:p.sku, qty:l.qty, price:p.price,
             gstRate:p.gstRate, discountPct:l.discountPct||0, discountAmt:l.discountAmt||0,
             lineDiscount:bl.lineDiscount, taxable:bl.taxable, gst:bl.gst, cgst:bl.cgst, sgst:bl.sgst, lineTotal:bl.lineTotal };
  });
  const saleDraft = {
    items, payments,
    subtotal:b.subtotal, lineDiscountTotal:b.lineDiscountTotal,
    billDiscountAmt:b.billDiscountAmt, billDiscount:{type:billDiscType, value:Number(document.getElementById('bill-disc').value||0)},
    taxMode, taxableBase:b.taxableBase, gstByRate:b.gstByRate, totalGst:b.totalGst, total:b.grandTotal, change,
    customer:{ name:document.getElementById('cust-name').value.trim(), phone:document.getElementById('cust-phone').value.trim() },
    cashier: currentUser ? currentUser.name : '—'
  };
  const res = applySaleToState(DB, saleDraft);
  DB = res.state; saveState();
  if (res.warnings.length) alert('Note:\n' + res.warnings.join('\n'));
  lastSale = res.sale;
  closeCheckout();
  showReceipt(lastSale);
  cart = [];
  document.getElementById('bill-disc').value = 0;
  document.getElementById('cust-name').value = ''; document.getElementById('cust-phone').value = '';
  renderCart(); renderTiles();
}

/* ---------------- Receipt ---------------- */
function showReceipt(s){
  const st = DB.settings, cur = st.currency;
  const payLbl = s.payments.map(p => p.method.toUpperCase() + (p.change>0 ? ' (change '+money(p.change,cur)+')' : '')).join(' + ');
  const rows = s.items.map(i =>
    '<tr><td>'+esc(i.name)+'<br><small>'+i.qty+' × '+money(i.price,cur)+(i.lineDiscount>0?' −'+money(i.lineDiscount,cur):'')+'</small></td>'
    + '<td class="r-right">'+money(i.lineTotal,cur)+'</td></tr>').join('');
  const gstRows = Object.entries(s.gstByRate||{}).filter(([,g])=>g.gst>0).map(([rate,g]) =>
    '<tr><td>GST '+rate+'% <small>(CGST '+money(g.gst/2,cur)+' + SGST '+money(g.gst/2,cur)+')</small></td>'
    + '<td class="r-right">'+money(g.gst,cur)+'</td></tr>').join('');
  document.getElementById('receipt-print').innerHTML =
      '<h2>'+esc(st.storeName)+'</h2>'
    + '<div class="r-center">'+esc(st.address||'')+(st.phone?'<br>Ph: '+esc(st.phone):'')+(st.gstin?'<br>GSTIN: '+esc(st.gstin):'')+'</div><hr>'
    + '<div>Order: <b>'+s.orderNo+'</b><br>Date: '+new Date(s.ts).toLocaleString('en-IN')
    + '<br>Cashier: '+esc(s.cashier||'—')
    + (s.customer.name?'<br>Customer: '+esc(s.customer.name):'')+(s.customer.phone?' ('+esc(s.customer.phone)+')':'')+'</div><hr>'
    + '<table>'+rows+'</table><hr><table>'
    + '<tr><td>Subtotal</td><td class="r-right">'+money(s.subtotal,cur)+'</td></tr>'
    + (s.billDiscountAmt>0?'<tr><td>Bill discount</td><td class="r-right">−'+money(s.billDiscountAmt,cur)+'</td></tr>':'')
    + gstRows
    + '<tr><td class="r-total">TOTAL</td><td class="r-right r-total">'+money(s.total,cur)+'</td></tr></table><hr>'
    + '<div>Paid: '+esc(payLbl)+'</div>'
    + '<div class="r-center"><br>Thank you, visit again!<br><small>Powered by VQ POS</small></div>';
  document.getElementById('receipt-modal').classList.remove('hidden');
}
function printReceipt(){ window.print(); }
function closeReceipt(){ document.getElementById('receipt-modal').classList.add('hidden'); }
function newSaleAfterReceipt(){ closeReceipt(); showScreen('sale'); }

/* ---------------- Catalog CRUD ---------------- */
function renderCatalog(){
  const q = (document.getElementById('catalog-search').value||'').toLowerCase();
  const body = document.getElementById('catalog-body');
  const list = DB.products.filter(p => !q || p.name.toLowerCase().includes(q) || (p.sku||'').toLowerCase().includes(q) || (p.category||'').toLowerCase().includes(q));
  body.innerHTML = list.map(p => {
    const low = p.stock <= (p.lowAt||5);
    return '<tr'+(low?' class="low"':'')+'>'
      + '<td><b>'+esc(p.name)+'</b>'+(low?' ⚠️':'')+'</td>'
      + '<td>'+esc(p.sku||'—')+'</td><td>'+esc(p.category||'General')+'</td>'
      + '<td>'+money(p.price,DB.settings.currency)+'</td><td>'+p.gstRate+'%</td><td>'+p.stock+'</td>'
      + '<td><button class="icon-btn" onclick="openProductEditor(\''+p.id+'\')" title="Edit">✏️</button>'
      + '<button class="icon-btn" onclick="deleteProduct(\''+p.id+'\')" title="Delete">🗑</button></td></tr>';
  }).join('') || '<tr><td colspan="7" style="text-align:center" class="muted">No products.</td></tr>';
  const lows = DB.products.filter(p => p.stock <= (p.lowAt||5));
  const banner = document.getElementById('lowstock-banner');
  if (lows.length){ banner.classList.remove('hidden'); banner.textContent = '⚠️ Low stock: ' + lows.map(p=>p.name+' ('+p.stock+')').join(', '); }
  else banner.classList.add('hidden');
  const dl = document.getElementById('cat-datalist');
  dl.innerHTML = [...new Set(DB.products.map(p=>p.category).filter(Boolean))].map(c=>'<option value="'+esc(c)+'">').join('');
}
function openProductEditor(id){
  const m = document.getElementById('product-modal');
  const p = id ? findProduct(id) : null;
  document.getElementById('pm-title').textContent = p ? 'Edit product' : 'Add product';
  document.getElementById('pm-id').value = p ? p.id : '';
  document.getElementById('pm-name').value = p ? p.name : '';
  document.getElementById('pm-sku').value = p ? (p.sku||'') : '';
  document.getElementById('pm-category').value = p ? (p.category||'') : '';
  document.getElementById('pm-price').value = p ? p.price : '';
  document.getElementById('pm-gst').value = p ? p.gstRate : DB.settings.defaultGst;
  document.getElementById('pm-stock').value = p ? p.stock : 0;
  document.getElementById('pm-low').value = p ? (p.lowAt||5) : 5;
  m.classList.remove('hidden');
  renderCatalog(); // refresh datalist behind modal
}
function closeProductEditor(){ document.getElementById('product-modal').classList.add('hidden'); }
function saveProduct(){
  const id = document.getElementById('pm-id').value;
  const name = document.getElementById('pm-name').value.trim();
  const price = Number(document.getElementById('pm-price').value);
  if (!name){ alert('Name is required.'); return; }
  if (!(price >= 0)){ alert('Enter a valid price.'); return; }
  const data = {
    name,
    sku: document.getElementById('pm-sku').value.trim() || ('SKU-'+Math.floor(Math.random()*90000+10000)),
    category: document.getElementById('pm-category').value.trim() || 'General',
    price: r2(price),
    gstRate: Number(document.getElementById('pm-gst').value||0),
    stock: Math.max(0, Math.floor(Number(document.getElementById('pm-stock').value||0))),
    lowAt: Math.max(0, Math.floor(Number(document.getElementById('pm-low').value||5)))
  };
  if (id){
    const p = findProduct(id);
    if (p) Object.assign(p, data);
  } else {
    DB.products.push(Object.assign({ id:uid('p') }, data));
  }
  saveState(); closeProductEditor(); renderCatalog(); renderTiles();
}
function deleteProduct(id){
  const p = findProduct(id);
  if (!p) return;
  if (!confirm('Delete "'+p.name+'"? Past sales keep their own copy of the name.')) return;
  DB.products = DB.products.filter(x => x.id !== id);
  cart = cart.filter(l => l.productId !== id);
  saveState(); renderCatalog(); renderTiles(); renderCart();
}
function exportCatalogCSV(){
  const rows = [['name','sku','category','price','gstRate','stock','lowAt']]
    .concat(DB.products.map(p => [p.name,p.sku,p.category,p.price,p.gstRate,p.stock,p.lowAt||5]));
  downloadCSV('catalog.csv', rows);
}
function importCatalogCSV(ev){
  const f = ev.target.files[0]; if (!f) return;
  const rd = new FileReader();
  rd.onload = () => {
    try {
      const lines = String(rd.result).split(/\r?\n/).filter(l=>l.trim());
      const head = lines[0].split(',').map(h=>h.trim().toLowerCase());
      let added = 0;
      for (let i=1;i<lines.length;i++){
        const cols = lines[i].split(',').map(c=>c.trim());
        const g = k => cols[head.indexOf(k)] || '';
        const name = g('name'); if (!name) continue;
        DB.products.push({ id:uid('p'), name, sku:g('sku')||('SKU-'+Math.floor(Math.random()*90000+10000)),
          category:g('category')||'General', price:r2(Number(g('price'))||0), gstRate:Number(g('gstrate'))||DB.settings.defaultGst,
          stock:Math.max(0,Math.floor(Number(g('stock'))||0)), lowAt:Math.max(0,Math.floor(Number(g('lowat'))||5)) });
        added++;
      }
      saveState(); renderCatalog(); renderTiles();
      alert('Imported '+added+' products.');
    } catch(e){ alert('Could not parse CSV: '+e.message); }
  };
  rd.readAsText(f);
  ev.target.value = '';
}
function downloadCSV(filename, rows){
  const csv = rows.map(r => r.map(c => '"'+String(c==null?'':c).replace(/"/g,'""')+'"').join(',')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv],{type:'text/csv'}));
  a.download = filename; a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href), 2000);
}

/* ---------------- Reports ---------------- */
function setReportDate(which){
  const d = new Date();
  if (which==='yesterday') d.setDate(d.getDate()-1);
  document.getElementById('report-date').value = toLocalDateStr(d.getTime());
  renderReports();
}
function renderReports(){
  const inp = document.getElementById('report-date');
  if (!inp.value) inp.value = todayStr();
  const rep = dailyReport(DB.sales, inp.value);
  const cur = DB.settings.currency;
  document.getElementById('history-date-label').textContent = inp.value;
  document.getElementById('kpi-row').innerHTML =
      kpi('Gross sales', money(rep.gross,cur), 'green')
    + kpi('GST collected', money(rep.gst,cur), '')
    + kpi('Net (ex-GST)', money(rep.net,cur), '')
    + kpi('Bills', rep.bills, '')
    + kpi('Items sold', rep.itemsSold, '')
    + kpi('Discounts given', money(rep.discounts,cur), '');
  const payMax = Math.max(1, ...Object.values(rep.byPayment));
  document.getElementById('pay-breakdown').innerHTML = Object.keys(rep.byPayment).length
    ? Object.entries(rep.byPayment).map(([m,v]) =>
        '<div class="bar-row"><span class="bar-label">'+m.toUpperCase()+'</span><div class="bar"><div style="width:'+(v/payMax*100)+'%"></div></div><span>'+money(v,cur)+'</span></div>').join('')
    : '<p class="muted">No sales on this date.</p>';
  document.getElementById('top-products').innerHTML = rep.topProducts.length
    ? rep.topProducts.map(t => '<div class="bar-row"><span class="bar-label">'+esc(t.name)+'</span><span>'+t.qty+' × · '+money(t.revenue,cur)+'</span></div>').join('')
    : '<p class="muted">No sales on this date.</p>';
  document.getElementById('gst-breakdown').innerHTML = Object.keys(rep.gstByRate).length
    ? Object.entries(rep.gstByRate).map(([rate,g]) =>
        '<div class="bar-row"><span class="bar-label">'+rate+'%</span><span>Taxable '+money(g.taxable,cur)+' · GST '+money(g.gst,cur)+'</span></div>').join('')
    : '<p class="muted">No GST on this date.</p>';
  document.getElementById('sales-history-body').innerHTML = rep.sales.slice().reverse().map(s =>
    '<tr><td><b>'+s.orderNo+'</b></td><td>'+new Date(s.ts).toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit'})+'</td>'
    + '<td>'+s.items.reduce((a,i)=>a+i.qty,0)+'</td><td>'+s.payments.map(p=>p.method.toUpperCase()).join('+')+'</td>'
    + '<td>'+esc((s.customer&&s.customer.name)||'—')+'</td><td><b>'+money(s.total,cur)+'</b></td>'
    + '<td><button class="icon-btn" onclick="reprintSale(\''+s.id+'\')" title="Reprint receipt">🧾</button></td></tr>'
  ).join('') || '<tr><td colspan="7" style="text-align:center" class="muted">No sales on this date.</td></tr>';
}
function kpi(label, val, cls){ return '<div class="kpi"><div class="k-label">'+label+'</div><div class="k-val '+cls+'">'+val+'</div></div>'; }
function reprintSale(id){
  const s = DB.sales.find(x=>x.id===id);
  if (s) showReceipt(s);
}
function exportSalesCSV(){
  const rows = [['orderNo','date','time','items','qty','total','gst','discount','payment','customer']]
    .concat(DB.sales.map(s => [s.orderNo, toLocalDateStr(s.ts),
      new Date(s.ts).toLocaleTimeString('en-IN'),
      s.items.map(i=>i.name).join('; '), s.items.reduce((a,i)=>a+i.qty,0),
      s.total.toFixed(2), (s.totalGst||0).toFixed(2),
      ((s.billDiscountAmt||0)+(s.lineDiscountTotal||0)).toFixed(2),
      s.payments.map(p=>p.method).join('+'), (s.customer&&s.customer.name)||'']));
  downloadCSV('sales.csv', rows);
}

/* ---------------- Settings ---------------- */
function loadSettingsForm(){
  const st = DB.settings;
  document.getElementById('set-store').value = st.storeName||'';
  document.getElementById('set-address').value = st.address||'';
  document.getElementById('set-phone').value = st.phone||'';
  document.getElementById('set-gstin').value = st.gstin||'';
  document.getElementById('set-currency').value = st.currency||'₹';
  document.getElementById('set-defgst').value = st.defaultGst;
  document.getElementById('set-pin-owner').value = (DB.users.find(u=>u.role==='owner')||{}).pin||'';
  document.getElementById('set-pin-cashier').value = (DB.users.find(u=>u.role==='cashier')||{}).pin||'';
}
function saveSettings(){
  const st = DB.settings;
  st.storeName = document.getElementById('set-store').value.trim() || 'My Store';
  st.address = document.getElementById('set-address').value.trim();
  st.phone = document.getElementById('set-phone').value.trim();
  st.gstin = document.getElementById('set-gstin').value.trim();
  st.currency = document.getElementById('set-currency').value.trim() || '₹';
  st.defaultGst = Number(document.getElementById('set-defgst').value||0);
  saveState();
  document.getElementById('hdr-store').textContent = st.storeName;
  alert('Store settings saved.');
}
function savePins(){
  const o = document.getElementById('set-pin-owner').value.trim();
  const c = document.getElementById('set-pin-cashier').value.trim();
  if (o.length < 4 || c.length < 4){ alert('PINs must be at least 4 digits.'); return; }
  const ou = DB.users.find(u=>u.role==='owner'); if (ou) ou.pin = o;
  const cu = DB.users.find(u=>u.role==='cashier'); if (cu) cu.pin = c;
  saveState(); alert('PINs updated.');
}
function exportBackupJSON(){
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(DB,null,2)],{type:'application/json'}));
  a.download = 'vqpos-backup-'+todayStr()+'.json'; a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href), 2000);
}
function importBackupJSON(ev){
  const f = ev.target.files[0]; if (!f) return;
  const rd = new FileReader();
  rd.onload = () => {
    try {
      const data = JSON.parse(rd.result);
      if (!data.products || !data.settings) throw new Error('not a VQ POS backup');
      if (!confirm('Restore this backup? Current data will be replaced.')) return;
      DB = data; saveState();
      document.getElementById('hdr-store').textContent = DB.settings.storeName;
      renderTiles(); renderCart(); alert('Backup restored.');
    } catch(e){ alert('Invalid backup file.'); }
  };
  rd.readAsText(f);
  ev.target.value = '';
}
function wipeAllData(){
  if (!confirm('Delete ALL products, sales and settings? This cannot be undone.')) return;
  if (!confirm('Really wipe everything?')) return;
  DB = defaultState(); saveState(); cart = [];
  location.reload();
}

/* ---------------- Init ---------------- */
if (typeof document !== 'undefined'){
  document.addEventListener('DOMContentLoaded', () => {
    loadState();
    document.getElementById('hdr-store').textContent = DB.settings.storeName || 'VQ POS';
    document.getElementById('tile-search').addEventListener('keydown', e => { if (e.key==='Enter') tileTapFirstVisible(); });
    renderTiles(); renderCart();
  });
}
function tileTapFirstVisible(){
  const t = document.querySelector('#tile-grid .tile:not(.out)');
  if (t) t.click();
}
