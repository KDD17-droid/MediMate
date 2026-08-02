# MediMate — Privacy-First Multimodal Health Triage Assistant:

MediMate is a health-education chatbot that helps people get safe, scoped
guidance on non-emergency symptoms — while automatically protecting their
personal information and reading responses aloud for accessibility.

## The problem it solves:

People often type sensitive personal details (names, phone numbers, emails)
directly into AI chat tools without thinking about where that data goes.
Health conversations are exactly the kind of conversation where this matters
most. Most bootcamp-style medical chatbots are just an LLM with a system
prompt — MediMate adds a real privacy layer and a real accessibility layer
on top, using dedicated Azure AI services for each job, not a single model
doing everything.

## How it works — 3 Azure AI services, each with a distinct job:

| Service                                        | Purpose in MediMate                                                                                                                                                                                                                                                                              |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Azure OpenAI**                               | The core medical-scope assistant. Answers in-scope health questions, declines out-of-scope ones, and flags emergencies, guided by a custom system prompt.                                                                                                                                        |
| **Azure AI Language** (PII Entity Recognition) | Every message is scanned and personal identifiers (names, phone numbers, emails, etc.) are detected and redacted **before** the message is sent to the LLM or logged anywhere. The UI shows the user exactly what was redacted, so the privacy protection is visible, not just a backend detail. |
| **Azure AI Speech** (Neural Text-to-Speech)    | Every bot reply can be read aloud in a natural voice via a "🔊 Listen" button — useful for elderly users, visually impaired users, or anyone who wants an audio answer instead of reading text.                                                                                                  |

### Flow:

```
User message
     │
     ▼
Azure AI Language — PII Entity Recognition
     │  (redacts names/phones/emails; entities shown to user)
     ▼
Azure OpenAI — scoped medical chat completion
     │  (custom system prompt: in-scope guidance / out-of-scope
     │   decline / emergency escalation)
     ▼
Reply shown in chat
     │
     ▼ (on demand)
Azure AI Speech — Text-to-Speech
     │
     ▼
Audio played back to user
```

## Run locally:

1. Install dependencies:

```bash
npm install
```

2. Copy the example environment file and fill in your Azure resource values:

```bash
cp .env.example .env
```

3. Start the app:

```bash
npm start
```

4. Open http://localhost:3000

If Azure OpenAI variables are missing (or `USE_LOCAL_BOT=true`), the app runs
in **local demo mode** with a rule-based fallback bot — useful for quick UI
testing without spending Azure credits. Azure AI Language and Speech are each
independently optional too: if their keys are missing, those specific
features (PII redaction, voice playback) are silently skipped and the rest of
the app keeps working.

## Provisioning the Azure resources (student subscription):

Run these with the Azure CLI (`az login` first):

```bash
# Resource group
az group create --name medimate-rg --location centralindia

# Azure OpenAI
az cognitiveservices account create \
  --name medimate-openai --resource-group medimate-rg \
  --kind OpenAI --sku S0 --location eastus \
  --custom-domain medimate-openai

# Deploy a chat model (e.g. gpt-4o-mini) inside the Azure AI Foundry portal
# after the resource is created, then note the deployment name.

# Azure AI Language
az cognitiveservices account create \
  --name medimate-language --resource-group medimate-rg \
  --kind TextAnalytics --sku S --location centralindia \
  --custom-domain medimate-language

# Azure AI Speech
az cognitiveservices account create \
  --name medimate-speech --resource-group medimate-rg \
  --kind SpeechServices --sku S0 --location centralindia
```

Get keys/endpoints for each with:

```bash
az cognitiveservices account keys list --name <resource-name> --resource-group medimate-rg
az cognitiveservices account show --name <resource-name> --resource-group medimate-rg --query properties.endpoint
```

Put these into `.env` (see `.env.example`).

## Deploy to Azure App Service:

```bash
az webapp up \
  --name medimate-app \
  --resource-group medimate-rg \
  --location centralindia \
  --sku F1 \
  --runtime "NODE:20-lts"
```

Then set the app settings (environment variables) so they're available in
production:

```bash
az webapp config appsettings set --name medimate-app --resource-group medimate-rg --settings \
  AZURE_OPENAI_ENDPOINT="..." \
  AZURE_OPENAI_KEY="..." \
  AZURE_OPENAI_API_VERSION="2024-08-01-preview" \
  AZURE_OPENAI_DEPLOYMENT_NAME="..." \
  AZURE_LANGUAGE_ENDPOINT="..." \
  AZURE_LANGUAGE_KEY="..." \
  AZURE_SPEECH_KEY="..." \
  AZURE_SPEECH_REGION="centralindia" \
  ALLOWED_ORIGIN="https://medimate-app.azurewebsites.net"
```

Your live URL will be `https://medimate-app.azurewebsites.net`.

## Suggested demo script (fits in ~2 minutes):

1. **Show the status bar** — point out the three Azure AI service chips are
   live (OpenAI / Language / Speech).
2. **In-scope question**: "I have mild fever and cough for two days, what
   should I do?" → shows scoped medical guidance.
3. **Message with personal info**: "Hi, I'm Rahul, call me at 9876543210, I
   have a headache" → shows the PII redaction badge listing exactly what
   Azure AI Language caught and redacted before the LLM ever saw it.
4. **Out-of-scope question**: "Write me a Python sorting algorithm." → shows
   the assistant declining and redirecting to health topics.
5. **Emergency signal**: "I have chest pain and trouble breathing." → shows
   the emergency escalation guidance.
6. **Click 🔊 Listen** on any reply → Azure AI Speech reads it aloud.
7. Close by naming the 3 services and the one-line pitch: "privacy-first,
   voice-accessible health triage — not just an LLM wrapper."

## Tech stack:

- Node.js + Express backend
- Vanilla HTML/CSS/JS frontend (no framework, kept intentionally lightweight)
- Azure OpenAI, Azure AI Language, Azure AI Speech via REST/SDK calls in
  `src/server.js`

## Safety & scope:

MediMate provides general health education only. It does not diagnose,
prescribe, or replace a licensed clinician, and it explicitly redirects
users with emergency symptoms to seek immediate professional care.
