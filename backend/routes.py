from datetime import date, datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel

from .auth import current_teacher
from .database import execute, query

router = APIRouter(prefix="/api")


# ---------- payment status ----------
def payment_status(s, paid: set, today: date):
    """returns (status, month_to_pay). status: paid | due | late | not_due"""
    cur = today.strftime("%Y-%m")
    prev_last = today.replace(day=1) - timedelta(days=1)
    prev = prev_last.strftime("%Y-%m")
    try:
        start = date.fromisoformat(s["start_date"] or s["created_at"])
    except ValueError:
        start = today
    if s["pay_type"] == "postpaid":  # pays 25 -> end of month
        if start <= prev_last and prev not in paid:
            return "late", prev
        if cur in paid:
            return "paid", cur
        return ("due" if today.day >= 25 else "not_due"), cur
    # prepaid: pays 1 -> 5
    if cur in paid:
        return "paid", cur
    if start.strftime("%Y-%m") == cur and start.day > 5:
        return "due", cur  # joined mid-month
    return ("due" if today.day <= 5 else "late"), cur


# ---------- students ----------
class StudentIn(BaseModel):
    name: str
    age: int | None = None
    pay_type: str = "prepaid"
    fee: float = 0
    parent_name: str = ""
    parent_phone: str = ""
    start_date: str = ""
    notes: str = ""


def check_student(d: StudentIn):
    if not d.name.strip():
        raise HTTPException(400, "اسم الطالب مطلوب")
    if d.pay_type not in ("prepaid", "postpaid"):
        raise HTTPException(400, "نوع الدفع غير صحيح")
    if d.start_date:
        try:
            date.fromisoformat(d.start_date)
        except ValueError:
            raise HTTPException(400, "تاريخ البدء غير صحيح")


def students_with_status(tid, only_id=None):
    sql = "SELECT * FROM students WHERE teacher_id=?" + (" AND id=?" if only_id else "") + " ORDER BY name"
    rows = query(sql, (tid, only_id) if only_id else (tid,))
    pays = {}
    for p in query("SELECT student_id,month FROM payments WHERE student_id IN "
                   "(SELECT id FROM students WHERE teacher_id=?)", (tid,)):
        pays.setdefault(p["student_id"], set()).add(p["month"])
    out = []
    for r in rows:
        d = dict(r)
        d["status"], d["pay_month"] = payment_status(r, pays.get(r["id"], set()), date.today())
        out.append(d)
    return out


def own_student(sid, tid):
    if not query("SELECT id FROM students WHERE id=? AND teacher_id=?", (sid, tid), one=True):
        raise HTTPException(404, "الطالب غير موجود")


@router.get("/students")
def list_students(t=Depends(current_teacher)):
    return students_with_status(t["id"])


@router.post("/students")
def add_student(d: StudentIn, t=Depends(current_teacher)):
    check_student(d)
    execute("INSERT INTO students(teacher_id,name,age,pay_type,fee,parent_name,parent_phone,start_date,notes) "
            "VALUES(?,?,?,?,?,?,?,?,?)",
            (t["id"], d.name.strip(), d.age, d.pay_type, d.fee, d.parent_name, d.parent_phone, d.start_date, d.notes))
    return {"ok": True}


@router.put("/students/{sid}")
def edit_student(sid: int, d: StudentIn, t=Depends(current_teacher)):
    own_student(sid, t["id"])
    check_student(d)
    execute("UPDATE students SET name=?,age=?,pay_type=?,fee=?,parent_name=?,parent_phone=?,start_date=?,notes=? "
            "WHERE id=?",
            (d.name.strip(), d.age, d.pay_type, d.fee, d.parent_name, d.parent_phone, d.start_date, d.notes, sid))
    return {"ok": True}


@router.delete("/students/{sid}")
def del_student(sid: int, t=Depends(current_teacher)):
    own_student(sid, t["id"])
    execute("DELETE FROM students WHERE id=?", (sid,))
    return {"ok": True}


class PayIn(BaseModel):
    amount: float | None = None


@router.post("/students/{sid}/pay")
def pay(sid: int, d: PayIn, t=Depends(current_teacher)):
    own_student(sid, t["id"])
    s = students_with_status(t["id"], sid)[0]
    if s["status"] == "paid":
        raise HTTPException(400, "تم الدفع بالفعل")
    execute("INSERT OR IGNORE INTO payments(student_id,month,amount,paid_date) VALUES(?,?,?,?)",
            (sid, s["pay_month"], d.amount if d.amount is not None else s["fee"], date.today().isoformat()))
    return {"ok": True, "month": s["pay_month"]}


