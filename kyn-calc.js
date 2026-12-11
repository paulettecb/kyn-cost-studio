// ============================================================
// KYN Cost Studio · Motor de cálculo + datos seed
// Todas las fórmulas del negocio viven aquí (no en la UI).
// ============================================================

export const uid = () => 'k' + Math.random().toString(36).slice(2, 10);
export const round2 = (n) => Math.round(n * 100) / 100;

// El signo va ANTES del $ ("-$474", no "$-474"): los números de un evento sí
// pueden salir negativos y "$-474" se lee como error de la app.
export const money = (n, d = 2) => {
  if (n == null || isNaN(n)) return '—';
  const v = Number(n);
  return (v < 0 ? '-$' : '$') + Math.abs(v).toLocaleString('es-MX', { minimumFractionDigits: d, maximumFractionDigits: d });
};

export const pct = (n, d = 1) =>
  n == null || isNaN(n) ? '—' : (n * 100).toFixed(d).replace(/\.0$/, '') + '%';

export const fmtDate = (iso) => {
  if (!iso) return '—';
  const [y, m, d] = iso.split('-').map(Number);
  const meses = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  return d + ' ' + meses[m - 1] + ' ' + y;
};

// ---------- Compras: distribución de costos extra ----------

export function purchaseExtras(p) {
  return (+p.shippingCost || 0) + (+p.taxes || 0) + (+p.importFees || 0) + (+p.paymentFees || 0) + (+p.otherFees || 0);
}

// Devuelve los items con costo real calculado según el método de distribución
export function computePurchaseItems(p) {
  const items = p.items || [];
  const subtotal = items.reduce((s, it) => s + (+it.originalUnitPrice || 0) * (+it.quantity || 0), 0);
  const totalQty = items.reduce((s, it) => s + (+it.quantity || 0), 0);
  const extras = purchaseExtras(p);
  const rate = p.currency === 'MXN' ? 1 : (+p.exchangeRate || 1);
  return items.map((it) => {
    const orig = (+it.originalUnitPrice || 0) * (+it.quantity || 0);
    const share = p.allocationMethod === 'qty' ? (totalQty ? (+it.quantity || 0) / totalQty : 0) : (subtotal ? orig / subtotal : 0);
    const allocatedMXN = extras * share * rate;
    const convertedTotalMXN = orig * rate;
    const realTotalCost = convertedTotalMXN + allocatedMXN;
    const q = +it.quantity || 0;
    return {
      ...it,
      originalTotal: orig,
      convertedTotalMXN,
      allocatedExtraCost: allocatedMXN,
      realTotalCost,
      realUnitCost: q ? realTotalCost / q : 0,
      baseUnitCostMXN: q ? convertedTotalMXN / q : 0,
      extraPct: convertedTotalMXN ? allocatedMXN / convertedTotalMXN : 0,
    };
  });
}

export function purchaseTotals(p) {
  const rate = p.currency === 'MXN' ? 1 : (+p.exchangeRate || 1);
  const items = p.items || [];
  const subtotal = items.reduce((s, it) => s + (+it.originalUnitPrice || 0) * (+it.quantity || 0), 0);
  const extras = purchaseExtras(p);
  return {
    subtotalOrig: subtotal,
    extrasOrig: extras,
    totalOrig: subtotal + extras,
    subtotalMXN: subtotal * rate,
    extrasMXN: extras * rate,
    totalMXN: (subtotal + extras) * rate,
    itemCount: items.length,
  };
}

// ---------- Materiales: costo unitario vigente ----------

export function materialHistory(db, materialId) {
  const rows = [];
  for (const p of db.purchases) {
    for (const it of computePurchaseItems(p)) {
      if (it.materialId === materialId) {
        rows.push({
          purchaseId: p.id, purchaseName: p.name, date: p.date, supplier: p.supplier,
          quantity: +it.quantity || 0, unit: it.unit,
          realUnitCost: it.realUnitCost, realTotalCost: it.realTotalCost,
          baseUnitCostMXN: it.baseUnitCostMXN, allocatedExtraCost: it.allocatedExtraCost,
        });
      }
    }
  }
  rows.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return rows;
}

export function materialUnitCost(db, mat) {
  if (!mat) return null;
  const method = mat.costingMethod || db.settings.defaultCostingMethod || 'last';
  if (method === 'manual') return mat.manualCost != null && mat.manualCost !== '' ? +mat.manualCost : null;
  const hist = materialHistory(db, mat.id);
  if (!hist.length) return mat.currentUnitCost != null ? +mat.currentUnitCost : null;
  if (method === 'wavg') {
    const q = hist.reduce((s, h) => s + h.quantity, 0);
    const c = hist.reduce((s, h) => s + h.realTotalCost, 0);
    return q ? c / q : null;
  }
  return hist[0].realUnitCost; // 'last'
}

// ---------- Productos: costo de producción ----------

// Una receta acepta dos tipos de línea:
//  - { materialId, quantity }  → materia prima (como siempre)
//  - { productId, quantity }   → otro producto terminado (para bundles):
//    su costo unitario es el costo TOTAL de ese producto (materiales, mano
//    de obra, merma, empaque). `_path` evita ciclos (A contiene B contiene A).
export function productCost(db, product, settings, _path) {
  settings = settings || db.settings;
  const path = _path || [];
  let materials = 0;     // total de la receta (materia prima + productos)
  let rawMaterials = 0;  // solo materia prima — la merma aplica sobre esto
  const missing = [];
  const lines = [];
  for (const l of product.recipe || []) {
    if (l.productId) {
      const sub = db.products.find((x) => x.id === l.productId);
      let unitCost = null;
      if (sub && sub.id !== product.id && !path.includes(sub.id)) {
        const sc = productCost(db, sub, settings, [...path, product.id]);
        if (!sc.missing.length) unitCost = sc.total;
      }
      const total = unitCost != null ? unitCost * (+l.quantity || 0) : null;
      if (total == null) missing.push(sub ? sub.name : 'producto eliminado');
      else materials += total;
      lines.push({ ...l, product: sub, unitCost, totalCost: total });
      continue;
    }
    const mat = db.materials.find((m) => m.id === l.materialId);
    const unitCost = materialUnitCost(db, mat);
    const total = unitCost != null ? unitCost * (+l.quantity || 0) : null;
    if (total == null) missing.push(mat ? mat.name : 'material eliminado');
    else { materials += total; rawMaterials += total; }
    lines.push({ ...l, material: mat, unitCost, totalCost: total });
  }
  const rate = product.laborHourlyRate != null ? +product.laborHourlyRate : (+settings.defaultLaborHourlyRate || 0);
  const labor = ((+product.laborTimeMinutes || 0) / 60) * rate;
  const wastePct = product.wastePercentage != null ? +product.wastePercentage : (+settings.defaultWastePercentage || 0);
  const waste = rawMaterials * wastePct;
  const packaging = +product.packagingCost || 0;
  const other = (+product.customizationCost || 0) + (+product.otherCosts || 0);
  const total = materials + labor + waste + packaging + other;
  return { materials, labor, laborRate: rate, waste, wastePct, packaging, other, total, lines, missing };
}

