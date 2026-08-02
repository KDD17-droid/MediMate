const express = require("express");
const dotenv = require("dotenv");
const path = require("path");
const cors = require("cors");
const { AzureOpenAI } = require("openai");

dotenv.config();

const requiredEnvVars = [
  "AZURE_OPENAI_ENDPOINT",
  "AZURE_OPENAI_KEY",
  "AZURE_OPENAI_API_VERSION",
  "AZURE_OPENAI_DEPLOYMENT_NAME",
];

const missingEnvVars = requiredEnvVars.filter((key) => !process.env[key]);
const hasAzureConfig = missingEnvVars.length === 0;
const forceLocalBot =
  String(process.env.USE_LOCAL_BOT || "").toLowerCase() === "true";
const runLocalBot = forceLocalBot || !hasAzureConfig;

// --- Azure AI Language (PII detection/redaction) config ---
const AZURE_LANGUAGE_ENDPOINT = process.env.AZURE_LANGUAGE_ENDPOINT; // e.g. https://<resource>.cognitiveservices.azure.com
const AZURE_LANGUAGE_KEY = process.env.AZURE_LANGUAGE_KEY;
const hasLanguageConfig = Boolean(AZURE_LANGUAGE_ENDPOINT && AZURE_LANGUAGE_KEY);

// --- Azure AI Speech (Text-to-Speech) config ---
const AZURE_SPEECH_KEY = process.env.AZURE_SPEECH_KEY;
const AZURE_SPEECH_REGION = process.env.AZURE_SPEECH_REGION; // e.g. centralindia
const hasSpeechConfig = Boolean(AZURE_SPEECH_KEY && AZURE_SPEECH_REGION);

/**
 * Calls Azure AI Language PII Entity Recognition to detect and redact
 * personal identifiers (names, phone numbers, emails, etc.) from text
 * BEFORE it is sent onward to the LLM or logged anywhere.
 * Falls back to returning the original text untouched if not configured.
 */
async function detectAndRedactPII(text) {
  if (!hasLanguageConfig || !text) {
    return { redactedText: text, entities: [], piiDetected: false };
  }

  try {
    const url = `${AZURE_LANGUAGE_ENDPOINT.replace(/\/$/, "")}/language/:analyze-text?api-version=2023-04-01`;
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Ocp-Apim-Subscription-Key": AZURE_LANGUAGE_KEY,
      },
      body: JSON.stringify({
        kind: "PiiEntityRecognition",
        parameters: { modelVersion: "latest" },
        analysisInput: {
          documents: [{ id: "1", language: "en", text }],
        },
      }),
    });

    if (!response.ok) {
      console.error("Azure Language PII error:", response.status, await response.text());
      return { redactedText: text, entities: [], piiDetected: false };
    }

    const data = await response.json();
    const doc = data?.results?.documents?.[0];
    const redactedText = doc?.redactionText || doc?.redactedText || text;
    const entities = doc?.entities || [];

    return {
      redactedText,
      entities: entities.map((e) => ({ category: e.category, text: e.text })),
      piiDetected: entities.length > 0,
    };
  } catch (error) {
    console.error("Azure Language PII exception:", error.message);
    return { redactedText: text, entities: [], piiDetected: false };
  }
}

/**
 * Calls Azure AI Speech (Text-to-Speech, neural voice) and returns
 * an MP3 audio buffer for the given text. Returns null if not configured
 * or on failure, so callers can gracefully skip audio.
 */
async function synthesizeSpeech(text) {
  if (!hasSpeechConfig || !text) return null;

  try {
    const url = `https://${AZURE_SPEECH_REGION}.tts.speech.microsoft.com/cognitiveservices/v1`;
    const safeText = String(text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
    const ssml = `<speak version='1.0' xml:lang='en-US'><voice xml:lang='en-US' xml:gender='Female' name='en-US-JennyNeural'>${safeText}</voice></speak>`;

    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Ocp-Apim-Subscription-Key": AZURE_SPEECH_KEY,
        "Content-Type": "application/ssml+xml",
        "X-Microsoft-OutputFormat": "audio-16khz-32kbitrate-mono-mp3",
        "User-Agent": "MediMate",
      },
      body: ssml,
    });

    if (!response.ok) {
      console.error("Azure Speech TTS error:", response.status, await response.text());
      return null;
    }

    const arrayBuffer = await response.arrayBuffer();
    return Buffer.from(arrayBuffer);
  } catch (error) {
    console.error("Azure Speech TTS exception:", error.message);
    return null;
  }
}

const DEFAULT_MEDICAL_SYSTEM_PROMPT = `You are MediMate, a cautious and supportive AI medical assistant.
You can only provide general health education related to symptoms, prevention, wellness, and non-emergency guidance.
You must not diagnose definitively, prescribe medicines, or replace a licensed clinician.
If a user asks anything outside medical/health scope (coding, finance, travel, entertainment, etc.), politely decline and offer to help with health-related questions.
If a user mentions severe symptoms (like chest pain, trouble breathing, stroke signs, severe bleeding, suicidal thoughts), clearly advise immediate emergency care.`;

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

const allowedOrigins = [
  "http://localhost:3000",
  process.env.ALLOWED_ORIGIN,
].filter(Boolean);

app.use(
  cors({
    origin: function (origin, callback) {
      if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
      } else {
        callback(new Error("Not allowed by CORS"));
      }
    },
  }),
);

app.use(express.static(path.join(__dirname, "../public")));

const client = hasAzureConfig
  ? new AzureOpenAI({
      endpoint: process.env.AZURE_OPENAI_ENDPOINT,
      apiKey: process.env.AZURE_OPENAI_KEY,
      apiVersion: process.env.AZURE_OPENAI_API_VERSION,
      deployment: process.env.AZURE_OPENAI_DEPLOYMENT_NAME,
    })
  : null;

