const crypto = require("crypto");

function sha256(value) {
  if (!value) return undefined;
  const normalized = String(value).trim().toLowerCase();
  if (!normalized) return undefined;
  return crypto.createHash("sha256").update(normalized).digest("hex");
}

/** BD phone → digits, optional 880 */
function normalizePhone(phone) {
  if (!phone) return undefined;
  let d = String(phone).replace(/\D/g, "");
  if (d.startsWith("0")) d = "880" + d.slice(1);
  if (d.length < 10) return undefined;
  return d;
}

/**
 * Send Purchase (and optional other events) to Meta CAPI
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
}) {
  const pixelId = process.env.META_PIXEL_ID;
  const token = process.env.META_CAPI_ACCESS_TOKEN;
  if (!pixelId || !token) {
    console.warn("Meta CAPI skipped: missing PIXEL_ID or TOKEN");
    return null;
  }

  const eventId = `purchase_${orderId}`;
  const eventTime = Math.floor(Date.now() / 1000);

  const user_data = {
    ph: sha256(normalizePhone(customer.phone)),
    fn: sha256(customer.name?.split?.(" ")?.[0] || customer.name),
    ln: sha256(
      customer.name?.split?.(" ")?.slice(1).join(" ") || undefined
    ),
    country: sha256("bd"),
    client_ip_address: clientIp || undefined,
    client_user_agent: userAgent || undefined,
  };

  // remove empty hashes
  Object.keys(user_data).forEach((k) => {
    if (user_data[k] == null) delete user_data[k];
  });

  const contents = (items || []).map((i) => ({
    id: String(i.productId || i.id || i.slug || ""),
    quantity: Number(i.qty) || 1,
    item_price: Number(i.price) || 0,
  }));

  const body = {
    data: [
      {
        event_name: "Purchase",
        event_time: eventTime,
        event_id: eventId,
        event_source_url: eventSourceUrl || "https://www.maikada.shop/checkout",
        action_source: "website",
        user_data,
        custom_data: {
          currency,
          value: Number(value) || 0,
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

  const url = `https://graph.facebook.com/v21.0/${pixelId}/events?access_token=${encodeURIComponent(token)}`;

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

module.exports = { sendMetaPurchase, sha256 };