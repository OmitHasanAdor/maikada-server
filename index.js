const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
dotenv.config();
const crypto = require("crypto");
// const cookieParser = require('cookie-parser');
// const jwt = require('jsonwebtoken');
const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');
const { createSteadfastOrder, getStatusByInvoice } = require("./steadfast");
const { sendMetaPurchase } = require("./metaCapi");
const { sendGa4Purchase } = require("./ga4Measurement");
const { sendTikTokPurchase } = require("./tiktokEvents");

const app = express();
const port = process.env.PORT || 5000;

// Middleware
app.use(
  cors({
    origin: [
      "https://www.maikada.shop",
      "https://maikada.shop",
      "http://localhost:3000",
    ],
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  })
);
app.use(express.json());
// app.use(cookieParser());

// MongoDB Connection
const uri = process.env.MONGO_DB_URI;
const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  }
});


function normalizePrivateKey(raw) {
  if (!raw) return "";

  let key = String(raw).trim();

  // remove wrapping quotes
  if (
    (key.startsWith('"') && key.endsWith('"')) ||
    (key.startsWith("'") && key.endsWith("'"))
  ) {
    key = key.slice(1, -1).trim();
  }

  // if whole JSON was pasted by mistake, extract private_key
  if (key.startsWith("{")) {
    try {
      const parsed = JSON.parse(key);
      if (parsed.private_key) key = parsed.private_key;
    } catch {
      /* ignore */
    }
  }

  // turn escaped newlines into real newlines
  key = key.replace(/\\n/g, "\n");

  // sometimes panels store real newlines already — fine
  // fix Windows \r
  key = key.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

  // ensure header/footer on own lines
  if (!key.includes("BEGIN")) {
    throw new Error("GOOGLE_PRIVATE_KEY missing BEGIN line");
  }

  return key;
}

async function decreaseStockForOrder(productsCollection, items) {
  if (!Array.isArray(items) || !items.length) return;

  for (const item of items) {
    const qty = Math.max(1, Number(item.qty) || 1);
    let product = null;

    if (item.productId && ObjectId.isValid(String(item.productId))) {
      product = await productsCollection.findOne({
        _id: new ObjectId(String(item.productId)),
      });
    }
    if (!product && item.slug) {
      product = await productsCollection.findOne({ slug: item.slug });
    }
    if (!product) {
      console.warn("Stock skip: product not found", item.productId, item.slug);
      continue;
    }

    // New schema: colors + inventory
    if (Array.isArray(product.colors) && product.colors.length) {
      const colorKey = String(item.color || "")
        .toLowerCase()
        .trim();
      const lengthKey = String(item.size || "").trim();
      const chestKey = String(item.chest || "").trim();

      const colors = product.colors.map((c) => {
        const nameEn = String(c.name?.en || "").toLowerCase();
        const code = String(c.code || "").toLowerCase();
        const matchColor =
          !colorKey ||
          code === colorKey ||
          nameEn === colorKey ||
          (nameEn && colorKey.includes(nameEn)) ||
          (nameEn && nameEn.includes(colorKey));

        if (!matchColor) return c;

        let inventory = Array.isArray(c.inventory)
          ? c.inventory.map((r) => ({ ...r }))
          : [];
        let decreased = false;

        // length + chest
        inventory = inventory.map((row) => {
          const len = String(row.length || "").trim();
          const body = String(row.bodySize || row.chest || "").trim();
          const sameLen = !lengthKey || len === lengthKey;
          const sameChest = !chestKey || body === chestKey;
          if (!decreased && sameLen && sameChest) {
            decreased = true;
            return {
              ...row,
              stock: Math.max(0, (Number(row.stock) || 0) - qty),
            };
          }
          return row;
        });

        // fallback: length only
        if (!decreased && lengthKey) {
          inventory = inventory.map((row) => {
            if (!decreased && String(row.length || "").trim() === lengthKey) {
              decreased = true;
              return {
                ...row,
                stock: Math.max(0, (Number(row.stock) || 0) - qty),
              };
            }
            return row;
          });
        }

        if (!decreased && inventory.length === 0) {
          return {
            ...c,
            stock: Math.max(0, (Number(c.stock) || 0) - qty),
          };
        }

        const colorStock = inventory.length
          ? inventory.reduce((s, r) => s + (Number(r.stock) || 0), 0)
          : Math.max(0, (Number(c.stock) || 0) - (decreased ? 0 : qty));

        return { ...c, inventory, stock: colorStock };
      });

      await productsCollection.updateOne(
        { _id: product._id },
        { $set: { colors, updatedAt: new Date() } }
      );
      continue;
    }

    // Legacy flat stock
    await productsCollection.updateOne(
      { _id: product._id },
      { $inc: { stock: -qty }, $set: { updatedAt: new Date() } }
    );
    await productsCollection.updateOne(
      { _id: product._id, stock: { $lt: 0 } },
      { $set: { stock: 0 } }
    );
  }
}



