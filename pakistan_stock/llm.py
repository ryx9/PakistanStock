from __future__ import annotations

import os
import time
from itertools import cycle
from typing import Any

import requests
from dotenv import load_dotenv

load_dotenv()

DEFAULT_MODEL_PREFERENCE = [
    "openai/gpt-oss-120b",
    "qwen/qwen3.8-27b",
    "openai/gpt-oss-20b",
]

_NON_CHAT_TOKENS = (
    "whisper",
    "orpheus",
    "prompt-guard",
    "safeguard",
    "tts",
    "stt",
    "guard",
    "embed",
)

DEFAULT_SYSTEM_PROMPT = (
    "You are a concise, quantitative Pakistan Stock Exchange (PSX) market data analyst. "
    "Analyze only the supplied market metrics, technical indicators, and comparison tables descriptively. "
    "Use clear Markdown structure (short headings, bullet points, and compact comparisons where helpful). "
    "When summarizing whole-market performance, prioritize official PSX benchmark indices (e.g., KSE100, ALLSHR), "
    "cap-weighted return, and median stock return; never present an equal-weighted average alone as 'the market' "
    "when it diverges from breadth, median, or KSE-100. "
    "If unadjusted corporate-action jumps (splits, bonuses, reverse splits) or stale historical bars vs. live snapshot "
    "reconciliation are flagged in the context, explicitly highlight those caveats. "
    "Highlight missing history, low liquidity, or flagged anomaly bars when present. "
    "Do not invent unprovided figures, do not claim certainty, and do not provide personalized investment advice."
)

_MODELS_CACHE: dict[str, Any] = {"expires_at": 0.0, "models": []}
_key_rotation = cycle(range(1_000_000))


def _load_keys() -> list[str]:
    load_dotenv(override=False)
    candidates = [os.getenv(f"GROQ_KEY_{index}", "").strip() for index in range(1, 11)]
    fallback = os.getenv("GROQ_API_KEY", "").strip()
    if fallback:
        candidates.append(fallback)
    seen: set[str] = set()
    keys: list[str] = []
    for key in candidates:
        if key and key not in seen:
            seen.add(key)
            keys.append(key)
    return keys


def _is_chat_model(model_id: str) -> bool:
    lowered = model_id.lower()
    return not any(token in lowered for token in _NON_CHAT_TOKENS)


def _extract_error_detail(response: requests.Response) -> str:
    try:
        payload = response.json()
        err = payload.get("error") if isinstance(payload, dict) else None
        if isinstance(err, dict):
            code = err.get("code") or ""
            msg = err.get("message") or ""
            if code and msg:
                return f"HTTP {response.status_code} ({code}): {msg}"
            if msg:
                return f"HTTP {response.status_code}: {msg}"
    except ValueError:
        pass
    return f"HTTP {response.status_code}: {response.reason or 'Request failed'}"


class GroqAnalyzer:
    """Optional Groq analysis with live model discovery, model fallback, and rotated key failover."""

    endpoint = "https://api.groq.com/openai/v1/chat/completions"
    models_endpoint = "https://api.groq.com/openai/v1/models"

    def __init__(self) -> None:
        self._keys = _load_keys()

    @property
    def configured(self) -> bool:
        return bool(self._keys)

    @property
    def key_count(self) -> int:
        return len(self._keys)

    def _ordered_preference(self, available: list[str]) -> list[str]:
        env_model = os.getenv("GROQ_MODEL", "").strip()
        preferred = [m for m in [env_model, *DEFAULT_MODEL_PREFERENCE] if m]
        ordered: list[str] = []
        for model in preferred:
            if model in available and model not in ordered:
                ordered.append(model)
        for model in sorted(available):
            if model not in ordered:
                ordered.append(model)
        return ordered

    def list_chat_models(self, force_refresh: bool = False) -> list[str]:
        now = time.monotonic()
        if not force_refresh and _MODELS_CACHE["models"] and now < _MODELS_CACHE["expires_at"]:
            return list(_MODELS_CACHE["models"])

        if not self._keys:
            return list(DEFAULT_MODEL_PREFERENCE)

        for key in self._rotated_keys():
            try:
                response = requests.get(
                    self.models_endpoint,
                    headers={"Authorization": f"Bearer {key}"},
                    timeout=12,
                )
            except requests.RequestException:
                continue
            if response.ok:
                raw_models = response.json().get("data", [])
                chat_ids = [
                    str(item["id"])
                    for item in raw_models
                    if isinstance(item, dict)
                    and item.get("id")
                    and item.get("active", True)
                    and _is_chat_model(str(item["id"]))
                ]
                ordered = self._ordered_preference(chat_ids)
                if ordered:
                    _MODELS_CACHE["models"] = ordered
                    _MODELS_CACHE["expires_at"] = now + 300.0
                    return list(ordered)
        return list(DEFAULT_MODEL_PREFERENCE)

    def default_model(self) -> str:
        models = self.list_chat_models()
        return models[0] if models else DEFAULT_MODEL_PREFERENCE[0]

    def chat(
        self,
        messages: list[dict[str, str]],
        model: str | None = None,
        system_prompt: str | None = None,
        temperature: float = 0.25,
        max_tokens: int = 1200,
    ) -> dict[str, Any]:
        if not self._keys:
            raise RuntimeError(
                "No Groq keys configured. Add GROQ_KEY_1 (and optional GROQ_KEY_2, GROQ_KEY_3) to .env in the project root."
            )
        if not messages:
            raise ValueError("At least one user message is required.")

        discovered = self.list_chat_models()
        candidate_models: list[str] = []
        if model and model.strip():
            candidate_models.append(model.strip())
        for fallback in discovered:
            if fallback not in candidate_models:
                candidate_models.append(fallback)

        full_messages = [
            {"role": "system", "content": system_prompt or DEFAULT_SYSTEM_PROMPT},
            *[{"role": m["role"], "content": m["content"]} for m in messages if m.get("content")],
        ]

        errors: list[str] = []
        for candidate_model in candidate_models:
            model_not_found = False
            for key in self._rotated_keys():
                try:
                    response = requests.post(
                        self.endpoint,
                        headers={"Authorization": f"Bearer {key}"},
                        json={
                            "model": candidate_model,
                            "messages": full_messages,
                            "temperature": temperature,
                            "max_tokens": max_tokens,
                        },
                        timeout=45,
                    )
                except requests.RequestException as error:
                    errors.append(f"{candidate_model}: connection error ({error.__class__.__name__})")
                    continue

                if response.ok:
                    payload = response.json()
                    content = payload["choices"][0]["message"]["content"].strip()
                    return {
                        "answer": content,
                        "model": payload.get("model") or candidate_model,
                        "usage": payload.get("usage") or {},
                    }

                detail = _extract_error_detail(response)
                if response.status_code == 404 or "model_not_found" in detail or "decommissioned" in detail.lower():
                    errors.append(f"{candidate_model}: {detail}")
                    model_not_found = True
                    break
                if response.status_code in {401, 403, 429} or response.status_code >= 500:
                    errors.append(detail)
                    continue
                raise RuntimeError(detail)

            if model_not_found:
                continue

        raise RuntimeError("Groq request failed across configured keys/models (" + "; ".join(errors[:4]) + ").")

    def analyze(self, prompt: str, model: str | None = None) -> str:
        result = self.chat([{"role": "user", "content": prompt}], model=model)
        return str(result["answer"])

    def _rotated_keys(self):
        if not self._keys:
            return iter(())
        start = next(_key_rotation) % len(self._keys)
        return iter(self._keys[start:] + self._keys[:start])
