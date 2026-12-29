const BASE =
  process.env.STEADFAST_BASE_URL || "https://portal.packzy.com/api/v1";

function headers() {
  return {
    "Api-Key": process.env.STEADFAST_API_KEY || "",
    "Secret-Key": process.env.STEADFAST_SECRET_KEY || "",
    "Content-Type": "application/json",
  };
}

/** BD phone → 11 digits starting with 01 */
function normalizePhone(phone) {
  let p = String(phone || "").replace(/\D/g, "");
  if (p.startsWith("880") && p.length >= 13) p = p.slice(2);
  if (p.length === 10 && p.startsWith("1")) p = "0" + p;
  return p;
}

function itemDescription(items = []) {
  return items
    .slice(0, 8)
    .map((i) => {
      const name = i.name || i.productName || "Item";
      const meta = [i.color, i.size, i.chest, i.withHijab ? "hijab" : null]
        .filter(Boolean)
        .join("/");
      return `${name}${meta ? ` (${meta})` : ""} x${i.qty || 1}`;
    })
    .join("; ")
    .slice(0, 200);
}

/**
 * Create consignment on Steadfast
 * @returns { consignment_id, tracking_code, invoice, raw }
 */
async function createSteadfastOrder(order) {
  if (!process.env.STEADFAST_API_KEY || !process.env.STEADFAST_SECRET_KEY) {
    throw new Error("Steadfast API keys not configured");
  }

  const customer = order.customer || {};
  const phone = normalizePhone(customer.phone);
  if (phone.length !== 11) {
    throw new Error("Phone must be 11 digits (01XXXXXXXXX)");
  }

  const body = {
    invoice: String(order.orderId),
    recipient_name: String(customer.name || "Customer").slice(0, 100),
    recipient_phone: phone,
    recipient_address: String(customer.address || "").slice(0, 250),
    cod_amount: Number(order.totalPrice ?? order.grandTotal ?? 0) || 0,
    note: String(customer.note || order.note || "").slice(0, 200),
    item_description: itemDescription(order.items || []),
  };

  const res = await fetch(`${BASE}/create_order`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify(body),
  });

  const data = await res.json().catch(() => ({}));

  if (!res.ok || (data.status && data.status !== 200)) {
    const msg =
      data.message ||
      data.error ||
      `Steadfast error (${res.status})`;
    throw new Error(msg);
  }

  const c = data.consignment || data;
  return {
    consignment_id: c.consignment_id || c.id,
    tracking_code: c.tracking_code || c.trackingCode,
    invoice: c.invoice || order.orderId,
    raw: data,
  };
}

async function getStatusByInvoice(invoice) {
  const res = await fetch(
    `${BASE}/status_by_invoice/${encodeURIComponent(invoice)}`,
    { headers: headers() }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || "Status fetch failed");
  return data;
}

module.exports = {
  createSteadfastOrder,
  getStatusByInvoice,
  normalizePhone,
};