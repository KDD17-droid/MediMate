const composerForm = document.getElementById("composerForm");
const sendBtn = document.getElementById("sendBtn");
const userInput = document.getElementById("userInput");
const chatBox = document.getElementById("chatBox");
const systemPrompt = document.getElementById("systemPrompt");
const statusBar = document.getElementById("statusBar");
const ttsAudio = document.getElementById("ttsAudio");

let ticketCount = 0;

function nextTicketNo() {
  ticketCount += 1;
  return `No. ${String(ticketCount).padStart(3, "0")}`;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function addTicket(text, who, kind) {
  const article = document.createElement("article");
  article.classList.add("ticket", `ticket-${kind}`);
  article.innerHTML = `
    <div class="ticket-meta">
      <span class="ticket-no">${nextTicketNo()}</span>
      <span class="ticket-who">${who}</span>
    </div>
    <p class="ticket-body">${escapeHtml(text)}</p>
  `;
  chatBox.appendChild(article);
  chatBox.scrollTop = chatBox.scrollHeight;
  return article;
}

function addLoadingTicket() {
  const article = document.createElement("article");
  article.classList.add("ticket", "ticket-bot", "ticket-loading");
  article.innerHTML = `
    <div class="ticket-meta">
      <span class="ticket-no">···</span>
      <span class="ticket-who">MediMate</span>
    </div>
    <p class="ticket-body">Reviewing your message…</p>
  `;
  chatBox.appendChild(article);
  chatBox.scrollTop = chatBox.scrollHeight;
  return article;
}

// Visually redacts any entity text found inside the user's own message,
// so the person watches their personal identifiers get blacked out.
function applyRedactionToTicket(ticketEl, originalText, entities) {
  if (!entities || entities.length === 0) return;

  let html = escapeHtml(originalText);
  const seen = new Set();

  entities.forEach((entity) => {
    const raw = entity.text;
    if (!raw || seen.has(raw)) return;
    seen.add(raw);
    const escapedRaw = escapeHtml(raw);
    const mask = "█".repeat(Math.max(3, escapedRaw.length));
    html = html.split(escapedRaw).join(`<span class="redact">${mask}</span>`);
  });

  const bodyEl = ticketEl.querySelector(".ticket-body");
  bodyEl.innerHTML = html;

  const categories = entities.map((e) => e.category).join(", ");
  const stamp = document.createElement("span");
  stamp.classList.add("stamp");
  stamp.textContent = `redacted · azure ai language · ${entities.length} entity(ies): ${categories}`;
  ticketEl.appendChild(stamp);
}

function addPlayButton(ticketEl, text) {
  const btn = document.createElement("button");
  btn.classList.add("play-reply");
  btn.setAttribute("aria-label", "Play this reply aloud");
  btn.innerHTML = `<span class="wave"><span></span><span></span><span></span><span></span></span><span class="play-label">Play reply</span>`;

  function setIdle() {
    btn.disabled = false;
    btn.classList.remove("playing");
    btn.querySelector(".play-label").textContent = "Play reply";
    btn.dataset.playing = "false";
  }

  function setPlaying() {
    btn.disabled = false;
    btn.classList.add("playing");
    btn.querySelector(".play-label").textContent = "Stop";
    btn.dataset.playing = "true";
  }

  btn.addEventListener("click", async () => {
    if (btn.dataset.playing === "true") {
      ttsAudio.pause();
      ttsAudio.currentTime = 0;
      setIdle();
      return;
    }

    ttsAudio.pause();
    ttsAudio.currentTime = 0;
    document.querySelectorAll(".play-reply").forEach((otherBtn) => {
      otherBtn.disabled = false;
      otherBtn.classList.remove("playing");
      const label = otherBtn.querySelector(".play-label");
      if (label) label.textContent = "Play reply";
      otherBtn.dataset.playing = "false";
    });

    btn.disabled = true;
    btn.querySelector(".play-label").textContent = "Loading…";
    try {
      const res = await fetch("/api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!res.ok) throw new Error("TTS unavailable");
      const blob = await res.blob();
      ttsAudio.src = URL.createObjectURL(blob);
      await ttsAudio.play();
      setPlaying();
    } catch (err) {
      alert("Voice playback is unavailable right now.");
      setIdle();
    }
  });

  ttsAudio.addEventListener("ended", () => {
    if (btn.dataset.playing === "true") setIdle();
  });

  ticketEl.appendChild(btn);
  chatBox.scrollTop = chatBox.scrollHeight;
}

async function loadStatus() {
  try {
    const res = await fetch("/api/status");
    const data = await res.json();

    const row = (name, active) => `
      <div class="vital">
        <span class="vital-name">
          <span class="led ${active ? "on" : ""}"></span>${name}
        </span>
        <span class="vital-state ${active ? "on" : ""}">${active ? "live" : "offline"}</span>
      </div>
    `;

    statusBar.innerHTML =
      row("Azure OpenAI", data.openai) +
      row("Azure AI Language", data.language) +
      row("Azure AI Speech", data.speech) +
      `<div class="mode-line">mode: ${data.mode}</div>`;
  } catch (err) {
    statusBar.innerHTML =
      '<p class="vitals-loading">Could not read service status.</p>';
  }
}

async function sendMessage() {
  const message = userInput.value.trim();
  if (!message) return;

  const userTicket = addTicket(message, "You", "user");
  userInput.value = "";
  sendBtn.disabled = true;

  const loadingTicket = addLoadingTicket();

  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message,
        systemPrompt: systemPrompt.value,
      }),
    });

    const data = await response.json();
    chatBox.removeChild(loadingTicket);

    if (!response.ok) {
      addTicket(
        data.error || "Something went wrong. Please try again.",
        "MediMate",
        "bot",
      );
      return;
    }

    if (data.piiDetected && Array.isArray(data.piiEntities)) {
      applyRedactionToTicket(userTicket, message, data.piiEntities);
    }

    if (typeof data.reply === "string" && data.reply.trim()) {
      const botTicket = addTicket(data.reply.trim(), "MediMate", "bot");
      addPlayButton(botTicket, data.reply.trim());
    } else {
      addTicket(
        "I do not have enough information to answer that yet.",
        "MediMate",
        "bot",
      );
    }
  } catch (error) {
    chatBox.removeChild(loadingTicket);
    addTicket("Error connecting to server. Please refresh.", "MediMate", "bot");
  }

  sendBtn.disabled = false;
}

loadStatus();

composerForm.addEventListener("submit", (e) => {
  e.preventDefault();
  sendMessage();
});
