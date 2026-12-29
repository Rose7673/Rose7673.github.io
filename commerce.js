(() => {
  const apiBase = String(window.WMS_API_BASE_URL || '').replace(/\/+$/, '');
  const configured = apiBase && !apiBase.includes('YOUR_ACCOUNT');
  const cartKey = 'wmsCartIdV1';
  const orderKey = 'wmsOrderIdV1';
  let cartId = localStorage.getItem(cartKey);
  if (!cartId) {
    cartId = crypto.randomUUID();
    localStorage.setItem(cartKey, cartId);
  }

  const api = async (path, options = {}) => {
    const response = await fetch(`${apiBase}${path}`, {
      ...options,
      headers: { 'Content-Type': 'application/json', ...options.headers },
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'The server could not complete this request.');
    return result;
  };

  const readBag = () => {
    try {
      const bag = JSON.parse(localStorage.getItem('wmsBag') || '[]');
      return Array.isArray(bag) ? bag : [];
    } catch {
      return [];
    }
  };

  let lastSaved = '';
  let ready = false;
  const attachedForms = new WeakSet();
  const pollingForms = new WeakSet();
  const saveCart = async () => {
    if (!configured || !ready) return;
    const items = readBag();
    const snapshot = JSON.stringify(items);
    if (snapshot === lastSaved) return;
    await api(`/api/cart/${encodeURIComponent(cartId)}`, {
      method: 'PUT',
      body: JSON.stringify({ items }),
    });
    lastSaved = snapshot;
  };

  const paintPayment = (status, data) => {
    const form = document.querySelector('main form');
    const output = form?.querySelector('[role=status]');
    if (!output) return;
    output.textContent = status === 'paid'
      ? 'Payment received. Thank you!'
      : `Payment requested: $${(data.amountCents / 100).toFixed(2)}.`;
    form.querySelectorAll('.commerce-payment-link').forEach((link) => link.remove());
    if (status === 'awaiting_payment' && data.squareUrl) {
      const square = document.createElement('a');
      square.className = 'cta commerce-payment-link';
      square.href = data.squareUrl;
      square.target = '_blank';
      square.rel = 'noopener noreferrer';
      square.textContent = 'Pay securely with Square (Apple Pay available when supported)';
      output.after(square);
    }
    if (status === 'awaiting_payment' && data.venmoUrl) {
      const venmo = document.createElement('a');
      venmo.className = 'cta commerce-payment-link';
      venmo.href = data.venmoUrl;
      venmo.target = '_blank';
      venmo.rel = 'noopener noreferrer';
      venmo.textContent = 'Open Venmo payment request';
      output.after(venmo);
    }
  };

  const refreshOrder = async () => {
    const id = localStorage.getItem(orderKey);
    if (!configured || !id || !document.querySelector('main form h3')?.textContent.startsWith('Checkout')) return;
    try {
      const data = await api(`/api/orders/${encodeURIComponent(id)}`);
      if (data.status === 'awaiting_payment' || data.status === 'paid') {
        paintPayment(data.status, data);
        if (data.items?.length) {
          localStorage.setItem('wmsBag', JSON.stringify(data.items));
          lastSaved = JSON.stringify(data.items);
        }
      }
    } catch (error) {
      console.error('Could not refresh payment status:', error);
    }
  };

  const startOrderPolling = (form) => {
    if (pollingForms.has(form)) return;
    pollingForms.add(form);
    const timer = setInterval(async () => {
      if (!document.body.contains(form)) {
        clearInterval(timer);
        return;
      }
      await refreshOrder();
    }, 5000);
  };

  const installCheckout = () => {
    const form = document.querySelector('main form');
    if (!form || attachedForms.has(form) || !form.querySelector('h3')?.textContent.startsWith('Checkout')) return;
    attachedForms.add(form);
    const formKey = `${form.elements.customer?.name}:${form.elements.email?.name}`;
    if (formKey === localStorage.getItem('wmsCheckoutFormKey')) {
      const currentOrder = localStorage.getItem(orderKey);
      if (currentOrder && configured) {
        form.querySelector('button').disabled = true;
        setTimeout(() => refreshOrder(), 0);
        startOrderPolling(form);
      }
    }
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      const output = form.querySelector('[role=status]');
      const button = form.querySelector('button[type=submit], button:not([type])');
      if (!configured) {
        output.textContent = 'Checkout is not connected yet. The studio has not received this order.';
        return;
      }
      button.disabled = true;
      output.textContent = 'Saving your order…';
      try {
        await saveCart();
        const values = Object.fromEntries(new FormData(form));
        const order = await api('/api/orders', {
          method: 'POST',
          body: JSON.stringify({ cartId, customer: values.customer, email: values.email, delivery: values.delivery, address: values.address || '', due: values.due || '' }),
        });
        localStorage.setItem(orderKey, order.id);
        localStorage.setItem('wmsCheckoutFormKey', formKey);
        output.textContent = 'Your order is saved. The studio will confirm the final price before payment.';
        button.disabled = true;
        startOrderPolling(form);
        await refreshOrder();
      } catch (error) {
        output.textContent = error.message;
        button.disabled = false;
      }
    }, true);
  };

  const boot = async () => {
    if (!configured) {
      installCheckout();
      return;
    }
    try {
      const localBag = readBag();
      const remote = await api(`/api/cart/${encodeURIComponent(cartId)}`);
      if (localBag.length) {
        ready = true;
        await saveCart();
      } else if (remote.items?.length) {
        localStorage.setItem('wmsBag', JSON.stringify(remote.items));
        lastSaved = JSON.stringify(remote.items);
        location.hash = location.hash || '#bag';
        window.dispatchEvent(new HashChangeEvent('hashchange'));
        ready = true;
      } else {
        lastSaved = JSON.stringify([]);
        ready = true;
      }
    } catch (error) {
      console.error('Could not load the saved cart:', error);
      ready = true;
    }
    installCheckout();
    refreshOrder();
    setInterval(() => {
      saveCart().catch((error) => console.error('Could not save the cart:', error));
      installCheckout();
    }, 1000);
    window.addEventListener('hashchange', () => {
      installCheckout();
      refreshOrder();
    });
  };

  boot();
})();
