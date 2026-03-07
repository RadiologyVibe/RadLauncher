import os
import sys
import socket
import subprocess
import threading
from collections import deque
from contextlib import asynccontextmanager
from datetime import datetime
from typing import Dict

import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, JSONResponse

# ─── App Registry ─────────────────────────────────────────────────────────────
APPS = {
    "radsigns": {
        "name": "RadSigns",
        "module": "radsigns.main",
        "port": 8500,
        "description": "Classic Radiology Signs Encyclopedia with quiz mode",
        "category": "Education",
        "color": "#2c7be5",
        "icon": "journals",
        "liveUrl": "https://radiologyvibe.github.io/RadSigns/",
    },
    "diffdx": {
        "name": "DiffDx Builder",
        "module": "diffdx.main",
        "port": 8600,
        "description": "Differential Diagnosis Builder — organ system findings to ranked DDx",
        "category": "Education",
        "color": "#0ea5e9",
        "icon": "diagram-3",
        "liveUrl": "https://radiologyvibe.github.io/DiffDx/",
    },
    "raddose": {
        "name": "RadDose",
        "module": "raddose.main",
        "port": 8700,
        "description": "Radiation Dose Educator — dose lookup, comparison, pregnancy calculator",
        "category": "Education",
        "color": "#7c3aed",
        "icon": "radioactive",
        "liveUrl": "https://radiologyvibe.github.io/RadDose/",
    },
    "diagaccuracy": {
        "name": "DiagAccuracy",
        "module": "diagaccuracy.main",
        "port": 8800,
        "description": "Diagnostic Accuracy Workbench — 2×2 table, ROC curve, sample size, kappa, QUADAS-2",
        "category": "Research",
        "color": "#0f766e",
        "icon": "graph-up",
        "liveUrl": "https://radiologyvibe.github.io/DiagAccuracy/",
    },
    "contrastsafe": {
        "name": "ContrastSafe",
        "module": "contrastsafe.main",
        "port": 8900,
        "description": "Contrast Administration Dashboard — iodinated & GBCA safety, reaction protocols",
        "category": "Clinical",
        "color": "#dc2626",
        "icon": "shield-plus",
        "liveUrl": "https://radiologyvibe.github.io/ContrastSafe/",
    },
}

# ─── Process Registry ─────────────────────────────────────────────────────────
# app_id -> { process, logs, started_at, thread }
_procs: Dict[str, dict] = {}


def _log_reader(app_id: str, proc: subprocess.Popen, logs: deque):
    """Background thread: continuously reads stdout into the deque."""
    try:
        for line in proc.stdout:
            logs.append(line.rstrip())
    except Exception:
        pass


def _port_open(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.3)
        return s.connect_ex(("127.0.0.1", port)) == 0


def _is_running(app_id: str) -> bool:
    entry = _procs.get(app_id)
    if not entry:
        return False
    return entry["process"].poll() is None


# ─── Lifespan ─────────────────────────────────────────────────────────────────
@asynccontextmanager
async def lifespan(_app):
    yield
    for entry in _procs.values():
        try:
            entry["process"].terminate()
            entry["process"].wait(timeout=3)
        except Exception:
            pass


# ─── FastAPI App ───────────────────────────────────────────────────────────────
app = FastAPI(title="RadLauncher", lifespan=lifespan)

static_dir = os.path.join(os.path.dirname(__file__), "static")
app.mount("/static", StaticFiles(directory=static_dir), name="static")


@app.get("/")
async def root():
    return FileResponse(os.path.join(static_dir, "index.html"))


# ─── API ──────────────────────────────────────────────────────────────────────
@app.get("/api/apps")
async def get_apps():
    return APPS


@app.get("/api/status")
async def get_status():
    result = {}
    for app_id, meta in APPS.items():
        managed = _is_running(app_id)
        port_active = _port_open(meta["port"])
        entry = _procs.get(app_id)
        result[app_id] = {
            "running": managed or port_active,
            "managed": managed,
            "external": port_active and not managed,
            "port": meta["port"],
            "started_at": entry["started_at"].isoformat() if entry and managed else None,
        }
    return result


@app.post("/api/start/{app_id}")
async def start_app(app_id: str):
    if app_id not in APPS:
        raise HTTPException(404, "App not found")
    meta = APPS[app_id]

    if _is_running(app_id):
        return {"ok": True, "message": f"{meta['name']} is already running on port {meta['port']}"}

    if _port_open(meta["port"]):
        return JSONResponse(status_code=409, content={
            "ok": False,
            "message": f"Port {meta['port']} is already in use by an external process."
        })

    logs: deque = deque(maxlen=300)
    logs.append(f"[{datetime.now().strftime('%H:%M:%S')}] Starting {meta['name']}...")

    proc = subprocess.Popen(
        [sys.executable, "-m", meta["module"]],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
    )

    thread = threading.Thread(target=_log_reader, args=(app_id, proc, logs), daemon=True)
    thread.start()

    _procs[app_id] = {
        "process": proc,
        "logs": logs,
        "started_at": datetime.now(),
        "thread": thread,
    }

    return {"ok": True, "message": f"{meta['name']} started on port {meta['port']}"}


@app.post("/api/stop/{app_id}")
async def stop_app(app_id: str):
    if app_id not in APPS:
        raise HTTPException(404, "App not found")
    meta = APPS[app_id]

    if not _is_running(app_id):
        _procs.pop(app_id, None)
        return {"ok": True, "message": f"{meta['name']} is not running"}

    proc = _procs[app_id]["process"]
    try:
        proc.terminate()
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()

    _procs.pop(app_id, None)
    return {"ok": True, "message": f"{meta['name']} stopped"}


@app.post("/api/start-all")
async def start_all():
    results = []
    for app_id in APPS:
        r = await start_app(app_id)
        results.append({"app": app_id, **r})
    return results


@app.post("/api/stop-all")
async def stop_all():
    results = []
    for app_id in APPS:
        r = await stop_app(app_id)
        results.append({"app": app_id, **r})
    return results


@app.get("/api/logs/{app_id}")
async def get_logs(app_id: str):
    if app_id not in APPS:
        raise HTTPException(404, "App not found")
    entry = _procs.get(app_id)
    return {"logs": list(entry["logs"])[-100:] if entry else []}


# ─── Entry Point ──────────────────────────────────────────────────────────────
PORT = 7500


def run():
    print(f"\n  RadLauncher — Radiology App Dashboard")
    print(f"  Open: http://localhost:{PORT}\n")
    uvicorn.run("radlauncher.main:app", host="0.0.0.0", port=PORT, reload=False)


if __name__ == "__main__":
    run()
