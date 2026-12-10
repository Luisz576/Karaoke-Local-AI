const API = "/api";

const songListEl = document.getElementById("song-list");
const emptyMsg = document.getElementById("empty-msg");
const fileInput = document.getElementById("file-input");
const modal = document.getElementById("karaoke-modal");
const modalTitle = document.getElementById("karaoke-title");
const lyricsDisplay = document.getElementById("lyrics-display");
const audioEl = document.getElementById("karaoke-audio");
const btnPlay = document.getElementById("btn-play");
const btnRestart = document.getElementById("btn-restart");
const timeDisplay = document.getElementById("time-display");
const closeModalBtn = document.getElementById("close-modal");

let currentSong = null;
let lyricsData = null;
let wordEls = [];
let lineEls = [];
let activeIdx = -1;
let currentLineIdx = -1;
let hasStarted = false;
let lineWordStarts = [];

function fmtTime(s) {
  if (!s || isNaN(s)) return "0:00";
  const m = Math.floor(s / 60);
  const r = Math.floor(s % 60);
  return `${m}:${String(r).padStart(2, "0")}`;
}

function toast(msg) {
  let t = document.querySelector(".toast");
  if (!t) {
    t = document.createElement("div");
    t.className = "toast";
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.classList.remove("hidden");
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.add("hidden"), 3500);
}

function statusLabel(status) {
  return {
    queued: "Na fila",
    separating: "Separando áudio…",
    transcribing: "Gerando letra…",
    ready: "Pronta",
    error: "Erro",
  }[status] || status;
}

async function fetchSongs() {
  const res = await fetch(`${API}/songs`);
  const songs = await res.json();
  render(songs);
}

function render(songs) {
  songListEl.innerHTML = "";
  emptyMsg.style.display = songs.length ? "none" : "block";
  for (const s of songs) {
    const card = document.createElement("div");
    card.className = "song-card";
    const isReady = s.status === "ready";
    const processing = ["queued", "separating", "transcribing"].includes(s.status);
    card.innerHTML = `
      <div class="song-info">
        <div class="song-title">${escapeHtml(s.title)}</div>
        <div class="song-meta">
          <span class="badge ${s.status}">${processing ? '<span class="spinner"></span> ' : ""}${statusLabel(s.status)}</span>
          ${s.duration ? `<span>⏱ ${fmtTime(s.duration)}</span>` : ""}
          ${s.error ? `<span class="error-txt" title="${escapeHtml(s.error)}">${escapeHtml(s.error.slice(0, 60))}</span>` : ""}
        </div>
      </div>
      <div class="actions">
        <button class="btn primary" ${isReady ? "" : "disabled"} data-action="play">▶ Karaoke</button>
        <button class="btn danger" data-action="delete">🗑</button>
      </div>
    `;
	const bar = document.createElement("div");
	bar.className = "song-progress" + (processing ? " indeterminate" : "");
	bar.style.width = s.progress ? s.progress + "%" : "0%";
	card.appendChild(bar);
    const playBtn = card.querySelector('[data-action="play"]');
    const delBtn = card.querySelector('[data-action="delete"]');
    playBtn.addEventListener("click", () => openKaraoke(s));
    delBtn.addEventListener("click", () => deleteSong(s, card));
    songListEl.appendChild(card);
  }
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}

async function deleteSong(s, card) {
  if (!confirm(`Excluir "${s.title}"?`)) return;
  const res = await fetch(`${API}/songs/${s.id}`, { method: "DELETE" });
  if (res.ok) {
    toast("Música excluída");
    fetchSongs();
  } else {
    toast("Erro ao excluir");
  }
}

// Upload
fileInput.addEventListener("change", async () => {
  const file = fileInput.files[0];
  if (!file) return;
  const fd = new FormData();
  fd.append("file", file);
  try {
    toast("Enviando…");
    const res = await fetch(`${API}/upload`, { method: "POST", body: fd });
    if (!res.ok) {
      const err = await res.json();
      toast(err.detail || "Erro no upload");
      return;
    }
    toast("Música enviada! Processando…");
    fileInput.value = "";
    fetchSongs();
  } catch (e) {
    toast("Erro ao enviar");
  }
});

// Karaoke modal
async function openKaraoke(s) {
  currentSong = s;
  closeEdit();
  modalTitle.textContent = s.title;
  modal.classList.remove("hidden");
  lyricsDisplay.innerHTML = `<div class="lyrics-empty">Carregando letra…</div>`;
  audioEl.pause();
  audioEl.src = `${API}/songs/${s.id}/audio/instrumental`;

  hasStarted = false;
  lineWordStarts = [];
  try {
    const res = await fetch(`${API}/songs/${s.id}/lyrics`);
    if (!res.ok) throw new Error("Letra indisponível");
    lyricsData = await res.json();
    renderLyrics(lyricsData);
  } catch (e) {
    lyricsData = null;
    lyricsDisplay.innerHTML = `<div class="lyrics-empty">Letra não disponível ainda. O instrumental ainda está tocando.</div>`;
  }
  btnPlay.textContent = "▶ Tocar";
}

