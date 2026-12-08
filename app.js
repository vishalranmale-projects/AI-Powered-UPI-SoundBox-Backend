const express = require("express");
const multer = require("multer");
const cors = require("cors");
require("dotenv").config();

const app = express();

app.use(cors());
app.use(express.json({ limit: "5mb" }));

const PORT = process.env.PORT || 3000;

const GROQ_API_KEY = process.env.GROQ_API_KEY;
const GROQ_BASE_URL = "https://api.groq.com/openai/v1";

const CHAT_MODEL =
    process.env.GROQ_CHAT_MODEL || "openai/gpt-oss-20b";

const STT_MODEL =
    process.env.GROQ_STT_MODEL || "whisper-large-v3-turbo";

const TTS_MODEL =
    process.env.GROQ_TTS_MODEL || "canopylabs/orpheus-v1-english";

const TTS_VOICE =
    process.env.GROQ_TTS_VOICE || "autumn";

// Check API key
if (!GROQ_API_KEY) {
    console.error("ERROR: GROQ_API_KEY is missing in .env file");
    process.exit(1);
}

// Multer configuration
const storage = multer.memoryStorage();

const upload = multer({
    storage: storage,
    limits: {
        fileSize: 20 * 1024 * 1024
    }
});

// Common Groq request function
async function groqRequest(endpoint, options = {}) {
    const response = await fetch(
        `${GROQ_BASE_URL}${endpoint}`,
        {
            ...options,
            headers: {
                Authorization: `Bearer ${GROQ_API_KEY}`,
                ...options.headers
            }
        }
    );

    if (!response.ok) {
        const errorText = await response.text();

        throw new Error(
            `Groq API Error (${response.status}): ${errorText}`
        );
    }

    return response;
}

// 1. Speech To Text
async function speechToText(audioFile) {
    const formData = new FormData();

    const audioBlob = new Blob(
        [audioFile.buffer],
        {
            type: audioFile.mimetype || "audio/wav"
        }
    );

    formData.append(
        "file",
        audioBlob,
        audioFile.originalname || "recording.wav"
    );

    formData.append("model", STT_MODEL);
    formData.append("response_format", "json");

    const response = await groqRequest(
        "/audio/transcriptions",
        {
            method: "POST",
            body: formData
        }
    );

    const result = await response.json();

    return result.text;
}

// 2. Generate AI Response
async function generateAIResponse(question) {
    const response = await groqRequest(
        "/chat/completions",
        {
            method: "POST",

            headers: {
                "Content-Type": "application/json"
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
                            "answers. Keep responses concise because " +
                            "they will be converted into speech."
                    },

                    {
                        role: "user",
                        content: question
                    }
                ],

                temperature: 0.5,
                max_completion_tokens: 180
            })
        }
    );

    const result = await response.json();

    return result.choices[0].message.content.trim();
}

// 3. Text To Speech
async function textToSpeech(text) {
    const response = await groqRequest(
        "/audio/speech",
        {
            method: "POST",

            headers: {
                "Content-Type": "application/json"
            },

            body: JSON.stringify({
                model: TTS_MODEL,
                voice: TTS_VOICE,
                input: text.substring(0, 200),
                response_format: "wav"
            })
        }
    );

    const audioBuffer = Buffer.from(
        await response.arrayBuffer()
    );

    return audioBuffer;
}

// 4. Convert Audio Buffer To Base64
function audioToBase64(audioBuffer) {
    return audioBuffer.toString("base64");
}

// HOME ROUTE
app.get("/", (req, res) => {
    res.json({
        success: true,
        message: "ESP32 AI Business Assistant Backend is running!"
    });
});

// HEALTH CHECK
app.get("/health", (req, res) => {
    res.json({
        success: true,
        status: "Backend is healthy"
    });
});

// TEXT QUESTION API
app.post("/api/assistant/text", async (req, res) => {
    try {
        const { question } = req.body;

        if (!question || !question.trim()) {
            return res.status(400).json({
                success: false,
                message: "Please provide a question"
            });
        }

        const answer = await generateAIResponse(
            question.trim()
        );

        res.json({
            success: true,
            question: question,
            answer: answer
        });

    } catch (error) {
        console.error("Text API Error:", error.message);

        res.status(500).json({
            success: false,
            message: "Unable to generate AI response",
            error: error.message
        });
    }
});

// SPEECH TO TEXT API
app.post(
    "/api/assistant/stt",
    upload.single("audio"),

    async (req, res) => {
        try {
            if (!req.file) {
                return res.status(400).json({
                    success: false,
                    message: "Audio file is required"
                });
            }

            const recognizedText = await speechToText(
                req.file
            );

            res.json({
                success: true,
                recognizedText: recognizedText
            });

        } catch (error) {
            console.error("STT Error:", error.message);

            res.status(500).json({
                success: false,
                message: "Speech recognition failed",
                error: error.message
            });
        }
    }
);

// TEXT TO SPEECH API
app.post("/api/assistant/tts", async (req, res) => {
    try {
        const { text } = req.body;

        if (!text || !text.trim()) {
            return res.status(400).json({
                success: false,
                message: "Text is required"
            });
        }

        const audioBuffer = await textToSpeech(
            text.trim()
        );

        res.json({
            success: true,
            message: "Speech generated successfully",
            audioMimeType: "audio/wav",
            audioBase64: audioToBase64(audioBuffer)
        });

    } catch (error) {
        console.error("TTS Error:", error.message);

        res.status(500).json({
            success: false,
            message: "Text to speech conversion failed",
            error: error.message
        });
    }
});

// COMPLETE VOICE ASSISTANT API
app.post(
    "/api/assistant/voice",
    upload.single("audio"),

    async (req, res) => {
        try {
            if (!req.file) {
                return res.status(400).json({
                    success: false,
                    message: "Audio file is required"
                });
            }

            // Step 1: Speech To Text
            console.log("Converting speech to text...");

            const question = await speechToText(
                req.file
            );

            if (!question || !question.trim()) {
                return res.status(400).json({
                    success: false,
                    message: "No speech detected in audio"
                });
            }

            console.log("Recognized:", question);

            // Step 2: Generate AI Response
            console.log("Generating AI response...");

            const answer = await generateAIResponse(
                question
            );

            console.log("AI Answer:", answer);

            // Step 3: Text To Speech
            console.log("Generating speech...");

            const audioBuffer = await textToSpeech(
                answer
            );

            console.log("Voice response generated!");

            // Step 4: Send Complete Response
            res.json({
                success: true,
                question: question,
                answer: answer,
                audioMimeType: "audio/wav",
                audioBase64: audioToBase64(audioBuffer)
            });

        } catch (error) {
            console.error(
                "Voice Assistant Error:",
                error.message
            );

            res.status(500).json({
                success: false,
                message: "Voice assistant failed",
                error: error.message
            });
        }
    }
);

// Handle invalid routes
app.use((req, res) => {
    res.status(404).json({
        success: false,
        message: "API endpoint not found"
    });
});

// Start Server
app.listen(PORT, "0.0.0.0", () => {
    console.log("----------------------------------");
    console.log("AI BUSINESS ASSISTANT BACKEND");
    console.log("----------------------------------");
    console.log(`Server running on port ${PORT}`);
    console.log("Groq AI integration ready!");
    console.log("----------------------------------");
});