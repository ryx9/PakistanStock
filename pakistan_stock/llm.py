from __future__ import annotations

import os
from itertools import cycle

import requests
from dotenv import load_dotenv

load_dotenv()


class GroqAnalyzer:
    """Optional Groq analysis with ordered key failover; no key is logged or persisted."""

    endpoint = "https://api.groq.com/openai/v1/chat/completions"

    def __init__(self) -> None:
        self._keys = [os.getenv(f"GROQ_KEY_{index}", "").strip() for index in range(1, 4)]
        self._keys = [key for key in self._keys if key]

    def analyze(self, prompt: str, model: str = "llama-3.3-70b-versatile") -> str:
        if not self._keys:
            raise RuntimeError("No Groq keys configured. Add GROQ_KEY_1 (and optional fallback keys) to .env.")
        errors: list[str] = []
        for key in self._rotated_keys():
            try:
                response = requests.post(
                    self.endpoint,
                    headers={"Authorization": f"Bearer {key}"},
                    json={
                        "model": model,
                        "messages": [
                            {
                                "role": "system",
                                "content": (
                                    "Analyze the supplied market data descriptively. Do not claim "
                                    "certainty or provide personalized investment advice."
                                ),
                            },
                            {"role": "user", "content": prompt},
                        ],
                        "temperature": 0.2,
                    },
                    timeout=45,
                )
            except requests.RequestException as error:
                errors.append(f"connection error: {error.__class__.__name__}")
                continue
            if response.ok:
                return response.json()["choices"][0]["message"]["content"].strip()
            if response.status_code == 429 or response.status_code >= 500:
                errors.append(f"HTTP {response.status_code}")
                continue
            response.raise_for_status()
        raise RuntimeError("All configured Groq keys failed (" + ", ".join(errors) + ").")

    def _rotated_keys(self):
        # Rotate the first key on each invocation, then try the remaining keys in order.
        if not self._keys:
            return iter(())
        start = next(_key_rotation) % len(self._keys)
        return iter(self._keys[start:] + self._keys[:start])


_key_rotation = cycle(range(1_000_000))