function renderLyrics(data) {
  lyricsDisplay.innerHTML = "";
  wordEls = [];
  lineEls = [];
  activeIdx = -1;
  currentLineIdx = -1;
  if (!data.lines || !data.lines.length) {
    lyricsDisplay.innerHTML = `<div class="lyrics-empty">Letra não encontrada.</div>`;
    return;
  }
  lineWordStarts = [];
  let acc = 0;
  for (const line of data.lines) {
    lineWordStarts.push(acc);
    acc += line.words.length;
  }
  renderWindow();
}

function setLyricsWindow(idx) {
  if (!lyricsData || !lyricsData.lines || !lyricsData.lines.length) return;
  currentLineIdx = Math.max(0, Math.min(idx, lyricsData.lines.length - 1));
  renderWindow();
}

function renderWindow() {
  const lines = lyricsData && lyricsData.lines;
  if (!lines || !lines.length) return;
  const total = lines.length;
  let cur;
  let range;
  if (!hasStarted) {
    // Ainda não iniciou: mostra apenas as 3 primeiras linhas
    cur = 0;
    range = [0, 1, 2].filter((i) => i < total);
  } else {
    // Tocando ou pausado com início: atual + anterior + posterior
    cur = currentLineIdx < 0 ? 0 : currentLineIdx;
    cur = Math.max(0, Math.min(cur, total - 1));
    range = [];
    for (let i = Math.max(0, cur - 1); i <= Math.min(total - 1, cur + 1); i++) range.push(i);
  }
  lyricsDisplay.innerHTML = "";
  wordEls = [];
  lineEls = [];
  for (const i of range) {
    const line = lines[i];
    const lineDiv = document.createElement("div");
    lineDiv.className = "line";
    lineDiv.dataset.line = i;
    if (hasStarted) {
      const rel = i - cur;
      if (rel === -1) lineDiv.classList.add("line-prev");
      else if (rel === 0) lineDiv.classList.add("line-current");
      else lineDiv.classList.add("line-next");
    }
    line.words.forEach((w, j) => {
      const span = document.createElement("span");
      span.className = "w";
      span.textContent = w.word;
      const gi = lineWordStarts[i] + j;
      span.dataset.idx = gi;
      if (activeIdx >= 0) {
        span.classList.toggle("active", gi === activeIdx);
        span.classList.toggle("passed", gi < activeIdx);
      }
      lineDiv.appendChild(span);
      wordEls.push(span);
      if (j < line.words.length - 1) lineDiv.appendChild(document.createTextNode(" "));
    });
    lyricsDisplay.appendChild(lineDiv);
    lineEls.push(lineDiv);
  }
  currentLineIdx = cur;
}

function currentLineForTime(t) {
  const lines = lyricsData && lyricsData.lines;
  if (!lines || !lines.length) return 0;
  let idx = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const end = (l.end != null) ? l.end : (l.words && l.words.length ? l.words[l.words.length - 1].end : 0);
    if (t >= l.start && t <= end + 0.35) { idx = i; break; }
    if (t > end) idx = i;
  }
  return idx;
}

function updateLyrics() {
  if (!lyricsData || !wordEls.length) return;
  const t = audioEl.currentTime;
  let idx = -1;
  const words = lyricsData.words;
  for (let i = 0; i < words.length; i++) {
    if (t >= words[i].start && t <= words[i].end + 0.35) { idx = i; break; }
    if (t > words[i].end) idx = i;
  }
  if (idx !== activeIdx) {
    for (const el of wordEls) {
      const gi = Number(el.dataset.idx);
      el.classList.toggle("active", gi === idx);
      el.classList.toggle("passed", gi < idx);
    }
    activeIdx = idx;
  }
  const lineIdx = currentLineForTime(t);
  if (lineIdx !== currentLineIdx) setLyricsWindow(lineIdx);
}

audioEl.addEventListener("timeupdate", () => {
  updateLyrics();
  timeDisplay.textContent = `${fmtTime(audioEl.currentTime)} / ${fmtTime(audioEl.duration || 0)}`;
});
audioEl.addEventListener("loadedmetadata", () => {
  timeDisplay.textContent = `0:00 / ${fmtTime(audioEl.duration || 0)}`;
});

btnPlay.addEventListener("click", async () => {
  if (audioEl.paused) {
    await audioEl.play();
    hasStarted = true;
    btnPlay.textContent = "⏸ Pausar";
    setLyricsWindow(currentLineIdx < 0 ? 0 : currentLineIdx);
  } else {
    audioEl.pause();
    btnPlay.textContent = "▶ Tocar";
    if (audioEl.currentTime <= 0) {
      hasStarted = false;
      activeIdx = -1;
      setLyricsWindow(0);
    }
  }
});

btnRestart.addEventListener("click", () => {
  audioEl.currentTime = 0;
  audioEl.play();
  hasStarted = true;
  btnPlay.textContent = "⏸ Pausar";
  activeIdx = -1;
  setLyricsWindow(0);
});

