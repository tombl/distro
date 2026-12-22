# SPDX-License-Identifier: MIT
"""Present an existing HTTP document on a Lowland display."""

import os
import socket


def view_open(url: str, display: str | None = None) -> socket.socket:
    """Return a connected socket. EOF dismisses the view, as does close()."""
    if display is None:
        display = os.environ["LOWLAND_DISPLAY"]
    prefix, _, digits = display.rpartition(":")
    if (
        prefix != "vsock:2"
        or not digits.isascii()
        or not digits.isdecimal()
        or len(digits) > 10
        or not 0 < int(digits) < 0xFFFFFFFF
    ):
        raise ValueError("invalid vsock display")
    line = url.encode() + b"\n"
    if not url or any(c in url for c in "\r\n\0") or len(line) > 8192:
        raise ValueError("expected one URL line of at most 8192 bytes")
    view = socket.socket(socket.AF_VSOCK, socket.SOCK_STREAM)
    try:
        view.connect((socket.VMADDR_CID_HOST, int(digits)))
        view.sendall(line)
        return view
    except BaseException:
        view.close()
        raise
