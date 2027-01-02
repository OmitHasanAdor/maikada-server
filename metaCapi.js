const crypto = require("crypto");

function sha256(value) {
  if (value == null) return undefined;
  const normalized = String(value).trim().toLowerCase();
  if (!normalized) return undefined;
  return crypto.createHash("sha256").update(normalized).digest("hex");
}

/** BD phone → digits with 880 country code (for Meta hashing) */
function normalizePhone(phone) {
  if (!phone) return undefined;
  let d = String(phone).replace(/\D/g, "");
  if (d.startsWith("880") && d.length >= 13) {
    // already 8801XXXXXXXXX
  } else if (d.startsWith("0") && d.length === 11) {
    d = "880" + d.slice(1);
  } else if (d.length === 10 && d.startsWith("1")) {
    d = "880" + d;
  }
  if (d.length < 12) return undefined;
  return d;
}

/**
 * Send Purchase to Meta Conversions API (Graph v26.0)
 */
async function sendMetaPurchase({
  orderId,
  value,
  currency = "BDT",
  items = [],
  customer = {},
  eventSourceUrl,
  clientIp,
  userAgent,
  fbp,
  fbc,
}) {
  const pixelId = process.env.META_PIXEL_ID;
  const token = process.env.META_CAPI_ACCESS_TOKEN;
  if (!pixelId || !token) {
    console.warn("Meta CAPI skipped: missing PIXEL_ID or TOKEN");
    return null;
  }

  if (!userAgent) {
    console.warn("Meta CAPI: missing client_user_agent for order", orderId);
  }

  const eventId = `purchase_${orderId}`;
  const eventTime = Math.floor(Date.now() / 1000);

  const name = String(customer.name || "").trim();
  const parts = name.split(/\s+/).filter(Boolean);

  const ph = sha256(normalizePhone(customer.phone));
  const fn = sha256(parts[0]);
  const ln = sha256(parts.length > 1 ? parts.slice(1).join(" ") : undefined);
  const country = sha256("bd");

  // Non-hashed: plain strings
  // Hashed CIP: arrays of strings (Meta CAPI standard)
  const user_data = {
    client_ip_address: clientIp || undefined,
    client_user_agent: userAgent || undefined,
    fbp: fbp || undefined,
    fbc: fbc || undefined,
  };

  if (ph) user_data.ph = [ph];
  if (fn) user_data.fn = [fn];
  if (ln) user_data.ln = [ln];
  if (country) user_data.country = [country];

  Object.keys(user_data).forEach((k) => {
    if (user_data[k] == null || user_data[k] === "") delete user_data[k];
  });

  const contents = (items || []).map((i) => ({
    id: String(i.productId || i.id || i.slug || ""),
    quantity: Number(i.qty) || 1,
    item_price: Number(i.price) || 0,
  }));

  const purchaseValue = Number(value);
  const body = {
    data: [
      {
        event_name: "Purchase",
        event_time: eventTime,
        event_id: eventId,
        event_source_url:
          eventSourceUrl || "https://www.maikada.shop/order-success",
        action_source: "website",
        user_data,
        custom_data: {
          currency: currency || "BDT",
          value: Number.isFinite(purchaseValue) ? purchaseValue : 0,
          content_type: "product",
          content_ids: contents.map((c) => c.id).filter(Boolean),
          contents,
          order_id: String(orderId),
        },
      },
    ],
  };

  if (process.env.META_CAPI_TEST_CODE) {
    body.test_event_code = process.env.META_CAPI_TEST_CODE;
  }

  const url = `https://graph.facebook.com/v26.0/${pixelId}/events?access_token=${encodeURIComponent(
    token
  )}`;

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error("Meta CAPI error:", json);
    return json;
  }
  console.log("Meta CAPI Purchase ok:", orderId, json);
  return json;
}

module.exports = { sendMetaPurchase, sha256, normalizePhone };