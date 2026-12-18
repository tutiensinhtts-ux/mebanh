// Mê Bánh – máy chủ nhận đơn (Cloudflare Worker)
// Route: mebanh.vn/api/*
// Biến môi trường cần có (Settings → Variables):
//   TELEGRAM_BOT_TOKEN  (Secret)  – mã bot từ @BotFather
//   TELEGRAM_CHAT_ID    (Text)    – id nhóm nhận đơn, ví dụ -1001234567890 (gõ /id trong nhóm để lấy)
//   WEBHOOK_SECRET      (Secret)  – chuỗi ngẫu nhiên, dùng cho /api/setup và xác thực webhook

const SHOP = { name: 'Mê Bánh', addr: '148 Diên Hồng, Quy Nhơn', lat: 13.7689641, lng: 109.2205428, phone: '0363099993' };
const ALLOWED_ORIGINS = ['https://mebanh.vn', 'https://www.mebanh.vn', 'https://tutiensinhtts-ux.github.io'];

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const p = url.pathname.replace(/\/+$/, '');
    try {
      if (p === '/api/order') {
        if (req.method === 'OPTIONS') return cors(req, new Response(null, { status: 204 }));
        if (req.method === 'POST') return cors(req, await handleOrder(req, env));
      }
      if (p === '/api/tg' && req.method === 'POST') return handleTelegram(req, env);
      if (p === '/api/setup') return handleSetup(url, env);
      if (p === '/api/health') return json({ ok: true, bot: !!env.TELEGRAM_BOT_TOKEN, chat: !!env.TELEGRAM_CHAT_ID, webhook: !!env.WEBHOOK_SECRET });
      return json({ ok: false, error: 'not_found' }, 404);
    } catch (e) {
      return cors(req, json({ ok: false, error: 'server_error' }, 500));
    }
  }
};

// ---------- Đơn hàng từ website ----------
async function handleOrder(req, env) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return json({ ok: false, error: 'not_configured' }, 503);
  const len = +(req.headers.get('content-length') || 0);
  if (len > 20000) return json({ ok: false, error: 'too_large' }, 413);
  let o;
  try { o = await req.json(); } catch { return json({ ok: false, error: 'bad_json' }, 400); }

  if (o.website) return json({ ok: true, code: 'MB000000' }); // bẫy bot spam: im lặng bỏ qua

  // Chống gửi dồn: mỗi số điện thoại / IP tối đa 1 đơn mỗi 20 giây
  const ip = req.headers.get('cf-connecting-ip') || 'x';
  const phone = String(o.phone || '').replace(/[^\d+]/g, '');
  const key = new Request(`https://rl.mebanh.vn/${encodeURIComponent(ip + '|' + phone)}`);
  const cache = caches.default;
  if (await cache.match(key)) return json({ ok: false, error: 'too_fast' }, 429);

  const err = validate(o, phone);
  if (err) return json({ ok: false, error: err }, 400);

  const code = /^MB\d{6}$/.test(o.code || '') ? o.code : 'MB' + String(Date.now()).slice(-6);
  const { text, keyboard } = buildOrderMessage({ ...o, phone, code });
  const r = await tg(env, 'sendMessage', { chat_id: env.TELEGRAM_CHAT_ID, text, parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: { inline_keyboard: keyboard } });
  if (!r.ok) return json({ ok: false, error: 'telegram_failed', detail: r.description }, 502);

  await cache.put(key, new Response('1', { headers: { 'cache-control': 'max-age=20' } }));
  return json({ ok: true, code });
}

function validate(o, phone) {
  if (!o || typeof o !== 'object') return 'bad_body';
  if (!str(o.name, 1, 60)) return 'name';
  if (!/^(\+?84|0)\d{9}$/.test(phone)) return 'phone';
  if (!['giao', 'lay'].includes(o.mode)) return 'mode';
  if (o.mode === 'giao' && !str(o.address, 5, 200)) return 'address';
  if (!Array.isArray(o.items) || !o.items.length || o.items.length > 40) return 'items';
  for (const it of o.items) {
    if (!str(it.n, 1, 80) || !(it.q >= 1 && it.q <= 99) || !(it.p >= 0 && it.p <= 5_000_000)) return 'items';
  }
  if (o.lat != null && !(Math.abs(o.lat) <= 90 && Math.abs(o.lng) <= 180)) return 'location';
  return null;
}
const str = (s, a, b) => typeof s === 'string' && s.trim().length >= a && s.length <= b;