// ¿La receta de `product` usa (directa o transitivamente) al producto target?
// Sirve para no ofrecer como componente algo que crearía un ciclo.
export function recipeUsesProduct(db, product, targetId, _seen) {
  const seen = _seen || new Set();
  for (const l of product.recipe || []) {
    if (!l.productId) continue;
    if (l.productId === targetId) return true;
    if (seen.has(l.productId)) continue;
    seen.add(l.productId);
    const sub = db.products.find((x) => x.id === l.productId);
    if (sub && recipeUsesProduct(db, sub, targetId, seen)) return true;
  }
  return false;
}

// ---------- Precios ----------

export const priceByMultiplier = (cost, m) => cost * (+m || 0);
export const priceByMargin = (cost, margin) => (+margin >= 1 ? null : cost / (1 - (+margin || 0)));

export function roundPrice(v, rule) {
  if (v == null || isNaN(v)) return null;
  switch (rule) {
    case 'none': return round2(v);
    case '5': return Math.round(v / 5) * 5;
    case '10': return Math.round(v / 10) * 10;
    case '9': return Math.max(9, Math.round(v / 10) * 10 - 1);
    default: return Math.round(v); // '1'
  }
}

export function channelFeesPct(ch) {
  return (+ch.platformFeePct || 0) + (+ch.paymentFeePct || 0);
}

// utilidad / margen / markup dados un costo y un precio final
export function analyzePrice(cost, price, feesPct = 0, fixedFee = 0) {
  if (price == null || isNaN(price) || price <= 0) return null;
  const fees = price * feesPct + (+fixedFee || 0);
  const profit = price - cost - fees;
  return {
    price, fees, profit,
    margin: profit / price,
    markup: cost ? profit / cost : null,
    viable: profit > 0,
  };
}

// precio mínimo donde utilidad = minProfitPct del precio
export function minViablePrice(cost, feesPct = 0, fixedFee = 0, minProfitPct = 0.05) {
  const d = 1 - feesPct - minProfitPct;
  return d > 0 ? (cost + (+fixedFee || 0)) / d : null;
}

export function maxSafeDiscount(price, minViable) {
  if (price == null || minViable == null || !price) return null;
  return Math.max(0, (price - minViable) / price);
}

export function channelSuggestedPrice(cost, ch, settings) {
  let p = ch.method === 'multiplier' ? priceByMultiplier(cost, ch.multiplier) : priceByMargin(cost, ch.targetMargin);
  if (p == null) return null;
  return roundPrice(p, settings.defaultRoundingRule);
}

// ---------- Recibos de venta ----------
// Un recibo guarda una COPIA del nombre y precio de cada pieza: si mañana
// cambias un precio o renombras un producto, el recibo de Cali sigue diciendo
// lo que se le cobró ese día.

export const RECEIPT_PAYMENTS = ['Efectivo', 'Transferencia', 'Tarjeta'];
export const RECEIPT_STATUS = ['Pagado', 'Anticipo', 'Pendiente', 'Cotización'];

// Precio guardado del producto en ese canal; si no hay, el sugerido.
export function savedOrSuggestedPrice(db, product, channelId, settings) {
  settings = settings || db.settings;
  const sp = (product.savedPrices || {})[channelId];
  if (sp && sp.price != null && sp.price !== '' && !isNaN(+sp.price)) return { price: +sp.price, suggested: false };
  const ch = settings.channels[channelId];
  if (!ch) return { price: null, suggested: false };
  return { price: channelSuggestedPrice(productCost(db, product, settings).total, ch, settings), suggested: true };
}

// Para bundles: qué trae («2× Urban Leash + Urban Crossbody») y cuánto
// costarían esas piezas compradas por separado en el mismo canal. Si la
// receta mezcla materiales sueltos, no hay "precio por separado" comparable.
export function bundleBreakdown(db, product, channelId, settings) {
  const recipe = (product && product.recipe) || [];
  const parts = recipe.filter((l) => l.productId);
  if (!parts.length) return null;
  let separate = 0, complete = parts.length === recipe.length;
  const names = parts.map((l) => {
    const sub = db.products.find((x) => x.id === l.productId);
    const q = +l.quantity || 0;
    const { price } = sub ? savedOrSuggestedPrice(db, sub, channelId, settings) : { price: null };
    if (price == null) complete = false; else separate += price * q;
    return (q > 1 ? q + '× ' : '') + (sub ? sub.name : 'producto eliminado');
  });
  return { components: names.join(' + '), separate: complete ? separate : null };
}

// En recibos de amigos, «precio normal» = el de este canal.
export const FRIENDS_REF_CHANNEL = 'online';

export function receiptTotals(r) {
  const lines = (r && r.lines) || [];
  const subtotal = lines.reduce((t, l) => t + (+l.price || 0) * (+l.qty || 0), 0);
  const pieces = lines.reduce((t, l) => t + (+l.qty || 0), 0);
  const discount = Math.max(0, +r.discount || 0);
  const shipping = Math.max(0, +r.shipping || 0);
  // regularPrice: precio normal (en línea) guardado en recibos de amigos, para enseñar
  // el descuento Friends & Family aparte del descuento por bundle (solo informativo)
  // los renglones en negativo («Ya pagado: Collar») son abonos: no entran al «por separado»
  const pos = lines.filter((l) => (+l.price || 0) >= 0);
  const sum = (f) => pos.reduce((t, l) => t + f(l) * (+l.qty || 0), 0);
  const items = sum((l) => +l.price || 0);
  const regular = sum((l) => (l.regularPrice != null ? +l.regularPrice : (+l.price || 0)));
  const separate = sum((l) => (l.separatePrice != null ? +l.separatePrice : (l.regularPrice != null ? +l.regularPrice : (+l.price || 0))));
  const friendsSavings = Math.max(0, regular - items);
  const bundleSavings = Math.max(0, separate - Math.max(regular, items));
  const total = Math.max(0, subtotal - discount + shipping);
  const paid = r.estado === 'Pagado' ? total : (r.estado === 'Anticipo' ? Math.min(total, Math.max(0, +r.deposit || 0)) : 0);
  return { subtotal, pieces, separate, regular, friendsSavings, bundleSavings, discount, shipping, total, paid, due: total - paid };
}

// KYN-001, KYN-002… — siguiente número libre según los folios existentes.
export function nextReceiptFolio(receipts) {
  let max = 0;
  for (const r of receipts || []) {
    const m = /(\d+)\s*$/.exec(r.folio || '');
    if (m) max = Math.max(max, +m[1]);
  }
  return 'KYN-' + String(max + 1).padStart(3, '0');
}

// ---------- Eventos: bazares, ferias y pop-ups ----------

export const EVENT_STATUS = [
  { v: 'planeado',   label: 'Planeado',   bg: '#EFEDF1', fg: '#6B6873' },
  { v: 'confirmado', label: 'Confirmado', bg: '#DCE6FB', fg: '#3A5BB0' },
  { v: 'cerrado',    label: 'Cerrado',    bg: '#D6F0DE', fg: '#2E7D4F' },
  { v: 'cancelado',  label: 'Cancelado',  bg: '#FBDCE4', fg: '#9B4D67' },
];

