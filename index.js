const express = require('express');
const cors = require('cors');
// const cookieParser = require('cookie-parser');
// const jwt = require('jsonwebtoken');
const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');
const dotenv = require('dotenv');
dotenv.config();

const app = express();
const port = process.env.PORT || 5000;

// Middleware
app.use(cors({
  origin: [
    'http://localhost:3000'
],
  credentials: true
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
    // Vercel-এ ডেপ্লয় করলে নিচের লাইনটি কমেন্ট আউট রাখাই ভালো
    await client.connect();

    const db = client.db("maikada-db");
    const usersCollection = db.collection("users");

    // API Routes এখানে লিখবেন
 

    console.log("MongoDB connected successfully!");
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