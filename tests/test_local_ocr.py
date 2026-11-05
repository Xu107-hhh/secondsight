import asyncio
import io
import sys
import unittest
from importlib.util import find_spec
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

import local_ocr
import server


FIXTURE = Path(__file__).resolve().parents[1] / 'docs' / 'validation-pack' / 'assets' / 'm01.png'
HAS_MULTIPART = find_spec('python_multipart') is not None
HAS_IMAGE_DEPS = HAS_MULTIPART and find_spec('PIL') is not None
HAS_ENGINE = HAS_IMAGE_DEPS and find_spec('rapidocr_onnxruntime') is not None


class LocalOCRTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(server.app)
        server._hits.clear()

    def post_image(self, content, media_type='image/png'):
        return self.client.post('/local-ocr', files={'image': ('upload.png', content, media_type)})

    def test_requires_multipart(self):
        response = self.client.post('/local-ocr', json={'image': 'invalid'})
        self.assertEqual(response.status_code, 415)
        self.assertIsInstance(response.json()['detail'], str)

    def test_optional_multipart_dependency_does_not_disable_existing_routes(self):
        with patch.dict(sys.modules, {'python_multipart.exceptions': None}):
            response = self.post_image(b'photo')
            self.assertEqual(self.client.get('/task/health').status_code, 200)
        self.assertEqual(response.status_code, 503)
        self.assertIsInstance(response.json()['detail'], str)

    @unittest.skipUnless(HAS_MULTIPART, 'install requirements-ocr.txt for multipart tests')
    def test_requires_image_field(self):
        response = self.client.post('/local-ocr', files={'other': ('upload.png', b'photo', 'image/png')})
        self.assertEqual(response.status_code, 422)
        self.assertIsInstance(response.json()['detail'], str)

    @unittest.skipUnless(HAS_MULTIPART, 'install requirements-ocr.txt for multipart tests')
    def test_rejects_non_image_upload(self):
        response = self.post_image(b'private document contents', 'text/plain')
        self.assertEqual(response.status_code, 415)
        self.assertNotIn('private document contents', response.text)

    @unittest.skipUnless(HAS_MULTIPART, 'install requirements-ocr.txt for multipart tests')
    def test_rejects_chunked_body_over_limit(self):
        async def post():
            async def chunks():
                yield b'--upload\r\nContent-Disposition: form-data; name="image"; filename="x.png"\r\n'
                yield b'Content-Type: image/png\r\n\r\n'
                for _ in range(10):
                    yield b'x' * (1024 * 1024)
                yield b'\r\n--upload--\r\n'

            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url='http://test') as client:
                return await client.post('/local-ocr', headers={
                    'Content-Type': 'multipart/form-data; boundary=upload',
                }, content=chunks())

        response = asyncio.run(post())
        self.assertEqual(response.status_code, 413)
        self.assertIsInstance(response.json()['detail'], str)

    @unittest.skipUnless(HAS_MULTIPART, 'install requirements-ocr.txt for multipart tests')
    def test_file_limit_excludes_multipart_headers(self):
        with patch.object(server, 'OCR_FILE_LIMIT', 32):
            response = self.post_image(b'x' * 33)
        self.assertEqual(response.status_code, 413)
        self.assertIsInstance(response.json()['detail'], str)

    @unittest.skipUnless(HAS_IMAGE_DEPS, 'install requirements-ocr.txt for image tests')
    def test_rejects_corrupt_image(self):
        response = self.post_image(b'private corrupt image contents')
        self.assertEqual(response.status_code, 422)
        self.assertNotIn('private corrupt image contents', response.text)

    @unittest.skipUnless(HAS_IMAGE_DEPS, 'install requirements-ocr.txt for image tests')
    def test_rejects_too_many_pixels(self):
        from PIL import Image

        image = io.BytesIO()
        Image.new('1', (4500, 4000)).save(image, format='PNG')
        response = self.post_image(image.getvalue())
        self.assertEqual(response.status_code, 413)
        self.assertIsInstance(response.json()['detail'], str)

    @unittest.skipUnless(HAS_ENGINE, 'install requirements-ocr.txt for model tests')
    def test_reads_valid_image_without_cloud_configuration(self):
        with patch.object(server, 'API_KEY', ''):
            response = self.post_image(FIXTURE.read_bytes())
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['status'], 'ok')
        self.assertIn('Snow 12', response.json()['text'])
        self.assertEqual(response.headers['cache-control'], 'no-store')

    @unittest.skipUnless(HAS_ENGINE, 'install requirements-ocr.txt for model tests')
    def test_blank_image_reports_no_text(self):
        from PIL import Image

        image = io.BytesIO()
        Image.new('RGB', (800, 500), 'white').save(image, format='PNG')
        response = self.post_image(image.getvalue())
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {'status': 'no_text', 'text': ''})

    @unittest.skipUnless(HAS_IMAGE_DEPS, 'install requirements-ocr.txt for image tests')
    def test_model_initialization_and_inference_failures_are_distinct(self):
        def broken_inference(_image):
            raise RuntimeError('private inference error')

        for init_error, engine, status in [
            (FileNotFoundError('private model path'), None, 503),
            (None, broken_inference, 500),
        ]:
            with self.subTest(status=status), patch.object(local_ocr, '_get_engine', side_effect=init_error, return_value=engine):
                with self.assertLogs('uvicorn.error', level='WARNING') as logs:
                    response = self.post_image(FIXTURE.read_bytes())
                self.assertEqual(response.status_code, status)
                self.assertIsInstance(response.json()['detail'], str)
                self.assertNotIn('private', response.text)
                self.assertNotIn('private', '\n'.join(logs.output))

    @unittest.skipUnless(HAS_MULTIPART, 'install requirements-ocr.txt for multipart tests')
    def test_concurrent_inference_reports_busy(self):
        with local_ocr._inference_lock:
            response = self.post_image(FIXTURE.read_bytes())
        self.assertEqual(response.status_code, 429)
        self.assertIsInstance(response.json()['detail'], str)


if __name__ == '__main__':
    unittest.main()
