const express = require("express");
const multer = require("multer");
const cors = require("cors");
const crypto = require("crypto");
const WebSocket = require("ws");
const http = require("http");
require("dotenv").config();

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });
wss.on("connection", (ws) => {
  console.log("ESP32 WebSocket client connected!");

  // Send connection confirmation to ESP32
  ws.send(
    JSON.stringify({
      event: "connected",
      message: "WebSocket connection established successfully",
    }),
  );

  // Receive messages from ESP32
  ws.on("message", (message) => {
    console.log("Message from ESP32:", message.toString());
  });

  // Detect disconnection
  ws.on("close", () => {
    console.log("ESP32 WebSocket client disconnected!");
  });

  // Handle errors
  ws.on("error", (error) => {
    console.error("WebSocket error:", error.message);
  });
});

app.use(cors());

// ==========================================
// RAZORPAY WEBHOOK
// IMPORTANT: Register BEFORE express.json()
// ==========================================

app.post(
  "/api/payment/webhook",
  express.raw({ type: "application/json" }),
  (req, res) => {
    try {
      const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
      const receivedSignature = req.headers["x-razorpay-signature"];

      if (!webhookSecret) {
        console.error("RAZORPAY_WEBHOOK_SECRET is not configured");

        return res.status(500).json({
          success: false,
          message: "Webhook secret is not configured",
        });
      }

      if (!receivedSignature || !Buffer.isBuffer(req.body)) {
        return res.status(400).json({
          success: false,
          message: "Missing webhook signature or raw request body",
        });
      }

      const expectedSignature = crypto
        .createHmac("sha256", webhookSecret)
        .update(req.body)
        .digest("hex");

      if (!/^[a-f0-9]{64}$/i.test(receivedSignature)) {
        return res.status(400).json({
          success: false,
          message: "Invalid webhook signature",
        });
      }

      const receivedBuffer = Buffer.from(receivedSignature, "hex");
      const expectedBuffer = Buffer.from(expectedSignature, "hex");

      if (
        receivedBuffer.length !== expectedBuffer.length ||
        !crypto.timingSafeEqual(receivedBuffer, expectedBuffer)
      ) {
        console.error("Razorpay webhook signature verification failed");

        return res.status(400).json({
          success: false,
          message: "Invalid webhook signature",
        });
      }

      const event = JSON.parse(req.body.toString("utf8"));

      console.log("Razorpay Webhook Event:", event.event);

      // ==========================================
      // QR CODE PAYMENT SUCCESS
      // ==========================================

      if (event.event === "qr_code.credited") {
        const payment = event.payload?.payment?.entity;
        const qrCode = event.payload?.qr_code?.entity;

        if (!payment || !qrCode) {
          console.error("QR credited event is missing payment or QR details");

          return res.status(200).json({
            success: true,
            message: "Webhook received; payment details were incomplete",
          });
        }

        console.log("==================================");
        console.log("QR PAYMENT RECEIVED");
        console.log("Payment ID:", payment.id);
        console.log("QR ID:", qrCode.id);
        console.log("Payment Status:", payment.status);
        console.log("Amount (rupees):", Number(payment.amount) / 100);
        console.log("==================================");

        // Send successful payment notification to ESP32
        if (payment.status === "captured") {
          const paymentData = {
            event: "payment_success",
            paymentId: payment.id,
            qrId: qrCode.id,
            amount: Number(payment.amount) / 100,
            currency: payment.currency || "INR",
          };

          const message = JSON.stringify(paymentData);

          let sentCount = 0;

          wss.clients.forEach((client) => {
            if (client.readyState === WebSocket.OPEN) {
              client.send(message);
              sentCount++;
            }
          });

          console.log("Payment notification sent to ESP32!");
          console.log("Connected WebSocket clients:", sentCount);
        } else {
          console.log("Payment not captured. Notification skipped.");
        }
      } else {
        console.log("Webhook event acknowledged:", event.event);
      }

      return res.status(200).json({
        success: true,
        message: "Webhook received successfully",
      });
    } catch (error) {
      console.error("Razorpay Webhook Error:", error.message);

      return res.status(400).json({
        success: false,
        message: "Webhook processing failed",
      });
    }
  },
);

// ==========================================
// JSON MIDDLEWARE
// ==========================================

