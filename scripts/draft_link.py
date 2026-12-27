# -*- coding: utf-8 -*-
"""Print a prefilled admin link for an announcement draft — no commit, no deploy.

  python scripts/draft_link.py drafts/2026-10-04-articulate.json

The draft ({title, body, url, expiresAt?, tag?} — tag = 標籤名) travels inside the link's #d=… fragment
(base64url UTF-8 JSON). The fragment never reaches the server, and admin.html reads it.
"""
import base64, io, json, sys

SITE = "https://harrygacha.netlify.app/admin.html"
d = json.load(io.open(sys.argv[1], encoding="utf-8"))
raw = json.dumps({k: d[k] for k in ("title", "body", "url", "expiresAt", "tag") if d.get(k)}, ensure_ascii=False, separators=(",", ":"))
print(SITE + "#d=" + base64.urlsafe_b64encode(raw.encode("utf-8")).decode("ascii").rstrip("="))
