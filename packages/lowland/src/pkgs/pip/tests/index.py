# SPDX-License-Identifier: MIT
"""Serve a package index with one wheel, and log the paths requested."""

import base64
import hashlib
import io
import sys
import zipfile
from http.server import BaseHTTPRequestHandler, HTTPServer

WHEEL = "greeting-1.0-py3-none-any.whl"
FILES = {
    "greeting.py": "def main():\n    print('Hello from a wheel')\n",
    "greeting-1.0.dist-info/METADATA": "Metadata-Version: 2.1\nName: greeting\nVersion: 1.0\n",
    "greeting-1.0.dist-info/WHEEL": "Wheel-Version: 1.0\nRoot-Is-Purelib: true\nTag: py3-none-any\n",
    "greeting-1.0.dist-info/entry_points.txt": "[console_scripts]\ngreet = greeting:main\n",
}


def wheel() -> bytes:
    record = "greeting-1.0.dist-info/RECORD"
    lines = []
    for name, text in FILES.items():
        digest = base64.urlsafe_b64encode(hashlib.sha256(text.encode()).digest())
        lines.append(f"{name},sha256={digest.decode().rstrip('=')},{len(text)}\n")
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w") as archive:
        for name, text in FILES.items():
            archive.writestr(name, text)
        archive.writestr(record, "".join(lines) + f"{record},,\n")
    return data.getvalue()


PAGES = {
    "/simple/greeting/": ("text/html", f'<a href="/{WHEEL}">{WHEEL}</a>'.encode()),
    f"/{WHEEL}": ("application/octet-stream", wheel()),
}


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        print(self.path, file=log, flush=True)
        if self.path not in PAGES:
            return self.send_error(404)
        kind, body = PAGES[self.path]
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "max-age=3600")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


with open(sys.argv[1], "w") as log:
    HTTPServer(("127.0.0.1", 8000), Handler).serve_forever()