app.use(express.json({ limit: "5mb" }));

const PORT = process.env.PORT || 3000;

// ==========================================
// GROQ CONFIGURATION
// ==========================================

const GROQ_API_KEY = process.env.GROQ_API_KEY;

const GROQ_BASE_URL = "https://api.groq.com/openai/v1";

const CHAT_MODEL = process.env.GROQ_CHAT_MODEL || "openai/gpt-oss-20b";

const STT_MODEL = process.env.GROQ_STT_MODEL || "whisper-large-v3-turbo";

const TTS_MODEL = process.env.GROQ_TTS_MODEL || "canopylabs/orpheus-v1-english";

const TTS_VOICE = process.env.GROQ_TTS_VOICE || "autumn";

// ==========================================
// RAZORPAY CONFIGURATION
// ==========================================

const RAZORPAY_KEY_ID = process.env.RAZORPAY_KEY_ID;

const RAZORPAY_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET;

const RAZORPAY_BASE_URL = "https://api.razorpay.com/v1";

// ==========================================
// CHECK API CREDENTIALS
// ==========================================

if (!GROQ_API_KEY) {
  console.error("ERROR: GROQ_API_KEY is missing in .env");
  process.exit(1);
}

if (!RAZORPAY_KEY_ID || !RAZORPAY_KEY_SECRET) {
  console.error("ERROR: Razorpay credentials are missing in .env");
  process.exit(1);
}

// ==========================================
// MULTER CONFIGURATION
// ==========================================

const storage = multer.memoryStorage();

const upload = multer({
  storage: storage,

  limits: {
    fileSize: 20 * 1024 * 1024,
  },
});

// ==========================================
// COMMON GROQ REQUEST FUNCTION
// ==========================================

async function groqRequest(endpoint, options = {}) {
  const response = await fetch(`${GROQ_BASE_URL}${endpoint}`, {
    ...options,

    headers: {
      Authorization: `Bearer ${GROQ_API_KEY}`,
      ...options.headers,
    },
  });

  if (!response.ok) {
    const errorText = await response.text();

    throw new Error(`Groq API Error (${response.status}): ${errorText}`);
  }

  return response;
}

// ==========================================
// RAZORPAY API REQUEST FUNCTION
// ==========================================

async function razorpayRequest(endpoint, body) {
  const auth = Buffer.from(
    `${RAZORPAY_KEY_ID}:${RAZORPAY_KEY_SECRET}`,
  ).toString("base64");

  console.log("Razorpay Request:", endpoint);

  console.log("Request Body:", body);

  const response = await fetch(`${RAZORPAY_BASE_URL}${endpoint}`, {
    method: "POST",

    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/json",
    },

    body: JSON.stringify(body),
  });

  const responseText = await response.text();

  console.log("Razorpay HTTP Status:", response.status);

  console.log("Razorpay Raw Response:", responseText);

  let result;

  try {
    result = JSON.parse(responseText);
  } catch {
    result = {
      message: responseText,
    };
  }

  if (!response.ok) {
    throw new Error(
      `Razorpay API Error (${response.status}): ${
        result.error?.description || result.message || responseText
      }`,
    );
  }

  return result;
}

// ==========================================
// 1. SPEECH TO TEXT
// ==========================================

async function speechToText(audioFile) {
  const formData = new FormData();

  const audioBlob = new Blob([audioFile.buffer], {
    type: audioFile.mimetype || "audio/wav",
  });

  formData.append("file", audioBlob, audioFile.originalname || "recording.wav");

  formData.append("model", STT_MODEL);

  formData.append("response_format", "json");

  const response = await groqRequest("/audio/transcriptions", {
    method: "POST",
    body: formData,
  });

  const result = await response.json();

  return result.text;
}

// ==========================================
// 2. GENERATE AI RESPONSE
// ==========================================

async function generateAIResponse(question) {
  const response = await groqRequest("/chat/completions", {
    method: "POST",

    headers: {
      "Content-Type": "application/json",
    },

    body: JSON.stringify({
      model: CHAT_MODEL,

      messages: [
        {
          role: "system",

          content:
            "You are a helpful AI business assistant " +
            "for small shopkeepers and business owners. " +
            "Help users increase business profits, " +
            "improve sales, manage customers, control " +
            "expenses and grow their businesses. " +
            "Give practical, simple and understandable " +
            "answers suitable for spoken conversation.",
        },

        {
          role: "user",
          content: question,
        },
      ],

      temperature: 0.5,

      max_completion_tokens: 180,
    }),
  });

  const result = await response.json();

  return result.choices[0].message.content.trim();
}

