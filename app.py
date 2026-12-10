"""Karaoke Platform backend.

Flow:
  upload -> demucs (vocals/instrumental separation) -> faster-whisper (word timings) -> lyrics.json
"""
import json
import os
import shutil
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path

from dotenv import load_dotenv

# Carrega segredos (ex.: HF_TOKEN) do arquivo .env na mesma pasta do app
load_dotenv(Path(__file__).parent / ".env")

from fastapi import FastAPI, UploadFile, File, HTTPException
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware

BASE_DIR = Path(__file__).parent
SONGS_DIR = BASE_DIR / "data" / "songs"
STATIC_DIR = BASE_DIR / "static"
SONGS_DIR.mkdir(parents=True, exist_ok=True)

ALLOWED_EXT = {".mp3", ".wav", ".flac", ".m4a", ".ogg", ".opus", ".aac", ".wma"}

app = FastAPI(title="Karaoke Platform")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

# In-memory job status (also persisted in song.json)
jobs: dict[str, dict] = {}

STAGE_PROGRESS = {
    "queued": 10,
    "separating": 45,
    "transcribing": 75,
    "ready": 100,
    "error": 0,
}


def song_meta_path(song_id: str) -> Path:
    return SONGS_DIR / song_id / "song.json"


def load_meta(song_id: str) -> dict:
    p = song_meta_path(song_id)
    if not p.exists():
        raise HTTPException(404, "Música não encontrada")
    return json.loads(p.read_text(encoding="utf-8"))


def save_meta(meta: dict):
    p = song_meta_path(meta["id"])
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")


def set_status(song_id: str, status: str, error: str | None = None):
    meta = json.loads(song_meta_path(song_id).read_text(encoding="utf-8"))
    meta["status"] = status
    meta["progress"] = STAGE_PROGRESS.get(status, 0)
    if error:
        meta["error"] = error
    save_meta(meta)
    jobs[song_id] = meta


def process_song(song_id: str):
    song_dir = SONGS_DIR / song_id
    meta = json.loads(song_meta_path(song_id).read_text(encoding="utf-8"))
    try:
        # 1) Separate vocals / instrumental with demucs
        set_status(song_id, "separating")
        out_dir = song_dir / "separated"
        out_dir.mkdir(exist_ok=True)
        cmd = [
            sys.executable, "-m", "demucs",
            "--two-stems=vocals",
            "-n", "htdemucs",
            "-o", str(out_dir),
            "--device", "cpu",
            str(song_dir / meta["source_file"]),
        ]
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=7200)
        if result.returncode != 0:
            raise RuntimeError(f"Demucs falhou: {result.stderr[-2000:] if result.stderr else 'erro desconhecido'}")

        separated = out_dir / "htdemucs" / Path(meta["source_file"]).stem
        vocals = separated / "vocals.wav"
        instrumental = separated / "no_vocals.wav"
        if not vocals.exists() or not instrumental.exists():
            # demucs may place files in out_dir/<model>/<stem>
            matches = list(out_dir.rglob("vocals.wav"))
            if not matches:
                raise RuntimeError("Arquivos separados não encontrados pelo demucs")
            vocals = matches[0]
            instrumental = vocals.with_name("no_vocals.wav")
        shutil.copy2(vocals, song_dir / "vocals.wav")
        shutil.copy2(instrumental, song_dir / "instrumental.wav")

        # 2) Transcribe vocals with word timestamps
        set_status(song_id, "transcribing")
        from faster_whisper import WhisperModel

        model = WhisperModel("base", device="cpu", compute_type="int8")
        segments, info = model.transcribe(str(song_dir / "vocals.wav"), word_timestamps=True, vad_filter=True)
        words = []
        lines = []
        for seg in segments:
            line_words = []
            for w in seg.words or []:
                line_words.append({"word": w.word.strip(), "start": round(w.start, 3), "end": round(w.end, 3)})
                words.append({"word": w.word.strip(), "start": round(w.start, 3), "end": round(w.end, 3)})
            lines.append({"start": round(seg.start, 3), "end": round(seg.end, 3), "text": seg.text.strip(), "words": line_words})

        lyrics = {
            "language": info.language,
            "words": words,
            "lines": lines,
            "text": " ".join(w["word"] for w in words),
        }
        (song_dir / "lyrics.json").write_text(json.dumps(lyrics, ensure_ascii=False, indent=2), encoding="utf-8")

        meta = json.loads(song_meta_path(song_id).read_text(encoding="utf-8"))
        meta["duration"] = segments_duration(lines)
        save_meta(meta)
        set_status(song_id, "ready")
    except Exception as e:
        set_status(song_id, "error", str(e))


def segments_duration(lines):
    if not lines:
        return 0
    return round(max(l["end"] for l in lines), 2)


def process_in_background(song_id: str):
    threading.Thread(target=process_song, args=(song_id,), daemon=True).start()


