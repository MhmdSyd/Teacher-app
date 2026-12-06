import json
import threading
import time
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from . import google_api as g
from .auth import current_teacher
from .config import BACKUP_HOUR
from .database import execute, get_db, query

router = APIRouter(prefix="/api/backup")


# ---------- export / import of one teacher's data ----------
def export_data(tid):
    q = lambda sql, a=(): [dict(r) for r in query(sql, a)]
    t = dict(query("SELECT name,subject,phone FROM teachers WHERE id=?", (tid,), one=True))
    events = q("SELECT * FROM events WHERE teacher_id=?", (tid,))
    for e in events:
        e["student_ids"] = [r["student_id"] for r in query("SELECT student_id FROM event_students WHERE event_id=?", (e["id"],))]
        e["exceptions"] = [r["day"] for r in query("SELECT day FROM event_exceptions WHERE event_id=?", (e["id"],))]
    return {
        "version": 1, "exported_at": datetime.now().isoformat(timespec="seconds"), "profile": t,
        "settings": q("SELECT default_reminder,permanent_link FROM settings WHERE teacher_id=?", (tid,)),
        "locations": [r["name"] for r in query("SELECT name FROM locations WHERE teacher_id=? ORDER BY id", (tid,))],
        "students": q("SELECT * FROM students WHERE teacher_id=?", (tid,)),
        "payments": q("SELECT p.student_id,p.month,p.amount,p.paid_date FROM payments p "
                      "JOIN students s ON s.id=p.student_id WHERE s.teacher_id=?", (tid,)),
        "events": events,
    }


def import_data(tid, d):
    conn = get_db()
    try:
        with conn:
            for tbl in ("students", "events", "locations"):  # children are removed by ON DELETE CASCADE
                conn.execute(f"DELETE FROM {tbl} WHERE teacher_id=?", (tid,))
            smap = {}
            for s in d["students"]:
                smap[s["id"]] = conn.execute(
                    "INSERT INTO students(teacher_id,name,age,pay_type,fee,parent_name,parent_phone,start_date,notes,created_at) "
                    "VALUES(?,?,?,?,?,?,?,?,?,?)",
                    (tid, s["name"], s.get("age"), s.get("pay_type", "prepaid"), s.get("fee", 0), s.get("parent_name", ""),
                     s.get("parent_phone", ""), s.get("start_date", ""), s.get("notes", ""),
                     s.get("created_at") or datetime.now().date().isoformat())).lastrowid
            for p in d["payments"]:
                if p["student_id"] in smap:
                    conn.execute("INSERT OR IGNORE INTO payments(student_id,month,amount,paid_date) VALUES(?,?,?,?)",
                                 (smap[p["student_id"]], p["month"], p["amount"], p["paid_date"]))
            for e in d["events"]:
                eid = conn.execute(
                    "INSERT INTO events(teacher_id,kind,title,start,duration,link,reminder,repeat,repeat_until) VALUES(?,?,?,?,?,?,?,?,?)",
                    (tid, e["kind"], e.get("title", ""), e["start"], e.get("duration", 60), e.get("link", ""),
                     e.get("reminder", 15), e.get("repeat", "none"), e.get("repeat_until", ""))).lastrowid
                for sid in e.get("student_ids", []):
                    if sid in smap:
                        conn.execute("INSERT OR IGNORE INTO event_students(event_id,student_id) VALUES(?,?)", (eid, smap[sid]))
                for day in e.get("exceptions", []):
                    conn.execute("INSERT OR IGNORE INTO event_exceptions(event_id,day) VALUES(?,?)", (eid, day))
            for n in d.get("locations", []):
                conn.execute("INSERT OR IGNORE INTO locations(teacher_id,name) VALUES(?,?)", (tid, n))
            for st in d.get("settings", [])[:1]:
                conn.execute("INSERT OR REPLACE INTO settings(teacher_id,default_reminder,permanent_link) VALUES(?,?,?)",
                             (tid, st["default_reminder"], st["permanent_link"]))
            pr = d.get("profile") or {}
            if pr.get("name"):
                conn.execute("UPDATE teachers SET name=?,subject=?,phone=? WHERE id=?",
                             (pr["name"], pr.get("subject", ""), pr.get("phone", ""), tid))
    finally:
        conn.close()