// ==========================================
// 3. TEXT TO SPEECH
// ==========================================

async function textToSpeech(text) {
  const response = await groqRequest("/audio/speech", {
    method: "POST",

    headers: {
      "Content-Type": "application/json",
    },

    body: JSON.stringify({
      model: TTS_MODEL,

      voice: TTS_VOICE,

      input: text.substring(0, 200),

      response_format: "wav",
    }),
  });

  const audioBuffer = Buffer.from(await response.arrayBuffer());

  return audioBuffer;
}

// ==========================================
// 4. AUDIO TO BASE64
// ==========================================

function audioToBase64(audioBuffer) {
  return audioBuffer.toString("base64");
}

// ==========================================
// 5. CREATE STATIC QR CODE
// ==========================================

app.post("/api/payment/static-qr", async (req, res) => {
  try {
    console.log("Creating Static QR Code...");

    const qrCode = await razorpayRequest("/payments/qr_codes", {
      type: "upi_qr",

      name: "ESP32 Soundbox Static QR",

      usage: "multiple_use",

      fixed_amount: false,

      description: "UPI Soundbox Static Payment",
    });

    console.log("Static QR Created:", qrCode.id);

    res.status(200).json({
      success: true,

      message: "Static QR created successfully",

      qrId: qrCode.id,

      imageUrl: qrCode.image_url,

      status: qrCode.status,

      usage: qrCode.usage,

      type: qrCode.type,

      fixedAmount: qrCode.fixed_amount,

      createdAt: qrCode.created_at,
    });
  } catch (error) {
    console.error("Static QR Error:", error.message);

    res.status(500).json({
      success: false,

      message: "Unable to create Static QR",

      error: error.message,
    });
  }
});

// ==========================================
// 6. CREATE DYNAMIC QR CODE
// ==========================================

app.post("/api/payment/dynamic-qr", async (req, res) => {
  try {
    const { amount } = req.body;

    // Validate amount

    if (
      amount === undefined ||
      amount === null ||
      amount === "" ||
      !Number.isFinite(Number(amount)) ||
      Number(amount) <= 0
    ) {
      return res.status(400).json({
        success: false,

        message: "Please provide a valid payment amount",
      });
    }

    const numericAmount = Number(amount);

    // Allow maximum two decimal places

    if (Math.round(numericAmount * 100) !== numericAmount * 100) {
      return res.status(400).json({
        success: false,

        message: "Amount cannot have more than two decimal places",
      });
    }

    // Convert rupees into paise

    const amountInPaise = Math.round(numericAmount * 100);

    if (!Number.isSafeInteger(amountInPaise) || amountInPaise <= 0) {
      return res.status(400).json({
        success: false,

        message: "Invalid payment amount",
      });
    }

    console.log("Creating Dynamic QR Code for Rs.", numericAmount);

    const qrCode = await razorpayRequest("/payments/qr_codes", {
      type: "upi_qr",

      name: "ESP32 Soundbox Dynamic QR",

      usage: "single_use",

      fixed_amount: true,

      payment_amount: amountInPaise,

      description: "UPI Soundbox Dynamic Payment",

      close_by: Math.floor(Date.now() / 1000) + 3600,
    });

    console.log("Dynamic QR Created:", qrCode.id);

    res.status(200).json({
      success: true,

      message: "Dynamic QR created successfully",

      qrId: qrCode.id,

      imageUrl: qrCode.image_url,

      amount: numericAmount,

      amountInPaise: amountInPaise,

      status: qrCode.status,

      usage: qrCode.usage,

      type: qrCode.type,

      fixedAmount: qrCode.fixed_amount,

      closeBy: qrCode.close_by,

      createdAt: qrCode.created_at,
    });
  } catch (error) {
    console.error("Dynamic QR Error:", error.message);

    res.status(500).json({
      success: false,

      message: "Unable to create Dynamic QR",

      error: error.message,
    });
  }
});