@router.get("/students/{sid}/payments")
def student_payments(sid: int, t=Depends(current_teacher)):
    own_student(sid, t["id"])
    return [dict(r) for r in query("SELECT month,amount,paid_date FROM payments WHERE student_id=? ORDER BY month DESC", (sid,))]


# ---------- events ----------
class EventIn(BaseModel):
    kind: str = "lecture"
    title: str = ""
    start: str
    duration: int = 60
    link: str = ""
    reminder: int = 15
    student_ids: list[int] = []
    repeat: str = "none"  # none | weekly
    repeat_until: str = ""


def expand(rows, frm: datetime, to: datetime):
    """Turns stored events into concrete occurrences between frm and to."""
    out = []
    for r in rows:
        s = datetime.fromisoformat(r["start"])
        if r["repeat"] != "weekly":
            if frm <= s < to:
                out.append(dict(r))
            continue
        skip = {e["day"] for e in query("SELECT day FROM event_exceptions WHERE event_id=?", (r["id"],))}
        until = date.fromisoformat(r["repeat_until"]) if r["repeat_until"] else None
        k = 0 if frm.date() <= s.date() else -(-(frm.date() - s.date()).days // 7)
        while True:
            occ = s + timedelta(weeks=k)
            if occ >= to or (until and occ.date() > until):
                break
            if occ >= frm and occ.date().isoformat() not in skip:
                out.append({**dict(r), "start": occ.strftime("%Y-%m-%dT%H:%M")})
            k += 1
    return out


def events_between(tid, frm: datetime, to: datetime):
    f, t = frm.strftime("%Y-%m-%dT%H:%M"), to.strftime("%Y-%m-%dT%H:%M")
    rows = query("SELECT * FROM events WHERE teacher_id=? AND ((repeat!='weekly' AND start>=? AND start<?) "
                 "OR (repeat='weekly' AND start<? AND (repeat_until='' OR repeat_until>=?)))",
                 (tid, f, t, t, frm.date().isoformat()))
    return sorted(expand(rows, frm, to), key=lambda e: e["start"])


def events_out(rows):
    ids = list({r["id"] for r in rows})
    names = {}
    if ids:
        q = ",".join("?" * len(ids))
        for r in query(f"SELECT es.event_id,s.id,s.name FROM event_students es "
                       f"JOIN students s ON s.id=es.student_id WHERE es.event_id IN ({q})", ids):
            names.setdefault(r["event_id"], []).append({"id": r["id"], "name": r["name"]})
    return [{**dict(r), "students": names.get(r["id"], []), "occ": r["start"][:10]} for r in rows]


def save_event(eid, d: EventIn, tid):
    if d.kind not in ("lecture", "busy") or d.repeat not in ("none", "weekly"):
        raise HTTPException(400, "بيانات الموعد غير صحيحة")
    try:
        datetime.fromisoformat(d.start)
        if d.repeat_until:
            date.fromisoformat(d.repeat_until)
    except ValueError:
        raise HTTPException(400, "الموعد غير صحيح")
    if d.duration < 5:
        raise HTTPException(400, "المدة غير صحيحة")
    if d.repeat == "none":
        d.repeat_until = ""
    ids = [s["id"] for s in query("SELECT id FROM students WHERE teacher_id=?", (tid,)) if s["id"] in d.student_ids]
    if d.kind == "busy":
        ids, d.link = [], ""
    vals = (d.kind, d.title, d.start, d.duration, d.link, d.reminder, d.repeat, d.repeat_until)
    if eid is None:
        eid = execute("INSERT INTO events(kind,title,start,duration,link,reminder,repeat,repeat_until,teacher_id) "
                      "VALUES(?,?,?,?,?,?,?,?,?)", vals + (tid,))
    else:
        execute("UPDATE events SET kind=?,title=?,start=?,duration=?,link=?,reminder=?,repeat=?,repeat_until=? WHERE id=?",
                vals + (eid,))
        execute("DELETE FROM event_students WHERE event_id=?", (eid,))
        execute("DELETE FROM event_exceptions WHERE event_id=?", (eid,))
    for sid in ids:
        execute("INSERT INTO event_students(event_id,student_id) VALUES(?,?)", (eid, sid))


def own_event(eid, tid):
    row = query("SELECT * FROM events WHERE id=? AND teacher_id=?", (eid, tid), one=True)
    if not row:
        raise HTTPException(404, "الموعد غير موجود")
    return row


@router.get("/events")
def list_events(frm: str = Query(alias="from"), to: str = Query(), t=Depends(current_teacher)):
    try:
        a, b = datetime.fromisoformat(frm), datetime.fromisoformat(to)
    except ValueError:
        raise HTTPException(400, "تاريخ غير صحيح")
    return events_out(events_between(t["id"], a, b))


@router.post("/events")
def add_event(d: EventIn, t=Depends(current_teacher)):
    save_event(None, d, t["id"])
    return {"ok": True}


@router.put("/events/{eid}")
def edit_event(eid: int, d: EventIn, occ: str = "", t=Depends(current_teacher)):
    row = own_event(eid, t["id"])
    if occ and row["repeat"] == "weekly" and occ > row["start"][:10]:
        # edit "this and following": close the old series the week before, start a new one
        end = (date.fromisoformat(occ) - timedelta(days=7)).isoformat()
        execute("UPDATE events SET repeat_until=? WHERE id=?", (end, eid))
        save_event(None, d, t["id"])
    else:
        save_event(eid, d, t["id"])
    return {"ok": True}


@router.delete("/events/{eid}")
def del_event(eid: int, occ: str = "", scope: str = "all", t=Depends(current_teacher)):
    row = own_event(eid, t["id"])
    if scope == "one" and occ and row["repeat"] == "weekly":
        execute("INSERT OR IGNORE INTO event_exceptions(event_id,day) VALUES(?,?)", (eid, occ))
    else:
        execute("DELETE FROM events WHERE id=?", (eid,))
    return {"ok": True}


# ---------- settings ----------
class SettingsIn(BaseModel):
    default_reminder: int = 15
    permanent_link: str = ""


@router.get("/settings")
def get_settings(t=Depends(current_teacher)):
    r = query("SELECT default_reminder,permanent_link FROM settings WHERE teacher_id=?", (t["id"],), one=True)
    return dict(r) if r else {"default_reminder": 15, "permanent_link": ""}


@router.put("/settings")
def put_settings(d: SettingsIn, t=Depends(current_teacher)):
    execute("INSERT OR REPLACE INTO settings(teacher_id,default_reminder,permanent_link) VALUES(?,?,?)",
            (t["id"], d.default_reminder, d.permanent_link))
    return {"ok": True}


# ---------- notifications ----------
@router.get("/notifications")
def notifications(t=Depends(current_teacher)):
    studs = students_with_status(t["id"])
    now = datetime.now()
    upcoming = []
    for e in events_out([e for e in events_between(t["id"], now, now + timedelta(hours=2)) if e["reminder"] > 0]):
        mins = int((datetime.fromisoformat(e["start"]) - now).total_seconds() // 60)
        if mins <= e["reminder"]:
            upcoming.append({**e, "minutes": mins})
    return {
        "late": [s for s in studs if s["status"] == "late"],
        "due": [s for s in studs if s["status"] == "due"],
        "upcoming": upcoming,
    }


# ---------- locations (قائمة العناوين) ----------
class LocationIn(BaseModel):
    name: str


@router.get("/locations")
def list_locations(t=Depends(current_teacher)):
    return [dict(r) for r in query("SELECT id,name FROM locations WHERE teacher_id=? ORDER BY id", (t["id"],))]


@router.post("/locations")
def add_location(d: LocationIn, t=Depends(current_teacher)):
    n = d.name.strip()
    if not n:
        raise HTTPException(400, "الاسم مطلوب")
    if query("SELECT id FROM locations WHERE teacher_id=? AND name=?", (t["id"], n), one=True):
        raise HTTPException(400, "الخيار موجود بالفعل")
    execute("INSERT INTO locations(teacher_id,name) VALUES(?,?)", (t["id"], n))
    return {"ok": True}


@router.delete("/locations/{lid}")
def del_location(lid: int, t=Depends(current_teacher)):
    execute("DELETE FROM locations WHERE id=? AND teacher_id=?", (lid, t["id"]))
    return {"ok": True}
