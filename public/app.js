const currencyLocales = {
  USD: "en-US", CAD: "en-CA", MXN: "es-MX", BRL: "pt-BR", GBP: "en-GB", EUR: "en-IE",
  CHF: "de-CH", SEK: "sv-SE", NOK: "nb-NO", DKK: "da-DK", PLN: "pl-PL", CZK: "cs-CZ",
  HUF: "hu-HU", TRY: "tr-TR", NGN: "en-NG", GHS: "en-GH", ZAR: "en-ZA", KES: "en-KE",
  UGX: "en-UG", EGP: "ar-EG", JPY: "ja-JP", CNY: "zh-CN", KRW: "ko-KR", INR: "en-IN",
  SGD: "en-SG", THB: "th-TH", MYR: "ms-MY", PHP: "en-PH", IDR: "id-ID", VND: "vi-VN",
  PKR: "en-PK", BDT: "bn-BD", HKD: "zh-HK", TWD: "zh-TW", AUD: "en-AU", NZD: "en-NZ",
  AED: "en-AE", SAR: "en-SA", XOF: "fr-SN", XAF: "fr-CM"
};
const formatMoney = (amount, currency = state.currency) => new Intl.NumberFormat(
  currencyLocales[currency] || navigator.language || "en",
  { style: "currency", currency }
).format(Number(amount));
const imageUrl = (image, width = 700) => `https://images.unsplash.com/${image}?auto=format&fit=crop&w=${width}&q=80`;
const state = {
  foods: [], cart: loadCart(), user: null, csrf: "", category: "All", pendingCheckout: false,
  currency: "USD", rates: { USD: 1 }, currencies: [{ code: "USD", name: "US Dollar" }],
  ratesUpdatedAt: null, ratesStale: false
};
const $ = (selector) => document.querySelector(selector);
const grid = $("#food-grid");
let toastTimer;

