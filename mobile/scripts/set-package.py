#!/usr/bin/env python3
"""Change the Android package name everywhere:  python3 scripts/set-package.py com.example.myapp"""
import json, re, sys
from pathlib import Path
new = sys.argv[1] if len(sys.argv) > 1 else ""
if not re.fullmatch(r"[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+", new):
    sys.exit("usage: set-package.py com.example.app  (lowercase letters/digits/_, at least 2 parts)")
root = Path(__file__).resolve().parent.parent
cf = root / "capacitor.config.json"; c = json.loads(cf.read_text(encoding="utf-8"))
old = c["appId"]; c["appId"] = new
cf.write_text(json.dumps(c, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
for f in (root / "native/java").glob("*.java"):
    s = f.read_text(encoding="utf-8"); f.write_text(re.sub(r"^package [\w.]+;", f"package {new};", s, count=1, flags=re.M), encoding="utf-8")
for f in [root / "native/patch-android.py", root / "README.md", root.parent / ".github/workflows/android.yml"]:
    s = f.read_text(encoding="utf-8"); f.write_text(s.replace(old, new), encoding="utf-8")
print("package:", old, "->", new)
