"""Offline checks: generated test certificates and in-process ASGI, no real keys."""
import asyncio
import json
import os
import plistlib
import ssl
import tempfile
import unittest
from types import SimpleNamespace
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import MagicMock, patch

from cryptography import x509
from cryptography.hazmat.primitives import serialization
from fastapi.testclient import TestClient

from scripts.run_phone import (COOKIE_NAME, PAIR_SECONDS, SESSION_SECONDS, PairedApplication,
                               lan_address, main, prepare_certificates, setup_resources, setup_response)
from tests.test_local_config import config_text


HOST = "10.1.1.212"
ORIGIN = "https://" + HOST + ":7895"
NOW = datetime(2026, 11, 5, tzinfo=timezone.utc)


@unittest.skipUnless(hasattr(os, "fchmod"), "phone certificates require POSIX file permissions (os.fchmod)")
class PhoneCertificateTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name) / "phone-test"
        self.certificates = prepare_certificates(self.directory, HOST, now=NOW)

    def test_certificates_are_seven_day_ip_scoped_and_only_leaf_private_key_is_written(self):
        paths = self.certificates["paths"]
        root = x509.load_pem_x509_certificate(paths["root"].read_bytes())
        leaf = x509.load_pem_x509_certificate(paths["cert"].read_bytes())
        root.verify_directly_issued_by(root)
        leaf.verify_directly_issued_by(root)
        self.assertEqual(root.not_valid_after_utc - root.not_valid_before_utc, timedelta(days=7))
        self.assertEqual(leaf.not_valid_after_utc, root.not_valid_after_utc)
        self.assertEqual([str(value.value) for value in leaf.extensions.get_extension_for_class(x509.SubjectAlternativeName).value], [HOST])
        constraints = root.extensions.get_extension_for_class(x509.NameConstraints)
        self.assertTrue(constraints.critical)
        self.assertEqual([str(value.value) for value in constraints.value.permitted_subtrees], [HOST + "/32"])
        self.assertEqual(root.extensions.get_extension_for_class(x509.BasicConstraints).value.path_length, 0)
        private_files = [path for path in self.directory.iterdir() if b"PRIVATE KEY" in path.read_bytes()]
        self.assertEqual(private_files, [paths["key"]])
        key = serialization.load_pem_private_key(paths["key"].read_bytes(), password=None)
        self.assertNotEqual(key.public_key().public_numbers(), root.public_key().public_numbers())
        self.assertEqual(paths["key"].stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.directory.stat().st_mode & 0o777, 0o700)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(paths["cert"], paths["key"])

    def test_mobileconfig_contains_only_removable_public_root_certificate(self):
        profile = plistlib.loads(self.certificates["paths"]["profile"].read_bytes())
        self.assertIs(profile["PayloadRemovalDisallowed"], False)
        self.assertEqual(profile["PayloadType"], "Configuration")
        self.assertEqual(len(profile["PayloadContent"]), 1)
        certificate = profile["PayloadContent"][0]
        self.assertEqual(certificate["PayloadType"], "com.apple.security.root")
        self.assertEqual(certificate["PayloadContent"], self.certificates["paths"]["cer"].read_bytes())
        root = x509.load_der_x509_certificate(certificate["PayloadContent"])
        self.assertTrue(root.extensions.get_extension_for_class(x509.BasicConstraints).value.ca)
        self.assertNotIn(b"PRIVATE KEY", self.certificates["paths"]["profile"].read_bytes())

    def test_same_ip_reuses_certificates_but_new_ip_or_near_expiry_replaces_them(self):
        reused = prepare_certificates(self.directory, HOST, now=NOW + timedelta(hours=1))
        self.assertTrue(reused["reused"])
        self.assertEqual(reused["fingerprint"], self.certificates["fingerprint"])
        renewed = prepare_certificates(self.directory, HOST, now=NOW + timedelta(days=6))
        self.assertFalse(renewed["reused"])
        self.assertNotEqual(renewed["fingerprint"], reused["fingerprint"])
        changed = prepare_certificates(self.directory, "10.1.1.213", now=NOW + timedelta(days=6))
        self.assertFalse(changed["reused"])
        self.assertNotEqual(changed["fingerprint"], renewed["fingerprint"])

    def test_corrupt_certificate_and_mismatched_key_are_not_reused(self):
        self.certificates["paths"]["cert"].write_bytes(b"bad certificate")
        rebuilt = prepare_certificates(self.directory, HOST, now=NOW)
        self.assertFalse(rebuilt["reused"])
        self.certificates["paths"]["key"].write_bytes(b"bad key")
        self.assertFalse(prepare_certificates(self.directory, HOST, now=NOW)["reused"])

    def test_symlink_output_is_rejected(self):
        target = self.directory / "other"
        target.write_bytes(b"keep")
        self.certificates["paths"]["key"].unlink()
        self.certificates["paths"]["key"].symlink_to(target)
        with self.assertRaises(ValueError):
            prepare_certificates(self.directory, HOST, now=NOW)
        self.assertEqual(target.read_bytes(), b"keep")

    def test_setup_whitelist_never_serves_application_or_private_files(self):
        resources = setup_resources(self.certificates, HOST, 7895)
        self.assertEqual(set(resources), {"/", "/secondsight-test.mobileconfig", "/secondsight-test-root.cer"})
        self.assertIn("VPN 与设备管理", resources["/"][1].decode())
        self.assertIn("证书信任设置", resources["/"][1].decode())
        for target in ("/../server-key.pem", "/%2e%2e/server-key.pem", "/server-key.pem", "/local-connection.json",
                       "/server.py", "/asr", "/task/turn", "/secondsight-test.mobileconfig?token=anything"):
            self.assertEqual(setup_response(resources, target)[0], 404, target)
        self.assertEqual(setup_response(resources, "/", "POST")[0], 405)
        self.assertEqual(setup_response(resources, "/secondsight-test.mobileconfig", "HEAD")[0], 200)
        for _, body in resources.values():
            self.assertNotIn(b"PRIVATE KEY", body)
            self.assertNotIn(b"__phone_pair", body)
            self.assertNotIn(b"token=", body)


