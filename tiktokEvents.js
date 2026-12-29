const crypto = require("crypto");

function sha256(value) {
  if (!value) return undefined;
  const n = String(value).trim().toLowerCase();
  if (!n) return undefined;
  return crypto.createHash("sha256").update(n).digest("hex");
}

function normalizePhone(phone) {
  if (!phone) return undefined;
  let d = String(phone).replace(/\D/g, "");
  if (d.startsWith("0")) d = "880" + d.slice(1);
  if (d.length < 10) return undefined;
  return d;
}

/**
 * TikTok Events API — CompletePayment
 * Env: TIKTOK_PIXEL_ID, TIKTOK_ACCESS_TOKEN
 */
async function sendTikTokPurchase({
  orderId,
  value,
  currency = "BDT",
  items = [],
  customer = {},
  eventSourceUrl,
  clientIp,
  userAgent,
}) {
  const pixelId = process.env.TIKTOK_PIXEL_ID;
  const token = process.env.TIKTOK_ACCESS_TOKEN;
  if (!pixelId || !token) {
    console.warn("TikTok Events skipped: missing PIXEL or TOKEN");
    return null;
  }

  const eventId = `purchase_${orderId}`;
  const eventTime = Math.floor(Date.now() / 1000);
  const phone = normalizePhone(customer.phone);

  const body = {
    event_source: "web",
    event_source_id: pixelId,
    data: [
      {
        event: "CompletePayment",
        event_time: eventTime,
        event_id: eventId,
        user: {
          ...(phone ? { phone: sha256(phone) } : {}),
          ...(clientIp ? { ip: clientIp } : {}),
          ...(userAgent ? { user_agent: userAgent } : {}),
        },
        properties: {
          currency,
          value: Number(value) || 0,
          content_type: "product",
          contents: (items || []).map((i) => ({
            content_id: String(i.productId || i.id || i.slug || ""),
            content_type: "product",
            content_name: i.name || "",
            quantity: Number(i.qty) || 1,
            price: Number(i.price) || 0,
          })),
        },
        page: {
          url: eventSourceUrl || "https://www.maikada.shop/order-success",
        },
      },
    ],
  };

  const res = await fetch(
    "https://business-api.tiktok.com/open_api/v1.3/event/track/",
    {
      method: "POST",
      headers: {
        "Access-Token": token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    }
  );

  const json = await res.json().catch(() => ({}));
  if (!res.ok || (json.code != null && json.code !== 0)) {
    console.error("TikTok Events error:", json);
    return json;
  }
  console.log("TikTok CompletePayment ok:", orderId, json);
  return json;
}

module.exports = { sendTikTokPurchase };