function buildOrderMessage(o) {
  const e = esc;
  const vnd = n => Math.round(n).toLocaleString('vi-VN') + 'đ';
  const sub = o.items.reduce((s, it) => s + it.p * it.q, 0);
  const giao = o.mode === 'giao';
  const ship = giao ? Math.max(0, +o.ship || 0) : 0;
  const total = sub + ship;
  const now = new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }).format(new Date());
  const hasLoc = typeof o.lat === 'number' && typeof o.lng === 'number';
  const dest = hasLoc ? `${o.lat},${o.lng}` : `${o.address}, Quy Nhơn`;
  const km = hasLoc ? haversine(SHOP.lat, SHOP.lng, o.lat, o.lng) * 1.3 : null;
  const cod = o.pay && /chuyển khoản/i.test(o.pay) ? 0 : total;
  const recvName = str(o.recvName, 1, 60) ? o.recvName.trim() : o.name.trim();
  const recvPhone = /^(\+?84|0)\d{9}$/.test(String(o.recvPhone || '').replace(/[^\d+]/g, '')) ? String(o.recvPhone).replace(/[^\d+]/g, '') : o.phone;

  const L = [];
  L.push(`🧁 <b>ĐƠN MỚI ${e(o.code)}</b> · ${e(now)}`);
  L.push(giao ? `🛵 <b>GIAO TẬN NƠI</b> · ${e(o.time || 'Sớm nhất')}` : `🏪 <b>LẤY TẠI QUÁN</b> · ${e(o.time || 'Sớm nhất')}`);
  L.push('━━━━━━━━━━━━');
  L.push(`👤 ${e(o.name.trim())}`);
  L.push(`📞 <b>${e(o.phone)}</b>`);
  if (recvName !== o.name.trim() || recvPhone !== o.phone) L.push(`🎁 Người nhận: ${e(recvName)} – ${e(recvPhone)}`);
  if (giao) {
    L.push(`🏠 ${e(o.address.trim())}`);
    if (str(o.landmark, 1, 200)) L.push(`🧭 ${e(o.landmark.trim())}`);
    L.push(hasLoc ? `📍 Có vị trí GPS của khách · cách quán ≈ ${km.toFixed(1)} km` : `📍 Khách chưa gửi vị trí GPS – kiểm tra địa chỉ khi gọi`);
  }
  L.push('━━━━━━━━━━━━');
  L.push('🧾 <b>MÓN</b>');
  for (const it of o.items) L.push(`• ${it.q} × ${e(it.n)} — ${vnd(it.p * it.q)}`);
  L.push(`Tạm tính: ${vnd(sub)}`);
  if (giao) L.push(`Phí giao: ${ship ? vnd(ship) : 'Miễn phí'}`);
  L.push(`💰 <b>TỔNG: ${vnd(total)}</b> · ${e(o.pay || 'Tiền mặt khi nhận')}`);
  if (str(o.note, 1, 300)) L.push(`✏️ Ghi chú món: ${e(o.note.trim())}`);
  if (giao) {
    L.push('━━━━━━━━━━━━');
    L.push('📋 <b>COPY ĐẶT GRAB / XANH SM</b> (chạm để copy)');
    const grab = [
      `Điểm lấy: ${SHOP.name}, ${SHOP.addr} – ${SHOP.phone}`,
      `Điểm giao: ${o.address.trim()}${hasLoc ? ` (GPS: ${o.lat.toFixed(6)},${o.lng.toFixed(6)})` : ''}`,
      str(o.landmark, 1, 200) ? `Mốc: ${o.landmark.trim()}` : null,
      `Người nhận: ${recvName} – ${recvPhone}`,
      `Hàng: bánh/đồ uống – đơn ${o.code}`,
      cod ? `Thu hộ (COD): ${vnd(cod)}` : 'Đã chuyển khoản – không thu hộ'
    ].filter(Boolean).join('\n');
    L.push(`<pre>${e(grab)}</pre>`);
  }
  const keyboard = [];
  if (giao) keyboard.push([
    { text: '🗺 Vị trí khách', url: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(dest)}` },
    { text: '🚗 Đường từ quán', url: `https://www.google.com/maps/dir/?api=1&origin=${SHOP.lat},${SHOP.lng}&destination=${encodeURIComponent(dest)}` }
  ]);
  keyboard.push([{ text: '📞 Đã gọi chốt', callback_data: 'ok' }, { text: giao ? '🛵 Đã đặt xe' : '🛍 Đã chuẩn bị', callback_data: 'ship' }]);
  keyboard.push([{ text: '✅ Hoàn tất', callback_data: 'done' }, { text: '❌ Huỷ đơn', callback_data: 'cancel' }]);
  return { text: L.join('\n'), keyboard };
}