class PairedApplicationTests(unittest.TestCase):
    def setUp(self):
        self.now = 1000
        self.calls = []

        async def inner(scope, receive, send):
            self.calls.append(scope)
            await send({"type": "http.response.start", "status": 200, "headers": [(b"content-type", b"application/json")]})
            await send({"type": "http.response.body", "body": b'{"ok":true}'})

        self.wrapped = PairedApplication(inner, ORIGIN, clock=lambda: self.now)
        self.client = TestClient(self.wrapped, base_url=ORIGIN)
        self.addCleanup(self.client.close)

    def pair(self):
        return self.client.post(self.wrapped.launch_url, headers={"origin": ORIGIN}, follow_redirects=False)

    def test_all_unpaired_runtime_routes_are_blocked_without_calling_application(self):
        for method, path in (("GET", "/"), ("GET", "/app.js"), ("GET", "/asr"), ("POST", "/asr"),
                             ("POST", "/tts"), ("POST", "/llm"), ("POST", "/task/turn"),
                             ("POST", "/task/visual"), ("POST", "/realtime/session"), ("POST", "/local-ocr")):
            self.assertEqual(self.client.request(method, path).status_code, 401, path)
        self.assertEqual(self.calls, [])

    def test_pair_link_is_one_use_sets_strict_cookie_and_offers_same_origin_entry(self):
        original_url = self.wrapped.launch_url
        response = self.pair()
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("location", response.headers)
        self.assertIn('href="/"', response.text)
        self.assertIn("打开应用", response.text)
        self.assertNotIn("http-equiv", response.text)
        self.assertNotIn("<script", response.text)
        for attribute in ("HttpOnly", "Secure", "SameSite=Strict", "Path=/"):
            self.assertIn(attribute, response.headers["set-cookie"])
        self.assertIn(COOKIE_NAME, response.headers["set-cookie"])
        self.assertNotIn("token=", response.text)
        self.assertEqual(response.headers["referrer-policy"], "no-referrer")
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual(self.client.get(original_url).status_code, 200)
        self.assertEqual(self.client.get("/").status_code, 200)
        self.assertEqual(self.client.post("/asr").json(), {"ok": True})
        self.assertEqual([scope["path"] for scope in self.calls], ["/", "/asr"])

    def test_wrong_expired_or_malformed_pairing_tokens_cannot_unlock_app(self):
        for path in ("/__phone_pair", "/__phone_pair?token=wrong", "/__phone_pair?token=%E4%B8%AD",
                     "/__phone_pair?token=a&token=b", self.wrapped.launch_url + "&other=1"):
            self.assertEqual(self.client.get(path).status_code, 401)
        self.assertEqual(self.client.post(self.wrapped.launch_url).status_code, 403)
        self.now += PAIR_SECONDS
        self.assertEqual(self.pair().status_code, 401)
        self.assertEqual(self.calls, [])

    def test_preview_gets_and_head_never_consume_token_or_create_a_session(self):
        original_url, token = self.wrapped.launch_url, self.wrapped.pair_token
        for _ in range(3):
            response = self.client.get(original_url)
            self.assertEqual(response.status_code, 200)
            self.assertIn('method="post"', response.text)
            self.assertIn('action="/__phone_pair?token=' + token + '"', response.text)
            self.assertIn('连接这台手机</button>', response.text)
            self.assertNotIn('set-cookie', response.headers)
            self.assertNotIn('<script', response.text)
            self.assertEqual(response.headers['referrer-policy'], 'strict-origin')
            self.assertEqual(response.headers['cache-control'], 'no-store')
        self.assertEqual(self.client.head(original_url).status_code, 405)
        self.assertEqual(self.wrapped.pair_token, token)
        self.assertIsNone(self.wrapped.session_expires)
        self.assertEqual(self.client.get('/').status_code, 401)
        self.assertEqual(self.pair().status_code, 200)
        self.assertIsNone(self.wrapped.pair_token)
        self.assertEqual(self.client.get('/').status_code, 200)

    def test_pairing_post_requires_one_exact_origin_before_consuming_token(self):
        original_url, token = self.wrapped.launch_url, self.wrapped.pair_token
        invalid_headers = [{}, {'origin':'null'}, {'origin':'https://attacker.invalid'},
                           {'origin':ORIGIN + '/'}, [('origin', ORIGIN), ('origin', ORIGIN)]]
        for headers in invalid_headers:
            response = self.client.post(original_url, headers=headers)
            self.assertEqual(response.status_code, 403)
            self.assertNotIn('set-cookie', response.headers)
            self.assertEqual(self.wrapped.pair_token, token)
            self.assertIsNone(self.wrapped.session_expires)
        self.assertEqual(self.pair().status_code, 200)
        # An existing session does not waive the POST origin requirement.
        self.assertEqual(self.client.post(original_url, headers={'origin':'https://attacker.invalid'}).status_code, 403)

    def test_paired_browser_can_reopen_but_other_browser_cannot_reuse_link(self):
        original_url = self.wrapped.launch_url
        self.assertEqual(self.pair().status_code, 200)
        expiry = self.wrapped.session_expires
        self.now += PAIR_SECONDS + 1
        for response in [self.client.get(original_url), self.client.post(original_url, headers={'origin':ORIGIN})]:
            self.assertEqual(response.status_code, 200)
            self.assertIn('打开应用', response.text)
            self.assertNotIn('set-cookie', response.headers)
        self.assertEqual(self.wrapped.session_expires, expiry)
        other = TestClient(self.wrapped, base_url=ORIGIN)
        self.addCleanup(other.close)
        self.assertEqual(other.get(original_url).status_code, 401)
        self.assertEqual(other.post(original_url, headers={'origin':ORIGIN}).status_code, 401)
        self.assertEqual(other.get('/').status_code, 401)

    def test_cross_site_reentry_without_strict_cookie_offers_safe_same_origin_recovery(self):
        original_url = self.wrapped.launch_url
        self.pair()
        # The cookie remains in the browser, but Strict omits it on the first
        # navigation from a chat app. The next same-origin link can send it.
        response = self.client.get(original_url, headers={'cookie':''})
        self.assertEqual(response.status_code, 401)
        self.assertIn('打开已配对的应用', response.text)
        self.assertIn('href="/"', response.text)
        self.assertNotIn('set-cookie', response.headers)
        self.assertEqual(self.client.get('/').status_code, 200)
        other = TestClient(self.wrapped, base_url=ORIGIN)
        self.addCleanup(other.close)
        self.assertEqual(other.get(original_url).status_code, 401)
        self.assertEqual(other.get('/').status_code, 401)

    def test_expired_session_restart_and_foreign_origin_do_not_reuse_access(self):
        self.pair()
        self.assertEqual(self.client.post("/tts", headers={"origin": "https://attacker.invalid"}).status_code, 403)
        self.assertEqual(self.client.post("/tts", headers={"origin": ORIGIN}).status_code, 200)
        self.now += SESSION_SECONDS
        self.assertEqual(self.client.get("/").status_code, 401)
        restarted = TestClient(PairedApplication(self.wrapped.app, ORIGIN), base_url=ORIGIN)
        self.addCleanup(restarted.close)
        self.assertEqual(restarted.get("/", headers={"cookie": COOKIE_NAME + "=" + self.wrapped.session_token}).status_code, 401)

    def test_wrong_host_and_cleartext_are_rejected_before_pairing(self):
        self.assertEqual(self.client.get("/", headers={"host": "evil.invalid"}).status_code, 400)
        self.assertEqual(self.client.get("http://" + HOST + ":7895/").status_code, 400)
        self.assertEqual(self.calls, [])

    def test_lifespan_is_forwarded_and_websockets_cannot_bypass_gate(self):
        scopes, events = [], []

        async def app(scope, receive, send):
            scopes.append(scope["type"])

        async def receive():
            return {}

        async def send(event):
            events.append(event)

        wrapper = PairedApplication(app, ORIGIN)
        asyncio.run(wrapper({"type": "lifespan"}, receive, send))
        asyncio.run(wrapper({"type": "websocket"}, receive, send))
        self.assertEqual(scopes, ["lifespan"])
        self.assertEqual(events, [{"type": "websocket.close", "code": 1008}])


