"""Resilience tests: Gemini calls must time out, fallbacks must be visible, health must be honest."""

from __future__ import annotations

from io import BytesIO

from fastapi.testclient import TestClient
from PIL import Image

from backend import config, renderer
from backend.main import app


def _room_jpeg() -> bytes:
    buf = BytesIO()
    Image.new("RGB", (400, 300), (210, 205, 195)).save(buf, format="JPEG")
    return buf.getvalue()


def test_gemini_client_has_http_timeout(monkeypatch):
    """A hung Gemini call must not be able to wait forever."""
    captured: dict = {}

    def fake_client(**kwargs):
        captured.update(kwargs)
        return object()

    config._build_client.cache_clear()
    monkeypatch.setattr(config.genai, "Client", fake_client)
    config._build_client("test-key", "v1beta", False)
    config._build_client.cache_clear()

    timeout_ms = captured["http_options"]["timeout"]
    assert 5_000 <= timeout_ms <= 300_000


def test_failed_render_fallback_is_visibly_marked():
    """The collage shown when image generation fails must not look like a finished render."""
    plain, _ = renderer._offline_blueprint_composite(_room_jpeg(), [], [])
    marked, _ = renderer._offline_blueprint_composite(
        _room_jpeg(), [], [], failure_note="Render failed"
    )
    a = Image.open(BytesIO(plain)).convert("RGB")
    b = Image.open(BytesIO(marked)).convert("RGB")
    # The banner sits along the top edge, so the top rows must differ.
    top = (0, 0, a.width, 40)
    assert list(a.crop(top).getdata()) != list(b.crop(top).getdata())


def test_deep_health_reports_a_failing_gemini_call(monkeypatch):
    """`/api/health?deep=true` makes a real call, so a bad key shows up as degraded."""

    class _Boom:
        class models:  # noqa: N801
            @staticmethod
            def generate_content(**_kwargs):
                err = RuntimeError("API key not valid: secret-detail-123")
                err.code = 401  # type: ignore[attr-defined]
                raise err

    monkeypatch.setattr(config, "get_genai_client", lambda *a, **k: _Boom())
    monkeypatch.setattr(config, "has_live_gemini_credentials", lambda: True)

    monkeypatch.setenv("HEALTH_DEEP_TOKEN", "s3cret")
    body = (
        TestClient(app)
        .get("/api/health", params={"deep": "true"}, headers={"X-Health-Token": "s3cret"})
        .json()
    )
    assert body["status"] == "degraded"
    assert "401" in body["gemini_live_check"]["error"]
    assert "secret-detail" not in str(body)  # raw error text must not leak


def test_deep_health_is_refused_without_the_token(monkeypatch):
    """Anyone on the internet must not be able to trigger paid Gemini calls."""
    monkeypatch.setenv("HEALTH_DEEP_TOKEN", "s3cret")
    client = TestClient(app)
    assert client.get("/api/health", params={"deep": "true"}).status_code == 403
    wrong = client.get("/api/health", params={"deep": "true"}, headers={"X-Health-Token": "nope"})
    assert wrong.status_code == 403
    monkeypatch.delenv("HEALTH_DEEP_TOKEN")
    assert client.get("/api/health", params={"deep": "true"}, headers={"X-Health-Token": ""}).status_code == 403


def test_plain_health_stays_cheap_and_ok():
    body = TestClient(app).get("/api/health").json()
    assert body["status"] == "ok"
    assert "gemini_live_check" not in body