// ---------- Webhook Telegram: nút bấm + lệnh ----------
async function handleTelegram(req, env) {
  if (!env.WEBHOOK_SECRET || req.headers.get('x-telegram-bot-api-secret-token') !== env.WEBHOOK_SECRET) return new Response('forbidden', { status: 403 });
  const u = await req.json().catch(() => ({}));

  if (u.message && typeof u.message.text === 'string') {
    const m = u.message, cmd = m.text.trim().split(/[\s@]/)[0].toLowerCase();
    if (cmd === '/id' || cmd === '/start') {
      await tg(env, 'sendMessage', { chat_id: m.chat.id, text: `👋 Bot nhận đơn Mê Bánh đang hoạt động.\nID nhóm này: <code>${m.chat.id}</code>\n(Dán số này vào biến TELEGRAM_CHAT_ID trên Cloudflare.)`, parse_mode: 'HTML' });
    } else if (cmd === '/test' && String(m.chat.id) === String(env.TELEGRAM_CHAT_ID)) {
      const { text, keyboard } = buildOrderMessage({ code: 'MB000001', name: 'Khách thử', phone: '0900000000', mode: 'giao', address: '12 Nguyễn Huệ, Quy Nhơn', landmark: 'Đơn thử – không giao', time: 'Sớm nhất', lat: 13.7749, lng: 109.2235, items: [{ n: 'Bánh mì chà bông phô mai', q: 2, p: 25000 }, { n: 'Bạc xỉu', q: 1, p: 25000 }], ship: 15000, pay: 'Tiền mặt khi nhận' });
      await tg(env, 'sendMessage', { chat_id: m.chat.id, text, parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: { inline_keyboard: keyboard } });
    }
    return new Response('ok');
  }

  const cq = u.callback_query;
  if (cq && cq.message) {
    const who = cq.from.first_name || cq.from.username || 'Nhân viên';
    const at = new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit' }).format(new Date());
    const labels = { ok: '📞 Đã gọi chốt', ship: cq.message.text?.includes('LẤY TẠI QUÁN') ? '🛍 Đã chuẩn bị' : '🛵 Đã đặt xe', done: '✅ Hoàn tất', cancel: '❌ Đã huỷ' };
    const kb = (cq.message.reply_markup?.inline_keyboard || []).map(row => row.map(b => {
      if (b.callback_data === cq.data) return { text: `${labels[cq.data]} · ${who} ${at}`, callback_data: 'noop' };
      return b;
    }));
    if (cq.data in labels) {
      await tg(env, 'editMessageReplyMarkup', { chat_id: cq.message.chat.id, message_id: cq.message.message_id, reply_markup: { inline_keyboard: kb } });
      await tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: `${labels[cq.data]} – đã ghi nhận` });
    } else {
      await tg(env, 'answerCallbackQuery', { callback_query_id: cq.id });
    }
  }
  return new Response('ok');
}

// ---------- Cài webhook (mở 1 lần) ----------
async function handleSetup(url, env) {
  if (!env.WEBHOOK_SECRET || url.searchParams.get('key') !== env.WEBHOOK_SECRET) return json({ ok: false, error: 'forbidden' }, 403);
  if (!env.TELEGRAM_BOT_TOKEN) return json({ ok: false, error: 'missing TELEGRAM_BOT_TOKEN' }, 400);
  const me = await tg(env, 'getMe', {});
  const hook = await tg(env, 'setWebhook', { url: `${url.origin}/api/tg`, secret_token: env.WEBHOOK_SECRET, allowed_updates: ['message', 'callback_query'], drop_pending_updates: true });
  const cmds = await tg(env, 'setMyCommands', { commands: [{ command: 'id', description: 'Xem ID nhóm' }, { command: 'test', description: 'Gửi một đơn thử' }] });
  return json({ ok: me.ok && hook.ok, bot: me.result?.username, webhook: hook.description || hook.ok, commands: cmds.ok, chat_configured: !!env.TELEGRAM_CHAT_ID });
}

// ---------- Tiện ích ----------
async function tg(env, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return r.json().catch(() => ({ ok: false, description: 'bad_response' }));
}
function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
}
function cors(req, res) {
  const origin = req.headers.get('origin');
  const h = new Headers(res.headers);
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    h.set('access-control-allow-origin', origin);
    h.set('access-control-allow-methods', 'POST, OPTIONS');
    h.set('access-control-allow-headers', 'content-type');
    h.set('vary', 'origin');
  }
  return new Response(res.body, { status: res.status, headers: h });
}
function esc(s) { return String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); }
function haversine(a, b, c, d) {
  const R = 6371, r = x => x * Math.PI / 180;
  const h = Math.sin(r(c - a) / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(r(d - b) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