// Lista de preparación que se le pone a cada evento nuevo. Son los pendientes
// que de verdad tumban un bazar si se olvidan (el material tarda en llegar,
// el cambio en efectivo no se consigue el mismo día).
export const EVENT_CHECKLIST_BASE = [
  'Confirmar medidas de la mesa, horario y si hay luz',
  'Pedir el material que falta (lo que viene de fuera, primero)',
  'Producir el inventario del plan',
  'Etiquetas de precio y letrero de marca',
  'Exhibidores: algo vertical + niveles en la mesa',
  'Terminal de pago probada',
  'Cambio en efectivo (billetes chicos)',
  'Empaque, bolsas y tarjetas con QR',
  'Montaje de prueba en casa y foto',
];

// Inventario por material. OJO: es la suma de TODO lo comprado, sin descontar
// lo que ya se usó en piezas hechas — la app no lleva consumo. Es un techo,
// no el inventario real del taller.
export function materialStock(db) {
  const stock = {};
  for (const p of db.purchases || []) {
    for (const it of computePurchaseItems(p)) {
      if (!it.materialId) continue;
      stock[it.materialId] = (stock[it.materialId] || 0) + (+it.quantity || 0);
    }
  }
  return stock;
}

// Cuánto tienes de verdad: si el material tiene un conteo físico capturado
// (`stockQty` — lo que se cuenta a mano en el taller) ese manda, porque la
// suma de compras no baja cuando usas o vendes material suelto. Sin conteo
// capturado, cae de vuelta a la suma de compras (el techo de siempre).
export function materialOnHand(m, purchaseStock) {
  if (!m) return 0;
  if (m.stockQty != null && m.stockQty !== '') return +m.stockQty || 0;
  return (purchaseStock && purchaseStock[m.id]) || 0;
}

// Materia prima que consumen `qty` unidades de `product`, expandiendo los
// bundles hasta llegar a materiales. `_path` evita ciclos.
export function expandRawMaterials(db, product, qty, out, _path) {
  out = out || {};
  const path = _path || [];
  if (!product || path.includes(product.id)) return out;
  for (const l of product.recipe || []) {
    const q = (+l.quantity || 0) * (+qty || 0);
    if (l.productId) {
      const sub = (db.products || []).find((x) => x.id === l.productId);
      if (sub) expandRawMaterials(db, sub, q, out, [...path, product.id]);
      continue;
    }
    if (!l.materialId) continue;
    out[l.materialId] = (out[l.materialId] || 0) + q;
  }
  return out;
}

// Mano de obra contenida en un producto, incluida la de los componentes de un
// bundle. Se resta del costo total para saber qué sale de verdad del bolsillo.
export function productLaborCost(db, product, settings, _path) {
  settings = settings || db.settings;
  const path = _path || [];
  if (!product || path.includes(product.id)) return 0;
  const rate = product.laborHourlyRate != null ? +product.laborHourlyRate : (+settings.defaultLaborHourlyRate || 0);
  let total = ((+product.laborTimeMinutes || 0) / 60) * rate;
  for (const l of product.recipe || []) {
    if (!l.productId) continue;
    const sub = (db.products || []).find((x) => x.id === l.productId);
    if (sub) total += productLaborCost(db, sub, settings, [...path, product.id]) * (+l.quantity || 0);
  }
  return total;
}

export function productLaborMinutes(db, product, _path) {
  const path = _path || [];
  if (!product || path.includes(product.id)) return 0;
  let mins = +product.laborTimeMinutes || 0;
  for (const l of product.recipe || []) {
    if (!l.productId) continue;
    const sub = (db.products || []).find((x) => x.id === l.productId);
    if (sub) mins += productLaborMinutes(db, sub, [...path, product.id]) * (+l.quantity || 0);
  }
  return mins;
}

export function eventDays(e) {
  if (e.days != null && e.days !== '' && +e.days > 0) return Math.round(+e.days);
  if (e.startDate && e.endDate) {
    const a = new Date(e.startDate + 'T00:00:00Z'), b = new Date(e.endDate + 'T00:00:00Z');
    if (!isNaN(a) && !isNaN(b) && b >= a) return Math.round((b - a) / 86400000) + 1;
  }
  return 1;
}

// Lo que cuesta estar ahí, se venda o no.
export function eventFixedCost(e) {
  return (+e.boothCost || 0) + (+e.setupCost || 0) + (+e.otherCost || 0);
}

// Comisión efectiva: la del canal, ponderada por qué tanto se cobra con
// terminal — el efectivo no paga comisión.
export function eventFeePct(e, settings) {
  const ch = (settings.channels || {})[e.channel || 'inPerson'];
  if (!ch) return 0;
  const share = e.cardSharePct == null || e.cardSharePct === '' ? 1 : Math.min(1, Math.max(0, +e.cardSharePct || 0));
  return channelFeesPct(ch) * share;
}

// Precio del producto en el canal del evento; si no hay precio guardado, el
// sugerido por el canal (así una pieza nueva no rompe el cálculo).
export function eventUnitPrice(db, product, event, settings) {
  const chId = event.channel || 'inPerson';
  const sp = (product.savedPrices || {})[chId];
  if (sp && sp.price != null && sp.price !== '' && !isNaN(+sp.price)) return { price: +sp.price, suggested: false };
  const ch = (settings.channels || {})[chId];
  if (!ch) return { price: null, suggested: false };
  const p = channelSuggestedPrice(productCost(db, product, settings).total, ch, settings);
  return { price: p, suggested: true };
}

// Corre los números de un evento sobre una de sus dos listas:
//   'plan'   → lo que piensas llevar
//   'actual' → lo que de verdad se vendió (para cerrar el evento)
// `profit` descuenta tu mano de obra (ya te pagaste tus horas);
// `cash` NO la descuenta — es lo que realmente entra a la bolsa.
export function eventPlan(db, event, settings, which) {
  settings = settings || db.settings;
  const key = which === 'actual' ? 'actual' : 'plan';
  const feePct = eventFeePct(event, settings);
  const lines = [];
  const t = { units: 0, revenue: 0, materials: 0, labor: 0, laborMinutes: 0, cost: 0, fees: 0, profit: 0, cash: 0 };
  for (const l of event[key] || []) {
    const p = (db.products || []).find((x) => x.id === l.productId);
    const qty = +l.quantity || 0;
    if (!p) { lines.push({ ...l, product: null, qty, missing: true }); continue; }
    const c = productCost(db, p, settings);
    const laborCost = productLaborCost(db, p, settings);
    const { price, suggested } = eventUnitPrice(db, p, event, settings);
    const ok = price != null && !c.missing.length;
    const fees = ok ? price * feePct : 0;
    const profit = ok ? price - c.total - fees : null;
    const cash = ok ? price - (c.total - laborCost) - fees : null;
    const minutes = productLaborMinutes(db, p);
    lines.push({
      ...l, product: p, qty, price, suggested, unitCost: c.total, unitCash: c.total - laborCost,
      unitProfit: profit, unitCashProfit: cash, minutes,
      revenue: ok ? price * qty : null, profit: profit != null ? profit * qty : null,
      cashProfit: cash != null ? cash * qty : null,
      margin: ok && price ? profit / price : null,
      incomplete: !ok, missingCost: !!c.missing.length,
    });
    if (!ok) continue;
    t.units += qty; t.revenue += price * qty; t.materials += (c.total - laborCost) * qty;
    t.labor += laborCost * qty; t.laborMinutes += minutes * qty;
    t.cost += c.total * qty; t.fees += fees * qty; t.profit += profit * qty; t.cash += cash * qty;
  }
  const fixed = eventFixedCost(event);
  const avgProfit = t.units ? t.profit / t.units : null;
  const avgCash = t.units ? t.cash / t.units : null;
  return {
    lines, totals: t, fixed, feePct,
    laborHours: t.laborMinutes / 60,
    net: t.profit - fixed,               // si vendes TODO, ya pagado el lugar y tus horas
    netCash: t.cash - fixed,             // efectivo en la bolsa si vendes todo
    avgProfit, avgCash,
    // punto de equilibrio: piezas del mismo mix que hay que vender para
    // cubrir el costo fijo del evento
    bePieces: avgProfit && avgProfit > 0 ? Math.ceil(fixed / avgProfit) : null,
    beCashPieces: avgCash && avgCash > 0 ? Math.ceil(fixed / avgCash) : null,
    beRevenue: t.profit > 0 ? (fixed * t.revenue) / t.profit : null,
    sellThrough: t.profit > 0 ? fixed / t.profit : null,
    viable: t.profit > fixed,
    hasIncomplete: lines.some((l) => l.incomplete || l.missing),
  };
}

