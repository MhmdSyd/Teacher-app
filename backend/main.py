from pathlib import Path

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

from . import auth, backup, routes
from .database import init_db, query, seed_locations

app = FastAPI(title="Teacher App")
app.include_router(auth.router)
app.include_router(routes.router)
app.include_router(backup.router)


@app.on_event("startup")
def startup():
    init_db()
    backup.start_scheduler()
    if not query("SELECT id FROM teachers WHERE username='teacher'", one=True):
        auth.create_teacher("teacher", "1234", "المعلم")  # fixed test account
    for t in query("SELECT id FROM teachers"):
        if not query("SELECT id FROM locations WHERE teacher_id=?", (t['id'],), one=True):
            seed_locations(t['id'])


FRONT = Path(__file__).resolve().parent.parent / "frontend"
app.mount("/", StaticFiles(directory=FRONT, html=True), name="frontend")
