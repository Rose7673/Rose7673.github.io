# Commerce backend setup

The site is hosted on GitHub Pages, so the API runs separately as a Cloudflare Worker with D1. The Worker stores carts and order requests. Because made-to-order prices are confirmed by the studio, a customer cannot set a charge amount: the studio approves the amount first, then the Worker creates a Square-hosted payment link. Square-hosted checkout can offer Apple Pay when the Square account, device, and browser support it. Venmo is a payment-request link; the studio must verify Venmo payments manually.

## Deploy the Worker

1. Install Wrangler and authenticate with the Cloudflare account that will host the backend.
2. From `worker/`, run `npx wrangler d1 create wild-moonrose-commerce`, then put the returned database ID in `wrangler.toml`.
3. Run `npx wrangler d1 migrations apply wild-moonrose-commerce --remote`.
4. Set secrets (never commit these values):

   ```sh
   npx wrangler secret put ADMIN_TOKEN
   npx wrangler secret put SQUARE_ACCESS_TOKEN
   npx wrangler secret put SQUARE_LOCATION_ID
   npx wrangler secret put VENMO_USERNAME
   npx wrangler secret put SQUARE_WEBHOOK_SIGNATURE_KEY
   npx wrangler secret put SQUARE_WEBHOOK_NOTIFICATION_URL
   ```

   `SQUARE_WEBHOOK_NOTIFICATION_URL` must be the exact deployed URL configured in Square. Use a Square sandbox access token and set `SQUARE_ENVIRONMENT = "sandbox"` in `wrangler.toml` to test payments.
5. Deploy with `npx wrangler deploy`.
6. Put the deployed Worker URL in `commerce-config.js` as `window.WMS_API_BASE_URL`. Set `ALLOWED_ORIGIN` to the exact public website origin in `worker/wrangler.toml`, then redeploy the Worker after changing it.
7. In Square Developer Dashboard, subscribe the Worker URL `/api/webhooks/square` to `payment.updated`. Square signatures are verified before an order is marked paid.

## Studio payment approval

Orders remain `needs_review` until the studio reviews the request and chooses the final amount. List the latest 100 requests using the private admin endpoint:

```sh
curl "$WORKER_URL/api/admin/orders" \
  -H "Authorization: Bearer $ADMIN_TOKEN"
```

Use the returned order ID and confirmed price to create Square checkout and a Venmo payment-request link:

```sh
curl -X POST "$WORKER_URL/api/admin/orders/$ORDER_ID/payment" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"amountCents":12500}'
```

The customer checkout page checks for the approved payment links while the checkout page is open. Do not expose `ADMIN_TOKEN` in site JavaScript or send it to customers. The Venmo URL is not proof of payment; verify it in the Venmo business account before fulfilling an order.

## Data and privacy

The backend stores the cart, customer name/email, delivery details, and order status in D1. A saved cart is associated with a random ID in that browser's local storage; cross-device carts and customer accounts are not included. It does not collect or store card details. D1 retention, access, and backups should follow the studio's privacy and recordkeeping requirements.
