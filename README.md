# VQ POS — Simple Retail Point of Sale

Built by [VisionQuantech](https://visionquantech.com) — AI agents, apps & tools for small businesses.

Offline-first, single-page web app for small retail shops. Modeled on Square for Retail's UX:
tile-grid sale screen, catalog, cart with discounts + GST, cash/card/UPI/split tendering,
printable receipts, auto inventory decrement, and daily sales reports.

**Stack:** HTML + CSS + vanilla JS. No backend, no dependencies, no network calls.
All data persists in the browser's `localStorage` — it works fully offline.

## Features

- **Sale screen** — tappable product tile grid with category tabs + search; cart panel always visible
- **Cart** — quantity steppers, per-line discount (% or ₹), whole-bill discount (% or ₹),
  GST **exclusive or inclusive** mode, per-product GST rates with **CGST/SGST split**
- **Checkout** — cash (denomination shortcuts + auto change calc), card (recorded), UPI (recorded),
  split payments across methods; under-tender is blocked
- **Receipts** — GST-format receipt (store name, GSTIN, line items, CGST/SGST, order no, timestamp);
  print / save-as-PDF via browser print, reprintable from sales history
- **Inventory** — stock auto-decrements on every sale; low-stock ⚠️ flags + banner; out-of-stock tiles blocked
- **Catalog CRUD** — add/edit/delete products (name, SKU, category, price, GST %, stock, low-stock level);
  CSV export/import
- **Reports** — daily KPIs (gross, GST collected, net, bills, items sold, discounts),
  payment-method breakdown, top products, GST-by-rate, filterable sales history
- **Users** — PIN login with owner/cashier roles (owner sees Reports + Settings);
  demo PINs: Owner `1234`, Cashier `1111` (change in Settings)
- **Backup** — full JSON export/import; sales CSV export

## Run

```bash
cd vq-pos-system
python3 -m http.server 8000
# open http://localhost:8000
```

Or just double-click `index.html` — it runs from `file://` too.

## Test

```bash
node test.js        # 43 unit assertions on billing/GST/change/inventory/report logic
```

(End-to-end jsdom UI smoke test with 34 checks was run during development — see commit history.)

## Project layout

| File | Purpose |
|---|---|
| `index.html` | Markup: login, sale/catalog/reports/settings screens, checkout + receipt modals |
| `styles.css` | Retail theme + print stylesheet for receipts |
| `app.js` | All logic; pure billing functions exposed for Node tests (`module.exports`) |
| `test.js` | Node unit tests (no DOM needed) |

## Notes

- Card/UPI payments are **recorded** in the register only — the app does no online payment
  processing (no PCI scope), per the research brief.
- Currency symbol, store details, GSTIN, and default GST rate are editable in Settings.