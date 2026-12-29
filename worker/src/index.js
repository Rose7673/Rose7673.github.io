const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
});

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function cors(request, env) {
  const origin = request.headers.get('Origin');
  if (origin && origin !== env.ALLOWED_ORIGIN) return null;
  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  if (env.ALLOWED_ORIGIN) headers['Access-Control-Allow-Origin'] = env.ALLOWED_ORIGIN;
  return headers;
}

function validId(id) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id || '');
}

function secureEqual(left, right) {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  let difference = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    difference |= (a[i % (a.length || 1)] || 0) ^ (b[i % (b.length || 1)] || 0);
  }
  return difference === 0;
}

function cleanItems(value) {
  if (!Array.isArray(value) || value.length > 50) throw new HttpError(400, 'Cart must contain no more than 50 items.');
  return value.map((item) => {
    if (!item || typeof item !== 'object') throw new HttpError(400, 'Invalid cart item.');
    const qty = Number(item.qty);
    const price = Number(item.price);
    const name = String(item.name || '').trim();
    if (!name || name.length > 160 || !Number.isInteger(qty) || qty < 1 || qty > 99
      || !Number.isFinite(price) || price < 0 || price > 10000) throw new HttpError(400, 'Invalid cart item details.');
    return {
      name,
      qty,
      price: Math.round(price * 100) / 100,
      notes: String(item.notes || '').slice(0, 2000),
      size: String(item.size || '').slice(0, 80),
      color: String(item.color || '').slice(0, 80),
      rush: Boolean(item.rush),
    };
  });
}

async function bodyJson(request) {
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > 20000) throw new HttpError(413, 'Request is too large.');
  const value = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'Request body must be a JSON object.');
  return value;
}

async function requireAdmin(request, env) {
  const token = env.ADMIN_TOKEN;
  if (!token || request.headers.get('Authorization') !== `Bearer ${token}`) {
    throw new HttpError(401, 'Unauthorized.');
  }
}

async function createSquareLink(order, amountCents, env) {
  if (!env.SQUARE_ACCESS_TOKEN || !env.SQUARE_LOCATION_ID) {
    throw new HttpError(503, 'Square is not configured on the server.');
  }
  const base = env.SQUARE_ENVIRONMENT === 'sandbox'
    ? 'https://connect.squareupsandbox.com'
    : 'https://connect.squareup.com';
  const result = await fetch(`${base}/v2/online-checkout/payment-links`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.SQUARE_ACCESS_TOKEN}`,
      'Square-Version': '2025-01-23',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      idempotency_key: crypto.randomUUID(),
      quick_pay: {
        name: `Wild Moonrose order ${order.id.slice(0, 8)}`,
        price_money: { amount: amountCents, currency: 'USD' },
        location_id: env.SQUARE_LOCATION_ID,
      },
    }),
  });
  const data = await result.json();
  if (!result.ok || !data.payment_link?.url) throw new HttpError(502, data.errors?.[0]?.detail || 'Square could not create the payment link.');
  return { url: data.payment_link.url, squareOrderId: data.payment_link.order_id };
}

function venmoUrl(username, amountCents, orderId) {
  if (!/^[A-Za-z0-9_-]{1,60}$/.test(username || '')) return null;
  const query = new URLSearchParams({
    txn: 'pay',
    recipients: username,
    amount: (amountCents / 100).toFixed(2),
    note: `Wild Moonrose order ${orderId.slice(0, 8)}`,
  });
  return `https://venmo.com/?${query}`;
}

async function verifySquareSignature(request, rawBody, env) {
  const key = env.SQUARE_WEBHOOK_SIGNATURE_KEY;
  const signature = request.headers.get('x-square-hmacsha256-signature');
  if (!key || !signature || !env.SQUARE_WEBHOOK_NOTIFICATION_URL) return false;
  const cryptoKey = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const digest = await crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(env.SQUARE_WEBHOOK_NOTIFICATION_URL + rawBody));
  const expected = btoa(String.fromCharCode(...new Uint8Array(digest)));
  return secureEqual(expected, signature);
}

