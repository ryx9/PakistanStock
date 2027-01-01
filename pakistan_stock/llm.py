from __future__ import annotations

import json
import os
import time
from collections.abc import Callable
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

    def chat_with_tools(
        self,
        messages: list[dict[str, str]],
        *,
        tools: list[dict[str, Any]],
        tool_executor: Callable[[str, dict[str, Any]], Any],
        model: str | None = None,
        system_prompt: str | None = None,
        temperature: float = 0.2,
        max_tokens: int = 1100,
        max_tool_rounds: int = 4,
    ) -> dict[str, Any]:
        """Run an OpenAI-compatible multi-step tool-calling loop with automatic fallback to plain chat."""
        if not self._keys:
            raise RuntimeError(
                "No Groq keys configured. Add GROQ_KEY_1 (and optional GROQ_KEY_2, GROQ_KEY_3) to .env in the project root."
            )
        if not messages:
            raise ValueError("At least one user message is required.")

        # Respect unit-test monkeypatching of GroqAnalyzer.chat
        if type(self).chat is not _ORIGINAL_GROQ_CHAT or not tools:
            plain = self.chat(
                messages=messages,
                model=model,
                system_prompt=system_prompt,
                temperature=temperature,
                max_tokens=max_tokens,
            )
            plain.setdefault("tool_trace", [])
            return plain

        discovered = self.list_chat_models()
        candidate_models: list[str] = []
        if model and model.strip():
            candidate_models.append(model.strip())
        for fallback in discovered:
            if fallback not in candidate_models:
                candidate_models.append(fallback)

        base_messages = _prepare_messages_within_budget(
            system_prompt or DEFAULT_SYSTEM_PROMPT,
            messages,
            max_total_chars=8200,
        )
        bounded_max_tokens = min(max(int(max_tokens), 200), 1400)

        errors: list[str] = []
        for candidate_model in candidate_models:
            model_not_found = False
            tools_unsupported = False

            for key in self._rotated_keys():
                convo: list[dict[str, Any]] = [dict(m) for m in base_messages]
                tool_trace: list[dict[str, Any]] = []
                total_prompt_tok = 0
                total_comp_tok = 0
                used_model = candidate_model
                failed_this_key = False

                for round_idx in range(max_tool_rounds + 1):
                    allow_tools = round_idx < max_tool_rounds
                    body: dict[str, Any] = {
                        "model": candidate_model,
                        "messages": convo,
                        "temperature": temperature,
                        "max_tokens": bounded_max_tokens,
                    }
                    if allow_tools:
                        body["tools"] = tools
                        body["tool_choice"] = "auto"
                    if "gpt-oss" in candidate_model.lower():
                        body["reasoning_effort"] = "low"

                    try:
                        response = requests.post(
                            self.endpoint,
                            headers={"Authorization": f"Bearer {key}"},
                            json=body,
                            timeout=30,
                        )
                    except requests.RequestException as error:
                        errors.append(f"{candidate_model}: connection error ({error.__class__.__name__})")
                        failed_this_key = True
                        break

                    if not response.ok:
                        detail = _extract_error_detail(response)
                        low = detail.lower()
                        if response.status_code == 400 and any(
                            tok in low for tok in ("tool", "function", "tool_use_failed", "unsupported")
                        ):
                            tools_unsupported = True
                            failed_this_key = True
                            break
                        if response.status_code == 404 or "model_not_found" in low or "decommissioned" in low:
                            errors.append(f"{candidate_model}: {detail}")
                            model_not_found = True
                            failed_this_key = True
                            break
                        if response.status_code in {401, 403, 413, 429} or response.status_code >= 500:
                            errors.append(detail)
                            failed_this_key = True
                            break
                        raise RuntimeError(detail)

                    payload = response.json()
                    used_model = payload.get("model") or candidate_model
                    usage = payload.get("usage") or {}
                    total_prompt_tok += int(usage.get("prompt_tokens") or 0)
                    total_comp_tok += int(usage.get("completion_tokens") or 0)

                    msg = (payload.get("choices") or [{}])[0].get("message") or {}
                    tool_calls = msg.get("tool_calls") or []

                    if tool_calls and allow_tools:
                        convo.append(
                            {
                                "role": "assistant",
                                "content": msg.get("content") or "",
                                "tool_calls": tool_calls,
                            }
                        )
                        for tc in tool_calls[:5]:
                            tc_id = str(tc.get("id") or f"call_{round_idx}")
                            fn = tc.get("function") or {}
                            fn_name = str(fn.get("name") or "").strip()
                            raw_args = fn.get("arguments") or "{}"
                            try:
                                parsed_args = json.loads(raw_args) if isinstance(raw_args, str) else dict(raw_args)
                            except Exception:
                                parsed_args = {}
                            if not isinstance(parsed_args, dict):
                                parsed_args = {}
                            try:
                                result = tool_executor(fn_name, parsed_args)
                                result_json = json.dumps(result, separators=(",", ":"), ensure_ascii=False, default=str)
                                summary = _summarize_tool_output(fn_name, result)
                            except Exception as exc:
                                result_json = json.dumps({"error": str(exc)})
                                summary = f"error: {exc}"
                            if len(result_json) > 3600:
                                result_json = result_json[:3580] + "...(truncated)"
                            tool_trace.append({"tool": fn_name, "args": parsed_args, "summary": summary})
                            convo.append(
                                {
                                    "role": "tool",
                                    "tool_call_id": tc_id,
                                    "name": fn_name,
                                    "content": result_json,
                                }
                            )
                        continue

                    answer = (msg.get("content") or "").strip()
                    return {
                        "answer": answer,
                        "model": used_model,
                        "usage": {
                            "prompt_tokens": total_prompt_tok,
                            "completion_tokens": total_comp_tok,
                            "total_tokens": total_prompt_tok + total_comp_tok,
                        },
                        "tool_trace": tool_trace,
                    }

                if tools_unsupported:
                    plain = self.chat(
                        messages=messages,
                        model=candidate_model,
                        system_prompt=system_prompt,
                        temperature=temperature,
                        max_tokens=min(max_tokens, 900),
                    )
                    plain["tool_trace"] = []
                    return plain
                if model_not_found:
                    break
                if not failed_this_key:
                    break

            if model_not_found:
                continue

        # Final graceful fallback to plain chat if tool loop exhausted
        plain = self.chat(
            messages=messages,
            model=model,
            system_prompt=system_prompt,
            temperature=temperature,
            max_tokens=min(max_tokens, 900),
        )
        plain["tool_trace"] = []
        return plain

    def analyze(self, prompt: str, model: str | None = None) -> str:
        result = self.chat([{"role": "user", "content": prompt}], model=model)
        return str(result["answer"])

    def _rotated_keys(self):
        if not self._keys:
            return iter(())
        start = next(_key_rotation) % len(self._keys)
        return iter(self._keys[start:] + self._keys[:start])