// Materia prima que pide el plan contra lo comprado, y cuánto cuesta reponer
// lo que falta.
export function eventMaterialNeeds(db, event) {
  const need = {};
  for (const l of event.plan || []) {
    const p = (db.products || []).find((x) => x.id === l.productId);
    if (p) expandRawMaterials(db, p, +l.quantity || 0, need);
  }
  const stock = materialStock(db);
  const rows = Object.keys(need).map((mid) => {
    const m = (db.materials || []).find((x) => x.id === mid);
    const needed = need[mid], have = materialOnHand(m, stock);
    const short = Math.max(0, needed - have);
    const unitCost = materialUnitCost(db, m);
    return {
      materialId: mid, material: m, name: m ? m.name : 'material eliminado', unit: m ? m.unit : '',
      needed, have, short, unitCost,
      restockCost: unitCost != null ? short * unitCost : null,
      unknownCost: unitCost == null && short > 0,
      tight: short === 0 && have > 0 && needed / have >= 0.8,
    };
  });
  rows.sort((a, b) => b.short - a.short || a.name.localeCompare(b.name));
  return {
    rows,
    restockCost: rows.reduce((s, r) => s + (r.restockCost || 0), 0),
    shortCount: rows.filter((r) => r.short > 0).length,
    tightCount: rows.filter((r) => r.tight).length,
    anyUnknown: rows.some((r) => r.unknownCost),
  };
}

// ---------- Pedidos de compra (proveedor externo, USD) ----------
// Ligado a un evento: sus "pedidos" son los carritos reales que se van a
// mandar, uno a la vez porque no pueden traslaparse (ver EVENT_CHECKLIST_BASE).
// El escalón de precio de un material aplica sobre la cantidad de ESA línea
// en ESE pedido — no se acumula entre pedidos aunque sea el mismo material.

export const usd = (n) => {
  if (n == null || isNaN(n)) return '—';
  const v = Number(n);
  return (v < 0 ? '-US$' : 'US$') + Math.abs(v).toFixed(2);
};

export const DEFAULT_ORDER_CAP_USD = 50;

// Precio unitario (por pieza, o por bolsa si packSize > 1) al pedir `qty`
// unidades de este material en un mismo pedido. Los escalones se capturan a
// mano en el editor de proveedor, así que no se puede asumir que ya llegan
// completos ni ordenados — se descartan los que no tienen precio válido y
// se ordenan por cantidad mínima antes de buscar el que aplica.
export function vendorUnitPrice(vendor, qty) {
  if (!vendor || !vendor.tiers || !vendor.tiers.length || !(qty > 0)) return null;
  const tiers = vendor.tiers
    .filter((t) => t.price !== '' && t.price != null && !isNaN(+t.price) && t.minQty !== '' && t.minQty != null)
    .sort((a, b) => (+a.minQty || 0) - (+b.minQty || 0));
  if (!tiers.length) return null;
  let price = +tiers[0].price;
  for (const t of tiers) { if (qty >= (+t.minQty || 0)) price = +t.price; else break; }
  return price;
}

export function orderTotals(db, order) {
  const lines = (order.lines || []).map((l) => {
    const m = (db.materials || []).find((x) => x.id === l.materialId);
    const vendor = m && m.vendor;
    const qty = +l.quantity || 0;
    const unitPrice = vendor ? vendorUnitPrice(vendor, qty) : null;
    const subtotal = unitPrice != null ? unitPrice * qty : null;
    const packSize = vendor ? (vendor.packSize || 1) : 1;
    return { ...l, material: m, vendor, qty, unitPrice, subtotal, packSize, pieces: qty * packSize };
  });
  const subtotalUSD = lines.reduce((s, l) => s + (l.subtotal || 0), 0);
  return { lines, subtotalUSD };
}

// Todos los pedidos de un evento, con sus totales y si alguno se pasa del
// límite por pedido (importación/de minimis — no es negociable por pieza).
export function eventOrdersSummary(db, event) {
  const cap = event.orderCapUSD != null && event.orderCapUSD !== '' && +event.orderCapUSD > 0 ? +event.orderCapUSD : DEFAULT_ORDER_CAP_USD;
  const orders = (event.orders || []).map((o) => {
    const t = orderTotals(db, o);
    // "cerca del límite" solo a menos de $3 — armar pedidos eficientes los
    // deja naturalmente arriba del 85%, así que ese umbral avisaría siempre.
    return { ...o, ...t, overCap: t.subtotalUSD >= cap, nearCap: t.subtotalUSD >= cap - 3 && t.subtotalUSD < cap };
  });
  const grandTotalUSD = orders.reduce((s, o) => s + o.subtotalUSD, 0);
  return { orders, cap, grandTotalUSD, overCount: orders.filter((o) => o.overCap).length };
}

// Materiales con proveedor externo capturado — el catálogo del que se puede
// armar un pedido.
export function vendorCatalog(db) {
  return (db.materials || []).filter((m) => m.vendor && m.status !== 'archivado');
}

// Cuánto de lo que el plan pide (solo materiales con proveedor) ya está
// cubierto — por lo que tienes en mano (`stockQty`, editable) más lo que ya
// repartiste entre los pedidos armados — y cuánto falta por meter a alguno.
// `stock` se resta primero porque es lo que YA tienes sin pedir nada; los
// pedidos solo necesitan cubrir el resto.
export function eventOrderAllocation(db, event) {
  const needed = {};
  for (const l of event.plan || []) {
    const p = (db.products || []).find((x) => x.id === l.productId);
    if (p) expandRawMaterials(db, p, +l.quantity || 0, needed);
  }
  const allocated = {};
  for (const o of event.orders || []) {
    for (const l of o.lines || []) {
      const m = (db.materials || []).find((x) => x.id === l.materialId);
      const packSize = m && m.vendor ? (m.vendor.packSize || 1) : 1;
      allocated[l.materialId] = (allocated[l.materialId] || 0) + (+l.quantity || 0) * packSize;
    }
  }
  const purchaseStock = materialStock(db);
  const rows = vendorCatalog(db)
    .filter((m) => needed[m.id] > 0)
    .map((m) => {
      const need = needed[m.id] || 0;
      const stock = materialOnHand(m, purchaseStock);
      const alloc = allocated[m.id] || 0;
      const remaining = need - stock - alloc;
      return { materialId: m.id, material: m, needed: need, stock, allocated: alloc, remaining, covered: remaining <= 0 };
    });
  rows.sort((a, b) => (a.covered - b.covered) || b.remaining - a.remaining);
  return { rows, allCovered: rows.length > 0 && rows.every((r) => r.covered) };
}