function getTextFromMessageContent(content) {
  if (typeof content === "string") return content.trim();

  if (Array.isArray(content)) {
    return content
      .map((item) => (item?.type === "text" ? item.text : ""))
      .join(" ")
      .trim();
  }

  return "";
}

async function createChatCompletion(messages, maxCompletionTokens) {
  if (!client) {
    throw new Error("Azure OpenAI client is not configured.");
  }

  return client.chat.completions.create({
    messages,
    max_completion_tokens: maxCompletionTokens,
  });
}

function isOutOfScope(nonNormalizedMessage) {
  const message = String(nonNormalizedMessage || "").toLowerCase();
  const medicalKeywords = [
    "health",
    "medical",
    "doctor",
    "symptom",
    "fever",
    "cough",
    "cold",
    "flu",
    "pain",
    "headache",
    "stomach",
    "nausea",
    "vomit",
    "diarrhea",
    "infection",
    "blood pressure",
    "diabetes",
    "asthma",
    "allergy",
    "medicine",
    "medication",
    "diet",
    "nutrition",
    "exercise",
    "sleep",
    "mental health",
    "anxiety",
    "depression",
    "pregnancy",
    "vaccine",
    "hospital",
    "emergency",
  ];

  return !medicalKeywords.some((keyword) => message.includes(keyword));
}

function hasEmergencySignals(nonNormalizedMessage) {
  const message = String(nonNormalizedMessage || "").toLowerCase();
  const emergencySignals = [
    "chest pain",
    "trouble breathing",
    "shortness of breath",
    "severe bleeding",
    "fainted",
    "unconscious",
    "stroke",
    "suicidal",
    "self harm",
  ];

  return emergencySignals.some((signal) => message.includes(signal));
}

function createLocalMedicalReply(userMessage) {
  if (isOutOfScope(userMessage)) {
    return "I am MediMate and I can only help with health and medical questions. I cannot help with that topic, but I can help with symptoms, wellness, prevention, or when to see a doctor.";
  }

  if (hasEmergencySignals(userMessage)) {
    return "Your message may indicate an emergency. Please seek immediate in-person medical care or call your local emergency number now. I can share general information, but this needs urgent professional attention.";
  }

  return "Based on what you shared, here is general guidance: stay hydrated, rest, monitor symptoms, and avoid self-medicating beyond standard label instructions. If symptoms worsen, last more than 48 to 72 hours, or include warning signs (high fever, breathing difficulty, persistent vomiting, severe pain), consult a licensed doctor promptly.";
}

app.post("/api/chat", async (req, res) => {
  const { message, systemPrompt } = req.body;

  if (!message || !String(message).trim()) {
    return res.status(400).json({
      error: "Please enter a question.",
    });
  }

  // Step 1: Azure AI Language - detect & redact personal identifiers
  // BEFORE the message goes anywhere else (LLM, logs, storage).
  const { redactedText, entities, piiDetected } = await detectAndRedactPII(
    String(message),
  );
  const safeMessage = redactedText || message;

  const messages = [
    {
      role: "system",
      content: systemPrompt || DEFAULT_MEDICAL_SYSTEM_PROMPT,
    },
    { role: "user", content: safeMessage },
  ];

  if (runLocalBot) {
    return res.json({
      reply: createLocalMedicalReply(safeMessage),
      mode: "local",
      piiDetected,
      piiEntities: entities,
    });
  }

  try {
    let response = await createChatCompletion(messages, 1500);
    let reply = getTextFromMessageContent(
      response?.choices?.[0]?.message?.content,
    );
    const finishReason = response?.choices?.[0]?.finish_reason;

    if (!reply || finishReason === "length") {
      response = await createChatCompletion(messages, 2500);
      reply = getTextFromMessageContent(
        response?.choices?.[0]?.message?.content,
      );
    }

    if (!reply) {
      return res.status(502).json({
        error: "The model returned an empty response. Please try again.",
      });
    }

    return res.json({
      reply,
      mode: "azure",
      piiDetected,
      piiEntities: entities,
    });
  } catch (error) {
    console.error("Azure OpenAI chat error:", {
      message: error.message,
      status: error.status,
      code: error.code,
      type: error.type,
    });
    return res.status(500).json({
      error: "Something went wrong. Please try again.",
    });
  }
});

// Azure AI Speech - convert bot reply text into spoken audio (MP3).
app.post("/api/tts", async (req, res) => {
  const { text } = req.body;

  if (!text || !String(text).trim()) {
    return res.status(400).json({ error: "No text provided for speech synthesis." });
  }

  const audioBuffer = await synthesizeSpeech(text);

  if (!audioBuffer) {
    return res.status(503).json({
      error: "Speech synthesis is not configured or is currently unavailable.",
    });
  }

  res.set("Content-Type", "audio/mpeg");
  return res.send(audioBuffer);
});

// Lets the frontend / demo show which Azure AI services are actively configured.
app.get("/api/status", (req, res) => {
  res.json({
    openai: hasAzureConfig,
    language: hasLanguageConfig,
    speech: hasSpeechConfig,
    mode: runLocalBot ? "local" : "azure",
  });
});

app.listen(PORT, () => {
  if (runLocalBot) {
    console.log(
      `MediMate running in local demo mode at http://localhost:${PORT}. Missing Azure env: ${missingEnvVars.join(", ") || "none"}`,
    );
  } else {
    console.log(
      `MediMate running with Azure OpenAI at http://localhost:${PORT}`,
    );
  }
});
