import { DatabaseSync } from 'node:sqlite';
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const data = name => JSON.parse(readFileSync(new URL('../data/twiggy_genie_v1/' + name + '.json', import.meta.url)));
export const restaurants = data('restaurants');
export const dishes = data('dishes');
const restaurantMap = new Map(restaurants.map(r => [r.id, r]));
const dishMap = new Map(dishes.map(d => [d.id, d]));
const path = process.env.DB_PATH || './var/twiggy.sqlite';
if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true });
const db = new DatabaseSync(path);
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS users (
 id TEXT PRIMARY KEY, email TEXT UNIQUE, password TEXT, name TEXT NOT NULL,
 profile TEXT NOT NULL, state TEXT NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS cart (user_id TEXT NOT NULL REFERENCES users(id), dish_id TEXT NOT NULL, qty INTEGER NOT NULL, PRIMARY KEY(user_id,dish_id));
CREATE TABLE IF NOT EXISTS confirmations (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), fingerprint TEXT NOT NULL, expires INTEGER NOT NULL, high_ack INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), restaurant_id TEXT NOT NULL, items TEXT NOT NULL, total INTEGER NOT NULL, created INTEGER NOT NULL, cancelled INTEGER NOT NULL DEFAULT 0);
`);
const id = () => randomBytes(24).toString('hex');
const hash = s => createHash('sha256').update(s).digest('hex');
export class Problem extends Error { constructor(message, status = 400) { super(message); this.status = status; } }
const fail = (message, status) => { throw new Problem(message, status); };
const parse = JSON.parse;
function transaction(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = fn(); db.exec('COMMIT'); return result; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}
const cities = [...new Set(restaurants.map(r => r.city))];
export const normalize = s => String(s).toLowerCase().trim().replace(/[ -]+/g, '_');
const allergenAliases = { peanuts:'peanut', nuts:'tree_nut', nut:'tree_nut', tree_nuts:'tree_nut', eggs:'egg', milk:'dairy', soya:'soy', wheat:'gluten', shell_fish:'shellfish' };
export const allergen = s => allergenAliases[normalize(s)] || normalize(s);
function profileFrom(p = {}) {
  const normalizedDiet=normalize(p.diet || 'veg');
  const diet = ({ 'non_veg':'nonveg', 'vegetarian':'veg' })[normalizedDiet] || normalizedDiet;
  if (!['veg','jain','eggetarian','nonveg'].includes(diet)) fail('Invalid diet');
  const city = cities.find(c => c.toLowerCase() === String(p.city || 'Bengaluru').toLowerCase());
  if (!city) fail('City must be one of: ' + cities.join(', '));
  if (p.allergens && (!Array.isArray(p.allergens) || p.allergens.length > 30 || p.allergens.some(a => typeof a !== 'string' || !a.trim()))) fail('Invalid allergens');
  const budget = Number(p.budget ?? 500);
  if (!Number.isInteger(budget) || budget < 1 || budget > 100000) fail('Invalid budget');
  const cityRestaurants = restaurants.filter(r => r.city === city);
  const center = {lat:cityRestaurants.reduce((n,r)=>n+r.lat,0)/cityRestaurants.length,
    lng:cityRestaurants.reduce((n,r)=>n+r.lng,0)/cityRestaurants.length};
  const lat = Number(p.lat ?? center.lat), lng = Number(p.lng ?? center.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat)>90 || Math.abs(lng)>180) fail('Invalid coordinates');
  return { diet, allergens:[...new Set((p.allergens || []).map(allergen))], city, budget, address:String(p.address || city + ' city centre').slice(0,300), lat, lng };
}
function passwordHash(password, salt = id()) { return salt + ':' + scryptSync(password, salt, 64).toString('hex'); }
function verifyPassword(password, stored) {
  if (!stored) return false;
  const [salt, digest] = stored.split(':');
  return timingSafeEqual(Buffer.from(digest, 'hex'), scryptSync(password, salt, 64));
}
function session(userId) {
  const token = id() + id();
  db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(hash(token), userId, Date.now() + 30*86400000);
  return token;
}
export function createUser({email, password, name, profile}, evaluation = false) {
  email = String(email || '').trim().toLowerCase();
  if (!evaluation && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || typeof password !== 'string' || password.length < 8 || password.length > 128)) fail('Valid email and password of 8–128 characters required');
  if (!evaluation && db.prepare('SELECT id FROM users WHERE email=?').get(email)) fail('Email already registered', 409);
  const p = profileFrom(profile);
  const uid = id();
  db.prepare('INSERT INTO users(id,email,password,name,profile) VALUES(?,?,?,?,?)').run(uid, evaluation ? null : email, evaluation ? null : passwordHash(password), String(name || (evaluation ? 'Evaluator' : email.split('@')[0])).slice(0,80), JSON.stringify(p));
  return { token:session(uid), user:getUser(uid) };
}
export function login(email, password) {
  const u = db.prepare('SELECT * FROM users WHERE email=?').get(String(email || '').trim().toLowerCase());
  if (typeof password !== 'string' || password.length > 128 || !u || !verifyPassword(password, u.password)) fail('Invalid credentials', 401);
  return { token:session(u.id), user:getUser(u.id) };
}
export function authenticate(token) {
  if (!token || typeof token !== 'string') return null;
  return db.prepare('SELECT user_id FROM sessions WHERE hash=? AND expires>?').get(hash(token), Date.now())?.user_id || null;
}
export function logout(token) { if (token) db.prepare('DELETE FROM sessions WHERE hash=?').run(hash(token)); }
export function getUser(uid) {
  const u = db.prepare('SELECT id,email,name,profile FROM users WHERE id=?').get(uid);
  if (!u) fail('User not found', 401);
  return { ...u, profile:parse(u.profile) };
}
export function updateProfile(uid, p) {
  const old = getUser(uid).profile;
  if (p.city && p.city.toLowerCase() !== old.city.toLowerCase()) { delete old.lat; delete old.lng; }
  const next = profileFrom({ ...old, ...p });
  db.prepare('UPDATE users SET profile=? WHERE id=?').run(JSON.stringify(next), uid);
  db.prepare('DELETE FROM confirmations WHERE user_id=?').run(uid);
  return getUser(uid);
}
export function getState(uid) { return parse(db.prepare('SELECT state FROM users WHERE id=?').get(uid).state); }
export function setState(uid, state) { db.prepare('UPDATE users SET state=? WHERE id=?').run(JSON.stringify(state), uid); }
function distance(a,b) {
  const rad = n => n*Math.PI/180;
  const dlat=rad(a.lat-b.lat), dlng=rad(a.lng-b.lng);
  const h=Math.sin(dlat/2)**2+Math.cos(rad(a.lat))*Math.cos(rad(b.lat))*Math.sin(dlng/2)**2;
  return 6371*2*Math.asin(Math.min(1,Math.sqrt(h)));
}
export function safeDish(d, p, extra = []) {
  const dietOK = p.diet === 'nonveg' || (d.veg_type === 'veg' && (p.diet !== 'jain' || d.jain_friendly)) || (p.diet === 'eggetarian' && d.veg_type === 'egg');
  const blocked = new Set([...p.allergens, ...extra].map(allergen));
  return dietOK && !(d.allergens || []).some(a => blocked.has(allergen(a)));
}
function eta(r, prep, p) {
  const km = distance(r,p);
  return { distance_km:Math.round(km*10)/10, eta_minutes:prep + Math.ceil(km/18*60) + 3 };
}
export function search(uid, f = {}) {
  const p = getUser(uid).profile;
  const city = f.city || p.city;
  return restaurants.filter(r => r.city.toLowerCase() === city.toLowerCase()
    && (f.open_only === false || r.is_open)
    && (!f.cuisine || r.cuisine.toLowerCase().includes(f.cuisine.toLowerCase()))
    && (!f.name || r.name.toLowerCase().includes(f.name.toLowerCase()))
    && (f.min_rating == null || r.rating >= f.min_rating))
    .map(r => {
      const matches = dishes.filter(d => d.restaurant_id === r.id && safeDish(d,p,f.exclude_allergens || [])
        && (!f.dish_query || d.name.toLowerCase().includes(f.dish_query.toLowerCase()))
        && (!f.dish_terms || f.dish_terms.every(t=>d.name.toLowerCase().includes(t.toLowerCase())))
        && (!f.category || (f.category==='dessert' && /rasmalai|gulab jamun|halwa|kheer|jalebi|ladoo|kulfi|ice cream/i.test(d.name)))
        && (!f.veg || d.veg_type === 'veg') && (f.max_price == null || d.price <= f.max_price)
        && (f.max_spice == null || d.spice_level <= f.max_spice) && (f.min_spice == null || d.spice_level >= f.min_spice)
        && (f.max_eta == null || eta(r,d.prep_minutes,p).eta_minutes <= f.max_eta));
      if (!matches.length) return null;
      return { id:r.id, name:r.name, city:r.city, cuisine:r.cuisine, rating:r.rating, is_open:r.is_open,
        min_price:Math.min(...matches.map(d=>d.price)), ...eta(r,Math.min(...matches.map(d=>d.prep_minutes)),p) };
    }).filter(Boolean).sort((a,b)=>b.rating-a.rating || a.eta_minutes-b.eta_minutes).slice(0,Math.min(100,Math.max(1,f.limit || 20)));
}
export function menu(uid, restaurant_id) {
  const r = restaurantMap.get(restaurant_id);
  if (!r) fail('Restaurant not found',404);
  const p=getUser(uid).profile;
  if (r.city !== p.city) fail('Restaurant is outside your city');
  return { restaurant:{id:r.id,name:r.name,city:r.city,cuisine:r.cuisine,rating:r.rating,is_open:r.is_open},
    dishes:dishes.filter(d=>d.restaurant_id===r.id).map(d=>({...d,...eta(r,d.prep_minutes,p),available:safeDish(d,p) && r.is_open})) };
}
export function cart(uid) {
  const rows=db.prepare('SELECT dish_id,qty FROM cart WHERE user_id=? ORDER BY dish_id').all(uid);
  const items=rows.map(row=>{const d=dishMap.get(row.dish_id); return {...d,quantity:row.qty,subtotal:d.price*row.qty};});
  const restaurant=items.length ? restaurantMap.get(items[0].restaurant_id) : null;
  return { items, restaurant:restaurant ? {id:restaurant.id,name:restaurant.name,is_open:restaurant.is_open} : null, total:items.reduce((n,d)=>n+d.subtotal,0) };
}
function validateDish(uid, dishId) {
  const d=dishMap.get(dishId), p=getUser(uid).profile;
  if (!d) fail('Dish not found',404);
  const r=restaurantMap.get(d.restaurant_id);
  if (!r.is_open) fail('Restaurant is closed');
  if (r.city !== p.city) fail('Restaurant is outside your city');
  if (!safeDish(d,p)) fail('Dish conflicts with your diet or allergens');
  return d;
}
export function add(uid, dish_id, quantity=1, replace_dish_id) {
  if (!Number.isInteger(quantity) || quantity<1 || quantity>20) fail('Quantity must be 1–20');
  return transaction(()=>{
    const d=validateDish(uid,dish_id);
    const c=cart(uid);
    if (c.restaurant && c.restaurant.id !== d.restaurant_id) fail('Cart contains items from another restaurant; clear it first');
    if (replace_dish_id) {
      if (!c.items.some(i=>i.id===replace_dish_id)) fail('Item not in cart');
      db.prepare('DELETE FROM cart WHERE user_id=? AND dish_id=?').run(uid,replace_dish_id);
    }
    const current=db.prepare('SELECT qty FROM cart WHERE user_id=? AND dish_id=?').get(uid,dish_id)?.qty || 0;
    if (current+quantity>20) fail('Maximum quantity is 20');
    db.prepare('INSERT INTO cart VALUES(?,?,?) ON CONFLICT(user_id,dish_id) DO UPDATE SET qty=excluded.qty').run(uid,dish_id,current+quantity);
    db.prepare('DELETE FROM confirmations WHERE user_id=?').run(uid);
    return cart(uid);
  });
}
export function setQuantity(uid, dish_id, quantity) {
  if (!Number.isInteger(quantity) || quantity<0 || quantity>20) fail('Quantity must be 0–20');
  return transaction(()=>{
    if (!db.prepare('SELECT qty FROM cart WHERE user_id=? AND dish_id=?').get(uid,dish_id)) fail('Item not in cart');
    if (quantity) { validateDish(uid,dish_id); db.prepare('UPDATE cart SET qty=? WHERE user_id=? AND dish_id=?').run(quantity,uid,dish_id); }
    else db.prepare('DELETE FROM cart WHERE user_id=? AND dish_id=?').run(uid,dish_id);
    db.prepare('DELETE FROM confirmations WHERE user_id=?').run(uid);
    return cart(uid);
  });
}
export function clearCart(uid) {
  db.prepare('DELETE FROM cart WHERE user_id=?').run(uid);
  db.prepare('DELETE FROM confirmations WHERE user_id=?').run(uid);
  return cart(uid);
}
function checkedCart(uid) {
  const c=cart(uid);
  if (!c.items.length) fail('Cart is empty');
  c.items.forEach(d=>validateDish(uid,d.id));
  return c;
}
function fingerprint(uid,c) {
  return hash(JSON.stringify({items:c.items.map(d=>[d.id,d.quantity,d.price]),profile:getUser(uid).profile}));
}
export function preview(uid, acknowledge_high_total=false) {
  return transaction(()=>{
    const c=checkedCart(uid), confirmation_id=id(), expires_at=Date.now()+120000;
    db.prepare('DELETE FROM confirmations WHERE user_id=? OR expires<?').run(uid,Date.now());
    db.prepare('INSERT INTO confirmations VALUES(?,?,?,?,?)').run(confirmation_id,uid,fingerprint(uid,c),expires_at,acknowledge_high_total ? 1:0);
    return { ...c, confirmation_id, expires_at, requires_extra_confirmation:c.total>2000 && !acknowledge_high_total };
  });
}
export function place(uid, confirmation_id) {
  return transaction(()=>{
    const conf=db.prepare('SELECT * FROM confirmations WHERE id=? AND user_id=? AND expires>?').get(confirmation_id || '',uid,Date.now());
    if (!conf) fail('A valid unexpired confirmation id is required');
    const c=checkedCart(uid);
    if (conf.fingerprint !== fingerprint(uid,c)) fail('Cart changed; preview again');
    if (c.total>2000 && !conf.high_ack) fail('Total exceeds ₹2,000; confirm the high total and preview again');
    const order_id=id(), now=Date.now();
    db.prepare('INSERT INTO orders(id,user_id,restaurant_id,items,total,created) VALUES(?,?,?,?,?,?)').run(order_id,uid,c.restaurant.id,JSON.stringify(c.items),c.total,now);
    clearCart(uid);
    return order(uid,order_id);
  });
}
function status(row) {
  if (row.cancelled) return 'CANCELLED';
  const elapsed=(Date.now()-row.created)/1000;
  return elapsed>=35 ? 'DELIVERED' : elapsed>=22 ? 'OUT_FOR_DELIVERY' : elapsed>=12 ? 'PREPARING' : elapsed>=5 ? 'ACCEPTED' : 'PLACED';
}
export function order(uid, order_id) {
  const row=db.prepare('SELECT * FROM orders WHERE id=? AND user_id=?').get(order_id,uid);
  if (!row) fail('Order not found',404);
  return { id:row.id, restaurant_id:row.restaurant_id, restaurant_name:restaurantMap.get(row.restaurant_id)?.name,
    items:parse(row.items), total:row.total, created_at:row.created, status:status(row) };
}
export function orders(uid) {
  return db.prepare('SELECT id FROM orders WHERE user_id=? ORDER BY created DESC LIMIT 30').all(uid).map(r=>order(uid,r.id));
}
export function cancel(uid, order_id) {
  return transaction(()=>{
    const o=order(uid,order_id);
    if (['OUT_FOR_DELIVERY','DELIVERED','CANCELLED'].includes(o.status)) fail('Order can no longer be cancelled');
    db.prepare('UPDATE orders SET cancelled=1 WHERE id=? AND user_id=?').run(order_id,uid);
    return order(uid,order_id);
  });
}