// ==========================================
// HOME ROUTE
// ==========================================

app.get("/", (req, res) => {
  res.json({
    success: true,

    message: "ESP32 AI Business Assistant Backend is running!",
  });
});

// ==========================================
// HEALTH CHECK
// ==========================================

app.get("/health", (req, res) => {
  res.json({
    success: true,

    status: "Backend is healthy",

    groq: "Configured",

    razorpay: "Configured",
  });
});

// ==========================================
// TEXT QUESTION API
// ==========================================

app.post("/api/assistant/text", async (req, res) => {
  try {
    const { question } = req.body;

    if (!question || typeof question !== "string" || !question.trim()) {
      return res.status(400).json({
        success: false,

        message: "Please provide a question",
      });
    }

    const answer = await generateAIResponse(question.trim());

    res.json({
      success: true,

      question: question,

      answer: answer,
    });
  } catch (error) {
    console.error("Text API Error:", error.message);

    res.status(500).json({
      success: false,

      message: "Unable to generate AI response",

      error: error.message,
    });
  }
});

// ==========================================
// SPEECH TO TEXT API
// ==========================================

app.post(
  "/api/assistant/stt",
  upload.single("audio"),

  async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({
          success: false,

          message: "Audio file is required",
        });
      }

      const recognizedText = await speechToText(req.file);

      res.json({
        success: true,

        recognizedText: recognizedText,
      });
    } catch (error) {
      console.error("STT Error:", error.message);

      res.status(500).json({
        success: false,

        message: "Speech recognition failed",

        error: error.message,
      });
    }
  },
);

// ==========================================
// TEXT TO SPEECH API
// ==========================================

app.post("/api/assistant/tts", async (req, res) => {
  try {
    const { text } = req.body;

    if (!text || typeof text !== "string" || !text.trim()) {
      return res.status(400).json({
        success: false,

        message: "Text is required",
      });
    }

    const audioBuffer = await textToSpeech(text.trim());

    res.json({
      success: true,

      message: "Speech generated successfully",

      audioMimeType: "audio/wav",

      audioBase64: audioToBase64(audioBuffer),
    });
  } catch (error) {
    console.error("TTS Error:", error.message);

    res.status(500).json({
      success: false,

      message: "Text to speech conversion failed",

      error: error.message,
    });
  }
});

// ==========================================
// COMPLETE VOICE ASSISTANT API
// ==========================================

app.post(
  "/api/assistant/voice",
  upload.single("audio"),

  async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({
          success: false,

          message: "Audio file is required",
        });
      }

      // Step 1: Speech To Text

      console.log("Converting speech to text...");

      const question = await speechToText(req.file);

      if (!question || !question.trim()) {
        return res.status(400).json({
          success: false,

          message: "No speech detected in audio",
        });
      }

      console.log("Recognized:", question);

      // Step 2: Generate AI Response

      console.log("Generating AI response...");

      const answer = await generateAIResponse(question);

      console.log("AI Answer:", answer);

      // Step 3: Text To Speech

      console.log("Generating speech...");

      const audioBuffer = await textToSpeech(answer);

      console.log("Voice response generated!");

      // Step 4: Send Complete Response

      res.json({
        success: true,

        question: question,

        answer: answer,

        audioMimeType: "audio/wav",

        audioBase64: audioToBase64(audioBuffer),
      });
    } catch (error) {
      console.error("Voice Assistant Error:", error.message);

      res.status(500).json({
        success: false,

        message: "Voice assistant failed",

        error: error.message,
      });
    }
  },
);

// ==========================================
// HANDLE INVALID ROUTES
// ==========================================

app.use((req, res) => {
  res.status(404).json({
    success: false,

    message: "API endpoint not found",
  });
});

// ==========================================
// START SERVER
// ==========================================

server.listen(PORT, "0.0.0.0", () => {
  console.log("----------------------------------");

  console.log("ESP32 AI BUSINESS ASSISTANT BACKEND");

  console.log("----------------------------------");

  console.log(`Server running on port ${PORT}`);

  console.log("Groq AI integration ready!");

  console.log("Razorpay integration ready!");

  console.log("Static QR API ready!");

  console.log("Dynamic QR API ready!");

  console.log("----------------------------------");
});