# ---------- google access ----------
def access_token(tid):
    row = query("SELECT g_refresh FROM teachers WHERE id=?", (tid,), one=True)
    if not row or not row["g_refresh"]:
        raise HTTPException(400, "لا يوجد تصريح Google دائم. سجّل الخروج ثم ادخل بحساب Google مرة أخرى.")
    try:
        return g.refresh_access(row["g_refresh"])
    except g.GoogleError as e:
        if e.code == "invalid_grant":  # revoked or expired
            execute("UPDATE teachers SET g_refresh='' WHERE id=?", (tid,))
            raise HTTPException(400, "انتهى تصريح Google. سجّل الخروج ثم ادخل بحساب Google مرة أخرى.")
        raise HTTPException(502, str(e))


def run_backup(tid):
    at = access_token(tid)
    try:
        g.upload_backup(at, json.dumps(export_data(tid), ensure_ascii=False))
    except g.GoogleError as e:
        raise HTTPException(502, str(e))
    now = datetime.now().isoformat(timespec="minutes")
    execute("UPDATE teachers SET last_backup=?,backup_error='' WHERE id=?", (now, tid))
    return now


# ---------- routes ----------
@router.get("/status")
def status(t=Depends(current_teacher)):
    r = query("SELECT g_refresh,auto_backup,last_backup,backup_error FROM teachers WHERE id=?", (t["id"],), one=True)
    return {"can_backup": bool(r["g_refresh"]), "auto_backup": bool(r["auto_backup"]),
            "last_backup": r["last_backup"] or "", "error": r["backup_error"] or "", "hour": BACKUP_HOUR}


@router.get("/remote")
def remote(t=Depends(current_teacher)):
    try:
        f = g.find_backup(access_token(t["id"]))
    except g.GoogleError as e:
        raise HTTPException(502, str(e))
    return {"exists": bool(f), "modified": f["modifiedTime"] if f else ""}


@router.post("/now")
def backup_now(t=Depends(current_teacher)):
    return {"ok": True, "time": run_backup(t["id"])}


@router.post("/restore")
def restore(t=Depends(current_teacher)):
    try:
        text = g.download_backup(access_token(t["id"]))
    except g.GoogleError as e:
        raise HTTPException(502, str(e))
    if not text:
        raise HTTPException(404, "لا توجد نسخة احتياطية على Google Drive")
    try:
        data = json.loads(text)
        if data.get("version") != 1:
            raise ValueError
        import_data(t["id"], data)
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(400, "ملف النسخة الاحتياطية غير صالح")
    return {"ok": True}


class BackupSettings(BaseModel):
    auto_backup: bool


@router.put("/settings")
def backup_settings(d: BackupSettings, t=Depends(current_teacher)):
    execute("UPDATE teachers SET auto_backup=? WHERE id=?", (1 if d.auto_backup else 0, t["id"]))
    return {"ok": True}


# ---------- nightly scheduler ----------
def _loop():
    tried = {}
    while True:
        time.sleep(60)
        try:
            now = datetime.now()
            if now.hour < BACKUP_HOUR:
                continue
            today = now.date().isoformat()
            for r in query("SELECT id,last_backup FROM teachers WHERE auto_backup=1 AND g_refresh!=''"):
                if (r["last_backup"] or "")[:10] == today or tried.get(r["id"]) == today:
                    continue
                tried[r["id"]] = today  # one attempt per day
                try:
                    run_backup(r["id"])
                except Exception as e:
                    execute("UPDATE teachers SET backup_error=? WHERE id=?", (str(getattr(e, "detail", e))[:200], r["id"]))
        except Exception:
            pass


def start_scheduler():
    threading.Thread(target=_loop, daemon=True).start()
