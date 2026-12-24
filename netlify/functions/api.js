import { getStore } from '@netlify/blobs';
import crypto from 'node:crypto';

const ORDER_STATUSES = ['Pending', 'Confirmed', 'Completed', 'Cancelled'];
const DEFAULT_SETTINGS = { id: 1, name: 'AL NAFAY', tagline: 'Quality · Comfort · Style', wa: '', phone: '', ig: '', email: '', owner: '', about_title: 'About AL NAFAY', about_text: 'Premium gents unstitched fabrics with quality, comfort and style.', location: '', address: '', hours: '' };
const DEFAULT_PASSWORD = process.env.ALNAFAY_ADMIN_PASSWORD || 'ALNAFAY2026';
const SEED_PRODUCT = {
  name: 'Premium Black', code: 'AN-SC-BLK-001', fabric: 'Premium Gents Unstitched', color: 'Black',
  thaan: 3843, suit: 5243, sale_thaan: 0, sale_suit: 0,
  image: JSON.stringify(['/media/fabric_1.png','/media/fabric_2.png','/media/fabric_3.png','/media/fabric_4.png']),
  description: 'Premium black fabric. Four product views are shown on the card and product page.',
  sale_on: false, new_arrival: true, stock: true
};
const store = () => getStore({ name: 'alnafay', consistency: 'eventual' });
const json = (obj, status = 200, extra = {}) => Response.json(obj, { status, headers: extra });
const text = (v) => v == null ? '' : String(v);
const num = (v) => Number(v) || 0;
const now = () => new Date().toISOString().slice(0,19).replace('T',' ');
const key = (kind,id) => `${kind}/${String(id).padStart(10,'0')}`;
const readJson = async (req) => { try { return await req.json(); } catch { return {}; } };
const listAll = async (kind) => {
  const s = store();
  const { blobs } = await s.list({ prefix: `${kind}/` });
  const rows = await Promise.all(blobs.map(b => s.get(b.key, { type: 'json' })));
  return rows.filter(Boolean).sort((a,b) => (a.id||0)-(b.id||0));
};
const nextId = async (kind) => {
  const s = store();
  const current = Number((await s.get(`counters/${kind}`, { type:'json' })) || 0);
  const id = current + 1;
  await s.setJSON(`counters/${kind}`, id);
  return id;
};
const ensureSeeded = async () => {
  const s = store();
  if (await s.get('meta/seeded')) return;
  const id = await nextId('products');
  await s.setJSON(key('products', id), { id, ...SEED_PRODUCT });
  await s.setJSON('settings', DEFAULT_SETTINGS);
  await s.set('meta/seeded', '1');
};
// Offer dates follow Pakistan time (UTC+5).
const today = () => new Date(Date.now() + 5*3600000).toISOString().slice(0,10);
const liveOffer = (o) => o.on && (!o.start || o.start <= today()) && (!o.end || o.end >= today());
const isBuyGet = (o) => o.type !== 'percent' && o.type !== 'flat';
const productValues = (d) => ({
  name: text(d.name) || 'Unnamed Product', code: text(d.code), fabric: text(d.fabric), color: text(d.color),
  colors: Array.isArray(d.colors) ? d.colors.map(c => ({ name: text(c.name), images: Array.isArray(c.images) ? c.images.filter(Boolean).slice(0,4) : [] })).filter(c => c.name || c.images.length) : undefined,
  thaan: num(d.thaan), suit: num(d.suit), sale_thaan: num(d.sale_thaan), sale_suit: num(d.sale_suit),
  image: text(d.image), description: text(d.description), sale_on: !!d.sale_on, new_arrival: !!d.new_arrival,
  stock: d.stock === undefined ? true : !!d.stock
});
const hashPassword = (pw, salt) => crypto.scryptSync(String(pw), salt, 64).toString('hex');
const getStoredPassword = async () => store().get('admin/password', { type: 'json' });
const checkPassword = async (pw) => {
  const stored = await getStoredPassword();
  if (!stored) return text(pw) === DEFAULT_PASSWORD;
  const a = Buffer.from(hashPassword(pw, stored.salt), 'hex'), b = Buffer.from(stored.hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
// Session signing secret is derived from the current password, so changing it logs out old sessions.
const secret = async () => {
  const stored = await getStoredPassword();
  return crypto.createHash('sha256').update(stored ? stored.hash : DEFAULT_PASSWORD).digest('hex');
};
const sign = async (payload) => crypto.createHmac('sha256', await secret()).update(payload).digest('hex');
const makeCookie = async () => {
  const exp = Date.now() + 7*24*60*60*1000;
  const payload = String(exp);
  const token = `${payload}.${await sign(payload)}`;
  return `an_admin=${token}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=${7*24*60*60}`;
};
const validCookie = async (req) => {
  const raw = req.headers.get('cookie') || '';
  const match = raw.split(';').map(x=>x.trim()).find(x=>x.startsWith('an_admin='));
  if (!match) return false;
  const token = match.slice('an_admin='.length);
  const [exp,sig] = token.split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  const a = Buffer.from(sig), b = Buffer.from(await sign(exp));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const adminOnly = (req) => validCookie(req);
const bad = (message,status=404) => json({error:message},status);
const escHtml = (v) => text(v).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const sendOrderEmail = async (order, type) => {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM_EMAIL;
  const recipient = text(order.email).trim();
  if (!apiKey || !from || !recipient.includes('@')) return { sent:false, skipped:true };

  const items = (() => { try { return JSON.parse(order.items || '[]'); } catch { return []; } })();
  const rows = items.length
    ? items.map(i => `<tr><td style="padding:8px;border-bottom:1px solid #e5e7eb">${escHtml(i.product)}<br><small>${escHtml(i.option || '')}</small></td><td style="padding:8px;border-bottom:1px solid #e5e7eb;text-align:center">${Number(i.quantity)||1}</td><td style="padding:8px;border-bottom:1px solid #e5e7eb;text-align:right">Rs. ${Number(i.unit_price||0).toLocaleString('en-PK')}</td></tr>`).join('')
    : `<tr><td colspan="3" style="padding:8px">${escHtml(order.product)} — ${escHtml(order.option)}</td></tr>`;

  const messages = {
    placed: {
      subject: `AL NAFAY Order #${order.id} Received`,
      title: 'Your Order Has Been Placed',
      intro: `Your AL NAFAY order <b>#${order.id}</b> has been received successfully.`,
      closing: 'We have received your order and will contact you when it is confirmed.'
    },
    confirmed: {
      subject: `AL NAFAY Order #${order.id} Confirmed`,
      title: 'Your Order Has Been Confirmed',
      intro: `Your AL NAFAY order <b>#${order.id}</b> has been confirmed successfully.`,
      closing: 'Your order will now be processed for delivery. We will contact you if any further information is needed.'
    },
    completed: {
      subject: `AL NAFAY Order #${order.id} Completed`,
      title: 'Your Order Has Been Completed',
      intro: `Your AL NAFAY order <b>#${order.id}</b> has been completed.`,
      closing: 'Thank you for shopping with AL NAFAY.'
    },
    cancelled: {
      subject: `AL NAFAY Order #${order.id} Cancelled`,
      title: 'Your Order Has Been Cancelled',
      intro: `Your AL NAFAY order <b>#${order.id}</b> has been cancelled.`,
      closing: 'If you have any questions about this cancellation, please contact AL NAFAY.'
    }
  };
  const m = messages[type] || messages.confirmed;
  const html = `<!doctype html><html><body style="margin:0;background:#f3f7f6;font-family:Arial,sans-serif;color:#123638"><div style="max-width:650px;margin:30px auto;background:#fff;border:1px solid #d7e8e4"><div style="background:#042f32;color:#fff;padding:28px;text-align:center"><div style="font-size:25px;letter-spacing:3px;font-weight:700">AL NAFAY</div><div style="margin-top:6px;color:#d6ffcb">GENTS UNSTITCHED</div></div><div style="padding:30px"><h2 style="margin-top:0">${m.title}</h2><p>Assalam-o-Alaikum ${escHtml(order.name)},</p><p>${m.intro}</p><table style="width:100%;border-collapse:collapse;margin:22px 0"><thead><tr><th style="padding:8px;text-align:left;background:#f3f7f6">Product</th><th style="padding:8px;background:#f3f7f6">Qty</th><th style="padding:8px;text-align:right;background:#f3f7f6">Price</th></tr></thead><tbody>${rows}</tbody><tfoot><tr><td colspan="2" style="padding:12px 8px;font-weight:700">Total Amount</td><td style="padding:12px 8px;text-align:right;font-weight:700">Rs. ${Number(order.total||0).toLocaleString('en-PK')}</td></tr></tfoot></table><p><b>Delivery City:</b> ${escHtml(order.city)}</p><p><b>Delivery Address:</b> ${escHtml(order.address)}</p>${order.note?`<p><b>Order Note:</b> ${escHtml(order.note)}</p>`:''}<p>${m.closing}</p><p style="margin-top:28px"><b>AL NAFAY</b><br>Quality · Comfort · Style</p></div></div></body></html>`;
  const r = await fetch('https://api.resend.com/emails', {method:'POST', headers:{'Authorization':`Bearer ${apiKey}`,'Content-Type':'application/json'}, body:JSON.stringify({from,to:[recipient],subject:m.subject,html})});
  if (!r.ok) { let detail='Email service error'; try { const e=await r.json(); detail=e.message||detail; } catch {} throw new Error(detail); }
  return { sent:true };
};


export default async (req) => {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/,'');
  const parts = path.split('/');
  const resource = parts[2] || '';
  const idPart = parts[3];
  const id = idPart ? parseInt(idPart,10) : undefined;
  const method = req.method;
  const s = store();

  if (resource === 'admin' && idPart === 'login' && method === 'POST') {
    const d = await readJson(req);
    // EMERGENCY RESET: works only while ALNAFAY_RESET_PASSWORD is set in Netlify. Remove that variable after use.
    const resetPw = process.env.ALNAFAY_RESET_PASSWORD || '';
    if (resetPw.length >= 8) {
      const given = crypto.createHash('sha256').update(text(d.password)).digest();
      const want = crypto.createHash('sha256').update(resetPw).digest();
      if (crypto.timingSafeEqual(given, want)) {
        const salt = crypto.randomBytes(16).toString('hex');
        await s.setJSON('admin/password', { salt, hash: hashPassword(resetPw, salt), updated_at: now() });
        return json({ok:true},200,{'Set-Cookie':await makeCookie()});
      }
    }
    if (!(await checkPassword(d.password))) return json({error:'Wrong password'},401);
    return json({ok:true},200,{'Set-Cookie':await makeCookie()});
  }
  if (resource === 'admin' && idPart === 'logout' && method === 'POST') {
    return json({ok:true},200,{'Set-Cookie':'an_admin=; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=0'});
  }
  if (resource === 'admin' && idPart === 'password' && method === 'POST') {
    if (!(await adminOnly(req))) return json({error:'Login required'},401);
    const d = await readJson(req);
    const next = text(d.new_password);
    if (!(await checkPassword(d.current_password))) return bad('Current password is incorrect',400);
    if (next.length < 8) return bad('New password must be at least 8 characters',400);
    const salt = crypto.randomBytes(16).toString('hex');
    await s.setJSON('admin/password', { salt, hash: hashPassword(next, salt), updated_at: now() });
    return json({ok:true},200,{'Set-Cookie':'an_admin=; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=0'});
  }
  if (resource === 'admin' && idPart === 'me' && method === 'GET') return json({admin:await adminOnly(req)});

  await ensureSeeded();

  if (resource === 'offers' && !idPart) {
    const all = (await s.get('offers',{type:'json'})) || [];
    const admin = await adminOnly(req);
    if (method === 'GET') return json(admin ? all : all.filter(liveOffer));
    if (!admin) return json({error:'Login required'},401);
    if (method === 'POST') {
      const d = await readJson(req);
      if (!Array.isArray(d.offers)) return bad('Invalid offers',400);
      const rows = d.offers.slice(0,50).map(o => ({ id: num(o.id), name: text(o.name).trim().slice(0,80), type: ['percent','flat'].includes(o.type) ? o.type : 'bxgy', value: num(o.value), original: Math.max(0,num(o.original)), buy: Math.trunc(num(o.buy)), free: Math.trunc(num(o.free)), applies: o.applies === 'thaan' ? 'thaan' : 'suit', products: Array.isArray(o.products) ? o.products.map(num) : [], start: text(o.start), end: text(o.end), on: !!o.on }));
      if (rows.some(o => !o.name || (isBuyGet(o) ? o.buy < 1 || o.free < 1 || o.buy + o.free > 20 : o.value <= 0 || (o.type === 'percent' && o.value > 90) || (o.type === 'flat' && o.original > 0 && o.value >= o.original)) || !o.products.length)) return bad('Check the offer: name, discount or Buy/Free, and at least one product are needed',400);
      await s.setJSON('offers',rows); return json(rows);
    }
  }

  if (resource === 'products') {
    if (method === 'GET' && !idPart) return json(await listAll('products'));
    if (!(await adminOnly(req))) return json({error:'Login required'},401);
    if (method === 'POST' && !idPart) {
      const id = await nextId('products');
      const row = {id, ...productValues(await readJson(req))};
      await s.setJSON(key('products',id),row); return json(row,201);
    }
    if (id && method === 'PUT') {
      if (!(await s.get(key('products',id)))) return bad('Product not found',404);
      const row = {id, ...productValues(await readJson(req))};
      await s.setJSON(key('products',id),row); return json(row);
    }
    if (id && method === 'DELETE') { await s.delete(key('products',id)); return json({ok:true}); }
  }

  if (resource === 'orders') {
    if (method === 'POST' && !idPart) {
      const d = await readJson(req);
      const name = text(d.name).trim(), phone = text(d.phone).trim();
      if (!name || !phone) return bad('Name and phone are required',400);
      const items = Array.isArray(d.items) ? d.items.slice(0,50) : [];
      if (!items.length) return bad('No items in order',400);
      const products = await listAll('products');
      const offers = ((await s.get('offers',{type:'json'})) || []).filter(liveOffer);
      let expired = false;
      const clean = items.map(i => {
        if (i.deal) {
          const o = offers.find(x => x.id === num(i.deal)), picks = Array.isArray(i.picks) ? i.picks.slice(0,20) : [];
          const found = picks.map(k => products.find(x => Number(x.id) === num(k.id)));
          if (!o || picks.length !== (isBuyGet(o) ? o.buy + o.free : 1) || found.some(p => !p || p.stock === false || !o.products.includes(Number(p.id)))) { expired = true; return {unit_price:0,quantity:0}; }
          const prices = found.map(p => { const r = Number(o.applies === 'thaan' ? p.thaan : p.suit), sp = Number(o.applies === 'thaan' ? p.sale_thaan : p.sale_suit); return p.sale_on && sp > 0 && sp < r ? sp : r; }).sort((a,b) => a-b);
          const base = o.original > 0 ? o.original : Number(o.applies === 'thaan' ? found[0].thaan : found[0].suit);
          const off = Math.max(1, Math.round(o.type === 'flat' ? base - o.value : base * (100 - o.value) / 100));
          const unit = isBuyGet(o) ? prices.slice(o.free).reduce((a,v) => a+v,0) : o.original > 0 ? off : Math.min(prices[0], off);
          return {product_id:num(picks[0].id), product:`${isBuyGet(o) ? `Buy ${o.buy} Get ${o.free} Free` : o.type === 'flat' ? `Rs. ${o.value} OFF` : `${o.value}% OFF`} - ${o.name}`, tone:'', option:`${o.applies === 'thaan' ? 'Thaan' : 'Suit'}: ${found.map((p,n) => `${p.name} (${text(picks[n].color)})`).join(', ')}`, unit_price:unit, quantity:Math.max(1,Math.trunc(num(i.quantity))||1)};
        }
        const p = products.find(x => Number(x.id) === Number(i.product_id));
        const opt = text(i.option);
        const isSuit = opt.toLowerCase().includes('suit');
        const regular = p ? Number(isSuit ? p.suit : p.thaan) : num(i.unit_price);
        const sale = p ? Number(isSuit ? p.sale_suit : p.sale_thaan) : 0;
        let unit = p && p.sale_on && sale > 0 && sale < regular ? sale : regular;
        return {product_id:num(i.product_id),product:text(i.product || (p&&p.name)),tone:text(i.tone),option:opt,unit_price:unit,quantity:Math.max(1,Math.trunc(num(i.quantity))||1)};
      });
      if (expired) return bad('This offer is no longer available',400);
      const total = clean.reduce((a,i)=>a+i.unit_price*i.quantity,0);
      const qty = clean.reduce((a,i)=>a+i.quantity,0);
      const id = await nextId('orders');
      const row = {id,created_at:now(),product_id:clean[0].product_id,product:[...new Set(clean.map(i=>i.product))].join(', '),tone:clean[0].tone,option:clean.length===1?clean[0].option:'',unit_price:clean.length===1?clean[0].unit_price:0,quantity:qty,total,name,email:text(d.email),phone,city:text(d.city),address:text(d.address),note:text(d.note),status:'Pending',items:JSON.stringify(clean)};
      await s.setJSON(key('orders',id),row);
      let email = {sent:false, skipped:true};
      try { email = await sendOrderEmail(row, 'placed'); } catch (e) { email = {sent:false, skipped:false, error:text(e.message)}; }
      return json({...row, email},201);
    }
    if (!(await adminOnly(req))) return json({error:'Login required'},401);
    if (method === 'GET' && !idPart) return json((await listAll('orders')).reverse());
    if (id && method === 'PUT') {
      const d = await readJson(req), status = text(d.status) || 'Pending';
      if (!ORDER_STATUSES.includes(status)) return bad('Invalid status',400);
      const row = await s.get(key('orders',id),{type:'json'});
      if (!row) return bad('Order not found',404);
      const previousStatus = row.status;
      row.status = status;
      await s.setJSON(key('orders',id),row);
      let email = {sent:false, skipped:true};
      const emailType = status === 'Confirmed' ? 'confirmed' : status === 'Completed' ? 'completed' : status === 'Cancelled' ? 'cancelled' : null;
      if (emailType && previousStatus !== status) {
        try { email = await sendOrderEmail(row, emailType); }
        catch (e) { email = {sent:false, skipped:false, error:text(e.message)}; }
      }
      return json({...row, email});
    }
    if (id && method === 'DELETE') {
      if (!(await s.get(key('orders',id)))) return bad('Order not found',404);
      await s.delete(key('orders',id)); return json({ok:true});
    }
  }

  if (resource === 'customers' && method === 'GET' && !idPart) {
    if (!(await adminOnly(req))) return json({error:'Login required'},401);
    const groups = new Map();
    for (const o of await listAll('orders')) {
      if (!o.name) continue;
      const k = JSON.stringify([o.name,o.phone,o.email,o.city,o.address]);
      const g = groups.get(k);
      if (g) { g.order_count++; if (o.created_at > g.last_order_at) g.last_order_at=o.created_at; }
      else groups.set(k,{name:o.name,phone:o.phone,email:o.email,city:o.city,address:o.address,order_count:1,last_order_at:o.created_at});
    }
    return json([...groups.values()].sort((a,b)=>String(b.last_order_at).localeCompare(String(a.last_order_at))));
  }

  if (resource === 'settings' && !idPart) {
    if (method === 'GET') return json((await s.get('settings',{type:'json'})) || DEFAULT_SETTINGS);
    if (!(await adminOnly(req))) return json({error:'Login required'},401);
    if (method === 'POST') {
      const d = await readJson(req);
      const prev = (await s.get('settings',{type:'json'})) || {};
      const row = {id:1,collections: Array.isArray(d.collections) ? d.collections.slice(0,20).map(c => ({name:text(c.name).trim().slice(0,40), image:text(c.image)})).filter(c => c.name) : (prev.collections || []),hero_image:d.hero_image === undefined ? text(prev.hero_image) : text(d.hero_image),name:text(d.name)||DEFAULT_SETTINGS.name,tagline:text(d.tagline)||DEFAULT_SETTINGS.tagline,wa:text(d.wa),phone:text(d.phone),ig:text(d.ig),email:text(d.email),owner:text(d.owner),about_title:text(d.about_title)||DEFAULT_SETTINGS.about_title,about_text:text(d.about_text)||DEFAULT_SETTINGS.about_text,location:text(d.location),address:text(d.address),hours:text(d.hours)};
      await s.setJSON('settings',row); return json(row);
    }
  }
  return bad('Not found',404);
};

export const config = { path: '/api/*' };
