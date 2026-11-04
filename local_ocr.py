"""CPU OCR using the ONNX models bundled in the optional RapidOCR wheel."""

import io
import logging
import threading
from functools import lru_cache


OCR_IMAGE_TYPES = {"image/jpeg": "JPEG", "image/png": "PNG", "image/webp": "WEBP"}
MAX_PIXELS = 16_000_000
MAX_ASPECT_RATIO = 32
_inference_lock = threading.Lock()
logger = logging.getLogger("uvicorn.error")


class LocalOCRError(Exception):
    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


@lru_cache(maxsize=1)
def _get_engine():
    from rapidocr_onnxruntime import RapidOCR

    # The pinned wheel loads all three models from its package directory.
    return RapidOCR(intra_op_num_threads=2, inter_op_num_threads=1,
                    det_limit_type="max", det_limit_side_len=1536)


def _decode_image(content: bytes):
    try:
        from PIL import Image, ImageOps
    except ImportError:
        raise LocalOCRError(503, "当前设备未安装本地文字识别组件。") from None

    try:
        with Image.open(io.BytesIO(content), formats=list(OCR_IMAGE_TYPES.values())) as source:
            width, height = source.size
            if width * height > MAX_PIXELS or max(width, height) > MAX_ASPECT_RATIO * min(width, height):
                raise LocalOCRError(413, "图片尺寸过大或比例异常，请裁剪后重试。")
            return ImageOps.exif_transpose(source).convert("RGB")
    except Image.DecompressionBombError:
        raise LocalOCRError(413, "图片尺寸过大，请裁剪后重试。") from None
    except (OSError, ValueError, SyntaxError):
        raise LocalOCRError(422, "无法读取图片，请重新上传 JPEG、PNG 或 WebP 图片。") from None


def recognize_image(content: bytes) -> str:
    if not _inference_lock.acquire(blocking=False):
        raise LocalOCRError(429, "本地文字识别正忙，请稍后重试。")
    try:
        with _decode_image(content) as image:
            try:
                engine = _get_engine()
            except Exception as error:
                logger.warning("local_ocr outcome=unavailable error_type=%s", type(error).__name__)
                raise LocalOCRError(503, "当前设备的本地文字识别组件或模型不可用。") from None
            try:
                result, _ = engine(image)
                lines = (text.strip() for _, text, _ in result or [])
                return "\n".join(line for line in lines if line)
            except Exception as error:
                logger.warning("local_ocr outcome=inference_error error_type=%s", type(error).__name__)
                raise LocalOCRError(500, "本地文字识别失败，请重试或手动输入文字。") from None
    finally:
        _inference_lock.release()
