from __future__ import annotations

import os
import time
from itertools import cycle
from typing import Any

import requests
from dotenv import load_dotenv

load_dotenv()

DEFAULT_MODEL_PREFERENCE = [
    "openai/gpt-oss-20b",
    "qwen/qwen3.8-27b",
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
    "Keep responses brief and readable (under ~250 words: short headings, tight bullets, and compact tables). "
    "Express prices in PKR / Rs. (never ₹). "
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

_MAX_SYSTEM_CHARS = 4200
_MAX_USER_MSG_CHARS = 1200
_MAX_ASSISTANT_MSG_CHARS = 800
_MAX_HISTORY_TURNS = 6
_MAX_TOTAL_PROMPT_CHARS = 7600


def _truncate_text(text: str, limit: int) -> str:
    cleaned = text.strip()
    if len(cleaned) <= limit:
        return cleaned
    return cleaned[: max(0, limit - 15)].rstrip() + "...[truncated]"


def _prepare_messages_within_budget(
    system_prompt: str,
    messages: list[dict[str, str]],
    *,
    max_turns: int = _MAX_HISTORY_TURNS,
    max_total_chars: int = _MAX_TOTAL_PROMPT_CHARS,
) -> list[dict[str, str]]:
    sys_content = _truncate_text(system_prompt or DEFAULT_SYSTEM_PROMPT, _MAX_SYSTEM_CHARS)
    cleaned_msgs: list[dict[str, str]] = []
    for msg in messages:
        content = str(msg.get("content") or "").strip()
        role = str(msg.get("role") or "user").strip()
        if not content or role not in {"user", "assistant"}:
            continue
        limit = _MAX_USER_MSG_CHARS if role == "user" else _MAX_ASSISTANT_MSG_CHARS
        cleaned_msgs.append({"role": role, "content": _truncate_text(content, limit)})

    recent = cleaned_msgs[-max_turns:] if len(cleaned_msgs) > max_turns else list(cleaned_msgs)
    while len(recent) > 1 and (len(sys_content) + sum(len(m["content"]) for m in recent)) > max_total_chars:
        recent.pop(0)

    if len(recent) == 1 and (len(sys_content) + len(recent[0]["content"])) > max_total_chars:
        available_for_sys = max(1200, max_total_chars - min(len(recent[0]["content"]), _MAX_USER_MSG_CHARS))
        sys_content = _truncate_text(sys_content, available_for_sys)
        recent[0]["content"] = _truncate_text(recent[0]["content"], max(400, max_total_chars - len(sys_content)))

    return [{"role": "system", "content": sys_content}, *recent]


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
        pool = list(available)
        if "openai/gpt-oss-20b" in pool and env_model != "openai/gpt-oss-120b":
            pool = [m for m in pool if m != "openai/gpt-oss-120b"]
        preferred = [m for m in [env_model, *DEFAULT_MODEL_PREFERENCE] if m]
        ordered: list[str] = []
        for model in preferred:
            if model in pool and model not in ordered:
                ordered.append(model)
        for model in sorted(pool):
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
        max_tokens: int = 700,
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

        bounded_max_tokens = min(max(int(max_tokens), 120), 900)
        full_messages = _prepare_messages_within_budget(
            system_prompt or DEFAULT_SYSTEM_PROMPT,
            messages,
        )

        errors: list[str] = []
        for candidate_model in candidate_models:
            model_not_found = False
            req_messages = full_messages
            req_max_tokens = bounded_max_tokens
            retried_compact = False

            for key in self._rotated_keys():
                while True:
                    body: dict[str, Any] = {
                        "model": candidate_model,
                        "messages": req_messages,
                        "temperature": temperature,
                        "max_tokens": req_max_tokens,
                    }
                    if "gpt-oss" in candidate_model.lower():
                        body["reasoning_effort"] = "low"
                    try:
                        response = requests.post(
                            self.endpoint,
                            headers={"Authorization": f"Bearer {key}"},
                            json=body,
                            timeout=25,
                        )
                    except requests.RequestException as error:
                        errors.append(f"{candidate_model}: connection error ({error.__class__.__name__})")
                        break

                    if response.ok:
                        payload = response.json()
                        content = (payload["choices"][0]["message"].get("content") or "").strip()
                        return {
                            "answer": content,
                            "model": payload.get("model") or candidate_model,
                            "usage": payload.get("usage") or {},
                        }

                    detail = _extract_error_detail(response)
                    lowered = detail.lower()
                    is_token_limit = response.status_code == 413 or any(
                        tok in lowered
                        for tok in ("request too large", "context_length", "reduce the length", "rate_limit_exceeded")
                    )
                    if is_token_limit and not retried_compact:
                        retried_compact = True
                        req_messages = _prepare_messages_within_budget(
                            system_prompt or DEFAULT_SYSTEM_PROMPT,
                            messages[-1:],
                            max_turns=1,
                            max_total_chars=3600,
                        )
                        req_max_tokens = min(req_max_tokens, 450)
                        continue

                    if response.status_code == 404 or "model_not_found" in lowered or "decommissioned" in lowered:
                        errors.append(f"{candidate_model}: {detail}")
                        model_not_found = True
                        break
                    if response.status_code in {401, 403, 413, 429} or response.status_code >= 500:
                        errors.append(detail)
                        break
                    raise RuntimeError(detail)

                if model_not_found:
                    break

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
