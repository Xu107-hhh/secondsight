"""In-process tests only: no tunnel, network listener, real CSV or certificate."""
import asyncio
import json
import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi.testclient import TestClient

from scripts.run_phone import COOKIE_NAME
from scripts.run_phone_share import LoopbackShareApplication, main, public_origin
from tests.test_local_config import config_text


ORIGIN = "https://example-phone-test.trycloudflare.com"
HOST = "example-phone-test.trycloudflare.com"


class PhoneShareTests(unittest.TestCase):
    def setUp(self):
        self.calls = []

        async def inner(scope, receive, send):
            self.calls.append(scope)
            await send(dict(type="http.response.start", status=200, headers=[(b"content-type", b"application/json")]))
            await send(dict(type="http.response.body", body=b'{"ok":true}'))

        self.wrapped = LoopbackShareApplication(inner, ORIGIN)
        self.client = TestClient(self.wrapped, base_url=ORIGIN, client=("127.0.0.1", 12000))
        self.addCleanup(self.client.close)

    def test_public_origin_is_explicit_exact_https_trycloudflare_host(self):
        self.assertEqual(public_origin(ORIGIN), ORIGIN)
        for value in (None, "", "http://" + HOST, ORIGIN + "/", ORIGIN + ":443", ORIGIN + "/path", ORIGIN + "?x=1",
                      ORIGIN + "#fragment", "https://name@" + HOST, "https://attacker.invalid",
                      "https://example.trycloudflare.com.attacker.invalid", "https://*.trycloudflare.com",
                      "https://-invalid.trycloudflare.com", "https://EXAMPLE.trycloudflare.com"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                public_origin(value)

    def test_unpaired_requests_never_reach_runtime_even_from_local_proxy(self):
        for method, path in (("GET", "/"), ("GET", "/asr"), ("POST", "/asr"), ("POST", "/tts"),
                             ("POST", "/llm"), ("POST", "/task/turn"), ("POST", "/task/visual"),
                             ("POST", "/realtime/session"), ("POST", "/local-ocr")):
            self.assertEqual(self.client.request(method, path).status_code, 401, path)
        self.assertEqual(self.calls, [])

    def test_only_loopback_tcp_peer_can_pair_regardless_of_forwarded_claims(self):
        for peer in ("10.1.1.212", "8.8.8.8", "invalid", "::ffff:10.1.1.2"):
            with self.subTest(peer=peer):
                client = TestClient(self.wrapped, base_url=ORIGIN, client=(peer, 12000))
                self.addCleanup(client.close)
                response = client.get(self.wrapped.launch_url, headers={"x-forwarded-for": "127.0.0.1", "x-forwarded-proto": "https"})
                self.assertEqual(response.status_code, 403)
        self.assertEqual(self.client.get(self.wrapped.launch_url).status_code, 200)
        self.assertEqual(self.client.post(self.wrapped.launch_url, headers={'origin':ORIGIN}).status_code, 200)
        self.assertEqual(self.calls, [])

    def test_wrong_or_duplicate_host_cannot_be_overridden_by_forwarded_host(self):
        for host in ("127.0.0.1:7898", "localhost", "other.trycloudflare.com", HOST + ":443", "evil.invalid"):
            response = self.client.get(self.wrapped.launch_url, headers={"host": host, "x-forwarded-host": HOST})
            self.assertEqual(response.status_code, 400)
        response = self.client.get(self.wrapped.launch_url, headers=[("host", HOST), ("host", "evil.invalid")])
        self.assertEqual(response.status_code, 400)
        self.assertEqual(self.calls, [])

    def test_proxy_http_scheme_becomes_https_only_after_peer_and_host_validation(self):
        # Simulate the proxy's HTTP transport. Install the resulting secure cookie
        # manually for the next HTTP transport call (the external browser is HTTPS).
        token = self.wrapped.paired.pair_token
        response = self.client.post("http://" + HOST + "/__phone_pair?token=" + token,
                                   headers={"origin": ORIGIN, "x-forwarded-proto": "http", "x-forwarded-host": "evil.invalid"})
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("location", response.headers)
        self.assertIn("打开应用", response.text)
        self.assertIn("Secure", response.headers["set-cookie"])
        self.assertIn("SameSite=Strict", response.headers["set-cookie"])
        cookie = COOKIE_NAME + "=" + self.wrapped.paired.session_token
        response = self.client.post("http://" + HOST + "/realtime/session", headers={
            "cookie": cookie, "origin": ORIGIN, "x-forwarded-proto": "http", "x-forwarded-host": "evil.invalid",
            "x-forwarded-for": "8.8.8.8", "forwarded": "for=8.8.8.8;proto=http", "cf-connecting-ip": "8.8.8.8"})
        self.assertEqual(response.status_code, 200)
        scope = self.calls[-1]
        self.assertEqual(scope["scheme"], "https")
        self.assertEqual(scope["client"][0], "127.0.0.1")
        self.assertEqual(dict(scope["headers"])[b"host"], HOST.encode())
        self.assertFalse(any(name in dict(scope["headers"]) for name in (b"x-forwarded-for", b"x-forwarded-host", b"x-forwarded-proto", b"forwarded", b"cf-connecting-ip")))
        response = self.client.post("/asr", headers={"cookie": cookie, "origin": "https://evil.invalid"})
        self.assertEqual(response.status_code, 403)

    def test_shared_link_preview_and_reentry_do_not_grant_other_browsers_access(self):
        original_url = self.wrapped.launch_url
        token = self.wrapped.paired.pair_token
        for _ in range(3):
            response = self.client.get(original_url)
            self.assertEqual(response.status_code, 200)
            self.assertIn('连接这台手机</button>', response.text)
            self.assertNotIn('set-cookie', response.headers)
        self.assertEqual(self.client.head(original_url).status_code, 405)
        self.assertEqual(self.client.post(original_url, headers={'origin':'https://other.trycloudflare.com'}).status_code, 403)
        self.assertEqual(self.client.post(original_url).status_code, 403)
        self.assertEqual(self.wrapped.paired.pair_token, token)
        self.assertEqual(self.client.post(original_url, headers={'origin':ORIGIN}).status_code, 200)
        self.assertEqual(self.client.get(original_url).status_code, 200)
        self.assertEqual(self.client.post(original_url, headers={'origin':ORIGIN}).status_code, 200)
        recovery = self.client.get(original_url, headers={'cookie':''})
        self.assertEqual(recovery.status_code, 401)
        self.assertIn('打开已配对的应用', recovery.text)
        self.assertIn('href="/"', recovery.text)
        self.assertEqual(self.client.get('/').status_code, 200)
        other = TestClient(self.wrapped, base_url=ORIGIN, client=('127.0.0.1', 12001))
        self.addCleanup(other.close)
        self.assertEqual(other.get(original_url).status_code, 401)
        self.assertEqual(other.post(original_url, headers={'origin':ORIGIN}).status_code, 401)
        self.assertEqual(other.get('/').status_code, 401)

    def test_missing_tcp_peer_is_rejected_before_forwarding(self):
        events = []

        async def receive():
            return {}

        async def send(event):
            events.append(event)

        asyncio.run(self.wrapped(dict(type="http", scheme="http", path="/", method="GET",
                                     headers=[(b"host", HOST.encode())]), receive, send))
        self.assertEqual(events[0]["status"], 403)
        self.assertEqual(self.calls, [])


class PhoneShareLauncherTests(unittest.TestCase):
    def test_invalid_origin_or_reserved_port_stops_before_reading_configuration(self):
        for flags in (("--public-origin", "http://" + HOST), ("--public-origin", ORIGIN + "/"),
                      ("--public-origin", ORIGIN, "--port", "7893"), ("--public-origin", ORIGIN, "--port", "7895")):
            with self.subTest(flags=flags), patch.object(Path, "read_text", side_effect=AssertionError("must not read")), patch("sys.stderr"), self.assertRaises(SystemExit):
                main(["--config-csv", "/not-a-real-key.csv", *flags])

    @unittest.skipUnless(hasattr(os, "fchmod"), "phone share launcher writes require POSIX file permissions (os.fchmod)")
    def test_launcher_is_loopback_only_and_writes_only_private_pairing_connection(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            source = directory / "synthetic.csv"
            source.write_text(config_text(key="synthetic-share-key"))
            inspected = {}

            def run(wrapped, **kwargs):
                output = directory / "outputs" / "phone-share" / "local-connection.json"
                inspected.update(json.loads(output.read_text()))
                self.assertEqual(output.stat().st_mode & 0o777, 0o600)
                self.assertEqual(output.parent.stat().st_mode & 0o777, 0o700)
                self.assertEqual(inspected["launch_url"], wrapped.launch_url)
                self.assertNotIn("synthetic-share-key", output.read_text())
                self.assertEqual(os.environ["REALTIME_PUBLIC_ORIGIN"], ORIGIN)
                self.assertEqual(os.environ["TRUSTED_PROXY_IPS"], "")
                self.assertEqual(os.environ["HOSTED_PREVIEW"], "0")
                self.assertEqual(os.environ["DASHSCOPE_API_KEY"], "synthetic-share-key")
                self.assertEqual(kwargs, dict(host="127.0.0.1", port=7898, proxy_headers=False, access_log=False, lifespan="on"))
                self.assertEqual(list(output.parent.iterdir()), [output])

            previous = Path.cwd()
            try:
                with patch("scripts.run_phone_share.ROOT", directory), patch.dict(os.environ), patch.dict("sys.modules", {"server": SimpleNamespace(app=object())}), patch(
                    "scripts.run_phone_share.uvicorn.run", side_effect=run
                ), patch("builtins.print") as printed:
                    self.assertEqual(main(["--config-csv", str(source), "--public-origin", ORIGIN]), 0)
                self.assertNotIn(inspected["launch_url"], str(printed.call_args_list))
                self.assertNotIn("synthetic-share-key", str(printed.call_args_list))
                self.assertFalse((directory / "outputs" / "phone-share" / "local-connection.json").exists())
                self.assertFalse((directory / "outputs" / "phone-test").exists())
            finally:
                os.chdir(previous)


if __name__ == "__main__":
    unittest.main()
