"""Temporary, paired iPhone testing on the same Wi-Fi; never changes system trust.

Run with the project's Python and --config-csv PATH --host WIFI_IPV4. Stop with
Ctrl+C. The existing loopback server is not changed. Read the ignored
outputs/phone-test/local-connection.json for the setup and one-use pairing URLs.
Only install the public profile on the test phone; remove it after testing.
"""
import argparse
import hashlib
import hmac
import html
import ipaddress
import json
import os
import plistlib
import secrets
import sys
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from cryptography import x509
from cryptography.exceptions import InvalidSignature, UnsupportedAlgorithm
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID
import uvicorn

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from scripts.run_local import parse_config_csv

COOKIE_NAME = "__Host-secondsight_phone"
PAIR_SECONDS = 3600
SESSION_SECONDS = 12 * 3600
PRIVATE_NETWORKS = tuple(ipaddress.ip_network(value) for value in
                         ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))


def lan_address(value):
    try:
        address = ipaddress.IPv4Address(value)
    except ipaddress.AddressValueError:
        raise ValueError("Host must be the Mac's private Wi-Fi IPv4 address.") from None
    if not any(address in network for network in PRIVATE_NETWORKS):
        raise ValueError("Host must be a private Wi-Fi IPv4 address, not a public or loopback address.")
    return address


def private_write(path, content):
    """Private files are never placed in web/ or served by the setup handler."""
    if path.is_symlink():
        raise ValueError("The phone-test output must not contain symlinks.")
    flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(path, flags, 0o600)
    with os.fdopen(fd, "wb") as stream:
        os.fchmod(stream.fileno(), 0o600)
        stream.write(content)


def root_profile(root_der, host):
    """A removable certificate-only profile: no VPN, proxy, MDM or identity key."""
    fingerprint = hashlib.sha256(root_der).hexdigest()
    identifier = "local.secondsight.phone-test." + fingerprint[:24]
    payload = dict(PayloadType="com.apple.security.root", PayloadVersion=1,
                   PayloadIdentifier=identifier + ".certificate", PayloadUUID=str(uuid.uuid5(uuid.NAMESPACE_OID, fingerprint)),
                   PayloadDisplayName="看见手机测试证书（仅本机 " + host + "）",
                   PayloadDescription="仅用于同一 Wi-Fi 的本地测试。测试结束后请移除此证书。",
                   PayloadCertificateFileName="secondsight-test-root.cer", PayloadContent=root_der)
    return plistlib.dumps(dict(PayloadType="Configuration", PayloadVersion=1,
                              PayloadIdentifier=identifier, PayloadUUID=str(uuid.uuid5(uuid.NAMESPACE_URL, identifier)),
                              PayloadDisplayName="看见 iPhone 本地测试", PayloadRemovalDisallowed=False,
                              PayloadDescription="仅安装一张为期七天的本地测试根证书，不设置 VPN、代理或设备管理。测试结束后请移除。",
                              PayloadContent=[payload]), fmt=plistlib.FMT_XML)


