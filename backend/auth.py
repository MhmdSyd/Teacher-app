import hashlib
import secrets
import sqlite3

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel

from . import google_api as g
from .config import CLIENT_ID
from .database import execute, query, seed_locations

router = APIRouter(prefix="/api")


def hash_pw(password: str, salt: str) -> str:
    return hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), 100_000).hex()


def create_teacher(username: str, password: str, name: str) -> int:
    salt = secrets.token_hex(16)
    tid = execute(
        "INSERT INTO teachers(username,password_hash,salt,name) VALUES(?,?,?,?)",
        (username, hash_pw(password, salt), salt, name or username),
    )
    execute("INSERT INTO settings(teacher_id) VALUES(?)", (tid,))
    seed_locations(tid)
    return tid


def new_session(tid: int) -> str:
    token = secrets.token_urlsafe(32)
    execute("INSERT INTO sessions(token,teacher_id) VALUES(?,?)", (token, tid))
    return token


def current_teacher(authorization: str = Header(None)) -> dict:
    token = (authorization or "").replace("Bearer ", "")
    row = query(
        "SELECT t.id,t.username,t.name,t.subject,t.phone,t.email,CASE WHEN COALESCE(t.google_sub,'')!='' THEN 1 ELSE 0 END AS google FROM sessions s JOIN teachers t ON t.id=s.teacher_id WHERE s.token=?",
        (token,), one=True)
    if not row:
        raise HTTPException(401, "الجلسة منتهية، سجّل الدخول مرة أخرى")
    return dict(row)


class Login(BaseModel):
    username: str
    password: str


class Signup(Login):
    name: str = ""


@router.post("/signup")
def signup(d: Signup):
    u = d.username.strip()
    if len(u) < 3 or len(d.password) < 4:
        raise HTTPException(400, "اسم المستخدم 3 أحرف على الأقل وكلمة المرور 4 أحرف على الأقل")
    try:
        tid = create_teacher(u, d.password, d.name.strip())
    except sqlite3.IntegrityError:
        raise HTTPException(400, "اسم المستخدم مستخدم من قبل")
    return {"token": new_session(tid), "name": d.name.strip() or u}


@router.post("/login")
def login(d: Login):
    t = query("SELECT * FROM teachers WHERE username=?", (d.username.strip(),), one=True)
    if not t or hash_pw(d.password, t["salt"]) != t["password_hash"]:
        raise HTTPException(401, "اسم المستخدم أو كلمة المرور غير صحيحة")
    return {"token": new_session(t["id"]), "name": t["name"]}


class AccountIn(BaseModel):
    current_password: str
    username: str = ""
    new_password: str = ""


@router.get("/me")
def me(authorization: str = Header(None)):
    return current_teacher(authorization)


@router.put("/account")
def update_account(d: AccountIn, authorization: str = Header(None)):
    t = current_teacher(authorization)
    if t["google"]:
        raise HTTPException(400, "حسابك مرتبط بـ Google ولا يمكن تغيير بياناته من هنا")
    row = query("SELECT * FROM teachers WHERE id=?", (t["id"],), one=True)
    if hash_pw(d.current_password, row["salt"]) != row["password_hash"]:
        raise HTTPException(400, "كلمة المرور الحالية غير صحيحة")
    u = d.username.strip() or row["username"]
    if len(u) < 3:
        raise HTTPException(400, "اسم المستخدم 3 أحرف على الأقل")
    if d.new_password and len(d.new_password) < 4:
        raise HTTPException(400, "كلمة المرور الجديدة 4 أحرف على الأقل")
    try:
        execute("UPDATE teachers SET username=? WHERE id=?", (u, t["id"]))
    except sqlite3.IntegrityError:
        raise HTTPException(400, "اسم المستخدم مستخدم من قبل")
    if d.new_password:
        salt = secrets.token_hex(16)
        execute("UPDATE teachers SET password_hash=?,salt=? WHERE id=?", (hash_pw(d.new_password, salt), salt, t["id"]))
    return {"ok": True, "username": u}


class ProfileIn(BaseModel):
    name: str
    subject: str = ""
    phone: str = ""


@router.put("/profile")
def update_profile(d: ProfileIn, authorization: str = Header(None)):
    t = current_teacher(authorization)
    if not d.name.strip():
        raise HTTPException(400, "الاسم مطلوب")
    execute("UPDATE teachers SET name=?,subject=?,phone=? WHERE id=?",
            (d.name.strip(), d.subject.strip(), d.phone.strip(), t["id"]))
    return {"ok": True}


@router.get("/config")
def config():
    return {"google_client_id": CLIENT_ID}


class GoogleCode(BaseModel):
    code: str


@router.post("/google/login")
def google_login(d: GoogleCode):
    if not CLIENT_ID:
        raise HTTPException(400, "لم يتم إعداد Google بعد (GOOGLE_CLIENT_ID)")
    try:
        tok = g.exchange_code(d.code)
        claims = g.id_claims(tok["id_token"])
    except g.GoogleError as e:
        raise HTTPException(400, str(e))
    sub, email = claims["sub"], claims.get("email", "")
    t = query("SELECT * FROM teachers WHERE google_sub=?", (sub,), one=True)
    is_new = t is None
    if is_new:
        name = claims.get("name") or email
        try:
            tid = create_teacher(email, secrets.token_hex(16), name)
        except sqlite3.IntegrityError:
            tid = create_teacher(email + "#google", secrets.token_hex(16), name)
        execute("UPDATE teachers SET google_sub=?,email=? WHERE id=?", (sub, email, tid))
    else:
        tid, name = t["id"], t["name"]
    drive_ok = "drive.file" in tok.get("scope", "")
    if tok.get("refresh_token") and drive_ok:
        execute("UPDATE teachers SET g_refresh=? WHERE id=?", (tok["refresh_token"], tid))
    backup = None
    empty = not query("SELECT id FROM students WHERE teacher_id=?", (tid,), one=True) and \
        not query("SELECT id FROM events WHERE teacher_id=?", (tid,), one=True)
    if drive_ok and empty:  # new device / reinstall: offer to restore
        try:
            f = g.find_backup(tok["access_token"])
            backup = {"exists": bool(f), "modified": f["modifiedTime"] if f else ""}
        except g.GoogleError:
            backup = None
    return {"token": new_session(tid), "name": name, "email": email, "is_new": is_new, "drive_ok": drive_ok, "backup": backup}