audioEl.addEventListener("ended", () => {
  btnPlay.textContent = "▶ Tocar";
  hasStarted = false;
  activeIdx = -1;
  setLyricsWindow(0);
});

closeModalBtn.addEventListener("click", () => {
  closeEdit();
  audioEl.pause();
  audioEl.src = "";
  hasStarted = false;
  activeIdx = -1;
  modal.classList.add("hidden");
  currentSong = null;
});

modal.addEventListener("click", (e) => {
  if (e.target === modal) {
    closeEdit();
    audioEl.pause();
    audioEl.src = "";
    hasStarted = false;
    activeIdx = -1;
    modal.classList.add("hidden");
    currentSong = null;
  }
});

// Polling while any song is processing
setInterval(async () => {
  const res = await fetch(`${API}/songs`);
  const songs = await res.json();
  render(songs);
  const processing = songs.some((s) => ["queued", "separating", "transcribing"].includes(s.status));
  if (!processing) return;
}, 4000);

// Initial load
fetchSongs();

// ===== Edit lyrics & timings =====
const btnEdit = document.getElementById("btn-edit");
const editPanel = document.getElementById("edit-panel");
const editList = document.getElementById("edit-list");
const btnSaveLyrics = document.getElementById("btn-save-lyrics");
const btnCancelEdit = document.getElementById("btn-cancel-edit");

let editing = false;

function openEdit() {
  if (!lyricsData || !lyricsData.lines || !lyricsData.lines.length) {
    toast("Nenhuma letra para editar");
    return;
  }
  editing = true;
  audioEl.pause();
  btnPlay.textContent = "▶ Tocar";
  editPanel.classList.remove("hidden");
  renderEditList();
}

function closeEdit() {
  editing = false;
  editPanel.classList.add("hidden");
  editList.innerHTML = "";
}

function renderEditList() {
  editList.innerHTML = "";
  lyricsData.lines.forEach((line, li) => {
    const lineDiv = document.createElement("div");
    lineDiv.className = "edit-line";
    const head = document.createElement("div");
    head.className = "edit-line-head";
    head.textContent = `Linha ${li + 1} · ${fmtTime(line.start)}–${fmtTime(line.end)}`;
    lineDiv.appendChild(head);
    line.words.forEach((w) => {
      const row = document.createElement("div");
      row.className = "edit-word";
      const wordInput = document.createElement("input");
      wordInput.type = "text";
      wordInput.dataset.f = "word";
      wordInput.value = w.word;
      const startInput = document.createElement("input");
      startInput.type = "number";
      startInput.step = "0.01";
      startInput.dataset.f = "start";
      startInput.value = w.start;
      const endInput = document.createElement("input");
      endInput.type = "number";
      endInput.step = "0.01";
      endInput.dataset.f = "end";
      endInput.value = w.end;
      row.appendChild(wordInput);
      row.appendChild(startInput);
      row.appendChild(endInput);
      lineDiv.appendChild(row);
    });
    editList.appendChild(lineDiv);
  });
}

function collectEdited() {
  const lines = [];
  const words = [];
  for (const lineEl of editList.querySelectorAll(".edit-line")) {
    const lineWords = [];
    for (const row of lineEl.querySelectorAll(".edit-word")) {
      const word = row.querySelector('input[data-f="word"]').value.trim();
      const start = parseFloat(row.querySelector('input[data-f="start"]').value);
      const end = parseFloat(row.querySelector('input[data-f="end"]').value);
      if (!word) continue;
      if (isNaN(start) || isNaN(end)) return null;
      const w = { word, start, end };
      words.push(w);
      lineWords.push(w);
    }
    if (!lineWords.length) continue;
    lines.push({
      start: lineWords[0].start,
      end: lineWords[lineWords.length - 1].end,
      text: lineWords.map((x) => x.word).join(" "),
      words: lineWords,
    });
  }
  return { words, lines };
}

async function saveLyrics() {
  if (!currentSong || !lyricsData) return;
  const data = collectEdited();
  if (!data) {
    toast("Preencha a palavra e os tempos de todos os campos");
    return;
  }
  if (!data.lines.length) {
    toast("Não há letra para salvar");
    return;
  }
  try {
    const res = await fetch(`${API}/songs/${currentSong.id}/lyrics`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ words: data.words, lines: data.lines, language: lyricsData.language || "pt" }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      toast(err.detail || "Erro ao salvar");
      return;
    }
    lyricsData = await res.json();
    closeEdit();
    activeIdx = -1;
    currentLineIdx = -1;
    hasStarted = false;
    renderLyrics(lyricsData);
    toast("Letra salva!");
  } catch (e) {
    toast("Erro ao salvar");
  }
}

btnEdit.addEventListener("click", () => {
  if (editing) closeEdit();
  else openEdit();
});
btnCancelEdit.addEventListener("click", closeEdit);
btnSaveLyrics.addEventListener("click", saveLyrics);

