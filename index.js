const express = require('express');
const cors = require('cors');
// const cookieParser = require('cookie-parser');
// const jwt = require('jsonwebtoken');
const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');
const { sendMetaPurchase } = require("./metaCapi");
const dotenv = require('dotenv');
dotenv.config();

const app = express();
const port = process.env.PORT || 5000;

// Middleware
app.use(cors({
  origin: ["https://maikada.shop", "http://localhost:3000"],
  credentials: true,
}));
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

async function run() {
 try {
    await client.connect();
    const db = client.db("maikada-db");

    const productsCollection = db.collection("products");
    const categoriesCollection = db.collection("categories");
    const ordersCollection = db.collection("orders");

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
app.post("/orders", async (req, res) => {
  try {
    const count = await ordersCollection.countDocuments();
    const orderId = `MKD-${1001 + count}`;

    const order = {
      orderId,
      ...req.body,
      paymentMethod: "COD",
      status: "pending",
      createdAt: new Date(),
    };

    const result = await ordersCollection.insertOne(order);

    // Meta CAPI — non-blocking
    sendMetaPurchase({
      orderId,
      value: order.totalPrice ?? order.subtotal ?? 0,
      currency: "BDT",
      items: order.items || [],
      customer: order.customer || {},
      eventSourceUrl: "https://maikada.shop/order-success",
      clientIp:
        req.headers["x-forwarded-for"]?.split(",")[0]?.trim() ||
        req.socket?.remoteAddress,
      userAgent: req.headers["user-agent"],
    }).catch((err) => console.error("Meta CAPI:", err?.message || err));

    res.status(201).send({
      insertedId: result.insertedId,
      orderId,
      acknowledged: result.acknowledged,
    });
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

    // ========== ADMIN STATS (optional test) ==========
    app.get("/admin/stats", async (req, res) => {
      try {
        const totalProducts = await productsCollection.countDocuments();
        const totalOrders = await ordersCollection.countDocuments();
        const pendingOrders = await ordersCollection.countDocuments({
          status: "pending",
        });
        const lowStock = await productsCollection.countDocuments({
          stock: { $lte: 10 },
        });

        res.send({
          totalProducts,
          totalOrders,
          pendingOrders,
          lowStock,
        });
      } catch (error) {
        res.status(500).send({ message: error.message });
      }
    });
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