// Pharmly backend - consolidated, refactored server.js
// Keeps the existing API paths and MongoDB collection/model names.
// Required environment variables: MONGO_URI, JWT_SECRET, PORT (optional)

require("dotenv").config();

const express = require("express");
const cors = require("cors");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcrypt");
const stringSimilarity = require("string-similarity");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const pdf = require("pdf-poppler");
const Tesseract = require("tesseract.js");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
app.use(cors());
app.use(express.json());

const SECRET = process.env.JWT_SECRET;
const MONGO_URI = process.env.MONGO_URI;
const PORT = process.env.PORT || 5000;

if (!SECRET) throw new Error("JWT_SECRET is missing from backend/.env");
if (!MONGO_URI) throw new Error("MONGO_URI is missing from backend/.env");

// ---------------- DATABASE ----------------
mongoose.connect(MONGO_URI)
  .then(() => console.log("MongoDB Connected Successfully"))
  .catch((error) => {
    console.error("MongoDB Connection Error:", error);
    process.exit(1);
  });

// ---------------- SOCKET.IO ----------------
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });
io.on("connection", (socket) => {
  console.log("User connected:", socket.id);
});

// ---------------- UPLOAD CONFIGURATION ----------------
const uploadRoot = path.join(__dirname, "uploads");
const medicineImagesPath = path.join(uploadRoot, "medicines-images");
fs.mkdirSync(uploadRoot, { recursive: true });
fs.mkdirSync(medicineImagesPath, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadRoot),
  filename: (_req, file, cb) => {
    const safeExtension = path.extname(file.originalname).toLowerCase();
    cb(null, `${Date.now()}-${crypto.randomUUID()}${safeExtension}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = [".pdf", ".png", ".jpg", ".jpeg"];
    const extension = path.extname(file.originalname).toLowerCase();
    if (!allowed.includes(extension)) {
      return cb(new Error("Only PDF, PNG and JPG prescription files are allowed"));
    }
    cb(null, true);
  },
});

app.use("/images", express.static(medicineImagesPath));
app.use("/uploads", express.static(uploadRoot));

// ---------------- MONGOOSE MODELS ----------------
// Schema fields and model names are retained for compatibility with existing data.
const medicineMasterSchema = new mongoose.Schema({
  name: { type: String, unique: true },
  description: String,
  image: String,
});
const MedicineMaster = mongoose.models.MedicineMaster || mongoose.model("MedicineMaster", medicineMasterSchema);

const userSchema = new mongoose.Schema({
  email: String,
  password: String,
  role: String,
  name: String,
  location: {
    city: String,
    state: String,
    address: String,
    coordinates: { lat: Number, lng: Number },
  },
});
const User = mongoose.models.User || mongoose.model("User", userSchema);

const medicineSchema = new mongoose.Schema({
  name: String,
  price: Number,
  stock: Number,
  pharmacyId: String,
  pharmacyName: String,
  location: {
    city: String,
    state: String,
    address: String,
    coordinates: { lat: Number, lng: Number },
  },
  description: String,
  image: String,
});
const Medicine = mongoose.models.Medicine || mongoose.model("Medicine", medicineSchema);

const orderSchema = new mongoose.Schema({
  userId: String,
  pharmacyId: String,
  pharmacyName: String,
  items: [{
    medicineId: String,
    name: String,
    price: Number,
    quantity: Number,
  }],
  totalAmount: Number,
  status: { type: String, default: "Pending" },
  city: String,
  state: String,
  createdAt: { type: Date, default: Date.now },
});
const Order = mongoose.models.Order || mongoose.model("Order", orderSchema);

const prescriptionSchema = new mongoose.Schema({
  userId: String,
  file: String,
  extractedMedicines: [String],
  createdAt: { type: Date, default: Date.now },
});
const Prescription = mongoose.models.Prescription || mongoose.model("Prescription", prescriptionSchema);

const cartSchema = new mongoose.Schema({
  userId: String,
  pharmacyId: String,
  pharmacyName: String,
  items: [{
    medicineId: String,
    name: String,
    price: Number,
    quantity: Number,
    pharmacyId: String,
    pharmacyName: String,
  }],
  updatedAt: { type: Date, default: Date.now },
});
const Cart = mongoose.models.Cart || mongoose.model("Cart", cartSchema);

// ---------------- AUTHENTICATION MIDDLEWARE ----------------
const verifyToken = (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ message: "Invalid token" });
  }
  try {
    req.user = jwt.verify(authHeader.split(" ")[1], SECRET);
    next();
  } catch (_error) {
    return res.status(401).json({ message: "Token expired or invalid" });
  }
};

const allowRoles = (...roles) => (req, res, next) => {
  if (!req.user || !roles.includes(req.user.role)) {
    return res.status(403).json({ message: "Access denied" });
  }
  next();
};

// ---------------- UTILITY ----------------
function calculateDistance(lat1, lon1, lat2, lon2) {
  const earthRadiusKm = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos((lat1 * Math.PI) / 180)
    * Math.cos((lat2 * Math.PI) / 180)
    * Math.sin(dLon / 2) ** 2;
  return earthRadiusKm * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

const isValidObjectId = (id) => mongoose.Types.ObjectId.isValid(id);

// ================================================================
// DESIGN PATTERN 1: FACTORY METHOD (CREATIONAL)
// Creates the correct prescription processor for the uploaded format.
// ================================================================
class ImagePrescriptionProcessor {
  async getImagePath(filePath) {
    return filePath;
  }
}

class PDFPrescriptionProcessor {
  async getImagePath(filePath) {
    const outputPrefix = `prescription-${crypto.randomUUID()}`;
    const options = {
      format: "png",
      out_dir: uploadRoot,
      out_prefix: outputPrefix,
      page: 1,
    };
    await pdf.convert(filePath, options);
    return path.join(uploadRoot, `${outputPrefix}-1.png`);
  }
}

class PrescriptionProcessorFactory {
  static createProcessor(filePath) {
    const extension = path.extname(filePath).toLowerCase();
    if (extension === ".pdf") return new PDFPrescriptionProcessor();
    if ([".png", ".jpg", ".jpeg"].includes(extension)) {
      return new ImagePrescriptionProcessor();
    }
    throw new Error("Unsupported prescription file format");
  }
}

// ================================================================
// DESIGN PATTERN 2: FACADE (STRUCTURAL)
// Provides one method for OCR, text cleaning and medicine matching.
// ================================================================
class PrescriptionProcessingFacade {
  async process(filePath) {
    const processor = PrescriptionProcessorFactory.createProcessor(filePath);
    const imagePath = await processor.getImagePath(filePath);
    const ocrResult = await Tesseract.recognize(imagePath, "eng");
    const rawText = ocrResult.data.text || "";

    const cleanedLines = rawText
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 2);

    const medicineLines = cleanedLines.filter((line) => /(tab|cap|syrup)/i.test(line));
    const processedLines = medicineLines.map((line) => line
      .toLowerCase()
      .replace(/tab|cap|syrup/gi, "")
      .replace(/\d+/g, "")
      .replace(/[^a-z\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .split(/for|until|sos/i)[0]
      .trim());

    const allMedicines = await Medicine.find({}, "name");
    const extractedMedicines = new Set();

    for (const line of processedLines) {
      const words = line.split(/\s+/).filter((word) => word.length >= 4);
      for (const word of words) {
        let bestMatch = null;
        let bestScore = 0;
        for (const medicine of allMedicines) {
          const score = stringSimilarity.compareTwoStrings(
            word,
            String(medicine.name || "").toLowerCase()
          );
          if (score > bestScore) {
            bestScore = score;
            bestMatch = medicine.name;
          }
        }
        if (bestMatch && bestScore > 0.5) extractedMedicines.add(bestMatch);
      }
    }

    if (extractedMedicines.size === 0) {
      for (const medicine of allMedicines) {
        const medicineName = String(medicine.name || "").toLowerCase();
        if (processedLines.some((line) => line.includes(medicineName))) {
          extractedMedicines.add(medicine.name);
        }
      }
    }

    return {
      rawText,
      extractedMedicines: [...extractedMedicines],
      processedImagePath: imagePath,
    };
  }
}

const prescriptionFacade = new PrescriptionProcessingFacade();

// ================================================================
// DESIGN PATTERN 3: OBSERVER (BEHAVIOURAL)
// Order status subject notifies registered observers of status changes.
// Socket.IO is retained as the notification transport for compatibility.
// ================================================================
class OrderStatusObserver {
  update(_order) {}
}

class SocketOrderObserver extends OrderStatusObserver {
  update(order) {
    io.emit("orderUpdated", order);
  }
}

class OrderStatusSubject {
  constructor() {
    this.observers = [new SocketOrderObserver()];
  }
  subscribe(observer) {
    this.observers.push(observer);
  }
  notify(order) {
    this.observers.forEach((observer) => observer.update(order));
  }
}

const orderStatusSubject = new OrderStatusSubject();

// ---------------- REGISTER ----------------
app.post("/register", async (req, res) => {
  try {
    const { email, password, name, role, address, city, state, coords } = req.body;
    if (!email || !password || !name || !role) {
      return res.status(400).json({ message: "All fields required" });
    }
    if (!["patient", "pharmacy"].includes(role)) {
      return res.status(403).json({ message: "Invalid registration role" });
    }
    if (String(password).length < 6) {
      return res.status(400).json({ message: "Password must contain at least 6 characters" });
    }
    const normalizedEmail = String(email).trim().toLowerCase();
    const exists = await User.findOne({ email: normalizedEmail });
    if (exists) return res.status(400).json({ message: "Email exists" });

    const hashed = await bcrypt.hash(password, 10);
    const user = new User({
      email: normalizedEmail,
      password: hashed,
      name,
      role,
      location: {
        address,
        city: (city || "").toLowerCase(),
        state,
        coordinates: coords,
      },
    });
    await user.save();
    return res.json({ message: "Registered" });
  } catch (error) {
    console.error("Registration error:", error);
    return res.status(500).json({ message: "Registration failed" });
  }
});

// ---------------- LOGIN ----------------
app.post("/login", async (req, res) => {
  try {
    const { email, password } = req.body;
    const user = await User.findOne({ email: String(email || "").trim().toLowerCase() });
    if (!user) return res.status(401).json({ message: "User not found" });
    const match = await bcrypt.compare(password || "", user.password);
    if (!match) return res.status(401).json({ message: "Invalid credentials" });

    const token = jwt.sign({
      id: user._id,
      role: user.role,
      name: user.name,
      city: user.location?.city,
      state: user.location?.state,
      coordinates: user.location?.coordinates,
      address: user.location?.address,
    }, SECRET, { expiresIn: "1h" });

    return res.json({
      token,
      user: {
        _id: user._id,
        name: user.name,
        role: user.role,
        city: user.location?.city,
        state: user.location?.state,
      },
    });
  } catch (error) {
    console.error("Login error:", error);
    return res.status(500).json({ message: "Login failed" });
  }
});

// ---------------- ADD MEDICINE ----------------
app.post("/add-medicine", verifyToken, allowRoles("pharmacy"), async (req, res) => {
  try {
    const { name, price, stock, description, image } = req.body;
    if (!name || !Number.isFinite(Number(price)) || Number(price) < 0
      || !Number.isInteger(Number(stock)) || Number(stock) < 0) {
      return res.status(400).json({ message: "Valid name, price and stock are required" });
    }
    const medicine = new Medicine({
      name, price: Number(price), stock: Number(stock), description, image,
      pharmacyId: String(req.user.id),
      pharmacyName: req.user.name,
      location: {
        city: (req.user.city || "").toLowerCase(),
        state: req.user.state,
        address: req.user.address,
        coordinates: req.user.coordinates,
      },
    });
    await medicine.save();
    return res.json({ message: "Medicine added", medicine });
  } catch (error) {
    console.error("Add medicine error:", error);
    return res.status(500).json({ message: "Error adding medicine" });
  }
});

// ---------------- GET MEDICINES ----------------
app.get("/medicines", verifyToken, async (req, res) => {
  try {
    let medicines;
    if (req.user.role === "pharmacy") {
      medicines = await Medicine.find({ pharmacyId: String(req.user.id) });
    } else {
      const city = (req.query.city || "").toLowerCase();
      const query = city ? { "location.city": city } : {};
      medicines = await Medicine.find(query);
      if (req.user.coordinates?.lat != null && req.user.coordinates?.lng != null) {
        medicines = medicines.map((medicine) => {
          const coordinates = medicine.location?.coordinates;
          if (coordinates?.lat == null || coordinates?.lng == null) {
            return { ...medicine.toObject(), distance: null };
          }
          const distance = calculateDistance(
            req.user.coordinates.lat,
            req.user.coordinates.lng,
            coordinates.lat,
            coordinates.lng
          );
          return { ...medicine.toObject(), distance: Number(distance.toFixed(2)) };
        });
        medicines.sort((a, b) => {
          if (a.distance == null) return 1;
          if (b.distance == null) return -1;
          return a.distance - b.distance;
        });
      } else {
        medicines = medicines.map((medicine) => ({ ...medicine.toObject(), distance: null }));
      }
    }

    const enriched = await Promise.all(medicines.map(async (medicine) => {
      const master = await MedicineMaster.findOne({ name: medicine.name });
      return {
        ...(medicine.toObject ? medicine.toObject() : medicine),
        description: master?.description || medicine.description || "",
        image: master?.image || medicine.image || "",
      };
    }));
    return res.json(enriched);
  } catch (error) {
    console.error("Fetch medicines error:", error);
    return res.status(500).json({ message: "Error fetching medicines" });
  }
});

// ---------------- GET SINGLE MEDICINE ----------------
app.get("/medicine/:id", async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) return res.status(400).json({ message: "Invalid ID" });
    const medicine = await Medicine.findById(req.params.id);
    if (!medicine) return res.status(404).json({ message: "Medicine not found" });
    const master = await MedicineMaster.findOne({ name: medicine.name });
    return res.json({
      ...medicine.toObject(),
      description: master?.description || medicine.description || "",
      image: master?.image || medicine.image || "",
    });
  } catch (error) {
    console.error("Fetch medicine error:", error);
    return res.status(500).json({ message: "Error fetching medicine" });
  }
});

// ---------------- LEGACY ADD ORDER ENDPOINT ----------------
app.post("/add-order", verifyToken, async (req, res) => {
  try {
    const { name, price, pharmacyId } = req.body;
    if (!name || price == null || !pharmacyId) {
      return res.status(400).json({ message: "Medicine name, price and pharmacy are required" });
    }
    const medicine = await Medicine.findOne({ name, pharmacyId: String(pharmacyId) });
    if (!medicine) return res.status(404).json({ message: "Medicine not found at this pharmacy" });
    if (Number(medicine.stock) < 1) return res.status(400).json({ message: "Medicine is out of stock" });

    medicine.stock -= 1;
    await medicine.save();
    const order = new Order({
      userId: String(req.user.id),
      pharmacyId: String(pharmacyId),
      pharmacyName: medicine.pharmacyName,
      items: [{ medicineId: String(medicine._id), name: medicine.name, price: medicine.price, quantity: 1 }],
      totalAmount: medicine.price,
      status: "Pending",
      city: req.user.city,
      state: req.user.state,
    });
    await order.save();
    return res.json({ message: "Order placed", order });
  } catch (error) {
    console.error("Add order error:", error);
    return res.status(500).json({ message: "Error placing order" });
  }
});

// ---------------- GET ORDERS ----------------
app.get("/orders", verifyToken, async (req, res) => {
  try {
    let orders;
    if (req.user.role === "pharmacy") {
      orders = await Order.find({ pharmacyId: String(req.user.id) }).sort({ createdAt: -1 });
    } else {
      orders = await Order.find({ userId: String(req.user.id) }).sort({ createdAt: -1 });
    }
    return res.json(orders);
  } catch (error) {
    console.error("Fetch orders error:", error);
    return res.status(500).json({ message: "Error fetching orders" });
  }
});

// ---------------- UPDATE ORDER (OWNERSHIP + OBSERVER) ----------------
app.put("/update-order/:id", verifyToken, allowRoles("pharmacy"), async (req, res) => {
  try {
    const { status } = req.body;
    if (!["Accepted", "Rejected"].includes(status)) {
      return res.status(400).json({ message: "Invalid order status" });
    }
    if (!isValidObjectId(req.params.id)) return res.status(400).json({ message: "Invalid order ID" });
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ message: "Order not found" });
    if (String(order.pharmacyId) !== String(req.user.id)) {
      return res.status(403).json({ message: "You are not authorized to update this order" });
    }
    if (order.status !== "Pending") {
      return res.status(400).json({ message: "Only pending orders can be updated" });
    }
    order.status = status;
    const updatedOrder = await order.save();
    orderStatusSubject.notify(updatedOrder);
    return res.json({ message: "Order updated", order: updatedOrder });
  } catch (error) {
    console.error("Update order error:", error);
    return res.status(500).json({ message: "Error updating order" });
  }
});

// ---------------- ADMIN ANALYTICS ----------------
app.get("/analytics", verifyToken, allowRoles("admin"), async (_req, res) => {
  try {
    const [totalUsers, totalMedicines, totalOrders, pending, accepted, rejected] = await Promise.all([
      User.countDocuments(), Medicine.countDocuments(), Order.countDocuments(),
      Order.countDocuments({ status: "Pending" }),
      Order.countDocuments({ status: "Accepted" }),
      Order.countDocuments({ status: "Rejected" }),
    ]);
    return res.json({ totalUsers, totalMedicines, totalOrders, statusData: { pending, accepted, rejected } });
  } catch (error) {
    console.error("Analytics error:", error);
    return res.status(500).json({ message: "Analytics error" });
  }
});

// ---------------- ADMIN USERS ----------------
app.get("/users", verifyToken, allowRoles("admin"), async (req, res) => {
  try {
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = 5;
    const skip = (page - 1) * limit;
    const { search = "", role = "" } = req.query;
    const query = {};
    if (search) query.name = { $regex: search, $options: "i" };
    if (role) query.role = role;

    const [users, total] = await Promise.all([
      User.find(query).select("-password").skip(skip).limit(limit),
      User.countDocuments(query),
    ]);
    return res.json({ users, total, page, pages: Math.ceil(total / limit) });
  } catch (error) {
    console.error("Fetch users error:", error);
    return res.status(500).json({ message: "Error fetching users" });
  }
});

// ---------------- ADD TO CART ----------------
app.post("/cart/add", verifyToken, async (req, res) => {
  try {
    const { medicineId, quantity = 1 } = req.body;
    if (!isValidObjectId(medicineId)) return res.status(400).json({ message: "Invalid medicine ID" });
    const requestedQuantity = Number(quantity);
    if (!Number.isInteger(requestedQuantity) || requestedQuantity < 1) {
      return res.status(400).json({ message: "Quantity must be a positive integer" });
    }

    const medicine = await Medicine.findById(medicineId);
    if (!medicine) return res.status(404).json({ message: "Medicine not found" });
    if (Number(medicine.stock) < requestedQuantity) {
      return res.status(400).json({ message: "Insufficient stock" });
    }

    let cart = await Cart.findOne({ userId: String(req.user.id) });
    if (cart && String(cart.pharmacyId) !== String(medicine.pharmacyId)) {
      return res.status(400).json({ message: "Cart should contain medicines from same pharmacy" });
    }
    if (!cart) {
      cart = new Cart({
        userId: String(req.user.id),
        pharmacyId: String(medicine.pharmacyId),
        pharmacyName: medicine.pharmacyName,
        items: [],
      });
    }

    const existingItem = cart.items.find((item) => String(item.medicineId) === String(medicine._id));
    if (existingItem) {
      const newQuantity = Number(existingItem.quantity) + requestedQuantity;
      if (newQuantity > Number(medicine.stock)) return res.status(400).json({ message: "Insufficient stock" });
      existingItem.quantity = newQuantity;
      existingItem.price = medicine.price;
      existingItem.name = medicine.name;
    } else {
      cart.items.push({
        medicineId: String(medicine._id),
        name: medicine.name,
        price: medicine.price,
        quantity: requestedQuantity,
        pharmacyId: String(medicine.pharmacyId),
        pharmacyName: medicine.pharmacyName,
      });
    }
    cart.updatedAt = new Date();
    await cart.save();
    return res.json({ message: "Added to cart", cart });
  } catch (error) {
    console.error("Cart add error:", error);
    return res.status(500).json({ message: "Cart error" });
  }
});

// ---------------- GET CART ----------------
app.get("/cart", verifyToken, async (req, res) => {
  try {
    const cart = await Cart.findOne({ userId: String(req.user.id) });
    return res.json(cart || { items: [] });
  } catch (error) {
    console.error("Get cart error:", error);
    return res.status(500).json({ message: "Error fetching cart" });
  }
});

// ---------------- UPDATE CART QUANTITY ----------------
app.put("/cart/update/:medicineId", verifyToken, async (req, res) => {
  try {
    const quantity = Number(req.body.quantity);
    if (!Number.isInteger(quantity) || quantity < 1) {
      return res.status(400).json({ message: "Quantity must be a positive integer" });
    }
    const cart = await Cart.findOne({ userId: String(req.user.id) });
    if (!cart) return res.status(404).json({ message: "Cart not found" });
    const item = cart.items.find((entry) => String(entry.medicineId) === String(req.params.medicineId));
    if (!item) return res.status(404).json({ message: "Medicine not found in cart" });
    const medicine = await Medicine.findById(req.params.medicineId);
    if (!medicine) return res.status(404).json({ message: "Medicine no longer available" });
    if (quantity > Number(medicine.stock)) return res.status(400).json({ message: "Insufficient stock" });
    item.quantity = quantity;
    item.price = medicine.price;
    cart.updatedAt = new Date();
    await cart.save();
    return res.json(cart);
  } catch (error) {
    console.error("Update cart error:", error);
    return res.status(500).json({ message: "Cart update failed" });
  }
});

// ---------------- REMOVE FROM CART ----------------
app.delete("/cart/remove/:medicineId", verifyToken, async (req, res) => {
  try {
    const cart = await Cart.findOne({ userId: String(req.user.id) });
    if (!cart) return res.status(404).json({ message: "Cart not found" });
    cart.items = cart.items.filter((item) => String(item.medicineId) !== String(req.params.medicineId));
    if (cart.items.length === 0) {
      await Cart.deleteOne({ _id: cart._id });
      return res.json({ message: "Cart emptied" });
    }
    cart.updatedAt = new Date();
    await cart.save();
    return res.json(cart);
  } catch (error) {
    console.error("Remove cart item error:", error);
    return res.status(500).json({ message: "Remove failed" });
  }
});

// ---------------- CHECKOUT ----------------
app.post("/cart/checkout", verifyToken, async (req, res) => {
  const decremented = [];
  try {
    const cart = await Cart.findOne({ userId: String(req.user.id) });
    if (!cart) return res.status(404).json({ message: "Cart not found" });
    if (!cart.items.length) return res.status(400).json({ message: "Cart empty" });

    // Re-read current database prices and stock; never trust cart/client prices.
    const verifiedItems = [];
    let total = 0;
    for (const cartItem of cart.items) {
      if (!isValidObjectId(cartItem.medicineId)) {
        return res.status(400).json({ message: `Invalid medicine ID for ${cartItem.name}` });
      }
      const medicine = await Medicine.findById(cartItem.medicineId);
      if (!medicine) return res.status(400).json({ message: `${cartItem.name} is no longer available` });
      const quantity = Number(cartItem.quantity);
      if (!Number.isInteger(quantity) || quantity < 1 || Number(medicine.stock) < quantity) {
        return res.status(400).json({ message: `Insufficient stock for ${medicine.name}` });
      }
      if (String(medicine.pharmacyId) !== String(cart.pharmacyId)) {
        return res.status(400).json({ message: "Cart contains an invalid pharmacy item" });
      }
      verifiedItems.push({ medicine, quantity });
      total += Number(medicine.price) * quantity;
    }

    // Atomically reserve stock per medicine. Roll back earlier decrements if any item fails.
    for (const entry of verifiedItems) {
      const result = await Medicine.updateOne(
        { _id: entry.medicine._id, stock: { $gte: entry.quantity } },
        { $inc: { stock: -entry.quantity } }
      );
      if (result.modifiedCount !== 1) {
        for (const done of decremented) {
          await Medicine.updateOne({ _id: done.id }, { $inc: { stock: done.quantity } });
        }
        return res.status(409).json({ message: `Stock changed while checking out: ${entry.medicine.name}` });
      }
      decremented.push({ id: entry.medicine._id, quantity: entry.quantity });
    }

    const order = new Order({
      userId: String(req.user.id),
      pharmacyId: String(cart.pharmacyId),
      pharmacyName: cart.pharmacyName,
      items: verifiedItems.map(({ medicine, quantity }) => ({
        medicineId: String(medicine._id),
        name: medicine.name,
        price: medicine.price,
        quantity,
      })),
      totalAmount: total,
      status: "Pending",
      city: req.user.city,
      state: req.user.state,
    });

    await order.save();
    await Cart.deleteOne({ _id: cart._id });
    return res.json({ message: "Order placed", order });
  } catch (error) {
    console.error("Checkout error:", error);
    for (const done of decremented) {
      try { await Medicine.updateOne({ _id: done.id }, { $inc: { stock: done.quantity } }); }
      catch (rollbackError) { console.error("Stock rollback error:", rollbackError); }
    }
    return res.status(500).json({ message: "Checkout failed" });
  }
});

// ---------------- PRESCRIPTION UPLOAD (FACTORY + FACADE) ----------------
app.post("/upload-prescription", verifyToken, upload.single("file"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ message: "No file uploaded" });

    const { rawText, extractedMedicines, processedImagePath } = await prescriptionFacade.process(req.file.path);
    const prescription = new Prescription({
      userId: String(req.user.id),
      file: req.file.path,
      extractedMedicines,
    });
    await prescription.save();

    const allMedicines = await Medicine.find();
    const result = await Promise.all(extractedMedicines.map(async (name) => {
      const matchedMedicines = allMedicines.filter((medicine) =>
        String(medicine.name || "").toLowerCase().includes(name.toLowerCase())
      );
      const enriched = await Promise.all(matchedMedicines.map(async (medicine) => {
        const master = await MedicineMaster.findOne({ name: medicine.name });
        let image = null;
        if (master?.image) {
          image = master.image.startsWith("http") ? master.image : `/images/${master.image}`;
        } else if (medicine.image) {
          image = medicine.image.startsWith("http") ? medicine.image : `/images/${medicine.image}`;
        }
        return {
          _id: String(medicine._id),
          name: medicine.name,
          price: medicine.price,
          pharmacyId: medicine.pharmacyId,
          pharmacyName: medicine.pharmacyName,
          image,
          description: master?.description || medicine.description || "",
        };
      }));
      enriched.sort((a, b) => Number(a.price) - Number(b.price));
      return { name, best: enriched[0] || null, options: enriched.slice(1) };
    }));

    return res.json({ prescriptionId: prescription._id, rawText, medicines: result });
  } catch (error) {
    console.error("Prescription upload error:", error);
    return res.status(500).json({ message: error.message || "Upload failed" });
  }
});

// ---------------- ADD MASTER MEDICINE ----------------
// Only authenticated administrators may add master medicine records.
app.post("/add-master-medicine", verifyToken, allowRoles("admin"), async (req, res) => {
  try {
    const { name, description, image } = req.body;
    if (!name) return res.status(400).json({ message: "Medicine name is required" });
    const exists = await MedicineMaster.findOne({ name });
    if (exists) return res.status(400).json({ message: "Already exists" });
    const medicine = new MedicineMaster({ name, description, image });
    await medicine.save();
    return res.json({ message: "Master medicine added" });
  } catch (error) {
    console.error("Add master medicine error:", error);
    return res.status(500).json({ message: "Error adding master medicine" });
  }
});

// ---------------- MULTER / GENERAL ERROR HANDLER ----------------
app.use((error, _req, res, _next) => {
  console.error("Request error:", error);
  if (error instanceof multer.MulterError) {
    return res.status(400).json({ message: error.message });
  }
  return res.status(400).json({ message: error.message || "Invalid request" });
});

// ---------------- START SERVER ----------------
server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
