"""Google OAuth + Drive helpers (plain HTTP via httpx)."""
import base64
import json

import httpx

from .config import CLIENT_ID, CLIENT_SECRET

TOKEN_URL = "https://oauth2.googleapis.com/token"
DRIVE = "https://www.googleapis.com/drive/v3"
UPLOAD = "https://www.googleapis.com/upload/drive/v3"
FILE_NAME = "muallimi-backup.json"


class GoogleError(Exception):
    def __init__(self, msg, code=""):
        super().__init__(msg)
        self.code = code


def _token(data):
    r = httpx.post(TOKEN_URL, data=data, timeout=30)
    j = r.json()
    if r.status_code != 200:
        raise GoogleError(j.get("error_description") or j.get("error") or "فشل الاتصال بـ Google", j.get("error", ""))
    return j


def exchange_code(code):
    return _token({"code": code, "client_id": CLIENT_ID, "client_secret": CLIENT_SECRET,
                   "redirect_uri": "postmessage", "grant_type": "authorization_code"})


def refresh_access(refresh_token):
    return _token({"refresh_token": refresh_token, "client_id": CLIENT_ID, "client_secret": CLIENT_SECRET,
                   "grant_type": "refresh_token"})["access_token"]


def id_claims(id_token):
    """The id_token comes straight from Google's token endpoint over TLS; we still check audience/issuer."""
    p = id_token.split(".")[1]
    claims = json.loads(base64.urlsafe_b64decode(p + "=" * (-len(p) % 4)))
    if claims.get("aud") != CLIENT_ID or claims.get("iss") not in ("https://accounts.google.com", "accounts.google.com"):
        raise GoogleError("رمز الدخول غير صالح")
    return claims


def _check(r):
    if r.status_code >= 400:
        try:
            msg = r.json()["error"]["message"]
        except Exception:
            msg = r.text[:150]
        raise GoogleError("Google Drive: " + msg)
    return r


def _h(at):
    return {"Authorization": "Bearer " + at}


def find_backup(at):
    r = _check(httpx.get(f"{DRIVE}/files", headers=_h(at), timeout=30, params={
        "q": f"name='{FILE_NAME}' and trashed=false", "fields": "files(id,modifiedTime)",
        "orderBy": "modifiedTime desc", "pageSize": 1}))
    files = r.json().get("files", [])
    return files[0] if files else None


def upload_backup(at, text):
    f = find_backup(at)
    if not f:
        f = _check(httpx.post(f"{DRIVE}/files", headers=_h(at), timeout=30,
                              json={"name": FILE_NAME, "mimeType": "application/json"})).json()
    _check(httpx.patch(f"{UPLOAD}/files/{f['id']}", params={"uploadType": "media"}, timeout=60,
                       headers={**_h(at), "Content-Type": "application/json"}, content=text.encode("utf-8")))


def download_backup(at):
    f = find_backup(at)
    if not f:
        return None
    return _check(httpx.get(f"{DRIVE}/files/{f['id']}", params={"alt": "media"}, headers=_h(at), timeout=60)).text
