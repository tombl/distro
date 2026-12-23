# SPDX-License-Identifier: MIT
"""Present an existing HTTP document on a Lowland display."""

import os
import re
import socket


def _parse(display: str) -> tuple[int, tuple[int, int] | str]:
    """Apply the same rules as view_address() in <lowland/view.h>."""
    if match := re.fullmatch(r"vsock:2:([0-9]{1,10})", display):
        port = int(match[1])
        if 0 < port < 0xFFFFFFFF:
            return socket.AF_VSOCK, (socket.VMADDR_CID_HOST, port)
    if match := re.fullmatch(r"unix:((?:/[\w-][\w.-]*)*/display-[0-9]+)", display, re.ASCII):
        if len(match[1]) < 108:
            return socket.AF_UNIX, match[1]
    raise ValueError("invalid display address")


def view_open(url: str, display: str | None = None) -> socket.socket:
    """Return a connected socket. EOF dismisses the view, as does close()."""
    if display is None:
        display = os.environ["LOWLAND_DISPLAY"]
    family, address = _parse(display)
    line = url.encode() + b"\n"
    if not url or any(c in url for c in "\r\n\0") or len(line) > 8192:
        raise ValueError("expected one URL line of at most 8192 bytes")
    view = socket.socket(family, socket.SOCK_STREAM)
    try:
        view.connect(address)
        view.sendall(line)
        return view
    except BaseException:
        view.close()
        raise