class PhoneLauncherTests(unittest.TestCase):
    @unittest.skipUnless(hasattr(os, "fchmod"), "phone launcher writes require POSIX file permissions (os.fchmod)")
    def test_launcher_loads_config_privately_and_closes_both_services_on_exit(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            config_file = directory / "synthetic.csv"
            config_file.write_text(config_text(key="synthetic-phone-secret"))
            http_server = MagicMock()
            inspected = {}

            def run(wrapped, **kwargs):
                path = directory / "outputs" / "phone-test" / "local-connection.json"
                data = json.loads(path.read_text())
                inspected.update(data)
                self.assertEqual(path.stat().st_mode & 0o777, 0o600)
                self.assertNotIn("synthetic-phone-secret", path.read_text())
                self.assertEqual(data["launch_url"], wrapped.launch_url)
                self.assertEqual(data["setup_url"], "http://" + HOST + ":7896/")
                self.assertEqual(os.environ["DASHSCOPE_API_KEY"], "synthetic-phone-secret")
                self.assertEqual(os.environ["HOSTED_PREVIEW"], "0")
                self.assertEqual(kwargs["host"], HOST)
                self.assertEqual(kwargs["port"], 7895)
                self.assertIs(kwargs["access_log"], False)
                self.assertIs(kwargs["proxy_headers"], False)
                self.assertEqual(kwargs["lifespan"], "on")
                self.assertTrue(Path(kwargs["ssl_keyfile"]).exists())

            previous = Path.cwd()
            try:
                with patch("scripts.run_phone.ROOT", directory), patch.dict(os.environ), patch.dict("sys.modules", {"server": SimpleNamespace(app=object())}), patch(
                    "scripts.run_phone.ThreadingHTTPServer", return_value=http_server
                ), patch("scripts.run_phone.uvicorn.run", side_effect=run), patch("builtins.print") as printed:
                    self.assertEqual(main(["--config-csv", str(config_file), "--host", HOST]), 0)
                output = str(printed.call_args_list)
                self.assertNotIn(inspected["launch_url"], output)
                self.assertNotIn("synthetic-phone-secret", output)
                self.assertFalse((directory / "outputs" / "phone-test" / "local-connection.json").exists())
                http_server.shutdown.assert_called_once_with()
                http_server.server_close.assert_called_once_with()
            finally:
                os.chdir(previous)

    def test_only_explicit_private_ipv4_addresses_are_accepted(self):
        self.assertEqual(str(lan_address(HOST)), HOST)
        for host in ("0.0.0.0", "127.0.0.1", "8.8.8.8", "::", "localhost", "169.254.1.2"):
            with self.subTest(host=host), self.assertRaises(ValueError):
                lan_address(host)

    def test_invalid_host_or_reserved_ports_stop_before_reading_config(self):
        for arguments in (("--host", "0.0.0.0"), ("--host", HOST, "--port", "7893"),
                          ("--host", HOST, "--port", "7896"), ("--host", HOST, "--setup-port", "80")):
            with self.subTest(arguments=arguments), patch.object(Path, "read_text", side_effect=AssertionError("must not read")), patch("sys.stderr"), self.assertRaises(SystemExit):
                main(["--config-csv", "/not-a-real-key.csv", *arguments])


if __name__ == "__main__":
    unittest.main()