// ---------- Advertencias ----------

export function productWarnings(db, product, settings, cost) {
  settings = settings || db.settings;
  cost = cost || productCost(db, product, settings);
  const w = [];
  if (!(product.recipe || []).length)
    w.push({ level: 'warn', msg: 'La receta está vacía — agrega materiales o productos para calcular el costo real.' });
  if (cost.missing.length)
    w.push({ level: 'danger', msg: 'Usa componentes sin costo registrado: ' + cost.missing.join(', ') + '.' });
  for (const l of cost.lines) {
    if (l.material && (l.material.status === 'archivado' || l.material.status === 'agotado'))
      w.push({ level: 'warn', msg: '"' + l.material.name + '" está ' + l.material.status + '.' });
    if (l.product && (l.product.status === 'archivado' || l.product.status === 'agotado' || l.product.status === 'descontinuado'))
      w.push({ level: 'warn', msg: 'El producto "' + l.product.name + '" del bundle está ' + l.product.status + '.' });
  }
  const sp = product.savedPrices || {};
  for (const chId of Object.keys(settings.channels)) {
    const cfg = settings.channels[chId];
    const s = sp[chId];
    if (!s || !s.price) continue;
    const a = analyzePrice(cost.total, +s.price, channelFeesPct(cfg), cfg.fixedFee);
    if (a && a.profit < 0)
      w.push({ level: 'danger', msg: 'El precio de ' + cfg.label + ' (' + money(+s.price, 0) + ') está por debajo del costo real.' });
    else if (a && chId !== 'friends' && a.margin < (+settings.lowMarginThreshold || 0.3))
      w.push({ level: 'warn', msg: 'Margen bajo en ' + cfg.label + ': ' + pct(a.margin) + '.' });
    if (s.costSnapshot != null && Math.abs(+s.costSnapshot - cost.total) > 0.5)
      w.push({ level: 'info', msg: 'El costo cambió desde que guardaste el precio de ' + cfg.label + ' — recalcula.' });
  }
  return w;
}

// ============================================================
// DATOS SEED — reconstruidos del Excel real de KYN Studio
// (costos unitarios reales: Biothane $83.02/m, O-ring $55.10,
//  D-ring $64.72, trigger snap $155.84, swivel $180, etc.)
// ============================================================

// Construye una compra cuyos costos reales unitarios (con extras
// distribuidos) coinciden EXACTO con los del Excel.
function buildPurchase(cfg) {
  const rate = cfg.currency === 'MXN' ? 1 : cfg.exchangeRate;
  const f = cfg.extraRatio; // extras como fracción del subtotal
  const items = cfg.targets.map((t) => ({
    id: uid(),
    materialId: t.materialId,
    quantity: t.quantity,
    unit: t.unit,
    originalUnitPrice: t.realUnitMXN / (rate * (1 + f)),
    notes: t.notes || '',
  }));
  const subtotal = items.reduce((s, it) => s + it.originalUnitPrice * it.quantity, 0);
  const extras = subtotal * f;
  const split = cfg.extraSplit || { shippingCost: 1 };
  const p = {
    id: cfg.id, name: cfg.name, supplier: cfg.supplier, date: cfg.date,
    currency: cfg.currency, exchangeRate: rate,
    shippingCost: 0, taxes: 0, importFees: 0, paymentFees: 0, otherFees: 0,
    allocationMethod: 'cost', notes: cfg.notes || '', items,
    createdAt: cfg.date, updatedAt: cfg.date,
  };
  for (const k of Object.keys(split)) p[k] = round2(extras * split[k]);
  // ajusta redondeo residual al envío
  const diff = extras - purchaseExtras(p);
  p.shippingCost = round2(p.shippingCost + diff);
  return p;
}