def prepare_certificates(directory, host, *, now=None):
    address = lan_address(host)
    now = now or datetime.now(timezone.utc)
    directory = Path(directory)
    if directory.is_symlink():
        raise ValueError("The phone-test output directory must not be a symlink.")
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    directory.chmod(0o700)
    paths = {name: directory / filename for name, filename in {
        "root": "root-ca.pem", "cert": "server-cert.pem", "key": "server-key.pem",
        "cer": "secondsight-test-root.cer", "profile": "secondsight-test.mobileconfig"}.items()}
    if any(path.is_symlink() for path in paths.values()):
        raise ValueError("The phone-test output must not contain symlinks.")
    reused = False
    try:
        root = x509.load_pem_x509_certificate(paths["root"].read_bytes())
        leaf = x509.load_pem_x509_certificate(paths["cert"].read_bytes())
        key = serialization.load_pem_private_key(paths["key"].read_bytes(), password=None)
        root.verify_directly_issued_by(root)
        leaf.verify_directly_issued_by(root)
        constraints = root.extensions.get_extension_for_class(x509.NameConstraints)
        expected_network = x509.IPAddress(ipaddress.ip_network(host + "/32"))
        expected_san = x509.SubjectAlternativeName([x509.IPAddress(address)])
        reused = (root.not_valid_before_utc <= now and leaf.not_valid_before_utc <= now
                  and min(root.not_valid_after_utc, leaf.not_valid_after_utc) > now + timedelta(days=1)
                  and constraints.critical and constraints.value.permitted_subtrees == [expected_network]
                  and root.extensions.get_extension_for_class(x509.BasicConstraints).value.ca
                  and not leaf.extensions.get_extension_for_class(x509.BasicConstraints).value.ca
                  and leaf.extensions.get_extension_for_class(x509.SubjectAlternativeName).value == expected_san
                  and ExtendedKeyUsageOID.SERVER_AUTH in leaf.extensions.get_extension_for_class(x509.ExtendedKeyUsage).value
                  and key.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
                  == leaf.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo))
    except (OSError, ValueError, TypeError, InvalidSignature, UnsupportedAlgorithm, x509.ExtensionNotFound):
        reused = False
    if not reused:
        # The CA private key exists only inside this function and is never serialized.
        ca_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "SecondSight phone test " + host)])
        start = now - timedelta(minutes=5)
        end = start + timedelta(days=7)
        root = (x509.CertificateBuilder().subject_name(name).issuer_name(name)
                .public_key(ca_key.public_key()).serial_number(x509.random_serial_number())
                .not_valid_before(start).not_valid_after(end)
                .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
                .add_extension(x509.KeyUsage(digital_signature=False, content_commitment=False, key_encipherment=False,
                                             data_encipherment=False, key_agreement=False, key_cert_sign=True, crl_sign=True,
                                             encipher_only=False, decipher_only=False), critical=True)
                .add_extension(x509.NameConstraints(permitted_subtrees=[x509.IPAddress(ipaddress.ip_network(host + "/32"))],
                                                     excluded_subtrees=None), critical=True)
                .add_extension(x509.SubjectKeyIdentifier.from_public_key(ca_key.public_key()), critical=False)
                .sign(ca_key, hashes.SHA256()))
        leaf = (x509.CertificateBuilder().subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "SecondSight phone test")]))
                .issuer_name(name).public_key(key.public_key()).serial_number(x509.random_serial_number())
                .not_valid_before(start).not_valid_after(end)
                .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
                .add_extension(x509.SubjectAlternativeName([x509.IPAddress(address)]), critical=False)
                .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
                .add_extension(x509.KeyUsage(digital_signature=True, content_commitment=False, key_encipherment=True,
                                             data_encipherment=False, key_agreement=False, key_cert_sign=False, crl_sign=False,
                                             encipher_only=False, decipher_only=False), critical=True)
                .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()), critical=False)
                .sign(ca_key, hashes.SHA256()))
        private_write(paths["root"], root.public_bytes(serialization.Encoding.PEM))
        private_write(paths["cert"], leaf.public_bytes(serialization.Encoding.PEM))
        private_write(paths["key"], key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                                     serialization.NoEncryption()))
        del ca_key
    paths["key"].chmod(0o600)
    root_der = root.public_bytes(serialization.Encoding.DER)
    private_write(paths["cer"], root_der)
    private_write(paths["profile"], root_profile(root_der, host))
    return dict(paths=paths, reused=reused, expires_at=leaf.not_valid_after_utc.isoformat(),
                fingerprint=root.fingerprint(hashes.SHA256()).hex())


