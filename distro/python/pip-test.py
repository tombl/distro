"""Install a real wheel through pip's HTTPS cache without contacting PyPI."""

import hashlib
import ssl
import subprocess
import sys
from functools import partial
from http.server import HTTPServer, SimpleHTTPRequestHandler
from importlib import import_module
from pathlib import Path
from threading import Thread


def pip(*args):
    subprocess.run(
        [sys.executable, "-m", "pip", "--disable-pip-version-check", *args],
        check=True,
    )


class Index(SimpleHTTPRequestHandler):
    downloads = 0

    def end_headers(self):
        self.send_header("Cache-Control", "public, max-age=3600")
        super().end_headers()

    def do_GET(self):
        if self.path.endswith(".whl"):
            Index.downloads += 1
        super().do_GET()


root = Path(__file__).parent
(wheel,) = root.glob("idna-*.whl")
digest = hashlib.sha256(wheel.read_bytes()).hexdigest()
page = root / "simple/idna/index.html"
page.parent.mkdir(parents=True)
page.write_text(f'<a href="/{wheel.name}#sha256={digest}">{wheel.name}</a>')

context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
context.load_cert_chain("/tmp/cert.pem", "/tmp/key.pem")
with HTTPServer(("127.0.0.1", 0), partial(Index, directory=root)) as server:
    server.socket = context.wrap_socket(server.socket, server_side=True)
    Thread(target=server.serve_forever, daemon=True).start()
    index = f"https://127.0.0.1:{server.server_port}/simple"
    try:
        for _ in range(2):
            pip(
                "install",
                "--index-url", index,
                "--cert", "/tmp/cert.pem",
                "--retries", "0",
                "--force-reinstall", "idna",
            )
    finally:
        server.shutdown()

assert Index.downloads == 1, Index.downloads
idna = import_module("idna")
assert idna.encode("münchen.de") == b"xn--mnchen-3ya.de"
pip("check")
pip("uninstall", "-y", "idna")