export function makeSeedDB() {
  const M = (id, name, category, subcategory, unit, extra) => ({
    id, name, category, subcategory: subcategory || '', unit,
    costingMethod: 'last', manualCost: null, currentUnitCost: null,
    supplier: '', color: '', size: '', variant: '', sku: '',
    status: 'activo', notes: '', createdAt: '2026-05-01', updatedAt: '2026-06-20',
    ...(extra || {}),
  });

  // Proveedor externo (Buckleguy): precio en USD por escalón de cantidad —
  // `tiers` ordenados ascendente por `minQty`, el precio aplica a TODA la
  // cantidad de esa línea en ESE pedido (no se acumula entre pedidos).
  // `packSize` > 1 = se vende por bolsa/paquete (ej. tornillos de 50), y
  // `quantity` en un pedido representa bolsas, no piezas sueltas.
  const V = (url, tiers, packSize) => ({ name: 'Buckleguy', url, packSize: packSize || 1, tiers });

  const materials = [
    M('m_bio_peri', 'Biothane Periwinkle', 'Biothane', 'Beta 19 mm', 'm', { color: 'Periwinkle', size: '19 mm', supplier: 'BioThane USA' }),
    M('m_bio_camel', 'Biothane Camel', 'Biothane', 'Beta 19 mm', 'm', { color: 'Camel', size: '19 mm', supplier: 'BioThane USA' }),
    M('m_bio_olive', 'Biothane Olive', 'Biothane', 'Beta 19 mm', 'm', { color: 'Olive', size: '19 mm', supplier: 'BioThane USA' }),
    M('m_bio_cafe', 'Biothane Café Claro', 'Biothane', 'Beta 19 mm', 'm', { color: 'Café claro', size: '19 mm', supplier: 'BioThane USA' }),
    M('m_oring', 'O Ring solid brass', 'Herrajes', 'Argollas', 'pza', {
      size: '25 mm', supplier: 'Buckleguy', stockQty: 11,
      vendor: V('https://www.buckleguy.com/or0-gold-plate-thick-o-ring-solid-brass-ll-multiple-sizes/',
        [{ minQty: 1, price: 2.25 }, { minQty: 10, price: 1.91 }, { minQty: 100, price: 1.69 }]),
    }),
    M('m_dring', 'D Ring solid brass', 'Herrajes', 'Argollas', 'pza', {
      size: '25 mm', supplier: 'Buckleguy', stockQty: 13,
      vendor: V('https://www.buckleguy.com/2011-gold-plate-d-ring-solid-brass-ll-multiple-sizes/',
        [{ minQty: 1, price: 2.63 }, { minQty: 10, price: 2.24 }, { minQty: 100, price: 1.97 }]),
    }),
    M('m_trigger', 'Trigger Snap solid brass', 'Herrajes', 'Mosquetones', 'pza', {
      size: '19 mm', supplier: 'Buckleguy', stockQty: 1,
      vendor: V('https://www.buckleguy.com/3002a-gold-plate-swivel-trigger-snap-solid-brass-ll-multiple-sizes/',
        [{ minQty: 1, price: 6.94 }, { minQty: 10, price: 5.90 }, { minQty: 100, price: 5.21 }]),
    }),
    M('m_swivel', 'Swivel Hook solid brass', 'Herrajes', 'Mosquetones', 'pza', {
      size: '19 mm', supplier: 'Buckleguy', stockQty: 12,
      vendor: V('https://www.buckleguy.com/3001a-gold-plate-swivel-bolt-snap-solid-brass-ll-multiple-sizes/',
        [{ minQty: 1, price: 6.34 }, { minQty: 10, price: 5.39 }, { minQty: 100, price: 4.75 }]),
    }),
    M('m_mini_swivel', 'Mini Swivel Hook', 'Herrajes', 'Mosquetones', 'pza', {
      size: '13 mm', supplier: 'Buckleguy', stockQty: 3,
      vendor: V('https://www.buckleguy.com/3008a-3-4-gold-plate-mini-swivel-trigger-snap-solid-brass-ll/',
        [{ minQty: 1, price: 5.08 }, { minQty: 10, price: 4.32 }, { minQty: 100, price: 3.81 }]),
    }),
    M('m_slider', 'Slider solid brass', 'Herrajes', 'Conectores', 'pza', {
      size: '19 mm', supplier: 'Buckleguy', stockQty: 7,
      vendor: V('https://www.buckleguy.com/20122-natural-brass-single-loop-solid-brass-ll-multiple-sizes/',
        [{ minQty: 1, price: 1.45 }, { minQty: 10, price: 1.23 }, { minQty: 100, price: 1.09 }, { minQty: 500, price: 0.94 }, { minQty: 1000, price: 0.87 }]),
    }),
    M('m_cs5', 'Chicago Screw 5 mm', 'Remaches', 'Chicago screws', 'pza', { size: '5 mm', supplier: 'Hardware Import Co.' }),
    M('m_cs65', 'Chicago Screw 6.5 mm', 'Remaches', 'Chicago screws', 'pza', {
      size: '6.5 mm', supplier: 'Buckleguy', stockQty: 0,
      vendor: V('https://www.buckleguy.com/chicago-screws-cylinder-cap-natural-brass-solid-brass-ll-50-per-bag-multiple-sizes/',
        [{ minQty: 1, price: 28.21 }, { minQty: 10, price: 25.39 }, { minQty: 20, price: 21.16 }, { minQty: 50, price: 18.34 }], 50),
    }),
    M('m_buckle', 'Buckle M solid brass', 'Hebillas', '', 'pza', {
      size: 'M', supplier: 'Buckleguy', stockQty: 6,
      vendor: V('https://www.buckleguy.com/c5384-natural-brass-double-bar-buckle-solid-brass-ll-multiple-sizes/',
        [{ minQty: 1, price: 3.72 }, { minQty: 10, price: 3.16 }, { minQty: 100, price: 2.79 }, { minQty: 500, price: 2.42 }]),
    }),
    // Ojillos: confirmado que también son de Buckleguy, no de mercería — pero
    // sin liga ni precio capturados todavía, así que se queda sin `vendor`
    // hasta que se manden (no se inventa el precio).
    M('m_eyelets', 'Ojillos latón', 'Remaches', 'Ojillos', 'pza', { size: '8 mm', supplier: 'Buckleguy', notes: 'Ya tiene bastante inventario de esto — no es prioridad de pedido.' }),
    // No lo usa ninguna receta todavía — se guarda el precio real y el stock
    // porque ya se mandaron, pero no entra a ningún pedido hasta que se use
    // en un producto. Paulette explicó que lo usa para el largo ajustable de
    // correas/crossbody — pendiente meterlo a esas recetas cuando lo pida.
    M('m_dloop', 'Double Loop solid brass', 'Herrajes', 'Conectores', 'pza', {
      size: '19 mm', supplier: 'Buckleguy', status: 'prueba', stockQty: 7, notes: 'Sin receta que lo use todavía — se usa para el largo ajustable de correas/crossbody.',
      vendor: V('https://www.buckleguy.com/20114-gold-plate-double-loop-solid-brass-ll-multiple-sizes/',
        [{ minQty: 1, price: 2.28 }, { minQty: 10, price: 1.94 }, { minQty: 100, price: 1.71 }]),
    }),
    M('m_box', 'Caja kraft KYN', 'Empaque', 'Cajas', 'pza', { supplier: 'Empaques MX' }),
    M('m_label', 'Etiqueta tejida KYN', 'Etiquetas', '', 'pza', { supplier: 'Etiquetas Deluxe' }),
    M('m_tissue', 'Papel tissue', 'Empaque', 'Consumibles', 'pza', { supplier: 'Empaques MX' }),
    M('m_paracord', 'Paracord ámbar', 'Paracord', '', 'm', { color: 'Ámbar', status: 'prueba', notes: 'Material en prueba para el Metro Trio. Todavía sin compra registrada.' }),
  ];

  const purchases = [
    buildPurchase({
      id: 'pu_bio', name: 'Pedido BioThane® rollos 30.48 m', supplier: 'BioThane USA',
      date: '2026-05-12', currency: 'USD', exchangeRate: 18.35, extraRatio: 0.1036,
      extraSplit: { shippingCost: 0.62, importFees: 0.38 },
      notes: 'Cuatro rollos Beta de 100 ft. Envío UPS + gastos de importación distribuidos por costo.',
      targets: [
        { materialId: 'm_bio_peri', quantity: 30.48, unit: 'm', realUnitMXN: 83.0246 },
        { materialId: 'm_bio_camel', quantity: 30.48, unit: 'm', realUnitMXN: 83.0246 },
        { materialId: 'm_bio_olive', quantity: 30.48, unit: 'm', realUnitMXN: 83.0246 },
        { materialId: 'm_bio_cafe', quantity: 30.48, unit: 'm', realUnitMXN: 83.0246 },
      ],
    }),
    buildPurchase({
      id: 'pu_hw', name: 'Herrajes solid brass — lote 1', supplier: 'Hardware Import Co.',
      date: '2026-05-28', currency: 'USD', exchangeRate: 17.85, extraRatio: 0.092,
      extraSplit: { shippingCost: 0.55, taxes: 0.45 },
      notes: 'Herrajes de latón sólido. Incluye impuestos de importación.',
      targets: [
        { materialId: 'm_oring', quantity: 15, unit: 'pza', realUnitMXN: 55.1 },
        { materialId: 'm_dring', quantity: 15, unit: 'pza', realUnitMXN: 64.72 },
        { materialId: 'm_trigger', quantity: 10, unit: 'pza', realUnitMXN: 155.84 },
        { materialId: 'm_swivel', quantity: 10, unit: 'pza', realUnitMXN: 180 },
        { materialId: 'm_mini_swivel', quantity: 5, unit: 'pza', realUnitMXN: 143 },
        { materialId: 'm_slider', quantity: 20, unit: 'pza', realUnitMXN: 49.85 },
        { materialId: 'm_cs5', quantity: 50, unit: 'pza', realUnitMXN: 16.23 },
        { materialId: 'm_cs65', quantity: 50, unit: 'pza', realUnitMXN: 16.23 },
        { materialId: 'm_buckle', quantity: 10, unit: 'pza', realUnitMXN: 80.92 },
        { materialId: 'm_eyelets', quantity: 100, unit: 'pza', realUnitMXN: 2.33 },
      ],
    }),
    {
      id: 'pu_pack', name: 'Empaque y etiquetas', supplier: 'Empaques MX / Etiquetas Deluxe',
      date: '2026-06-10', currency: 'MXN', exchangeRate: 1,
      shippingCost: 150, taxes: 0, importFees: 0, paymentFees: 0, otherFees: 0,
      allocationMethod: 'cost', notes: 'Compra nacional. Solo envío local.',
      createdAt: '2026-06-10', updatedAt: '2026-06-10',
      items: [
        { id: uid(), materialId: 'm_box', quantity: 50, unit: 'pza', originalUnitPrice: 18, notes: '' },
        { id: uid(), materialId: 'm_label', quantity: 100, unit: 'pza', originalUnitPrice: 4.5, notes: '' },
        { id: uid(), materialId: 'm_tissue', quantity: 100, unit: 'pza', originalUnitPrice: 2, notes: '' },
      ],
    },
  ];

  const settings = {
    baseCurrency: 'MXN',
    defaultExchangeRate: 18.35,
    defaultLaborHourlyRate: 80,
    defaultWastePercentage: 0,
    defaultAllocationMethod: 'cost',
    defaultCostingMethod: 'last',
    defaultRoundingRule: '1',
    lowMarginThreshold: 0.3,
    minProfitPct: 0.05,
    autoRecalc: true,
    channels: {
      online: { label: 'Venta en línea', method: 'margin', targetMargin: 0.47, multiplier: 2.5, platformFeePct: 0.04, paymentFeePct: 0.036, fixedFee: 0, shippingAbsorbed: false },
      inPerson: { label: 'En persona', method: 'margin', targetMargin: 0.36, multiplier: 2.0, platformFeePct: 0, paymentFeePct: 0.028, fixedFee: 0, shippingAbsorbed: false },
      friends: { label: 'Familia y amigos', method: 'margin', targetMargin: 0.21, multiplier: 1.35, platformFeePct: 0, paymentFeePct: 0, fixedFee: 0, shippingAbsorbed: false },
    },
  };

  const P = (id, name, category, extra) => ({
    id, name, category, status: 'activo', version: 'v1', description: '',
    laborTimeMinutes: 0, laborHourlyRate: null, packagingCost: 0,
    wastePercentage: null, customizationCost: 0, otherCosts: 0,
    notes: '', recipe: [], savedPrices: {},
    createdAt: '2026-05-15', updatedAt: '2026-06-25',
    ...(extra || {}),
  });
  const R = (materialId, quantity, unit) => ({ id: uid(), materialId, quantity, unit, notes: '' });

  const products = [
    P('p_leash', 'The Urban Leash', 'Correas', {
      description: 'Correa urbana de Biothane con herrajes solid brass.',
      laborTimeMinutes: 25,
      recipe: [R('m_bio_peri', 1.78, 'm'), R('m_oring', 1, 'pza'), R('m_dring', 1, 'pza'), R('m_trigger', 1, 'pza'), R('m_swivel', 1, 'pza'), R('m_cs65', 6, 'pza'), R('m_slider', 1, 'pza')],
    }),
    P('p_cross', 'The Urban Crossbody', 'Correas', {
      description: 'Correa crossbody manos libres.',
      laborTimeMinutes: 18,
      recipe: [R('m_bio_peri', 1.6, 'm'), R('m_oring', 1, 'pza'), R('m_dring', 1, 'pza'), R('m_trigger', 1, 'pza'), R('m_cs65', 4, 'pza'), R('m_slider', 1, 'pza')],
    }),
    P('p_duo', 'The Urban Duo', 'Correas', {
      description: 'Correa dual para dos perros.',
      laborTimeMinutes: 90,
      recipe: [R('m_bio_camel', 3.1, 'm'), R('m_oring', 3, 'pza'), R('m_dring', 1, 'pza'), R('m_swivel', 3, 'pza'), R('m_cs65', 12, 'pza'), R('m_slider', 3, 'pza')],
    }),
    P('p_long3', 'The Urban Long Leash 3 m', 'Correas', {
      description: 'Correa larga de entrenamiento, 3 metros.',
      laborTimeMinutes: 30,
      recipe: [R('m_bio_olive', 3, 'm'), R('m_oring', 1, 'pza'), R('m_dring', 1, 'pza'), R('m_swivel', 1, 'pza')],
    }),
    P('p_long5', 'The Urban Long Leash 5 m', 'Correas', {
      description: 'Correa larga de entrenamiento, 5 metros.',
      laborTimeMinutes: 30,
      recipe: [R('m_bio_peri', 5, 'm'), R('m_oring', 1, 'pza'), R('m_dring', 1, 'pza'), R('m_swivel', 1, 'pza')],
    }),
    P('p_collar', 'The Everyday Collar', 'Collares', {
      description: 'Collar de Biothane con hebilla solid brass.',
      laborTimeMinutes: 30,
      recipe: [R('m_bio_camel', 0.6, 'm'), R('m_buckle', 1, 'pza'), R('m_dring', 1, 'pza'), R('m_eyelets', 4, 'pza'), R('m_slider', 1, 'pza')],
    }),
    P('p_handle', 'The Traffic Handle', 'Accesorios', {
      description: 'Agarradera corta de control.',
      laborTimeMinutes: 15,
      recipe: [R('m_bio_olive', 1.2, 'm'), R('m_swivel', 1, 'pza'), R('m_oring', 1, 'pza'), R('m_dring', 1, 'pza'), R('m_cs65', 6, 'pza')],
    }),
    P('p_metro', 'The Metro Trio', 'Sistemas modulares', {
      status: 'prototipo', version: 'proto 2',
      description: 'Sistema modular en prueba: extensión + handle + crossbody.',
      laborTimeMinutes: 120,
      notes: 'Prueba con paracord ámbar — aún sin costo de compra registrado.',
      recipe: [R('m_bio_peri', 2.4, 'm'), R('m_paracord', 3, 'm'), R('m_swivel', 3, 'pza'), R('m_oring', 2, 'pza'), R('m_cs65', 8, 'pza')],
    }),
  ];

  // Seeding SIN datos de ejemplo, a propósito: son contactos reales y unas
  // cuentas inventadas aquí se confunden con cuentas verdaderas. La lista
  // real vive en Notion (KYN Seeding Tracker).
  const seeding = [];

  // Crecimiento SIN datos de ejemplo, igual que seeding: las mediciones de
  // seguidores son datos reales que captura la usuaria; inventarlas confunde.
  const growth = [];

  // Un evento de ejemplo, para que la sección se entienda de un vistazo.
  const events = [
    {
      id: 'ev_bazar_oct', name: 'Bazar artesanal de octubre', venue: '',
      startDate: '2026-10-16', endDate: '2026-10-18', days: 3,
      boothCost: 1200, setupCost: 1200, otherCost: 0,
      channel: 'inPerson', cardSharePct: 0.7, status: 'planeado',
      notes: 'Puesto compartido con una vecina — mesas lado a lado.',
      plan: [
        { id: 'evl1', productId: 'p_collar', quantity: 8 },
        { id: 'evl2', productId: 'p_leash', quantity: 5 },
        { id: 'evl3', productId: 'p_cross', quantity: 4 },
        { id: 'evl4', productId: 'p_handle', quantity: 4 },
        { id: 'evl5', productId: 'p_long3', quantity: 3 },
        { id: 'evl6', productId: 'p_long5', quantity: 2 },
        { id: 'evl7', productId: 'p_duo', quantity: 1 },
      ],
      actual: [],
      checklist: EVENT_CHECKLIST_BASE.map((text, i) => ({ id: 'evc' + i, text, done: false })),
      orderCapUSD: 50,
      // Cantidades = lo que YA falta pedir (pide el plan menos lo que hay en
      // el taller, contado a mano el 2026-08-07) — no el total de la receta.
      orders: [
        { id: 'evo1', label: 'Pedido 1', lines: [{ id: 'evo1l1', materialId: 'm_dring', quantity: 14 }, { id: 'evo1l2', materialId: 'm_buckle', quantity: 2 }, { id: 'evo1l3', materialId: 'm_trigger', quantity: 1 }] },
        { id: 'evo2', label: 'Pedido 2', lines: [{ id: 'evo2l1', materialId: 'm_oring', quantity: 10 }, { id: 'evo2l2', materialId: 'm_slider', quantity: 13 }, { id: 'evo2l3', materialId: 'm_swivel', quantity: 2 }] },
        { id: 'evo3', label: 'Pedido 3', lines: [{ id: 'evo3l1', materialId: 'm_trigger', quantity: 7 }] },
        { id: 'evo4', label: 'Pedido 4', lines: [{ id: 'evo4l1', materialId: 'm_swivel', quantity: 3 }, { id: 'evo4l2', materialId: 'm_cs65', quantity: 1 }] },
        { id: 'evo5', label: 'Pedido 5', lines: [{ id: 'evo5l1', materialId: 'm_cs65', quantity: 1 }] },
      ],
      createdAt: '2026-08-07', updatedAt: '2026-08-07',
    },
  ];

  const db = { materials, purchases, products, seeding, growth, events, settings };

  // Precios finales del Excel, con snapshot del costo actual
  const excelPrices = {
    p_leash: [1480, 1221, 989],
    p_cross: [1078, 890, 721],
    p_duo: [2815, 2322, 1881],
    p_long3: [1113, 918, 744],
    p_long5: [1426, 1177, 953],
    p_collar: [566, 467, 378],
    p_handle: [974, 804, 651],
  };
  for (const pr of products) {
    const px = excelPrices[pr.id];
    if (!px) continue;
    const cost = productCost(db, pr, settings).total;
    pr.savedPrices = {
      online: { price: px[0], costSnapshot: cost, savedAt: '2026-06-25' },
      inPerson: { price: px[1], costSnapshot: cost, savedAt: '2026-06-25' },
      friends: { price: px[2], costSnapshot: cost, savedAt: '2026-06-25' },
    };
  }
  return db;
}

