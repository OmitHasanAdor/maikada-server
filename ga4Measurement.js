/**
 * GA4 Measurement Protocol — server Purchase
 * Env: GA4_MEASUREMENT_ID, GA4_API_SECRET
 */
async function sendGa4Purchase({
  orderId,
  value,
  currency = "BDT",
  items = [],
  clientId,
}) {
  const measurementId = process.env.GA4_MEASUREMENT_ID;
  const apiSecret = process.env.GA4_API_SECRET;
  if (!measurementId || !apiSecret) {
    console.warn("GA4 MP skipped: missing GA4_MEASUREMENT_ID or GA4_API_SECRET");
    return null;
  }

  const cid =
    clientId ||
    `server.${String(orderId || Date.now()).replace(/[^a-zA-Z0-9.-]/g, "")}`;

  const body = {
    client_id: cid,
    events: [
      {
        name: "purchase",
        params: {
          transaction_id: String(orderId),
          value: Number(value) || 0,
          currency,
          engagement_time_msec: 1,
          items: (items || []).map((i) => ({
            item_id: String(i.productId || i.id || i.slug || ""),
            item_name: i.name || "",
            quantity: Number(i.qty) || 1,
            price: Number(i.price) || 0,
          })),
        },
      },
    ],
  };

  const url = `https://www.google-analytics.com/mp/collect?measurement_id=${encodeURIComponent(
    measurementId
  )}&api_secret=${encodeURIComponent(apiSecret)}`;

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    console.error("GA4 MP error:", res.status, text);
    return { ok: false, status: res.status };
  }
  console.log("GA4 MP Purchase ok:", orderId);
  return { ok: true };
}

module.exports = { sendGa4Purchase };