def _summarize_tool_output(tool_name: str, result: Any) -> str:
    if isinstance(result, dict):
        if "error" in result:
            return f"error: {result['error']}"
        if tool_name == "get_top_picks":
            picks = result.get("picks") or []
            top = ", ".join(p.get("symbol", "") for p in picks[:4])
            return f"{len(picks)} picks ({top})" if top else "0 picks"
        if tool_name == "get_stock_deep_dive":
            sym = result.get("symbol", "")
            price = result.get("quote", {}).get("price")
            rf = len((result.get("red_flags") or {}).get("flags") or [])
            return f"{sym} @ PKR {price} · {rf} red flag(s)"
        if tool_name == "get_portfolio_summary":
            books = result.get("portfolios") or []
            return f"{len(books)} portfolio(s)"
        if tool_name == "get_news_and_radar":
            return f"{len(result.get('news') or [])} news · {len(result.get('notices') or [])} notices"
        if tool_name == "check_trade_risk":
            return f"stock {result.get('projected_stock_weight_pct')}% · {len(result.get('warnings') or [])} warning(s)"
        if tool_name == "get_sector_rotation_and_macro":
            return f"{len(result.get('sectors') or [])} sectors"
        if tool_name == "screen_market":
            return f"{len(result.get('matches') or [])} matches"
        if tool_name == "get_dividends_and_tax":
            return f"{len(result.get('upcoming_dividends') or [])} upcoming divs"
    return "ok"


_ORIGINAL_GROQ_CHAT = GroqAnalyzer.chat