export default {
  async fetch(request, env) {
    const headers = cors(request, env);
    if (!headers) return json({ error: 'Origin is not allowed.' }, 403);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    const url = new URL(request.url);
    try {
      if (request.method === 'PUT' && /^\/api\/cart\/[^/]+$/.test(url.pathname)) {
        const id = decodeURIComponent(url.pathname.split('/').pop());
        if (!validId(id)) return json({ error: 'Invalid cart ID.' }, 400, headers);
        const payload = await bodyJson(request);
        const items = cleanItems(payload.items);
        await env.DB.prepare('INSERT INTO carts (id, items, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET items=excluded.items, updated_at=excluded.updated_at')
          .bind(id, JSON.stringify(items), new Date().toISOString()).run();
        return json({ saved: true }, 200, headers);
      }
      if (request.method === 'GET' && /^\/api\/cart\/[^/]+$/.test(url.pathname)) {
        const id = decodeURIComponent(url.pathname.split('/').pop());
        if (!validId(id)) return json({ error: 'Invalid cart ID.' }, 400, headers);
        const row = await env.DB.prepare('SELECT items FROM carts WHERE id = ?').bind(id).first();
        return json({ items: row ? JSON.parse(row.items) : [] }, 200, headers);
      }
      if (request.method === 'POST' && url.pathname === '/api/orders') {
        const payload = await bodyJson(request);
        if (!validId(payload.cartId)) return json({ error: 'Invalid cart ID.' }, 400, headers);
        const customer = String(payload.customer || '').trim();
        const email = String(payload.email || '').trim().toLowerCase();
        const delivery = String(payload.delivery || '');
        const address = String(payload.address || '').trim();
        const due = String(payload.due || '');
        if (!customer || customer.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
          return json({ error: 'Enter a valid name and email address.' }, 400, headers);
        }
        if (!['Jamestown pickup', 'Shipping'].includes(delivery) || (delivery === 'Shipping' && !address) || address.length > 1000) {
          return json({ error: 'Enter valid delivery details.' }, 400, headers);
        }
        const cart = await env.DB.prepare('SELECT items FROM carts WHERE id = ?').bind(payload.cartId).first();
        const items = cart ? cleanItems(JSON.parse(cart.items)) : [];
        if (!items.length) return json({ error: 'Your saved cart is empty.' }, 400, headers);
        const id = crypto.randomUUID();
        await env.DB.prepare('INSERT INTO orders (id, cart_id, customer, email, delivery, address, due, items, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .bind(id, payload.cartId, customer, email, delivery, address, due.slice(0, 10), JSON.stringify(items), new Date().toISOString()).run();
        return json({ id, status: 'needs_review' }, 201, headers);
      }
      if (request.method === 'GET' && url.pathname === '/api/admin/orders') {
        await requireAdmin(request, env);
        const result = await env.DB.prepare('SELECT id, customer, email, delivery, address, due, items, status, amount_cents, created_at FROM orders ORDER BY created_at DESC LIMIT 100').all();
        return json({ orders: (result.results || []).map((row) => ({ ...row, items: JSON.parse(row.items) })) }, 200, headers);
      }
      if (request.method === 'GET' && /^\/api\/orders\/[^/]+$/.test(url.pathname)) {
        const id = decodeURIComponent(url.pathname.split('/').pop());
        if (!validId(id)) return json({ error: 'Invalid order ID.' }, 400, headers);
        const row = await env.DB.prepare('SELECT status, amount_cents, square_url, venmo_url, items FROM orders WHERE id = ?').bind(id).first();
        if (!row) return json({ error: 'Order not found.' }, 404, headers);
        return json({ status: row.status, amountCents: row.amount_cents, squareUrl: row.square_url, venmoUrl: row.venmo_url, items: JSON.parse(row.items) }, 200, headers);
      }
      if (request.method === 'POST' && /^\/api\/admin\/orders\/[^/]+\/payment$/.test(url.pathname)) {
        await requireAdmin(request, env);
        const id = decodeURIComponent(url.pathname.split('/')[4]);
        if (!validId(id)) return json({ error: 'Invalid order ID.' }, 400, headers);
        const payload = await bodyJson(request);
        const amountCents = Number(payload.amountCents);
        if (!Number.isSafeInteger(amountCents) || amountCents < 100 || amountCents > 100000000) {
          return json({ error: 'Payment amount must be between $1.00 and $1,000,000.00.' }, 400, headers);
        }
        const order = await env.DB.prepare('SELECT id, items, status, amount_cents, square_url, venmo_url FROM orders WHERE id = ?').bind(id).first();
        if (!order) return json({ error: 'Order not found.' }, 404, headers);
        if (order.status === 'awaiting_payment') {
          return json({ id, amountCents: order.amount_cents, squareUrl: order.square_url, venmoUrl: order.venmo_url, items: JSON.parse(order.items) }, 200, headers);
        }
        if (order.status !== 'needs_review') return json({ error: 'Only orders awaiting review can be approved for payment.' }, 409, headers);
        const square = await createSquareLink(order, amountCents, env);
        const venmo = venmoUrl(env.VENMO_USERNAME, amountCents, id);
        await env.DB.prepare('UPDATE orders SET status = ?, amount_cents = ?, square_order_id = ?, square_url = ?, venmo_url = ? WHERE id = ?')
          .bind('awaiting_payment', amountCents, square.squareOrderId || null, square.url, venmo, id).run();
        return json({ id, amountCents, squareUrl: square.url, venmoUrl: venmo, items: JSON.parse(order.items) }, 200, headers);
      }
      if (request.method === 'POST' && url.pathname === '/api/webhooks/square') {
        const rawBody = await request.text();
        if (!await verifySquareSignature(request, rawBody, env)) return json({ error: 'Invalid webhook signature.' }, 401, headers);
        const event = JSON.parse(rawBody);
        const payment = event.data?.object?.payment;
        if (event.type === 'payment.updated' && payment?.status === 'COMPLETED' && payment.order_id) {
          await env.DB.prepare('UPDATE orders SET status = ? WHERE square_order_id = ?')
            .bind('paid', payment.order_id).run();
        }
        return json({ received: true }, 200, headers);
      }
      return json({ error: 'Not found.' }, 404, headers);
    } catch (error) {
      if (error instanceof Response) return error;
      if (error instanceof SyntaxError) return json({ error: 'Request must contain valid JSON.' }, 400, headers);
      if (error instanceof HttpError) return json({ error: error.message }, error.status, headers);
      console.error('Commerce request failed:', error);
      return json({ error: 'Request failed. Please try again.' }, 500, headers);
    }
  },
};