def setup_resources(certificates, host, https_port):
    """Return public bytes, never a filesystem directory or a pairing token."""
    origin = "https://" + host + ":" + str(https_port)
    page = f'''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>看见：iPhone 本地测试设置</title><main style="max-width:42rem;margin:2rem auto;padding:1rem;font:1.15rem/1.7 system-ui">
<h1>在 iPhone 上打开本地测试</h1><p>手机与这台电脑连接同一 Wi-Fi，使用 Safari 打开本页。网页只在本地网络提供；语音和图片识别仍需联网。</p>
<ol><li><a href="/secondsight-test.mobileconfig">下载看见测试证书描述文件</a>。只包含一张为期七天的公有测试根证书，没有 VPN、代理、MDM 或私钥。</li>
<li>打开“设置 → 通用 → VPN 与设备管理”，选择“看见 iPhone 本地测试”并安装。</li>
<li>打开“设置 → 通用 → 关于本机 → 证书信任设置”，为“SecondSight phone test {html.escape(host)}”开启完全信任。</li>
<li>回到电脑取得本次配对链接，在 Safari 打开。配对链接只使用一次，一小时内有效；未配对不能使用模型或录音接口。</li>
<li>网页请求时允许麦克风或相机。<a href="{origin}">打开本地测试页</a>（仅已配对手机可用）。</li></ol>
<p>测试完成后，在“VPN 与设备管理”移除“看见 iPhone 本地测试”，并在电脑按 Control+C 停止测试服务。</p>
<p>如果电脑 Wi-Fi 地址变化或证书更新，需要移除旧描述文件，重新安装并信任新证书。不要忽略 Safari 的证书错误。</p>
<p>证书 SHA-256 指纹：<code style="overflow-wrap:anywhere">{certificates['fingerprint']}</code></p>
<p><a href="/secondsight-test-root.cer">仅下载公有根证书</a></p></main></html>'''.encode()
    return {"/": ("text/html; charset=utf-8", page),
            "/secondsight-test.mobileconfig": ("application/x-apple-aspen-config", certificates["paths"]["profile"].read_bytes()),
            "/secondsight-test-root.cer": ("application/pkix-cert", certificates["paths"]["cer"].read_bytes())}


def setup_response(resources, target, method="GET"):
    if method not in ("GET", "HEAD"):
        return 405, "text/plain; charset=utf-8", "仅用于下载公有测试证书。".encode()
    # No URL decoding or path joining: traversal, query parameters and other files fail closed.
    if target not in resources:
        return 404, "text/plain; charset=utf-8", "没有这个设置页面。".encode()
    content_type, body = resources[target]
    return 200, content_type, body


def setup_handler(resources):
    class Handler(BaseHTTPRequestHandler):
        def respond(self):
            status, content_type, body = setup_response(resources, self.path, self.command)
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        do_GET = do_HEAD = do_POST = do_PUT = do_DELETE = do_OPTIONS = respond

        def log_message(self, *_args):
            pass
    return Handler