@app.post("/api/upload")
async def upload(file: UploadFile = File(...)):
    name = file.filename or "audio"
    ext = Path(name).suffix.lower()
    if ext not in ALLOWED_EXT:
        raise HTTPException(400, f"Formato não suportado: {ext}. Use: {', '.join(sorted(ALLOWED_EXT))}")
    song_id = uuid.uuid4().hex[:12]
    song_dir = SONGS_DIR / song_id
    song_dir.mkdir(parents=True, exist_ok=True)
    dest = song_dir / f"source{ext}"
    with open(dest, "wb") as f:
        shutil.copyfileobj(file.file, f)
    title = Path(name).stem
    meta = {
        "id": song_id,
        "title": title,
        "original_filename": name,
        "source_file": dest.name,
        "created_at": time.time(),
        "status": "queued",
        "progress": STAGE_PROGRESS["queued"],
        "duration": None,
        "error": None,
    }
    save_meta(meta)
    jobs[song_id] = meta
    process_in_background(song_id)
    return {"id": song_id, "title": title, "status": "queued"}


@app.get("/api/songs")
def list_songs():
    out = []
    for d in SONGS_DIR.iterdir():
        if not d.is_dir():
            continue
        mp = d / "song.json"
        if not mp.exists():
            continue
        try:
            out.append(json.loads(mp.read_text(encoding="utf-8")))
        except Exception:
            continue
    out.sort(key=lambda m: m.get("created_at", 0), reverse=True)
    return out


@app.get("/api/songs/{song_id}")
def get_song(song_id: str):
    return load_meta(song_id)


@app.get("/api/songs/{song_id}/lyrics")
def get_lyrics(song_id: str):
    song_dir = SONGS_DIR / song_id
    p = song_dir / "lyrics.json"
    if not p.exists():
        raise HTTPException(404, "Letra ainda não gerada")
    return JSONResponse(json.loads(p.read_text(encoding="utf-8")))


@app.put("/api/songs/{song_id}/lyrics")
def update_lyrics(song_id: str, payload: dict):
    song_dir = SONGS_DIR / song_id
    p = song_dir / "lyrics.json"
    if not p.exists():
        raise HTTPException(404, "Letra ainda nao gerada")
    words = payload.get("words")
    lines = payload.get("lines")
    if not isinstance(words, list) or not isinstance(lines, list):
        raise HTTPException(400, "Payload invalido: esperado {words: [...], lines: [...]}")
    clean_words = []
    for w in words:
        try:
            clean_words.append({"word": str(w.get("word", "")), "start": round(float(w["start"]), 3), "end": round(float(w["end"]), 3)})
        except Exception:
            raise HTTPException(400, "Palavra invalida: %s" % w)
    clean_lines = []
    for ln in lines:
        try:
            ln_words = []
            for w in ln.get("words", []):
                ln_words.append({"word": str(w.get("word", "")), "start": round(float(w["start"]), 3), "end": round(float(w["end"]), 3)})
            text = ln.get("text") or " ".join(x["word"] for x in ln_words)
            clean_lines.append({
                "start": round(float(ln["start"]), 3) if ln.get("start") is not None else (ln_words[0]["start"] if ln_words else 0),
                "end": round(float(ln["end"]), 3) if ln.get("end") is not None else (ln_words[-1]["end"] if ln_words else 0),
                "text": str(text),
                "words": ln_words,
            })
        except Exception:
            raise HTTPException(400, "Linha invalida")
    lyrics = {
        "language": payload.get("language", "pt"),
        "words": clean_words,
        "lines": clean_lines,
        "text": " ".join(w["word"] for w in clean_words),
    }
    p.write_text(json.dumps(lyrics, ensure_ascii=False, indent=2), encoding="utf-8")
    return lyrics

@app.get("/api/songs/{song_id}/audio/{kind}")
def get_audio(song_id: str, kind: str):
    if kind not in {"instrumental", "vocals", "original"}:
        raise HTTPException(400, "Tipo inválido")
    meta = load_meta(song_id)
    song_dir = SONGS_DIR / song_id
    if kind == "instrumental":
        path = song_dir / "instrumental.wav"
    elif kind == "vocals":
        path = song_dir / "vocals.wav"
    else:
        path = song_dir / meta["source_file"]
    if not path.exists():
        raise HTTPException(404, "Áudio não encontrado")
    return FileResponse(path)


@app.delete("/api/songs/{song_id}")
def delete_song(song_id: str):
    song_dir = SONGS_DIR / song_id
    if not song_dir.exists():
        raise HTTPException(404, "Música não encontrada")
    shutil.rmtree(song_dir)
    jobs.pop(song_id, None)
    return {"ok": True}


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


@app.get("/")
def index():
    return FileResponse(STATIC_DIR / "index.html")


if __name__ == "__main__":
    import uvicorn
    print("Karaoke Platform rodando em http://127.0.0.1:8000")
    uvicorn.run("app:app", host="127.0.0.1", port=8000, reload=False)
