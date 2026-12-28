const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');

function getLocalUrls(port) {
  const urls = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      const isV4 = net.family === 'IPv4' || net.family === 4;
      if (isV4 && !net.internal) {
        urls.push({ iface: name, ip: net.address, url: `http://${net.address}:${port}` });
      }
    }
  }
  return urls;
}

function startServer(dataDir, port = 3001) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
    if (req.method === 'OPTIONS') return res.sendStatus(200);
    next();
  });
  app.use(express.static(path.join(__dirname, 'public')));

  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  const DB_FILE = path.join(dataDir, 'samava_db.json');
  const defaultBackupDir = path.join(dataDir, 'backups');

  const defaultDB = {
    settings: {
      shopName: 'SAMAVA',
      adminPin: '1234',
      backupMinutes: 10,
      backupDir: '',
      ticketAddress: '',
      ticketPhone: '',
      ticketFooter: 'شكراً لزيارتكم',
      ticketWidth: '80mm',
      ticketFontSize: 13,
      ticketShowCashier: true,
      ticketShowDate: true
    },
    users: [
      { id: 'u1', name: 'المسؤول', pin: '1234', role: 'admin', phone: '', note: 'إدارة كاملة' },
      { id: 'u2', name: 'كاشير 1', pin: '1111', role: 'cashier', phone: '', note: 'الفترة الصباحية' },
      { id: 'u3', name: 'كاشير 2', pin: '2222', role: 'cashier', phone: '', note: 'الفترة المسائية' }
    ],
    activeShifts: {},
    closures: [],
    products: [],
    counts: {},
    sales: [],
    expenses: []
  };
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify(defaultDB, null, 2));
  }

  const readDB = () => {
    const raw = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    return {
      ...defaultDB,
      ...raw,
      settings: { ...defaultDB.settings, ...(raw.settings || {}) },
      users: Array.isArray(raw.users) && raw.users.length ? raw.users : defaultDB.users,
      activeShifts: raw.activeShifts || {},
      closures: raw.closures || []
    };
  };
  const writeDB = (db) => fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));

  const ALL_PERMS = ['pos', 'editPrice', 'cash', 'stock', 'network', 'users', 'backup', 'ticket'];
  function defaultPerms(role) {
    if (role === 'admin') return [...ALL_PERMS];
    if (role === 'stock') return ['stock', 'network'];
    return ['pos', 'cash', 'network'];
  }
  const getUserPerms = (u) => (Array.isArray(u.perms) ? u.perms : defaultPerms(u.role || 'cashier'));

  function computeShift(db, userId) {
    const shift = db.activeShifts[userId];
    if (!shift) return null;
    const sales = db.sales.filter((s) => s.shiftId === shift.id);
    const expenses = db.expenses.filter((e) => e.shiftId === shift.id);
    const cashSales = sales
      .filter((s) => s.payMethod !== 'card')
      .reduce((sum, x) => sum + (Number(x.total) || 0), 0);
    const cardSales = sales
      .filter((s) => s.payMethod === 'card')
      .reduce((sum, x) => sum + (Number(x.total) || 0), 0);
    const expensesTotal = expenses.reduce((sum, x) => sum + (Number(x.amount) || 0), 0);
    const openingCash = Number(shift.openingCash) || 0;
    return {
      ...shift,
      salesCount: sales.length,
      cashSales: Number(cashSales.toFixed(2)),
      cardSales: Number(cardSales.toFixed(2)),
      salesTotal: Number((cashSales + cardSales).toFixed(2)),
      expensesTotal: Number(expensesTotal.toFixed(2)),
      expectedCash: Number((openingCash + cashSales - expensesTotal).toFixed(2)),
      expenses
    };
  }

  app.get('/api/ping', (req, res) => {
    res.json({ ok: true, app: 'SAMAVA Caisse', port, time: new Date().toISOString() });
  });

  app.get('/api/network', (req, res) => {
    res.json({ port, hostname: os.hostname(), urls: getLocalUrls(port) });
  });
  app.get('/api/ticket', (req, res) => {
    const s = readDB().settings || {};
    res.json({
      shopName: s.shopName || 'SAMAVA',
      address: s.ticketAddress || '',
      phone: s.ticketPhone || '',
      footer: s.ticketFooter || 'شكراً لزيارتكم',
      width: s.ticketWidth === '58mm' ? '58mm' : '80mm',
      fontSize: Number(s.ticketFontSize) || 13,
      showCashier: s.ticketShowCashier !== false,
      showDate: s.ticketShowDate !== false
    });
  });

  app.post('/api/ticket', (req, res) => {
    const db = readDB();
    db.settings.shopName = String(req.body.shopName || 'SAMAVA').trim();
    db.settings.ticketAddress = String(req.body.address || '').trim();
    db.settings.ticketPhone = String(req.body.phone || '').trim();
    db.settings.ticketFooter = String(req.body.footer || '').trim();
    db.settings.ticketWidth = req.body.width === '58mm' ? '58mm' : '80mm';
    db.settings.ticketFontSize = Math.max(10, Math.min(20, Number(req.body.fontSize) || 13));
    db.settings.ticketShowCashier = Boolean(req.body.showCashier);
    db.settings.ticketShowDate = Boolean(req.body.showDate);
    writeDB(db);
    res.json({ ok: true });
  });

  const DEFAULT_QUICK_ITEMS = [
    { code: 'NO-BC-1', name: 'خبز', price: 1.20, ico: '🥖', color: '#1e293b' },
    { code: 'NO-BC-2', name: 'كيس بلاستيك', price: 0.50, ico: '🛍️', color: '#334155' },
    { code: 'NO-BC-3', name: 'ماء 0.5L', price: 3.00, ico: '💧', color: '#0369a1' },
    { code: 'NO-BC-4', name: 'ماء 1.5L', price: 6.00, ico: '🧴', color: '#0284c7' },
    { code: 'NO-BC-5', name: 'قهوة', price: 7.00, ico: '☕', color: '#78350f' },
    { code: 'NO-BC-6', name: 'بيض (وحدة)', price: 1.50, ico: '🥚', color: '#0f766e' }
  ];

  app.get('/api/quick-items', (req, res) => {
    const db = readDB();
    const items = Array.isArray(db.quickItems) && db.quickItems.length
      ? db.quickItems
      : DEFAULT_QUICK_ITEMS;
    res.json(items);
  });

  app.post('/api/quick-items', (req, res) => {
    const { items } = req.body;
    if (!Array.isArray(items)) return res.status(400).json({ error: 'لائحة غير صالحة' });
    const db = readDB();
    db.quickItems = items
      .filter((x) => x && String(x.name || '').trim())
      .map((x, idx) => ({
        code: String(x.code || ('NO-BC-' + Date.now() + '-' + idx)),
        name: String(x.name).trim(),
        price: Math.max(0, Number(x.price) || 0),
        ico: String(x.ico || '📦').trim() || '📦',
        color: String(x.color || '#1e293b').trim() || '#1e293b'
      }));
    writeDB(db);
    res.json({ ok: true, items: db.quickItems });
  });
  app.get('/api/users', (req, res) => {
    const db = readDB();
    const withPins = req.query.adminPin && String(req.query.adminPin) === String(db.settings.adminPin);
    res.json(db.users.map((u) => ({
      id: u.id,
      name: u.name,
      role: u.role || 'cashier',
      phone: u.phone || '',
      note: u.note || '',
      pin: withPins ? String(u.pin) : '••••',
      perms: u.id === 'u1' ? [...ALL_PERMS] : getUserPerms(u),
      hasOpenShift: Boolean(db.activeShifts[u.id])
    })));
  });

  app.post('/api/users', (req, res) => {
    const { name, pin, role = 'cashier', phone = '', note = '', adminPin } = req.body;
    const db = readDB();
    if (String(adminPin) !== String(db.settings.adminPin)) {
      return res.status(403).json({ error: 'رمز المسؤول غير صحيح' });
    }
    if (!name || !pin) return res.status(400).json({ error: 'الاسم ورمز PIN ضروريان' });
    db.users.push({
      id: 'u' + Date.now(),
      name: String(name).trim(),
      pin: String(pin).trim(),
      role,
      phone: String(phone).trim(),
      note: String(note).trim(),
      perms: defaultPerms(role)
    });
    writeDB(db);
    res.json({ ok: true });
  });

  app.post('/api/users/update', (req, res) => {
    const { userId, name, pin, adminPin } = req.body;
    const db = readDB();
    if (String(adminPin) !== String(db.settings.adminPin)) {
      return res.status(403).json({ error: 'رمز المسؤول غير صحيح' });
    }
    const u = db.users.find((x) => x.id === userId);
    if (!u) return res.status(404).json({ error: 'المستخدم غير موجود' });
    if (name && String(name).trim()) u.name = String(name).trim();
    if (pin && String(pin).trim() && String(pin).trim() !== '••••') {
      u.pin = String(pin).trim();
      if (u.id === 'u1') db.settings.adminPin = u.pin;
    }
    writeDB(db);
    res.json({ ok: true });
  });

  app.post('/api/users/perms', (req, res) => {
    const { userId, perms, adminPin } = req.body;
    const db = readDB();
    if (String(adminPin) !== String(db.settings.adminPin)) {
      return res.status(403).json({ error: 'رمز المسؤول غير صحيح' });
    }
    const u = db.users.find((x) => x.id === userId);
    if (!u) return res.status(404).json({ error: 'المستخدم غير موجود' });
    const clean = Array.isArray(perms) ? perms.filter((p) => ALL_PERMS.includes(p)) : [];
    u.perms = u.id === 'u1' ? [...ALL_PERMS] : clean;
    writeDB(db);
    res.json({ ok: true, perms: u.perms });
  });

  app.delete('/api/users/:id', (req, res) => {
    const db = readDB();
    if (String(req.query.adminPin) !== String(db.settings.adminPin)) {
      return res.status(403).json({ error: 'رمز المسؤول غير صحيح' });
    }
    if (req.params.id === 'u1') {
      return res.status(400).json({ error: 'لا يمكن حذف حساب المسؤول الرئيسي' });
    }
    delete db.activeShifts[req.params.id];
    db.users = db.users.filter((u) => u.id !== req.params.id);
    writeDB(db);
    res.json({ ok: true });
  });

  app.post('/api/shift/open', (req, res) => {
    const { userId, pin, openingCash = 0 } = req.body;
    const db = readDB();
    const user = db.users.find((u) => u.id === userId);
    if (!user || String(user.pin) !== String(pin).trim()) {
      return res.status(401).json({ error: 'رمز PIN غير صحيح' });
    }
    if (!db.activeShifts[user.id]) {
      db.activeShifts[user.id] = {
        id: 'sh_' + Date.now(),
        userId: user.id,
        userName: user.name,
        openedAt: new Date().toISOString(),
        openingCash: Number(openingCash) || 0
      };
      writeDB(db);
    }
    res.json({
      ok: true,
      user: {
        id: user.id,
        name: user.name,
        role: user.role,
        perms: user.id === 'u1' ? [...ALL_PERMS] : getUserPerms(user)
      },
      shift: computeShift(db, user.id)
    });
  });

  app.get('/api/shift/:userId', (req, res) => {
    res.json({ shift: computeShift(readDB(), req.params.userId) });
  });

  app.post('/api/shift/close', (req, res) => {
    const { userId, pin, countedCash = 0, note = '' } = req.body;
    const db = readDB();
    const user = db.users.find((u) => u.id === userId);
    if (!user || String(user.pin) !== String(pin).trim()) {
      return res.status(401).json({ error: 'رمز PIN غير صحيح' });
    }
    const stats = computeShift(db, userId);
    if (!stats) return res.status(400).json({ error: 'لا توجد نوبة مفتوحة' });
    const counted = Number(countedCash) || 0;
    const closure = {
      id: 'cl_' + Date.now(),
      userId: user.id,
      userName: user.name,
      openedAt: stats.openedAt,
      closedAt: new Date().toISOString(),
      openingCash: stats.openingCash,
      cashSales: stats.cashSales,
      cardSales: stats.cardSales,
      salesTotal: stats.salesTotal,
      expensesTotal: stats.expensesTotal,
      expectedCash: stats.expectedCash,
      countedCash: Number(counted.toFixed(2)),
      diff: Number((counted - stats.expectedCash).toFixed(2)),
      note: String(note || '').trim()
    };
    db.closures.unshift(closure);
    delete db.activeShifts[userId];
    writeDB(db);
    res.json({ ok: true, closure });
  });

  app.get('/api/closures', (req, res) => {
    res.json(readDB().closures.slice(0, 80));
  });

  app.get('/api/inventaire', (req, res) => {
    const db = readDB();
    res.json(db.products.map((p) => {
      const counted = db.counts[p.barcode] ?? 0;
      const stock = Number(p.stock) || 0;
      const cost = Number(p.cost) || 0;
      const ecart = counted - stock;
      return {
        barcode: String(p.barcode),
        name: p.name,
        stock,
        cost,
        price: Number(p.price) || 0,
        counted,
        hasCount: db.counts[p.barcode] !== undefined,
        ecart,
        ecartValue: Number((ecart * cost).toFixed(2))
      };
    }));
  });

  app.post('/api/product', (req, res) => {
    const { barcode, name, stock, cost, price } = req.body;
    if (!barcode || !name) return res.status(400).json({ error: 'الباركود والاسم ضروريان' });
    const db = readDB();
    const code = String(barcode).trim();
    const item = {
      barcode: code,
      name: String(name).trim(),
      stock: Number(stock) || 0,
      cost: Number(cost) || 0,
      price: Number(price) || 0
    };
    const i = db.products.findIndex((p) => String(p.barcode) === code);
    if (i >= 0) db.products[i] = item;
    else db.products.push(item);
    writeDB(db);
    res.json({ ok: true, item });
  });

  app.post('/api/scan', (req, res) => {
    const { barcode, qty = 1, mode = 'add' } = req.body;
    const db = readDB();
    const code = String(barcode).trim();
    const p = db.products.find((x) => String(x.barcode) === code);
    if (!p) return res.status(404).json({ error: 'منتج غير مسجل' });
    const current = db.counts[code] ?? 0;
    db.counts[code] = mode === 'set' ? Number(qty) : current + Number(qty);
    writeDB(db);
    res.json({ ok: true, barcode: code, counted: db.counts[code] });
  });

  app.post('/api/apply', (req, res) => {
    const db = readDB();
    db.products = db.products.map((p) => ({
      ...p,
      stock: db.counts[p.barcode] !== undefined ? db.counts[p.barcode] : p.stock
    }));
    db.counts = {};
    writeDB(db);
    res.json({ ok: true });
  });

  app.post('/api/sale', (req, res) => {
    const { items = [], userId, payMethod = 'cash', discount = 0 } = req.body;
    if (!items.length) return res.status(400).json({ error: 'السلة فارغة' });
    const db = readDB();
    const shift = db.activeShifts[userId];
    if (!shift) return res.status(400).json({ error: 'افتح نوبة المستخدم أولاً' });
    const actor = db.users.find((u) => u.id === userId);
    const canEditPrice = Boolean(actor && (actor.id === 'u1' || getUserPerms(actor).includes('editPrice')));
    let subtotal = 0;
    const cleanItems = [];

    for (const it of items) {
      const qty = Math.max(1, Number(it.qty) || 1);
      if (it.isFree) {
        const freePrice = Math.max(0, Number(it.price) || 0);
        subtotal += freePrice * qty;
        cleanItems.push({ barcode: 'LIBRE', name: String(it.name || 'منتج حر'), qty, price: freePrice });
        continue;
      }
      const p = db.products.find((x) => String(x.barcode) === String(it.barcode));
      if (!p) continue;
      const customPrice = Number(it.price);
      const unitPrice = canEditPrice && !Number.isNaN(customPrice) && customPrice >= 0
        ? customPrice
        : (Number(p.price) || 0);
      if (canEditPrice && unitPrice !== Number(p.price)) p.price = unitPrice;
      p.stock = (Number(p.stock) || 0) - qty;
      subtotal += unitPrice * qty;
      cleanItems.push({ barcode: p.barcode, name: p.name, qty, price: unitPrice });
    }

    const disc = Math.max(0, Math.min(subtotal, Number(discount) || 0));
    const total = Number((subtotal - disc).toFixed(2));
    const sale = {
      id: Date.now(),
      date: new Date().toISOString(),
      shiftId: shift.id,
      userId: shift.userId,
      cashier: shift.userName,
      payMethod: payMethod === 'card' ? 'card' : 'cash',
      subtotal: Number(subtotal.toFixed(2)),
      discount: Number(disc.toFixed(2)),
      total,
      items: cleanItems
    };
    db.sales.unshift(sale);
    writeDB(db);
    res.json({ ok: true, sale });
  });

  app.post('/api/expense', (req, res) => {
    const { label, amount, userId } = req.body;
    if (!label || !Number(amount)) return res.status(400).json({ error: 'أدخل السبب والمبلغ' });
    const db = readDB();
    const shift = db.activeShifts[userId];
    if (!shift) return res.status(400).json({ error: 'افتح نوبة المستخدم أولاً' });
    db.expenses.unshift({
      id: Date.now(),
      date: new Date().toISOString(),
      shiftId: shift.id,
      userId: shift.userId,
      by: shift.userName,
      label: String(label).trim(),
      amount: Number(amount)
    });
    writeDB(db);
    res.json({ ok: true });
  });

  let lastBackupHash = '';
  let lastBackupAt = null;
  let backupTimer = null;

  function runBackup(force = false) {
    try {
      const db = readDB();
      const targetDir = (db.settings.backupDir || '').trim() || defaultBackupDir;
      if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });
      const raw = fs.readFileSync(DB_FILE, 'utf8');
      if (!force && raw === lastBackupHash) return { skipped: true };
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const file = path.join(targetDir, `samava_backup_${stamp}.json`);
      fs.writeFileSync(file, raw, 'utf8');
      lastBackupHash = raw;
      lastBackupAt = new Date().toISOString();
      const files = fs.readdirSync(targetDir)
        .filter((f) => f.startsWith('samava_backup_') && f.endsWith('.json'))
        .sort();
      while (files.length > 30) fs.unlinkSync(path.join(targetDir, files.shift()));
      return { ok: true, file, lastBackupAt };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  function scheduleBackup() {
    if (backupTimer) clearInterval(backupTimer);
    const mins = Number(readDB().settings.backupMinutes);
    if (mins > 0) backupTimer = setInterval(() => runBackup(false), mins * 60 * 1000);
  }

  app.get('/api/backup/status', (req, res) => {
    const db = readDB();
    res.json({
      backupMinutes: Number(db.settings.backupMinutes) || 0,
      backupDir: db.settings.backupDir || defaultBackupDir,
      lastBackupAt
    });
  });

  app.post('/api/backup/config', (req, res) => {
    const db = readDB();
    db.settings.backupMinutes = Number(req.body.backupMinutes) || 0;
    db.settings.backupDir = String(req.body.backupDir || '').trim();
    writeDB(db);
    scheduleBackup();
    res.json({ ok: true });
  });

  app.post('/api/backup/now', (req, res) => {
    res.json(runBackup(true));
  });

  scheduleBackup();
  app.listen(port, '0.0.0.0', () => console.log(`SAMAVA Caisse listening on ${port}`));
}

module.exports = { startServer };