class PairedApplication:
    """Outer ASGI gate protects every runtime route without modifying server.py."""
    def __init__(self, app, origin, *, clock=time.time):
        self.app, self.origin, self.clock = app, origin, clock
        self.pair_token = secrets.token_urlsafe(32)
        self.pair_expires = clock() + PAIR_SECONDS
        self.session_token = secrets.token_urlsafe(32)
        self.session_expires = None

    @property
    def launch_url(self):
        return self.origin + "/__phone_pair?token=" + (self.pair_token or "")

    async def respond(self, send, status, body, *, headers=(), content_type=b"text/html; charset=utf-8",
                      referrer_policy=b"no-referrer"):
        data = body.encode()
        await send(dict(type="http.response.start", status=status, headers=[
            (b"content-type", content_type), (b"content-length", str(len(data)).encode()),
            (b"cache-control", b"no-store"), (b"referrer-policy", referrer_policy),
            (b"x-content-type-options", b"nosniff"), *headers]))
        await send(dict(type="http.response.body", body=data))

    async def __call__(self, scope, receive, send):
        if scope["type"] == "lifespan":
            return await self.app(scope, receive, send)
        if scope["type"] == "websocket":
            await send(dict(type="websocket.close", code=1008))
            return
        if scope["type"] != "http":
            return
        headers = dict(scope.get("headers", []))
        if scope.get("scheme") != "https" or headers.get(b"host", b"").decode("latin-1") != urlsplit(self.origin).netloc:
            return await self.respond(send, 400, "请使用电脑提供的本地 HTTPS 地址。")
        try:
            cookies = SimpleCookie(headers.get(b"cookie", b"").decode("latin-1"))
            supplied_cookie = cookies[COOKIE_NAME].value if COOKIE_NAME in cookies else ""
        except CookieError:
            supplied_cookie = ""
        paired = (self.session_expires is not None and self.clock() < self.session_expires
                  and hmac.compare_digest(supplied_cookie.encode("utf-8"), self.session_token.encode("ascii")))
        if scope.get("path") == "/__phone_pair":
            if scope["method"] not in ("GET", "POST"):
                return await self.respond(send, 405, "请打开配对页面，再点击“连接这台手机”。",
                                          headers=[(b"allow", b"GET, POST")])
            origins = [value for name, value in scope.get("headers", []) if name.lower() == b"origin"]
            if scope["method"] == "POST" and origins != [self.origin.encode("ascii")]:
                return await self.respond(send, 403, "请在配对页面内点击“连接这台手机”。")
            # A cross-site entry followed by a redirect can omit a Strict cookie.
            # Let the user start a same-origin navigation from this success page.
            success_page = """<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>看见：手机配对成功</title><main style="max-width:36rem;margin:2rem auto;padding:1rem;font:1.2rem/1.7 system-ui">
<h1>手机配对成功</h1><p>请点击下面的“打开应用”，开始使用看见。</p>
<a href="/" style="display:block;padding:1.2rem;text-align:center;background:#0b5260;color:white;border-radius:.6rem;font-weight:bold">打开应用</a>
<p>进入后，网页请求时允许使用麦克风或相机。</p></main></html>"""
            if paired:
                return await self.respond(send, 200, success_page)
            query = parse_qs(scope.get("query_string", b"").decode("latin-1"))
            supplied = query.get("token", [""])
            valid = (set(query) == {"token"} and len(supplied) == 1
                     and self.pair_token is not None and self.clock() < self.pair_expires
                     and hmac.compare_digest(supplied[0].encode("utf-8"), self.pair_token.encode("ascii")))
            if not valid:
                return await self.respond(send, 401, """<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>看见：重新打开应用</title><main style="max-width:36rem;margin:2rem auto;padding:1rem;font:1.2rem/1.7 system-ui">
<h1>这个配对链接已使用、已过期或不正确</h1><p>如果你之前已在这个浏览器连接过，请点击下面的按钮继续使用。</p>
<a href="/" style="display:block;padding:1.2rem;text-align:center;background:#0b5260;color:white;border-radius:.6rem;font-weight:bold">打开已配对的应用</a>
<p>其他手机或浏览器需要新的配对链接，请在电脑重新启动手机测试并取得新链接。</p></main></html>""")
            if scope["method"] == "GET":
                # Link previews and reloads must never consume the one-use token.
                action = "/__phone_pair?token=" + html.escape(self.pair_token, quote=True)
                page = f"""<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>看见：连接这台手机</title><main style="max-width:36rem;margin:2rem auto;padding:1rem;font:1.2rem/1.7 system-ui">
<h1>连接这台手机</h1><p>请点击下面的按钮，在这台手机上使用看见。</p>
<form method="post" action="{action}"><button type="submit" style="display:block;width:100%;padding:1.2rem;background:#0b5260;color:white;border:0;border-radius:.6rem;font:inherit;font-weight:bold">连接这台手机</button></form>
<p>连接后，网页会在需要时请求麦克风或相机权限。</p></main></html>"""
                # Keep the form's Origin header while disclosing no path/token
                # in Referer; no-referrer can make a form POST send Origin:null.
                return await self.respond(send, 200, page, referrer_policy=b"strict-origin")
            self.pair_token = None
            self.session_expires = self.clock() + SESSION_SECONDS
            cookie = (COOKIE_NAME + "=" + self.session_token + "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=" + str(SESSION_SECONDS)).encode()
            return await self.respond(send, 200, success_page, headers=[(b"set-cookie", cookie)])
        if not paired:
            return await self.respond(send, 401, "<!doctype html><html lang=zh-CN><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><title>需要配对</title><main><h1>请先配对这台手机</h1><p>请在电脑取得本次本地测试的配对链接，用 Safari 打开后即可使用。未配对不能录音或调用识别服务。</p></main></html>")
        origin = headers.get(b"origin")
        if scope["method"] not in ("GET", "HEAD", "OPTIONS") and origin is not None and origin.decode("latin-1") != self.origin:
            return await self.respond(send, 403, "请在本地测试页面内操作。")
        return await self.app(scope, receive, send)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config-csv", type=Path, required=True)
    parser.add_argument("--host", required=True, help="The Mac's private Wi-Fi IPv4 address")
    parser.add_argument("--port", type=int, default=7895)
    parser.add_argument("--setup-port", type=int, default=7896)
    args = parser.parse_args(argv)
    try:
        host = str(lan_address(args.host))
        if any(not 1024 <= port <= 65535 for port in (args.port, args.setup_port)) or args.port == args.setup_port:
            raise ValueError("Use two different non-privileged ports.")
        if 7893 in (args.port, args.setup_port):
            raise ValueError("Port 7893 is reserved for the existing loopback server.")
        config = parse_config_csv(args.config_csv.read_text(encoding="utf-8-sig"))
        certificates = prepare_certificates(ROOT / "outputs" / "phone-test", host)
    except (OSError, UnicodeError):
        parser.error("Cannot read the local configuration or prepare phone-test files.")
    except ValueError as error:
        parser.error(str(error))
    # Configuration is loaded before importing the application. No secret is printed.
    os.environ.update(config)
    os.chdir(ROOT)
    from server import app
    origin = "https://" + host + ":" + str(args.port)
    wrapped = PairedApplication(app, origin)
    http_server = ThreadingHTTPServer((host, args.setup_port), setup_handler(setup_resources(certificates, host, args.port)))
    http_server.daemon_threads = True
    connection_path = ROOT / "outputs" / "phone-test" / "local-connection.json"
    connection = dict(setup_url="http://" + host + ":" + str(args.setup_port) + "/",
                      launch_url=wrapped.launch_url, certificate_reused=certificates["reused"],
                      certificate_sha256=certificates["fingerprint"], certificate_expires_at=certificates["expires_at"],
                      pair_link_expires_at=datetime.fromtimestamp(wrapped.pair_expires, timezone.utc).isoformat(), pid=os.getpid())
    private_write(connection_path, json.dumps(connection, ensure_ascii=False, indent=2).encode())
    del connection
    print("Phone setup: http://" + host + ":" + str(args.setup_port) + "/", flush=True)
    print("Pairing link is stored privately in " + str(connection_path), flush=True)
    print("Certificate reused; existing phone trust can remain." if certificates["reused"]
          else "New seven-day test certificate: install and trust the profile on iPhone; remove any previous test profile.", flush=True)
    print("Stop with Control+C, then remove the test profile from iPhone. System trust has not been changed.", flush=True)
    thread = threading.Thread(target=http_server.serve_forever, daemon=True)
    thread.start()
    try:
        uvicorn.run(wrapped, host=host, port=args.port, ssl_keyfile=str(certificates["paths"]["key"]),
                    ssl_certfile=str(certificates["paths"]["cert"]), proxy_headers=False, access_log=False, lifespan="on")
    finally:
        http_server.shutdown()
        http_server.server_close()
        thread.join(timeout=3)
        connection_path.unlink(missing_ok=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