// ——— helpers ———
function getGoogleAccessToken() {
  // minimal JWT for service account → oauth2 token
  // requires: GA4_PROPERTY_ID, GOOGLE_CLIENT_EMAIL, GOOGLE_PRIVATE_KEY
}

async function getGoogleAccessTokenFromSA() {
  const email = process.env.GOOGLE_CLIENT_EMAIL;
  const key = normalizePrivateKey(process.env.GOOGLE_PRIVATE_KEY);
  if (!email || !key) return null;

  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(
    JSON.stringify({ alg: "RS256", typ: "JWT" })
  ).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      iss: email,
      scope: "https://www.googleapis.com/auth/analytics.readonly",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    })
  ).toString("base64url");

  const sign = crypto.createSign("RSA-SHA256");
  sign.update(`${header}.${payload}`);
  sign.end();
  const signature = sign.sign(key, "base64url");
  const jwt = `${header}.${payload}.${signature}`;

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
  });
  const data = await res.json();
  if (!data.access_token) {
    console.error("GA4 token error", data);
    return null;
  }
  return data.access_token;
}

async function run() {
  try {
    await client.connect();
    const db = client.db("maikada-db");

    const productsCollection = db.collection("products");
    const categoriesCollection = db.collection("categories");
    const ordersCollection = db.collection("orders");
    const promoCollection = db.collection("promo_codes");
    const reviewsCollection = db.collection("reviews");
    await ordersCollection.createIndex({ orderId: 1 }, { unique: true });
    const countersCollection = db.collection("counters");
    // const promoCollection = db.collection("promo_codes");

    console.log("MongoDB connected successfully!");

    // ========== HEALTH ==========
    // app.get("/", (req, res) => {
    //   res.send("Maikada server is running!");
    // });

    // ========== CATEGORIES ==========
    // GET all categories
    app.get("/categories", async (req, res) => {
      try {
        const result = await categoriesCollection
          .find({ isActive: true })
          .toArray();
        res.send(result);
      } catch (error) {
        res.status(500).send({ message: error.message });
      }
    });

    // GET single category by slug
    app.get("/categories/:slug", async (req, res) => {
      try {
        const result = await categoriesCollection.findOne({
          slug: req.params.slug,
        });
        if (!result) {
          return res.status(404).send({ message: "Category not found" });
        }
        res.send(result);
      } catch (error) {
        res.status(500).send({ message: error.message });
      }
    });

    // ========== PRODUCTS ==========
    // GET all products (filter, sort, search)
    // Query: ?category=hijab&featured=true&new=true&bestseller=true&search=rose&sort=price_asc|price_desc|newest
    app.get("/products", async (req, res) => {
      try {
        const {
          category,
          featured,
          new: isNew,
          bestseller,
          search,
          sort,
          minPrice,
          maxPrice,
        } = req.query;

        const filter = {};

        if (category) filter.category = category;
        if (featured === "true") filter.isFeatured = true;
        if (isNew === "true") filter.isNewArrival = true;
        if (bestseller === "true") filter.isBestSeller = true;

        if (search) {
          filter.$or = [
            { "name.en": { $regex: search, $options: "i" } },
            { "name.bn": { $regex: search, $options: "i" } },
            { slug: { $regex: search, $options: "i" } },
          ];
        }

        // Effective price: discount if > 0, else regular
        if (minPrice || maxPrice) {
          const min = minPrice ? Number(minPrice) : 0;
          const max = maxPrice ? Number(maxPrice) : Number.MAX_SAFE_INTEGER;

          filter.$expr = {
            $and: [
              {
                $gte: [
                  {
                    $cond: [
                      { $gt: [{ $ifNull: ["$discountPrice", 0] }, 0] },
                      "$discountPrice",
                      "$regularPrice",
                    ],
                  },
                  min,
                ],
              },
              {
                $lte: [
                  {
                    $cond: [
                      { $gt: [{ $ifNull: ["$discountPrice", 0] }, 0] },
                      "$discountPrice",
                      "$regularPrice",
                    ],
                  },
                  max,
                ],
              },
            ],
          };
        }

        let sortOption = { createdAt: -1 };
        if (sort === "price_asc") {
          sortOption = { regularPrice: 1 };
        } else if (sort === "price_desc") {
          sortOption = { regularPrice: -1 };
        } else if (sort === "newest") {
          sortOption = { createdAt: -1 };
        }

        const result = await productsCollection
          .find(filter)
          .sort(sortOption)
          .toArray();

        res.send(result);
      } catch (error) {
        res.status(500).send({ message: error.message });
      }
    });

    // GET featured products
    app.get("/products/featured", async (req, res) => {
      try {
        const result = await productsCollection
          .find({ isFeatured: true })
          .limit(8)
          .toArray();
        res.send(result);
      } catch (error) {
        res.status(500).send({ message: error.message });
      }
    });

    // GET new arrivals
    app.get("/products/new-arrivals", async (req, res) => {
      try {
        const result = await productsCollection
          .find({ isNewArrival: true })
          .sort({ createdAt: -1 })
          .limit(8)
          .toArray();
        res.send(result);
      } catch (error) {
        res.status(500).send({ message: error.message });
      }
    });

    // GET best sellers
    app.get("/products/best-sellers", async (req, res) => {
      try {
        const result = await productsCollection
          .find({ isBestSeller: true })
          .limit(8)
          .toArray();
        res.send(result);
      } catch (error) {
        res.status(500).send({ message: error.message });
      }
    });

    // GET single product by id or slug
    app.get("/products/:idOrSlug", async (req, res) => {
      try {
        const { idOrSlug } = req.params;
        let result = null;

        if (ObjectId.isValid(idOrSlug)) {
          result = await productsCollection.findOne({
            _id: new ObjectId(idOrSlug),
          });
        }

        if (!result) {
          result = await productsCollection.findOne({ slug: idOrSlug });
        }

        if (!result) {
          return res.status(404).send({ message: "Product not found" });
        }

        res.send(result);
      } catch (error) {
        res.status(500).send({ message: error.message });
      }
    });

    // POST create product (admin later)
    app.post("/products", async (req, res) => {
      try {
        const product = {
          ...req.body,
          createdAt: new Date(),
        };
        const result = await productsCollection.insertOne(product);
        res.status(201).send(result);
      } catch (error) {
        res.status(500).send({ message: error.message });
      }
    });

    // PATCH update product
    app.patch("/products/:id", async (req, res) => {
      try {
        const id = req.params.id;
        if (!ObjectId.isValid(id)) {
          return res.status(400).send({ message: "Invalid ID" });
        }
        const result = await productsCollection.updateOne(
          { _id: new ObjectId(id) },
          { $set: req.body }
        );
        res.send(result);
      } catch (error) {
        res.status(500).send({ message: error.message });
      }
    });

    // DELETE product
    app.delete("/products/:id", async (req, res) => {
      try {
        const id = req.params.id;
        if (!ObjectId.isValid(id)) {
          return res.status(400).send({ message: "Invalid ID" });
        }
        const result = await productsCollection.deleteOne({
          _id: new ObjectId(id),
        });
        res.send(result);
      } catch (error) {
        res.status(500).send({ message: error.message });
      }
    });

    // ========== ORDERS (COD) ==========
    // GET all orders
    app.get("/orders", async (req, res) => {
      try {
        const result = await ordersCollection
          .find()
          .sort({ createdAt: -1 })
          .toArray();
        res.send(result);
      } catch (error) {
        res.status(500).send({ message: error.message });
      }
    });

    // GET single order by orderId
    app.get("/orders/:orderId", async (req, res) => {
      try {
        const result = await ordersCollection.findOne({
          orderId: req.params.orderId,
        });
        if (!result) {
          return res.status(404).send({ message: "Order not found" });
        }
        res.send(result);
      } catch (error) {
        res.status(500).send({ message: error.message });
      }
    });

    // POST place order (guest COD)
async function getNextOrderId() {
  const res = await countersCollection.findOneAndUpdate(
    { _id: "orders" },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: "after" }
  );
  const seq = res?.value?.seq ?? res?.seq ?? 1;
  return `MKD-${1000 + seq}`;
}

// POST place order (guest COD)
app.post("/orders", async (req, res) => {
  try {
    const clientIp =
      (req.headers["x-forwarded-for"] || "")
        .toString()
        .split(",")[0]
        .trim() ||
      req.socket?.remoteAddress ||
      "";

    const maxPerDay = Number(process.env.ORDER_IP_MAX_PER_DAY) || 1;
    if (clientIp && maxPerDay > 0) {
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const recent = await ordersCollection.countDocuments({
        clientIp,
        createdAt: { $gte: since },
      });
      if (recent >= maxPerDay) {
        return res.status(429).send({
          message:
            "Too many orders from this network. Please try again later or contact support.",
        });
      }
    }

    const {
      orderId: _ignoredOrderId,
      paymentMethod: _ignoredPm,
      status: _ignoredStatus,
      courier: _ignoredCourier,
      createdAt: _ignoredCreatedAt,
      ...safeBody
    } = req.body || {};

    let result;
    let orderId;
    let order;

    for (let attempt = 0; attempt < 3; attempt++) {
      orderId = await getNextOrderId();
      order = {
        ...safeBody,
        orderId,
        paymentMethod: "COD",
        status: "pending",
        clientIp,
        userAgent: req.headers["user-agent"] || "",
        courier: null,
        createdAt: new Date(),
      };

      try {
        result = await ordersCollection.insertOne(order);
        break;
      } catch (err) {
        if (err?.code === 11000 && attempt < 2) continue;
        throw err;
      }
    }

    if (!result) {
      return res.status(500).send({ message: "Could not create order" });
    }

    // Stock ONLY after successful order (not on add-to-cart)
    try {
      await decreaseStockForOrder(productsCollection, order.items || []);
    } catch (e) {
      console.error("Stock decrease error:", e.message);
    }

    const value = order.totalPrice ?? order.subtotal ?? 0;
    const items = order.items || [];
    const customer = order.customer || {};
    const userAgent = req.headers["user-agent"];
    const eventSourceUrl = "https://www.maikada.shop/order-success";

   sendMetaPurchase({
  orderId,
  value,
  currency: "BDT",
  items,
  customer,
  eventSourceUrl,
  clientIp,
  userAgent,
  fbp: order.fbp || safeBody.fbp,
  fbc: order.fbc || safeBody.fbc,
}).catch((err) => console.error("Meta CAPI:", err?.message || err));

    sendGa4Purchase({
      orderId,
      value,
      currency: "BDT",
      items,
    }).catch((err) => console.error("GA4 MP:", err?.message || err));

    sendTikTokPurchase({
      orderId,
      value,
      currency: "BDT",
      items,
      customer,
      eventSourceUrl,
      clientIp,
      userAgent,
    }).catch((err) => console.error("TikTok:", err?.message || err));

    res.status(201).send({
      insertedId: result.insertedId,
      orderId,
      acknowledged: result.acknowledged,
    });
  } catch (error) {
    if (error?.code === 11000) {
      return res
        .status(409)
        .send({ message: "Duplicate orderId, please retry." });
    }
    res.status(500).send({ message: error.message });
  }
});


// Send order to Steadfast (admin)
app.post("/orders/:orderId/courier", async (req, res) => {
  try {
    const order = await ordersCollection.findOne({
      orderId: req.params.orderId,
    });
    if (!order) {
      return res.status(404).send({ message: "Order not found" });
    }
    if (order.courier?.consignment_id || order.courier?.tracking_code) {
      return res.status(400).send({
        message: "Already sent to courier",
        courier: order.courier,
      });
    }

    const sf = await createSteadfastOrder(order);

    const courier = {
      provider: "steadfast",
      consignment_id: sf.consignment_id,
      tracking_code: sf.tracking_code,
      invoice: sf.invoice,
      sentAt: new Date(),
    };

    await ordersCollection.updateOne(
      { orderId: order.orderId },
      {
        $set: {
          courier,
          // optional: auto mark confirmed when pushed
          status:
            order.status === "pending" ? "confirmed" : order.status,
        },
      }
    );

    res.send({ ok: true, courier });
  } catch (error) {
    res.status(500).send({ message: error.message });
  }
});

// Optional: refresh tracking from Steadfast
app.get("/orders/:orderId/courier-status", async (req, res) => {
  try {
    const order = await ordersCollection.findOne({
      orderId: req.params.orderId,
    });
    if (!order) {
      return res.status(404).send({ message: "Order not found" });
    }
    const data = await getStatusByInvoice(order.orderId);
    res.send(data);
  } catch (error) {
    res.status(500).send({ message: error.message });
  }
});

    // PATCH order status
    app.patch("/orders/:orderId/status", async (req, res) => {
      try {
        const { status } = req.body;
        const allowed = [
          "pending",
          "confirmed",
          "shipped",
          "delivered",
          "cancelled",
        ];
        if (!allowed.includes(status)) {
          return res.status(400).send({ message: "Invalid status" });
        }
        const result = await ordersCollection.updateOne(
          { orderId: req.params.orderId },
          { $set: { status } }
        );
        res.send(result);
      } catch (error) {
        res.status(500).send({ message: error.message });
      }
    });


    app.delete("/orders/:orderId", async (req, res) => {
      try {
        const result = await ordersCollection.deleteOne({
          orderId: req.params.orderId,
        });
        if (result.deletedCount === 0) {
          return res.status(404).send({ message: "Order not found" });
        }
        res.send(result);
      } catch (error) {
        res.status(500).send({ message: error.message });
      }
    });

    app.patch("/orders/:orderId", async (req, res) => {
  try {
    const orderId = req.params.orderId;
    const body = req.body || {};

    const existing = await ordersCollection.findOne({ orderId });
    if (!existing) {
      return res.status(404).send({ message: "Order not found" });
    }

    // client must not change these via this route
    const {
      orderId: _o,
      createdAt: _c,
      clientIp: _ip,
      courier: _courier,
      paymentMethod: _pm,
      ...rest
    } = body;

    const $set = { ...rest, updatedAt: new Date() };

    // keep courier object unless explicitly sent as null (rare)
    if (body.courier === undefined) {
      delete $set.courier;
    }

    const result = await ordersCollection.updateOne(
      { orderId },
      { $set }
    );

    const updated = await ordersCollection.findOne({ orderId });
    res.send({ ...result, order: updated });
  } catch (error) {
    res.status(500).send({ message: error.message });
  }
});


app.get("/admin/stats", async (req, res) => {
  try {
    const byStatus = (s) =>
      ordersCollection.countDocuments({
        status: { $regex: new RegExp(`^${s}$`, "i") },
      });

    const [
      totalProducts,
      totalOrders,
      pendingOrders,
      confirmedOrders,
      shippedOrders,
      deliveredOrders,
      cancelledOrders,
      lowStock,
    ] = await Promise.all([
      productsCollection.countDocuments(),
      ordersCollection.countDocuments(),
      byStatus("pending"),
      byStatus("confirmed"),
      byStatus("shipped"),
      byStatus("delivered"),
      byStatus("cancelled"),
      productsCollection.countDocuments({
        $or: [{ stock: { $lte: 10 } }, { "colors.stock": { $lte: 10 } }],
      }),
    ]);

    res.send({
      totalProducts,
      totalOrders,
      pendingOrders,
      confirmedOrders,
      shippedOrders,
      deliveredOrders,
      cancelledOrders,
      lowStock,
    });
  } catch (error) {
    res.status(500).send({ message: error.message });
  }
});


    // ========== ADMIN STATS (optional test) ==========

    // collection


    // POST /promo/validate
    app.post("/promo/validate", async (req, res) => {
      try {
        const code = String(req.body.code || "")
          .trim()
          .toUpperCase();
        const subtotal = Number(req.body.subtotal) || 0;

        if (!code) {
          return res.status(400).send({ message: "Code required" });
        }

        const promo = await promoCollection.findOne({
          code,
          isActive: true,
        });

        if (!promo) {
          return res.status(404).send({ message: "Invalid promo code" });
        }

        if (promo.expiresAt && new Date(promo.expiresAt) < new Date()) {
          return res.status(400).send({ message: "Promo expired" });
        }

        const minOrder = Number(promo.minOrder) || 0;
        if (subtotal < minOrder) {
          return res.status(400).send({
            message: `Minimum order ৳${minOrder}`,
            minOrder,
          });
        }

        let discount = 0;
        if (promo.type === "percent") {
          discount = Math.round((subtotal * Number(promo.value)) / 100);
          if (promo.maxDiscount > 0) {
            discount = Math.min(discount, Number(promo.maxDiscount));
          }
        } else {
          // fixed
          discount = Math.min(Number(promo.value) || 0, subtotal);
        }

        res.send({
          code: promo.code,
          type: promo.type,
          value: promo.value,
          discount,
          label: promo.label || promo.code,
        });
      } catch (e) {
        res.status(500).send({ message: e.message });
      }
    });

    // ——— PUBLIC: reviews for a product ———
    app.get("/reviews", async (req, res) => {
      try {
        const { productSlug, productId } = req.query;
        const q = { isApproved: true };
        if (productSlug) q.productSlug = productSlug;
        else if (productId) q.productId = productId;
        else return res.status(400).send({ message: "productSlug required" });

        const result = await reviewsCollection
          .find(q)
          .sort({ sortOrder: 1, createdAt: -1 })
          .toArray();
        res.send(result);
      } catch (e) {
        res.status(500).send({ message: e.message });
      }
    });

    // ——— ADMIN: all reviews ———
    app.get("/admin/reviews", async (req, res) => {
      try {
        const result = await reviewsCollection
          .find()
          .sort({ createdAt: -1 })
          .toArray();
        res.send(result);
      } catch (e) {
        res.status(500).send({ message: e.message });
      }
    });

    app.post("/admin/reviews", async (req, res) => {
      try {
        const body = req.body || {};
        const doc = {
          productId: body.productId || "",
          productSlug: body.productSlug || "",
          productName: body.productName || "",
          customerName: body.customerName || "Customer",
          rating: Math.min(5, Math.max(1, Number(body.rating) || 5)),
          text: body.text || "",
          images: Array.isArray(body.images) ? body.images : [],
          isApproved: body.isApproved !== false,
          sortOrder: Number(body.sortOrder) || 0,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        const r = await reviewsCollection.insertOne(doc);
        res.status(201).send({ ...doc, _id: r.insertedId });
      } catch (e) {
        res.status(500).send({ message: e.message });
      }
    });

    app.patch("/admin/reviews/:id", async (req, res) => {
      try {
        const id = req.params.id;
        if (!ObjectId.isValid(id)) {
          return res.status(400).send({ message: "Invalid ID" });
        }
        const { _id, createdAt, ...rest } = req.body || {};
        const r = await reviewsCollection.updateOne(
          { _id: new ObjectId(id) },
          { $set: { ...rest, updatedAt: new Date() } }
        );
        res.send(r);
      } catch (e) {
        res.status(500).send({ message: e.message });
      }
    });

    app.delete("/admin/reviews/:id", async (req, res) => {
      try {
        const id = req.params.id;
        if (!ObjectId.isValid(id)) {
          return res.status(400).send({ message: "Invalid ID" });
        }
        const r = await reviewsCollection.deleteOne({ _id: new ObjectId(id) });
        res.send(r);
      } catch (e) {
        res.status(500).send({ message: e.message });
      }
    });

    // ——— PROMO (validate already থাকলে skip) ———
    app.get("/admin/promos", async (req, res) => {
      try {
        const result = await promoCollection.find().sort({ createdAt: -1 }).toArray();
        res.send(result);
      } catch (e) {
        res.status(500).send({ message: e.message });
      }
    });

    app.post("/admin/promos", async (req, res) => {
      try {
        const body = req.body || {};
        const code = String(body.code || "").trim().toUpperCase();
        if (!code) return res.status(400).send({ message: "Code required" });

        const doc = {
          code,
          type: body.type === "percent" ? "percent" : "fixed",
          value: Number(body.value) || 0,
          minOrder: Number(body.minOrder) || 0,
          maxDiscount: Number(body.maxDiscount) || 0,
          isActive: body.isActive !== false,
          expiresAt: body.expiresAt ? new Date(body.expiresAt) : null,
          label: body.label || code,
          createdAt: new Date(),
        };
        const r = await promoCollection.insertOne(doc);
        res.status(201).send({ ...doc, _id: r.insertedId });
      } catch (e) {
        res.status(500).send({ message: e.message });
      }
    });

    app.patch("/admin/promos/:id", async (req, res) => {
      try {
        const id = req.params.id;
        if (!ObjectId.isValid(id)) {
          return res.status(400).send({ message: "Invalid ID" });
        }
        const body = { ...(req.body || {}) };
        if (body.code) body.code = String(body.code).trim().toUpperCase();
        if (body.expiresAt) body.expiresAt = new Date(body.expiresAt);
        delete body._id;
        const r = await promoCollection.updateOne(
          { _id: new ObjectId(id) },
          { $set: body }
        );
        res.send(r);
      } catch (e) {
        res.status(500).send({ message: e.message });
      }
    });

    app.delete("/admin/promos/:id", async (req, res) => {
      try {
        const id = req.params.id;
        if (!ObjectId.isValid(id)) {
          return res.status(400).send({ message: "Invalid ID" });
        }
        const r = await promoCollection.deleteOne({ _id: new ObjectId(id) });
        res.send(r);
      } catch (e) {
        res.status(500).send({ message: e.message });
      }
    });



    // admin marketting stats

  app.get("/admin/marketing-status", (req, res) => {
  res.send({
    capiConfigured: Boolean(
      process.env.META_CAPI_ACCESS_TOKEN && process.env.META_PIXEL_ID
    ),
    metaAdsConfigured: Boolean(
      process.env.META_AD_ACCOUNT_ID && process.env.META_ADS_READ_TOKEN
    ),
    ga4Configured: Boolean(
      process.env.GA4_PROPERTY_ID &&
        process.env.GOOGLE_CLIENT_EMAIL &&
        process.env.GOOGLE_PRIVATE_KEY
    ),
    tiktokConfigured: Boolean(
      process.env.TIKTOK_PIXEL_ID && process.env.TIKTOK_ACCESS_TOKEN
    ),
    tiktokPixelId: process.env.TIKTOK_PIXEL_ID || null,
    pixelId: process.env.META_PIXEL_ID || null,
  });
});

    // Meta Ads insights (last 7 days)
    // Meta Ads insights
    app.get("/admin/marketing/meta-insights", async (req, res) => {
      try {
        const act = process.env.META_AD_ACCOUNT_ID;
        const token =
          process.env.META_ADS_READ_TOKEN || process.env.META_CAPI_ACCESS_TOKEN;
        if (!act || !token) {
          return res.status(503).send({
            message: "Meta Ads not configured",
            configured: false,
          });
        }

        const range = req.query.range === "30" ? "last_30d" : "last_7d";
        const fields = [
          "campaign_name",
          "spend",
          "impressions",
          "clicks",
          "cpc",
          "ctr",
          "actions",
          "cost_per_action_type",
        ].join(",");

        const url =
          `https://graph.facebook.com/v21.0/${act}/insights` +
          `?level=campaign&date_preset=${range}&fields=${fields}` +
          `&access_token=${encodeURIComponent(token)}`;

        const r = await fetch(url);
        const data = await r.json();
        if (data.error) {
          return res.status(400).send({
            configured: true,
            error: data.error.message,
            data: [],
            range: range === "last_30d" ? 30 : 7,
          });
        }
        res.send({
          configured: true,
          data: data.data || [],
          range: range === "last_30d" ? 30 : 7,
        });
      } catch (e) {
        res.status(500).send({ message: e.message });
      }
    });

    // GA4 overview
    app.get("/admin/marketing/ga4-overview", async (req, res) => {
      try {
        const propertyId = process.env.GA4_PROPERTY_ID;
        if (
          !propertyId ||
          !process.env.GOOGLE_CLIENT_EMAIL ||
          !process.env.GOOGLE_PRIVATE_KEY
        ) {
          return res.status(503).send({
            configured: false,
            message: "GA4 API not configured",
          });
        }

        const days = req.query.range === "30" ? 30 : 7;
        const accessToken = await getGoogleAccessTokenFromSA();
        if (!accessToken) {
          return res.status(500).send({
            configured: true,
            message: "Failed to get Google access token",
          });
        }

        const body = {
          dateRanges: [
            {
              startDate: days === 30 ? "30daysAgo" : "7daysAgo",
              endDate: "today",
            },
          ],
          metrics: [
            { name: "activeUsers" },
            { name: "sessions" },
            { name: "screenPageViews" },
            { name: "ecommercePurchases" },
            { name: "purchaseRevenue" },
            { name: "addToCarts" },
          ],
        };

        const r = await fetch(
          `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${accessToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(body),
          }
        );
        const data = await r.json();
        if (data.error) {
          return res.status(400).send({
            configured: true,
            error: data.error.message,
            range: days,
          });
        }

        const values = data.rows?.[0]?.metricValues || [];
        const names = [
          "activeUsers",
          "sessions",
          "screenPageViews",
          "ecommercePurchases",
          "purchaseRevenue",
          "addToCarts",
        ];
        const overview = {};
        names.forEach((n, i) => {
          overview[n] = values[i]?.value ?? "0";
        });

        res.send({ configured: true, overview, range: days });
      } catch (e) {
        res.status(500).send({ message: e.message });
      }
    });


    // admin accounts


    //     app.get("/admin/marketing-status", (req, res) => {
    //   res.send({
    //     capiConfigured: Boolean(
    //       process.env.META_CAPI_ACCESS_TOKEN && process.env.META_PIXEL_ID
    //     ),
    //     pixelId: process.env.META_PIXEL_ID || null,
    //   });
    // });

  } catch (error) {
    console.error("Database connection error:", error);
  }
}

run().catch(console.dir);

app.get('/', (req, res) => {
  res.send('Server is running!');
});

app.listen(port, () => {
  console.log(`Server is running on port ${port}`);
});