function loadCart() {
  try { return JSON.parse(localStorage.getItem("sawvera-cart") || "[]"); }
  catch { return []; }
}
function detectCurrency() {
  const countryCurrency = {
    US: "USD", CA: "CAD", MX: "MXN", BR: "BRL", GB: "GBP", CH: "CHF", SE: "SEK", NO: "NOK",
    DK: "DKK", PL: "PLN", CZ: "CZK", HU: "HUF", TR: "TRY", NG: "NGN", GH: "GHS", ZA: "ZAR",
    KE: "KES", UG: "UGX", EG: "EGP", JP: "JPY", CN: "CNY", KR: "KRW", IN: "INR", SG: "SGD",
    TH: "THB", MY: "MYR", PH: "PHP", ID: "IDR", VN: "VND", PK: "PKR", BD: "BDT", HK: "HKD",
    TW: "TWD", AU: "AUD", NZ: "NZD", AE: "AED", SA: "SAR"
  };
  for (const country of ["AT", "BE", "CY", "EE", "FI", "FR", "DE", "GR", "IE", "IT", "LV", "LT",
    "LU", "MT", "NL", "PT", "SK", "SI", "ES", "HR"]) countryCurrency[country] = "EUR";
  const timeZoneCurrency = {
    "Africa/Lagos": "NGN", "Africa/Accra": "GHS", "Africa/Johannesburg": "ZAR",
    "Africa/Nairobi": "KES", "Africa/Kampala": "UGX", "Africa/Cairo": "EGP",
    "Europe/London": "GBP", "Europe/Zurich": "CHF", "Asia/Tokyo": "JPY",
    "Asia/Shanghai": "CNY", "Asia/Seoul": "KRW", "Asia/Kolkata": "INR",
    "Asia/Singapore": "SGD", "Asia/Bangkok": "THB", "Asia/Kuala_Lumpur": "MYR",
    "Asia/Manila": "PHP", "Asia/Jakarta": "IDR", "Australia/Sydney": "AUD",
    "Pacific/Auckland": "NZD", "Asia/Dubai": "AED", "Asia/Riyadh": "SAR"
  };
  try {
    const timeZoneCurrencyCode = timeZoneCurrency[Intl.DateTimeFormat().resolvedOptions().timeZone];
    if (timeZoneCurrencyCode) return timeZoneCurrencyCode;
  } catch {}
  try {
    const region = new Intl.Locale(navigator.language || "en").region;
    if (countryCurrency[region]) return countryCurrency[region];
  } catch {}
  return "USD";
}
function preferredCurrency() {
  try { return localStorage.getItem("sawvera-currency") || detectCurrency(); }
  catch { return detectCurrency(); }
}
function convertedPrice(amount, currency = state.currency) {
  const fractionDigits = new Intl.NumberFormat(currencyLocales[currency] || navigator.language || "en", {
    style: "currency",
    currency
  }).resolvedOptions().maximumFractionDigits;
  const factor = 10 ** fractionDigits;
  return Math.round(Number(amount) * (state.rates[currency] || 1) * factor) / factor;
}
function updateCurrencyNote() {
  const note = $("#currency-note");
  if (!state.ratesUpdatedAt) {
    note.textContent = "";
    return;
  }
  const updated = new Date(state.ratesUpdatedAt).toLocaleDateString();
  note.textContent = state.ratesStale
    ? `Using cached exchange rates last checked ${updated}.`
    : `Exchange rates last checked ${updated}.`;
}
function persistCart() {
  localStorage.setItem("sawvera-cart", JSON.stringify(state.cart));
  renderCartCount();
}
function showToast(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 2600);
}
async function api(url, options = {}) {
  const headers = { ...(options.body ? { "Content-Type": "application/json" } : {}), ...(options.headers || {}) };
  if (options.method && options.method !== "GET") headers["x-csrf-token"] = state.csrf;
  const response = await fetch(url, { credentials: "same-origin", ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Something went wrong. Please try again.");
  if (data.csrfToken) state.csrf = data.csrfToken;
  return data;
}
async function initialize() {
  $("#year").textContent = new Date().getFullYear();
  try {
    const [csrf, foods, user] = await Promise.all([api("/api/csrf"), api("/api/foods"), api("/api/auth/me")]);
    state.csrf = csrf.token;
    state.foods = foods.foods;
    state.user = user.user;
    renderFoods();
    updateAccountButton();
  } catch (error) {
    grid.innerHTML = `<p class="empty-note">${escapeHtml(error.message)} Refresh the page to try again.</p>`;
  }
  try {
    await refreshCurrency(preferredCurrency());
  } catch (error) {
    showToast(`Prices are shown in USD because currency rates could not load. ${error.message}`);
  }
  renderCart();
  $("#cart-open").addEventListener("click", openCart);
  $("#overlay").addEventListener("click", closeCart);
  document.querySelectorAll("[data-close]").forEach((button) => button.addEventListener("click", closeCart));
  $("#cart-items").addEventListener("click", handleCartClick);
  $("#cart-count").addEventListener("click", openCart);
  $("#checkout-button").addEventListener("click", checkout);
  $("#account-button").addEventListener("click", () => state.user ? openAccount() : openAuth());
  $("#history-link").addEventListener("click", openAccount);
  $("#modal-close").addEventListener("click", closeModal);
  $("#modal-backdrop").addEventListener("click", (event) => { if (event.target === $("#modal-backdrop")) closeModal(); });
  $("#mobile-menu").addEventListener("click", () => $(".main-nav").classList.toggle("open"));
  $("#currency-select").addEventListener("change", (event) => {
    state.currency = event.target.value;
    try { localStorage.setItem("sawvera-currency", state.currency); } catch {}
    $("#minimum-order").textContent = formatMoney(convertedPrice(50));
    renderFoods();
    renderCart();
  });
  $("#sort-select").addEventListener("change", renderFoods);
  document.querySelectorAll(".category-chip").forEach((button) => button.addEventListener("click", () => {
    state.category = button.dataset.category;
    document.querySelectorAll(".category-chip").forEach((chip) => chip.classList.toggle("active", chip === button));
    renderFoods();
  }));
  grid.addEventListener("click", (event) => {
    const button = event.target.closest("[data-add]");
    if (button) addToCart(Number(button.dataset.add));
  });
  $("#newsletter-form").addEventListener("submit", (event) => {
    event.preventDefault();
    showToast("You're on the list. Look out for a little love!");
    event.target.reset();
  });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") { closeModal(); closeCart(); } });
}
async function refreshCurrency(preferred = state.currency) {
  const data = await api("/api/currency");
  state.rates = data.rates;
  state.ratesUpdatedAt = data.updatedAt;
  state.ratesStale = data.stale;
  state.currencies = data.currencies;
  const validCurrency = state.currencies.some((currency) => currency.code === preferred);
  state.currency = validCurrency ? preferred : detectCurrency();
  if (!state.rates[state.currency]) state.currency = "USD";
  const selector = $("#currency-select");
  selector.innerHTML = state.currencies.map(({ code, name }) =>
    `<option value="${code}">${code} · ${escapeHtml(name)}</option>`
  ).join("");
  selector.value = state.currency;
  selector.disabled = false;
  $("#minimum-order").textContent = formatMoney(convertedPrice(50));
  try { localStorage.setItem("sawvera-currency", state.currency); } catch {}
  updateCurrencyNote();
  renderFoods();
  renderCart();
}
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}
function renderFoods() {
  const list = state.foods.filter((food) => state.category === "All" || food.category === state.category);
  const sort = $("#sort-select").value;
  if (sort === "low") list.sort((a, b) => a.price - b.price);
  if (sort === "high") list.sort((a, b) => b.price - a.price);
  $("#menu-label").innerHTML = `${state.category === "All" ? "ALL THE GOOD THINGS" : `${escapeHtml(state.category.toUpperCase())} FAVOURITES`} <b>${String(list.length).padStart(2, "0")}</b>`;
  grid.innerHTML = list.length ? list.map((food) => `
    <article class="food-card">
      <div class="food-photo-wrap"><img class="food-photo" src="${escapeHtml(imageUrl(food.image))}" alt="${escapeHtml(food.name)}" loading="lazy"><span class="food-tag">${escapeHtml(food.category.toUpperCase())}</span><button class="quick-add" data-add="${food.id}" aria-label="Add ${escapeHtml(food.name)} to basket">+</button></div>
      <div class="food-info"><div class="food-title-row"><h3>${escapeHtml(food.name)}</h3><span class="food-price">${formatMoney(convertedPrice(food.price))}</span></div><p>${escapeHtml(food.description)}</p><div class="food-rating"><span>★★★★★</span> Made fresh, just for you</div></div>
    </article>`).join("") : '<p class="empty-note">No dishes in this category just yet.</p>';
}
function renderCartCount() {
  $("#cart-count").textContent = state.cart.reduce((sum, item) => sum + item.quantity, 0);
}
function addToCart(foodId) {
  const food = state.foods.find((item) => item.id === foodId);
  if (!food) return;
  const item = state.cart.find((line) => line.id === foodId);
  if (item) item.quantity = Math.min(20, item.quantity + 1);
  else state.cart.push({ id: foodId, quantity: 1 });
  persistCart();
  renderCart();
  showToast(`${food.name} added to your basket`);
}
function renderCart() {
  const cartItems = $("#cart-items");
  if (!state.cart.length) {
    cartItems.innerHTML = '<div class="empty-cart">Something delicious belongs here. ✳</div>';
    $("#cart-total").textContent = formatMoney(0);
    renderCartCount();
    return;
  }
  const populated = state.cart.map((line) => ({ ...line, food: state.foods.find((food) => food.id === line.id) })).filter((line) => line.food);
  state.cart = populated.map(({ id, quantity }) => ({ id, quantity }));
  const total = populated.reduce((sum, item) => sum + convertedPrice(item.food.price) * item.quantity, 0);
  cartItems.innerHTML = populated.map(({ food, quantity }) => `
    <div class="cart-line"><img src="${escapeHtml(imageUrl(food.image, 180))}" alt=""><div><strong>${escapeHtml(food.name)}</strong><small>${formatMoney(convertedPrice(food.price))} each</small><div class="quantity-control"><button data-cart-action="decrease" data-id="${food.id}" aria-label="Decrease quantity">−</button><span>${quantity}</span><button data-cart-action="increase" data-id="${food.id}" aria-label="Increase quantity">+</button></div></div><span class="line-price">${formatMoney(convertedPrice(food.price) * quantity)}</span></div>`).join("");
  $("#cart-total").textContent = formatMoney(total);
  renderCartCount();
}
function handleCartClick(event) {
  const button = event.target.closest("[data-cart-action]");
  if (!button) return;
  const item = state.cart.find((line) => line.id === Number(button.dataset.id));
  if (!item) return;
  if (button.dataset.cartAction === "increase") item.quantity = Math.min(20, item.quantity + 1);
  else if (item.quantity <= 1) state.cart = state.cart.filter((line) => line !== item);
  else item.quantity -= 1;
  persistCart();
  renderCart();
}
function openCart() {
  renderCart();
  $("#cart-drawer").classList.add("open");
  $("#cart-drawer").setAttribute("aria-hidden", "false");
  $("#overlay").classList.add("open");
}
function closeCart() {
  $("#cart-drawer").classList.remove("open");
  $("#cart-drawer").setAttribute("aria-hidden", "true");
  $("#overlay").classList.remove("open");
}
function showModal(content, wide = false) {
  $("#modal-content").innerHTML = content;
  $("#modal-backdrop").classList.add("open");
  $(".modal").classList.toggle("modal-wide", wide);
}
function closeModal() {
  $("#modal-backdrop").classList.remove("open");
  $(".modal").classList.remove("modal-wide");
}
function openAuth(mode = "login") {
  const register = mode === "register";
  showModal(`<div class="modal-kicker">WELCOME TO THE TABLE</div><h2 id="modal-title">${register ? "Let's get to know you." : "Good to see you again."}</h2><p>${register ? "Create an account to keep your favourite things close." : "Sign in and we’ll have your favourites ready."}</p>
    <form id="auth-form">${register ? '<div class="form-field"><label for="auth-name">YOUR NAME</label><input id="auth-name" name="name" autocomplete="name" required minlength="2" maxlength="80"></div>' : ""}
      <div class="form-field"><label for="auth-email">EMAIL ADDRESS</label><input id="auth-email" name="email" type="email" autocomplete="email" required maxlength="254"></div>
      <div class="form-field"><label for="auth-password">PASSWORD</label><input id="auth-password" name="password" type="password" autocomplete="${register ? "new-password" : "current-password"}" required ${register ? 'minlength="10" maxlength="72"' : 'maxlength="72"'}></div>
      ${register ? "" : '<label class="remember-row"><input type="checkbox" name="remember"> Keep me signed in on this device</label>'}
      <button class="button button-dark" type="submit">${register ? "Create my account" : "Sign in"} <span>↗</span></button></form>
      <p class="form-help">${register ? "Already have an account?" : "New to SAWVERA?"} <button type="button" id="auth-switch">${register ? "Sign in" : "Create an account"}</button></p>`);
  $("#auth-switch").addEventListener("click", () => openAuth(register ? "login" : "register"));
  $("#auth-form").addEventListener("submit", submitAuth);
}
async function submitAuth(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const register = form.has("name");
  const button = event.currentTarget.querySelector("button[type=submit]");
  button.disabled = true;
  try {
    const result = await api(`/api/auth/${register ? "register" : "login"}`, {
      method: "POST",
      body: JSON.stringify({ name: form.get("name"), email: form.get("email"), password: form.get("password"), remember: form.has("remember") })
    });
    state.user = result.user;
    updateAccountButton();
    closeModal();
    showToast(`Welcome${register ? " to SAWVERA" : " back"}, ${state.user.name.split(" ")[0]}!`);
    if (state.pendingCheckout) {
      state.pendingCheckout = false;
      checkout();
    }
  } catch (error) { showToast(error.message); }
  finally { button.disabled = false; }
}
function updateAccountButton() {
  $("#account-button").textContent = state.user ? state.user.name.split(" ")[0] : "Sign in";
}
async function checkout() {
  if (!state.cart.length) return showToast("Your basket is waiting for something delicious.");
  if (!state.user) {
    closeCart();
    state.pendingCheckout = true;
    openAuth();
    return showToast("Sign in to place your order.");
  }
  try {
    await refreshCurrency(state.currency);
  } catch (error) {
    return showToast(error.message);
  }
  closeCart();
  showModal(`<div class="modal-kicker">ALMOST THE GOOD PART</div><h2 id="modal-title">Ready to make it yours?</h2><p>Review your order total before sending it to the kitchen.</p><div class="order-card"><div class="order-card-top"><span>${state.cart.reduce((total, item) => total + item.quantity, 0)} lovely things</span><strong>${$("#cart-total").textContent}</strong></div><p>We'll use your account details to keep you updated. Payment is collected on delivery.</p></div><button class="button button-dark" id="place-order">Place my order <span>↗</span></button>`);
  $("#place-order").addEventListener("click", placeOrder);
}
async function placeOrder() {
  const button = $("#place-order");
  button.disabled = true;
  try {
    const { order } = await api("/api/orders", {
      method: "POST",
      body: JSON.stringify({ items: state.cart, currency: state.currency })
    });
    state.cart = [];
    persistCart();
    renderCart();
    showModal(`<div class="modal-kicker">THANK YOU, ${escapeHtml(state.user.name.split(" ")[0].toUpperCase())}</div><h2 id="modal-title">Your order is in.</h2><p>Our kitchen is already getting started. Here are the details to keep close.</p><div class="order-card"><div class="order-card-top"><span>Order #${order.id}</span><strong>${formatMoney(order.total, order.currency)}</strong></div><p>${order.items.map((item) => `${item.quantity} × ${escapeHtml(item.name)}`).join("<br>")}</p><span class="order-status">Received</span></div><button class="button button-dark" id="order-done">Lovely, thank you <span>↗</span></button>`);
    $("#order-done").addEventListener("click", closeModal);
  } catch (error) {
    showToast(error.message);
    button.disabled = false;
  }
}
async function openAccount() {
  if (!state.user) return openAuth();
  if (state.user.role === "admin") return openAdmin();
  showModal(`<div class="modal-kicker">YOUR SAWVERA</div><h2 id="modal-title">Hello, ${escapeHtml(state.user.name.split(" ")[0])}.</h2><div class="account-header"><strong>Your recent orders</strong><button id="sign-out">Sign out</button></div><div id="account-orders" class="empty-note">Finding your orders...</div>`);
  $("#sign-out").addEventListener("click", logout);
  try {
    const { orders } = await api("/api/orders");
    $("#account-orders").innerHTML = orders.length ? orders.map(renderOrder).join("") : '<div class="empty-note">No orders just yet. Your first favourite is waiting.</div>';
  } catch (error) { $("#account-orders").innerHTML = `<div class="empty-note">${escapeHtml(error.message)}</div>`; }
}
function renderOrder(order) {
  return `<div class="order-card"><div class="order-card-top"><span>Order #${order.id} · ${new Date(`${order.createdAt.replace(" ", "T")}Z`).toLocaleDateString()}</span><strong>${formatMoney(order.total, order.currency || "USD")}</strong></div><p>${order.items.map((item) => `${item.quantity} × ${escapeHtml(item.name)}`).join("<br>")}</p><span class="order-status">${escapeHtml(order.status)}</span></div>`;
}
async function logout() {
  try {
    await api("/api/auth/logout", { method: "POST", body: "{}" });
    state.user = null;
    updateAccountButton();
    closeModal();
    showToast("You’ve signed out safely.");
  } catch (error) { showToast(error.message); }
}
async function openAdmin(tab = "foods") {
  showModal(`<div class="modal-kicker">THE SAWVERA KITCHEN</div><h2 id="modal-title">Admin dashboard</h2><div class="account-header"><span>${escapeHtml(state.user.email)}</span><button id="admin-sign-out">Sign out</button></div><div class="admin-tabs"><button data-admin-tab="foods" class="${tab === "foods" ? "active" : ""}">Menu & dishes</button><button data-admin-tab="orders" class="${tab === "orders" ? "active" : ""}">Orders</button></div><div id="admin-content" class="empty-note">Opening the kitchen...</div>`, true);
  $("#admin-sign-out").addEventListener("click", logout);
  document.querySelectorAll("[data-admin-tab]").forEach((button) => button.addEventListener("click", () => openAdmin(button.dataset.adminTab)));
  try {
    if (tab === "foods") await loadAdminFoods();
    else await loadAdminOrders();
  } catch (error) { $("#admin-content").innerHTML = `<div class="empty-note">${escapeHtml(error.message)}</div>`; }
}
async function loadAdminFoods() {
  const { foods } = await api("/api/admin/foods");
  $("#admin-content").innerHTML = `<div class="account-header"><strong>${foods.length} menu items (base prices in USD)</strong><button id="add-food">+ Add a dish</button></div><div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>DISH</th><th>CATEGORY</th><th>PRICE (USD)</th><th>VISIBLE</th><th>ACTIONS</th></tr></thead><tbody>${foods.map((food) => `<tr><td>${escapeHtml(food.name)}</td><td>${escapeHtml(food.category)}</td><td>${formatMoney(food.price, "USD")}</td><td>${food.available ? "Yes" : "No"}</td><td><div class="admin-actions"><button data-edit-food="${food.id}">Edit</button><button data-delete-food="${food.id}">${food.available ? "Hide" : "Hidden"}</button></div></td></tr>`).join("")}</tbody></table></div>`;
  $("#add-food").addEventListener("click", () => editFood());
  document.querySelectorAll("[data-edit-food]").forEach((button) => button.addEventListener("click", () => editFood(foods.find((food) => food.id === Number(button.dataset.editFood)))));
  document.querySelectorAll("[data-delete-food]").forEach((button) => button.addEventListener("click", () => hideFood(Number(button.dataset.deleteFood))));
}
function editFood(food = null) {
  const editing = Boolean(food);
  const source = food || { name: "", category: "African", description: "", price: "", image: "", available: 1 };
  $("#admin-content").innerHTML = `<h3>${editing ? "Edit this dish" : "Add a new dish"}</h3><form id="food-form"><div class="admin-form-grid">
    <div class="form-field"><label>DISH NAME</label><input name="name" value="${escapeHtml(source.name)}" required maxlength="100"></div>
    <div class="form-field"><label>CATEGORY</label><select name="category">${["African", "Western", "Asian"].map((item) => `<option ${source.category === item ? "selected" : ""}>${item}</option>`).join("")}</select></div>
    <div class="form-field"><label>BASE PRICE (USD)</label><input name="price" type="number" min="0" max="10000" step="0.01" value="${escapeHtml(source.price)}" required></div>
    <div class="form-field"><label>UNSPLASH PHOTO ID</label><input name="image" value="${escapeHtml(source.image)}" placeholder="photo-..." required maxlength="300"></div>
    <div class="form-field"><label>DESCRIPTION</label><textarea name="description" required maxlength="500">${escapeHtml(source.description)}</textarea></div>
    <label class="remember-row"><input type="checkbox" name="available" ${source.available ? "checked" : ""}> Show on the menu</label></div>
    <button class="button button-dark" type="submit">${editing ? "Save changes" : "Add to menu"} <span>↗</span></button></form>`;
  $("#food-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const data = Object.fromEntries(formData.entries());
    data.price = Number(data.price);
    data.available = formData.has("available");
    try {
      await api(editing ? `/api/admin/foods/${food.id}` : "/api/admin/foods", { method: editing ? "PUT" : "POST", body: JSON.stringify(data) });
      await refreshFoods();
      await loadAdminFoods();
      showToast(editing ? "Dish updated." : "Dish added to the menu.");
    } catch (error) { showToast(error.message); }
  });
}
async function hideFood(id) {
  try {
    await api(`/api/admin/foods/${id}`, { method: "DELETE" });
    await refreshFoods();
    await loadAdminFoods();
    showToast("Dish removed from the customer menu.");
  } catch (error) { showToast(error.message); }
}
async function loadAdminOrders() {
  const { orders } = await api("/api/admin/orders");
  $("#admin-content").innerHTML = orders.length ? `<div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>ORDER</th><th>CUSTOMER</th><th>ITEMS</th><th>TOTAL</th><th>STATUS</th></tr></thead><tbody>${orders.map((order) => `<tr><td>#${order.id}<br>${new Date(`${order.createdAt.replace(" ", "T")}Z`).toLocaleDateString()}</td><td>${escapeHtml(order.customer)}<br>${escapeHtml(order.email)}</td><td>${order.items.map((item) => `${item.quantity} × ${escapeHtml(item.name)}`).join("<br>")}</td><td>${formatMoney(order.total, order.currency || "USD")}</td><td><select data-order-status="${order.id}">${["Received", "Preparing", "On the way", "Delivered", "Cancelled"].map((status) => `<option ${order.status === status ? "selected" : ""}>${status}</option>`).join("")}</select></td></tr>`).join("")}</tbody></table></div>` : '<div class="empty-note">Orders will appear here as soon as someone places one.</div>';
  document.querySelectorAll("[data-order-status]").forEach((select) => select.addEventListener("change", async () => {
    try {
      await api(`/api/admin/orders/${select.dataset.orderStatus}`, { method: "PATCH", body: JSON.stringify({ status: select.value }) });
      showToast("Order status updated.");
    } catch (error) { showToast(error.message); }
  }));
}
async function refreshFoods() {
  const { foods } = await api("/api/foods");
  state.foods = foods.foods;
  renderFoods();
  renderCart();
}
$("#newsletter-form")?.addEventListener("submit", (event) => event.preventDefault());
initialize();
