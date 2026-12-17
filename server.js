const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");
const express = require("express");
const session = require("express-session");
const { DatabaseSync } = require("node:sqlite");
const bcrypt = require("bcryptjs");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");

const app = express();
const port = Number(process.env.PORT) || 3000;
const dataDirectory = path.dirname(process.env.DB_PATH || path.join(__dirname, "data", "sawvera.sqlite"));
fs.mkdirSync(dataDirectory, { recursive: true });

const db = new DatabaseSync(process.env.DB_PATH || path.join(dataDirectory, "sawvera.sqlite"));
db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");

const currencyOptions = [
  ["USD", "US Dollar"], ["CAD", "Canadian Dollar"], ["MXN", "Mexican Peso"], ["BRL", "Brazilian Real"],
  ["GBP", "British Pound"], ["EUR", "Euro"], ["CHF", "Swiss Franc"], ["SEK", "Swedish Krona"],
  ["NOK", "Norwegian Krone"], ["DKK", "Danish Krone"], ["PLN", "Polish Zloty"], ["CZK", "Czech Koruna"],
  ["HUF", "Hungarian Forint"], ["TRY", "Turkish Lira"], ["NGN", "Nigerian Naira"], ["GHS", "Ghanaian Cedi"],
  ["ZAR", "South African Rand"], ["KES", "Kenyan Shilling"], ["UGX", "Ugandan Shilling"], ["EGP", "Egyptian Pound"],
  ["XOF", "West African CFA Franc"], ["XAF", "Central African CFA Franc"], ["JPY", "Japanese Yen"],
  ["CNY", "Chinese Yuan"], ["KRW", "South Korean Won"], ["INR", "Indian Rupee"], ["SGD", "Singapore Dollar"],
  ["THB", "Thai Baht"], ["MYR", "Malaysian Ringgit"], ["PHP", "Philippine Peso"], ["IDR", "Indonesian Rupiah"],
  ["VND", "Vietnamese Dong"], ["PKR", "Pakistani Rupee"], ["BDT", "Bangladeshi Taka"], ["HKD", "Hong Kong Dollar"],
  ["TWD", "New Taiwan Dollar"], ["AUD", "Australian Dollar"], ["NZD", "New Zealand Dollar"],
  ["AED", "UAE Dirham"], ["SAR", "Saudi Riyal"]
];
const currencyCodes = currencyOptions.map(([code]) => code);
const currencyCacheMaxAge = 12 * 60 * 60 * 1000;
const currencyStaleMaxAge = 7 * 24 * 60 * 60 * 1000;
let exchangeRateRefresh;

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'customer' CHECK(role IN ('customer', 'admin')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS foods (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    description TEXT NOT NULL,
    price REAL NOT NULL CHECK(price >= 0),
    image TEXT NOT NULL,
    available INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    total REAL NOT NULL,
    currency TEXT NOT NULL DEFAULT 'USD',
    fx_rate REAL NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'Received'
      CHECK(status IN ('Received', 'Preparing', 'On the way', 'Delivered', 'Cancelled')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    food_id INTEGER REFERENCES foods(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    price REAL NOT NULL,
    quantity INTEGER NOT NULL CHECK(quantity > 0)
  );
  CREATE TABLE IF NOT EXISTS sessions (
    sid TEXT PRIMARY KEY,
    sess TEXT NOT NULL,
    expires INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS exchange_rates (
    currency TEXT PRIMARY KEY,
    rate REAL NOT NULL,
    updated_at INTEGER NOT NULL
  );
`);

const orderColumns = db.prepare("PRAGMA table_info(orders)").all().map((column) => column.name);
if (!orderColumns.includes("currency")) db.exec("ALTER TABLE orders ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD'");
if (!orderColumns.includes("fx_rate")) db.exec("ALTER TABLE orders ADD COLUMN fx_rate REAL NOT NULL DEFAULT 1");

function transaction(work) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function getCachedExchangeRates() {
  const rows = db.prepare("SELECT currency, rate, updated_at AS updatedAt FROM exchange_rates").all();
  if (!rows.length) return null;
  const updatedAt = Math.min(...rows.map((row) => row.updatedAt));
  const rates = Object.fromEntries(rows.map((row) => [row.currency, row.rate]));
  if (!currencyCodes.every((code) => Number.isFinite(rates[code]) && rates[code] > 0)) return null;
  return { rates, updatedAt };
}

async function getExchangeRates() {
  const cached = getCachedExchangeRates();
  if (cached && Date.now() - cached.updatedAt < currencyCacheMaxAge) {
    return { ...cached, stale: false };
  }
  if (exchangeRateRefresh) return exchangeRateRefresh;

  exchangeRateRefresh = (async () => {
    try {
      const response = await fetch("https://open.er-api.com/v6/latest/USD", {
        signal: AbortSignal.timeout(6000)
      });
      if (!response.ok) throw new Error(`Exchange-rate service returned ${response.status}.`);
      const data = await response.json();
      if (data.result !== "success" || !data.rates || !Number.isFinite(data.rates.USD)) {
        throw new Error("Exchange-rate service returned invalid data.");
      }
      const updatedAt = Date.now();
      const rates = Object.fromEntries(currencyCodes.map((code) => {
        const rate = code === "USD" ? 1 : data.rates[code];
        if (!Number.isFinite(rate) || rate <= 0) throw new Error(`Exchange rate unavailable for ${code}.`);
        return [code, rate];
      }));
      const saveRates = db.prepare(
        "INSERT INTO exchange_rates (currency, rate, updated_at) VALUES (?, ?, ?) ON CONFLICT(currency) DO UPDATE SET rate = excluded.rate, updated_at = excluded.updated_at"
      );
      transaction(() => Object.entries(rates).forEach(([code, rate]) => saveRates.run(code, rate, updatedAt)));
      return { rates, updatedAt, stale: false };
    } catch (error) {
      const staleRates = getCachedExchangeRates();
      if (staleRates && Date.now() - staleRates.updatedAt <= currencyStaleMaxAge) {
        console.warn(`Using cached exchange rates after refresh failed: ${error.message}`);
        return { ...staleRates, stale: true };
      }
      throw new Error("Exchange rates are temporarily unavailable. Please try again later.");
    }
  })().finally(() => {
    exchangeRateRefresh = null;
  });
  return exchangeRateRefresh;
}

class SQLiteSessionStore extends session.Store {
  get(sid, callback) {
    try {
      const row = db.prepare("SELECT sess, expires FROM sessions WHERE sid = ?").get(sid);
      if (!row) return callback(null, null);
      if (row.expires <= Date.now()) {
        db.prepare("DELETE FROM sessions WHERE sid = ?").run(sid);
        return callback(null, null);
      }
      callback(null, JSON.parse(row.sess));
    } catch (error) {
      callback(error);
    }
  }

  set(sid, sess, callback = () => {}) {
    try {
      const expires = sess.cookie && sess.cookie.expires
        ? new Date(sess.cookie.expires).getTime()
        : Date.now() + (Number(sess.cookie && sess.cookie.originalMaxAge) || 24 * 60 * 60 * 1000);
      db.prepare("INSERT INTO sessions (sid, sess, expires) VALUES (?, ?, ?) ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expires = excluded.expires")
        .run(sid, JSON.stringify(sess), expires);
      db.prepare("DELETE FROM sessions WHERE expires <= ?").run(Date.now());
      callback(null);
    } catch (error) {
      callback(error);
    }
  }

  destroy(sid, callback = () => {}) {
    try {
      db.prepare("DELETE FROM sessions WHERE sid = ?").run(sid);
      callback(null);
    } catch (error) {
      callback(error);
    }
  }

  touch(sid, sess, callback = () => {}) {
    this.set(sid, sess, callback);
  }
}

const foodCount = db.prepare("SELECT COUNT(*) AS count FROM foods").get().count;
if (!foodCount) {
  const insertFood = db.prepare(
    "INSERT INTO foods (name, category, description, price, image) VALUES (?, ?, ?, ?, ?)"
  );
  const menu = [
    ["Jollof Rice & Grilled Chicken", "African", "Smoky party jollof, flame-grilled chicken and a little shito heat.", 18.5, "photo-1512058564366-18510be2db19"],
    ["Egusi & Pounded Yam", "African", "Slow-simmered melon seed soup with greens, served with soft pounded yam.", 21, "photo-1547592180-85f173990554"],
    ["Suya Beef Skewers", "African", "Charred, spice-rubbed beef with crisp onions and fresh tomato.", 16, "photo-1529042410759-befb1204b468"],
    ["Sunday Roast Chicken", "Western", "Herb-roasted chicken, buttery mash and seasonal vegetables.", 23, "photo-1532550907401-a500c9a57435"],
    ["Truffle Mushroom Pasta", "Western", "Silky parmesan cream, wild mushrooms and a delicate truffle finish.", 19.5, "photo-1473093295043-cdd812d0e601"],
    ["Crispy Fish & Chips", "Western", "Golden battered fish, hand-cut fries and house tartar sauce.", 20, "photo-1579208030886-b937da0925dc"],
    ["Miso Glazed Salmon", "Asian", "Sweet-savory miso salmon, steamed rice and bright sesame greens.", 24, "photo-1467003909585-2f8a72700288"],
    ["Chicken Pad Thai", "Asian", "Wok-tossed rice noodles, tamarind, crushed peanut and fresh lime.", 18, "photo-1559314809-0d155014e29e"],
    ["Crispy Korean Cauliflower", "Asian", "Crunchy cauliflower in a glossy gochujang glaze with sesame.", 15.5, "photo-1512621776951-a57141f2eefd"]
  ];
  transaction(() => menu.forEach((item) => insertFood.run(...item)));
}

if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
  const email = process.env.ADMIN_EMAIL.trim().toLowerCase();
  const existingAdmin = db.prepare("SELECT id FROM users WHERE email = ?").get(email);
  if (!existingAdmin) {
    const hash = bcrypt.hashSync(process.env.ADMIN_PASSWORD, 12);
    db.prepare("INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, 'admin')")
      .run(process.env.ADMIN_NAME || "SAWVERA Admin", email, hash);
    console.log(`Initial admin account created for ${email}`);
  }
}

app.set("trust proxy", 1);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      imgSrc: ["'self'", "https://images.unsplash.com", "data:"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com"],
      scriptSrc: ["'self'"],
      connectSrc: ["'self'"]
    }
  }
}));
app.use(express.json({ limit: "30kb" }));
app.use(session({
  store: new SQLiteSessionStore(),
  name: "sawvera.sid",
  secret: process.env.SESSION_SECRET || (process.env.NODE_ENV === "production"
    ? (() => { throw new Error("SESSION_SECRET must be set in production"); })()
    : "local-development-secret-change-me"),
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 24 * 60 * 60 * 1000
  }
}));

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many attempts. Please wait a little and try again." }
});
const currencyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 120,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many currency requests. Please wait a little and try again." }
});

function requireAuth(req, res, next) {
  if (!req.session.user) return res.status(401).json({ error: "Please sign in to continue." });
  next();
}

function requireAdmin(req, res, next) {
  if (!req.session.user || req.session.user.role !== "admin") {
    return res.status(403).json({ error: "Administrator access is required." });
  }
  next();
}

function requireCsrf(req, res, next) {
  const token = req.get("x-csrf-token");
  const expected = req.session.csrfToken;
  if (!token || !expected || token.length !== expected.length ||
      !crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected))) {
    return res.status(403).json({ error: "Your session has expired. Refresh and try again." });
  }
  next();
}

function cleanText(value, maxLength) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function publicUser(user) {
  return { id: user.id, name: user.name, email: user.email, role: user.role };
}

app.get("/api/health", (req, res) => res.json({ status: "ok" }));
app.get("/api/currency", currencyLimiter, async (req, res) => {
  try {
    const data = await getExchangeRates();
    res.json({
      base: "USD",
      rates: data.rates,
      updatedAt: data.updatedAt,
      stale: data.stale,
      currencies: currencyOptions.map(([code, name]) => ({ code, name }))
    });
  } catch (error) {
    res.status(503).json({ error: error.message });
  }
});
app.get("/api/csrf", (req, res) => {
  if (!req.session.csrfToken) req.session.csrfToken = crypto.randomBytes(32).toString("hex");
  res.json({ token: req.session.csrfToken });
});
app.get("/api/auth/me", (req, res) => res.json({ user: req.session.user || null }));

app.post("/api/auth/register", authLimiter, requireCsrf, async (req, res, next) => {
  const name = cleanText(req.body.name, 80);
  const email = cleanText(req.body.email, 254).toLowerCase();
  const password = typeof req.body.password === "string" ? req.body.password : "";
  if (name.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      password.length < 10 || Buffer.byteLength(password, "utf8") > 72) {
    return res.status(400).json({ error: "Enter your name, a valid email, and a password of 10–72 characters." });
  }
  try {
    const hash = await bcrypt.hash(password, 12);
    const result = db.prepare(
      "INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)"
    ).run(name, email, hash);
    const user = { id: Number(result.lastInsertRowid), name, email, role: "customer" };
    req.session.regenerate((error) => {
      if (error) return next(error);
      req.session.user = user;
      req.session.csrfToken = crypto.randomBytes(32).toString("hex");
      res.status(201).json({ user, csrfToken: req.session.csrfToken });
    });
  } catch (error) {
    if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
      return res.status(409).json({ error: "An account with that email already exists." });
    }
    next(error);
  }
});

app.post("/api/auth/login", authLimiter, requireCsrf, async (req, res, next) => {
  const email = cleanText(req.body.email, 254).toLowerCase();
  const password = typeof req.body.password === "string" ? req.body.password : "";
  const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email);
  const valid = user && Buffer.byteLength(password, "utf8") <= 72 && await bcrypt.compare(password, user.password_hash);
  if (!valid) return res.status(401).json({ error: "Email or password is incorrect." });

  const remember = req.body.remember === true;
  req.session.regenerate((error) => {
    if (error) return next(error);
    req.session.user = publicUser(user);
    req.session.csrfToken = crypto.randomBytes(32).toString("hex");
    if (remember) req.session.cookie.maxAge = 30 * 24 * 60 * 60 * 1000;
    res.json({ user: req.session.user, csrfToken: req.session.csrfToken });
  });
});

app.post("/api/auth/logout", requireAuth, requireCsrf, (req, res, next) => {
  req.session.destroy((error) => {
    if (error) return next(error);
    res.clearCookie("sawvera.sid", { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax" });
    res.json({ ok: true });
  });
});

app.get("/api/foods", (req, res) => {
  const foods = db.prepare("SELECT id, name, category, description, price, image FROM foods WHERE available = 1 ORDER BY id").all();
  res.json({ foods });
});

app.post("/api/orders", requireAuth, requireCsrf, async (req, res) => {
  const items = req.body.items;
  if (!Array.isArray(items) || items.length < 1 || items.length > 50) {
    return res.status(400).json({ error: "Your cart is empty or contains too many items." });
  }
  const quantities = new Map();
  for (const item of items) {
    if (!Number.isInteger(item.id) || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 20) {
      return res.status(400).json({ error: "One or more cart items are invalid." });
    }
    quantities.set(item.id, (quantities.get(item.id) || 0) + item.quantity);
  }
  if ([...quantities.values()].some((quantity) => quantity > 20)) {
    return res.status(400).json({ error: "Please order no more than 20 of each item." });
  }
  const currency = typeof req.body.currency === "string" ? req.body.currency.toUpperCase() : "USD";
  if (!currencyCodes.includes(currency)) return res.status(400).json({ error: "Choose a supported currency." });
  let exchangeData;
  try {
    exchangeData = await getExchangeRates();
  } catch (error) {
    return res.status(503).json({ error: error.message });
  }
  const fxRate = exchangeData.rates[currency];
  const decimalPlaces = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits;
  const factor = 10 ** decimalPlaces;
  const lookup = db.prepare("SELECT id, name, price FROM foods WHERE id = ? AND available = 1");
  const orderTransaction = () => transaction(() => {
    const orderItems = [...quantities].map(([id, quantity]) => {
      const food = lookup.get(id);
      if (!food) throw new Error("MENU_ITEM_UNAVAILABLE");
      const price = Math.round(food.price * fxRate * factor) / factor;
      return { ...food, price, quantity };
    });
    const total = Math.round(orderItems.reduce((sum, item) => sum + item.price * item.quantity, 0) * factor) / factor;
    const result = db.prepare("INSERT INTO orders (user_id, total, currency, fx_rate) VALUES (?, ?, ?, ?)")
      .run(req.session.user.id, total, currency, fxRate);
    const insertItem = db.prepare(
      "INSERT INTO order_items (order_id, food_id, name, price, quantity) VALUES (?, ?, ?, ?, ?)"
    );
    orderItems.forEach((item) => insertItem.run(Number(result.lastInsertRowid), item.id, item.name, item.price, item.quantity));
    return { id: Number(result.lastInsertRowid), total, currency, fxRate, status: "Received", items: orderItems };
  });
  try {
    const order = orderTransaction();
    res.status(201).json({ order });
  } catch (error) {
    if (error.message === "MENU_ITEM_UNAVAILABLE") return res.status(409).json({ error: "A menu item is no longer available. Please refresh your cart." });
    throw error;
  }
});

app.get("/api/orders", requireAuth, (req, res) => {
  const orders = db.prepare(`
    SELECT o.id, o.total, o.currency, o.status, o.created_at AS createdAt,
      json_group_array(json_object('name', oi.name, 'price', oi.price, 'quantity', oi.quantity)) AS items
    FROM orders o JOIN order_items oi ON oi.order_id = o.id
    WHERE o.user_id = ? GROUP BY o.id ORDER BY o.created_at DESC
  `).all(req.session.user.id).map((order) => ({ ...order, items: JSON.parse(order.items) }));
  res.json({ orders });
});

app.get("/api/admin/foods", requireAdmin, (req, res) => {
  res.json({ foods: db.prepare("SELECT * FROM foods ORDER BY id DESC").all() });
});

app.post("/api/admin/foods", requireAdmin, requireCsrf, (req, res) => {
  const { name, category, description, image } = req.body;
  const cleanName = cleanText(name, 100);
  const cleanCategory = cleanText(category, 40);
  const cleanDescription = cleanText(description, 500);
  const cleanImage = cleanText(image, 300);
  const price = Number(req.body.price);
  if (!cleanName || !cleanDescription || !cleanImage || !cleanCategory || !Number.isFinite(price) || price < 0 || price > 10000) {
    return res.status(400).json({ error: "Complete every food field with a valid price." });
  }
  const result = db.prepare(
    "INSERT INTO foods (name, category, description, price, image, available) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(cleanName, cleanCategory, cleanDescription, price, cleanImage, req.body.available === false ? 0 : 1);
  res.status(201).json({ food: db.prepare("SELECT * FROM foods WHERE id = ?").get(Number(result.lastInsertRowid)) });
});

app.put("/api/admin/foods/:id", requireAdmin, requireCsrf, (req, res) => {
  const id = Number(req.params.id);
  const { name, category, description, image } = req.body;
  const cleanName = cleanText(name, 100);
  const cleanCategory = cleanText(category, 40);
  const cleanDescription = cleanText(description, 500);
  const cleanImage = cleanText(image, 300);
  const price = Number(req.body.price);
  if (!Number.isInteger(id) || !cleanName || !cleanCategory || !cleanDescription || !cleanImage ||
      !Number.isFinite(price) || price < 0 || price > 10000) {
    return res.status(400).json({ error: "Complete every food field with a valid price." });
  }
  const result = db.prepare(
    "UPDATE foods SET name = ?, category = ?, description = ?, price = ?, image = ?, available = ? WHERE id = ?"
  ).run(cleanName, cleanCategory, cleanDescription, price, cleanImage, req.body.available === false ? 0 : 1, id);
  if (!result.changes) return res.status(404).json({ error: "Food item not found." });
  res.json({ food: db.prepare("SELECT * FROM foods WHERE id = ?").get(id) });
});

app.delete("/api/admin/foods/:id", requireAdmin, requireCsrf, (req, res) => {
  const result = db.prepare("UPDATE foods SET available = 0 WHERE id = ?").run(Number(req.params.id));
  if (!result.changes) return res.status(404).json({ error: "Food item not found." });
  res.json({ ok: true });
});

app.get("/api/admin/orders", requireAdmin, (req, res) => {
  const orders = db.prepare(`
    SELECT o.id, o.total, o.currency, o.status, o.created_at AS createdAt, u.name AS customer, u.email,
      json_group_array(json_object('name', oi.name, 'quantity', oi.quantity)) AS items
    FROM orders o JOIN users u ON u.id = o.user_id
    JOIN order_items oi ON oi.order_id = o.id
    GROUP BY o.id ORDER BY o.created_at DESC
  `).all().map((order) => ({ ...order, items: JSON.parse(order.items) }));
  res.json({ orders });
});

app.patch("/api/admin/orders/:id", requireAdmin, requireCsrf, (req, res) => {
  const allowedStatuses = ["Received", "Preparing", "On the way", "Delivered", "Cancelled"];
  if (!allowedStatuses.includes(req.body.status)) return res.status(400).json({ error: "Choose a valid order status." });
  const result = db.prepare("UPDATE orders SET status = ? WHERE id = ?").run(req.body.status, Number(req.params.id));
  if (!result.changes) return res.status(404).json({ error: "Order not found." });
  res.json({ ok: true });
});

app.use(express.static(path.join(__dirname, "public")));
app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

app.use((error, req, res, next) => {
  console.error(error);
  if (res.headersSent) return next(error);
  res.status(500).json({ error: "Something went wrong. Please try again." });
});

app.listen(port, () => console.log(`SAWVERA is serving on port ${port}`));