export const MATERIAL_CATEGORIES = ['Biothane', 'Herrajes', 'Mosquetones', 'Argollas', 'Hebillas', 'Remaches', 'Hilo', 'Paracord', 'Empaque', 'Etiquetas', 'Consumibles', 'Herramientas', 'Otros'];
export const PRODUCT_CATEGORIES = ['Correas', 'Collares', 'Sistemas modulares', 'Bundles', 'Accesorios', 'Personalizado', 'Otros'];
export const UNITS = ['m', 'cm', 'pza', 'par', 'rollo', 'kg', 'g', 'ml', 'hr'];

// ---------- Seeding ----------
// `v` = valor EXACTO de la opción en Notion (sin acentos, para no crear
// opciones duplicadas al sincronizar). `label` = como se muestra en la app.
// `bg`/`fg` = colores del chip, alineados con los colores de Notion.
export const SEEDING_STATUS = [
  { v: 'Por contactar', label: 'Por contactar', bg: '#EFEDF1', fg: '#6B6873' },
  { v: 'Contactada',    label: 'Contactada',    bg: '#FBF0D0', fg: '#8A6D1F' },
  { v: 'Respondio',     label: 'Respondió',     bg: '#DCE6FB', fg: '#3A5BB0' },
  { v: 'Enviado',       label: 'Enviado',       bg: '#FBE3CE', fg: '#9C5A22' },
  { v: 'Publico',       label: 'Publicó',       bg: '#D6F0DE', fg: '#2E7D4F' },
  { v: 'Descartada',    label: 'Descartada',    bg: '#FBDCE4', fg: '#9B4D67' },
];
export const SEEDING_CITIES = [
  { v: 'Guadalajara', label: 'Guadalajara' },
  { v: 'Queretaro',   label: 'Querétaro' },
  { v: 'CDMX',        label: 'CDMX' },
  { v: 'Puebla',      label: 'Puebla' },
  { v: 'Mexico',      label: 'México' },
  { v: 'Otro',        label: 'Otro' },
];

