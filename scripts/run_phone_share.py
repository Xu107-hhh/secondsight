"""Paired, loopback-only origin for an explicitly authorized temporary HTTPS share.

This script never starts a tunnel, installs certificates, or changes system trust.
After obtaining the exact tunnel origin, run with --config-csv PATH and
--public-origin https://NAME.trycloudflare.com. Read the private pairing link in
outputs/phone-share/local-connection.json. Stop this process with Ctrl+C and stop
the separately managed tunnel when testing ends. The LAN test server is unchanged.
"""
import argparse
import ipaddress
import json
import os
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit

import uvicorn

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from scripts.run_local import parse_config_csv
from scripts.run_phone import PairedApplication, private_write

FORWARDED_HEADERS = {b"forwarded", b"x-forwarded-for", b"x-forwarded-host", b"x-forwarded-proto",
                     b"x-forwarded-port", b"x-real-ip", b"cf-connecting-ip"}


def public_origin(value):
    if not isinstance(value, str) or not re.fullmatch(
            r"https://[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.trycloudflare\.com", value):
        raise ValueError("Public origin must be the exact HTTPS trycloudflare.com origin, without a path, port or trailing slash.")
    return value


class LoopbackShareApplication:
    """Only the local tunnel transport may supply the operator's HTTPS origin."""
    def __init__(self, app, origin, *, clock=time.time):
        self.origin = public_origin(origin)
        self.host = urlsplit(self.origin).netloc.encode("ascii")
        self.paired = PairedApplication(app, self.origin, clock=clock)

    @property
    def launch_url(self):
        return self.paired.launch_url

    async def __call__(self, scope, receive, send):
        if scope["type"] == "lifespan":
            return await self.paired(scope, receive, send)
        if scope["type"] == "websocket":
            await send(dict(type="websocket.close", code=1008))
            return
        if scope["type"] != "http":
            return
        try:
            peer = scope.get("client")
            local = peer is not None and ipaddress.ip_address(peer[0]).is_loopback
        except (ValueError, TypeError, IndexError):
            local = False
        if not local:
            return await self.paired.respond(send, 403, "此入口仅接受本机转发连接。")
        hosts = [value for name, value in scope.get("headers", []) if name.lower() == b"host"]
        if hosts != [self.host]:
            return await self.paired.respond(send, 400, "请使用本次提供的完整 HTTPS 配对链接。")
        # Uvicorn proxy_headers=False is required: scope.client is the TCP peer,
        # not a client-supplied Forwarded/X-Forwarded-For address. Never infer the
        # public origin from those headers. The operator supplies it once at start.
        trusted = dict(scope, scheme="https", headers=[(name, value) for name, value in scope.get("headers", [])
                                                     if name.lower() not in FORWARDED_HEADERS])
        return await self.paired(trusted, receive, send)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config-csv", required=True, type=Path)
    parser.add_argument("--public-origin", required=True)
    parser.add_argument("--port", type=int, default=7898)
    args = parser.parse_args(argv)
    try:
        origin = public_origin(args.public_origin)
        if not 1024 <= args.port <= 65535 or args.port in (7893, 7895, 7896):
            raise ValueError("Choose an unused non-privileged port; existing local and LAN test ports are reserved.")
        config = parse_config_csv(args.config_csv.read_text(encoding="utf-8-sig"))
        directory = ROOT / "outputs" / "phone-share"
        if directory.is_symlink():
            raise ValueError("The phone-share output directory must not be a symlink.")
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        directory.chmod(0o700)
    except (OSError, UnicodeError):
        parser.error("Cannot read the local configuration or prepare phone-share files.")
    except ValueError as error:
        parser.error(str(error))
    os.environ.update(config)
    os.environ.update(REALTIME_PUBLIC_ORIGIN=origin, TRUSTED_PROXY_IPS="")
    os.chdir(ROOT)
    from server import app
    wrapped = LoopbackShareApplication(app, origin)
    connection_path = directory / "local-connection.json"
    connection = dict(public_origin=origin, launch_url=wrapped.launch_url, pid=os.getpid(),
                      loopback_url="http://127.0.0.1:" + str(args.port),
                      pair_link_expires_at=datetime.fromtimestamp(wrapped.paired.pair_expires, timezone.utc).isoformat())
    private_write(connection_path, json.dumps(connection, ensure_ascii=False, indent=2).encode())
    del connection
    print("Starting paired phone-share origin on 127.0.0.1:" + str(args.port) + "; no tunnel is started by this script.", flush=True)
    print("Pairing link is stored privately in " + str(connection_path), flush=True)
    print("Stop with Control+C; also stop the separately managed tunnel when testing ends.", flush=True)
    try:
        uvicorn.run(wrapped, host="127.0.0.1", port=args.port, proxy_headers=False, access_log=False, lifespan="on")
    finally:
        connection_path.unlink(missing_ok=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