// ---------- Crecimiento (seguidores) ----------
// Las 4 series que se miden. `v` de cuenta/plataforma = valor EXACTO de la
// opción en la base "KYN Crecimiento" de Notion.
export const GROWTH_ACCOUNTS = [
  { cuenta: '@kynstudio', plataforma: 'Instagram' },
  { cuenta: '@kynstudio', plataforma: 'TikTok' },
  { cuenta: '@soykenna',  plataforma: 'Instagram' },
  { cuenta: '@soykenna',  plataforma: 'TikTok' },
];

export const fmtInt = (n) =>
  n == null || isNaN(n) ? '—' : Math.round(+n).toLocaleString('es-MX');

// suma días a una fecha 'YYYY-MM-DD' (en UTC, sin sorpresas de zona horaria)
export function addDaysISO(iso, days) {
  const d = new Date(iso + 'T00:00:00Z');
  if (isNaN(d)) return '';
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// Mediciones de una serie (cuenta+plataforma) ordenadas por fecha ascendente.
// Si hay dos del mismo día gana la más reciente por orden de creación.
export function growthSeries(db, cuenta, plataforma) {
  return (db.growth || [])
    .filter((g) => g.cuenta === cuenta && g.plataforma === plataforma && g.fecha && g.seguidores != null && !isNaN(+g.seguidores))
    .sort((a, b) => (a.fecha === b.fecha ? (a.createdTime || '').localeCompare(b.createdTime || '') : a.fecha.localeCompare(b.fecha)));
}

// Resumen de una serie: último valor, cambio vs medición anterior y cambio
// vs la medición más cercana a 30 días atrás (si existe alguna anterior).
export function growthStats(db, cuenta, plataforma) {
  const serie = growthSeries(db, cuenta, plataforma);
  if (!serie.length) return { serie, last: null, prev: null, deltaPrev: null, base30: null, delta30: null, pct30: null };
  const last = serie[serie.length - 1];
  const prev = serie.length > 1 ? serie[serie.length - 2] : null;
  const cutoff = addDaysISO(last.fecha, -30);
  // referencia: la última medición con fecha ≤ 30 días antes de la última;
  // si el historial es más corto, la más antigua disponible.
  let base30 = null;
  for (const g of serie) {
    if (g === last) break;
    if (g.fecha <= cutoff) base30 = g;
  }
  if (!base30 && serie.length > 1) base30 = serie[0];
  const full30 = !!(base30 && base30.fecha <= cutoff);
  const deltaPrev = prev ? +last.seguidores - +prev.seguidores : null;
  const delta30 = base30 ? +last.seguidores - +base30.seguidores : null;
  const pct30 = base30 && +base30.seguidores > 0 ? (+last.seguidores - +base30.seguidores) / +base30.seguidores : null;
  return { serie, last, prev, deltaPrev, base30, delta30, pct30, full30 };
}
