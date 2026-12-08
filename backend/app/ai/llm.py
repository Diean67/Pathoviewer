"""LLM chat analyzers: talk to a language model about the selected ROI image.

* ``llm-internal``  the standard model: any OpenAI-compatible chat endpoint
                    (vLLM, Ollama, TGI, LM Studio, LiteLLM ...), set with INTERNAL_LLM_URL.
* ``llm-describe``  Claude, registered only when ANTHROPIC_API_KEY is set.

Memory: the model is stateless. The browser keeps the chat and sends it back on
every question; this module turns it into the model's input:

    system | [image] Q1 | A1 | notes on older turns | recent turns | new question
    '------- never changes -------'  '-- changes every ~5 turns --'

Keeping the start identical lets the model server reuse the work it already did
for it (prefix cache), so a follow-up costs about the same at turn 3 or turn 300.
Older turns are folded into short notes in batches, not dropped one by one,
because dropping one message per turn would change the start every turn.

The output is a research aid, not a diagnosis; the prompt says so and the UI labels it.
"""
from __future__ import annotations

import base64
import io

import httpx

from ..config import settings
from .base import AnalysisContext, AnalysisResult, Analyzer

SYSTEM = (
    "You are assisting a pathologist who is reviewing a region of a digitized "
    "whole-slide image in a research viewer. The image of the region is attached "
    "to the first message of the conversation. Answer the user's actual question "
    "directly, using the earlier conversation as context. Be brief: a few "
    "sentences unless the user asks for detail. Only when asked for a general "
    "description, use short headed sections: tissue type if recognisable, "
    "architecture, cellularity, notable cells or structures, staining quality and "
    "artefacts. State uncertainty plainly. This is a research aid, not a diagnosis."
)
NOTES_SYSTEM = (
    "You keep concise notes of a conversation between a pathologist and an "
    "assistant about one region of a slide. Update the notes with the new "
    "messages. Keep observations, numbers, the user's questions and conclusions; "
    "drop small talk. At most 150 words. Reply with the notes only."
)
MAX_RECENT = 20      # recent messages sent word for word
FOLD = 10            # when over MAX_RECENT, this many of the oldest go into the notes at once
MAX_ANSWER_TOKENS = 1024
MAX_NOTES_CHARS = 4000


def _clean(history) -> list[dict]:
    """Untrusted chat history from the browser: user/assistant text turns only."""
    if not isinstance(history, list):
        raise ValueError("history must be a list")
    turns = [
        {"role": m["role"], "content": m["content"]}
        for m in history
        if isinstance(m, dict) and m.get("role") in ("user", "assistant") and isinstance(m.get("content"), str)
    ]
    while turns and turns[0]["role"] != "user":
        turns.pop(0)
    return turns


def _roi_jpeg(ctx: AnalysisContext) -> tuple[str, str]:
    """ROI as base64 JPEG plus a one-line scale note for the prompt."""
    img, scale = ctx.read(1568)  # full detail on purpose: small structures matter in pathology
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=90)
    mpp = ctx.mpp
    note = f"Each image pixel is about {mpp * scale:.2f} µm." if mpp else ""
    return base64.standard_b64encode(buf.getvalue()).decode(), note


class ChatLLM(Analyzer):
    """Shared chat logic; subclasses only say how to call their model."""

    needs_roi = True
    accepts_prompt = True

    def complete(self, system: str, messages: list[dict], max_tokens: int) -> tuple[str, str | None]:
        """Send one request; return (text, model name)."""
        raise NotImplementedError

    def image_part(self, data: str) -> dict:
        raise NotImplementedError

    def send_image(self) -> bool:
        return True

    def _update_notes(self, notes: str, turns: list[dict]) -> str:
        convo = "\n\n".join(f"{t['role'].title()}: {t['content']}" for t in turns)
        text, _ = self.complete(
            NOTES_SYSTEM,
            [{"role": "user", "content": f"Current notes:\n{notes or '(none)'}\n\nNew messages:\n{convo}"}],
            400,
        )
        return text.strip()[:MAX_NOTES_CHARS]

    def run(self, ctx: AnalysisContext) -> AnalysisResult:
        p = ctx.params
        history = _clean(p.get("history") or [])
        notes = p.get("notes") if isinstance(p.get("notes"), str) else ""
        notes = notes[:MAX_NOTES_CHARS]
        covered = p.get("noted")  # how many messages after the first exchange the notes already cover
        covered = covered if isinstance(covered, int) and covered > 0 else 0

        first, rest = history[:2], history[2:]
        covered = min(covered - covered % 2, len(rest))  # whole question/answer pairs only
        if not notes:
            covered = 0
        recent = rest[covered:]
        if len(recent) > MAX_RECENT:
            notes = self._update_notes(notes, recent[:FOLD])
            covered += FOLD
            recent = recent[FOLD:]

        question = (p.get("prompt") or "").strip() or "Describe this region."
        memo = [
            {"role": "user", "content": f"Notes on the earlier part of our conversation:\n{notes}"},
            {"role": "assistant", "content": "Noted."},
        ] if notes else []
        turns = first + memo + recent + [{"role": "user", "content": question}]

        if self.send_image():
            data, note = _roi_jpeg(ctx)
            turns[0] = {"role": "user", "content": [
                self.image_part(data),
                {"type": "text", "text": f"{note}\n\n{turns[0]['content']}"},
            ]}

        text, model = self.complete(SYSTEM, turns, MAX_ANSWER_TOKENS)
        return AnalysisResult(text=text, metrics={"model": model}, state={"notes": notes, "noted": covered})


class InternalLLM(ChatLLM):
    id = "llm-internal"
    name = "Ask about region"
    description = "Chat with the internal LLM about the selected region. It remembers the conversation until you start a new chat."

    def available(self):
        if not settings.internal_llm_url or not settings.internal_llm_model:
            return False, "Set INTERNAL_LLM_URL and INTERNAL_LLM_MODEL in .env to enable"
        return True, None

    def send_image(self) -> bool:
        return settings.internal_llm_vision

    def image_part(self, data: str) -> dict:
        return {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{data}"}}

    def complete(self, system, messages, max_tokens):
        headers = {"Authorization": f"Bearer {settings.internal_llm_api_key}"} if settings.internal_llm_api_key else {}
        r = httpx.post(
            f"{settings.internal_llm_url.rstrip('/')}/chat/completions",
            headers=headers,
            json={
                "model": settings.internal_llm_model,
                "max_tokens": max_tokens,
                "messages": [{"role": "system", "content": system}, *messages],
            },
            timeout=300,  # self-hosted models can be slow on large images
        )
        r.raise_for_status()
        body = r.json()
        choice = body["choices"][0]
        text = choice["message"]["content"] or ""
        if choice.get("finish_reason") == "length":
            text += "\n\n(Answer cut off at the length limit. Ask “continue” for the rest.)"
        return text, body.get("model", settings.internal_llm_model)


class LLMDescribe(ChatLLM):
    id = "llm-describe"
    name = "Ask about region (Claude)"
    description = "Chat with Claude about the selected region. It remembers the conversation until you start a new chat."

    def available(self):
        if not settings.anthropic_api_key:
            return False, "Set ANTHROPIC_API_KEY in .env to enable"
        try:
            import anthropic  # noqa: F401
        except ImportError:
            return False, "pip install anthropic"
        return True, None

    def image_part(self, data: str) -> dict:
        return {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": data}}

    def complete(self, system, messages, max_tokens):
        import anthropic

        client = anthropic.Anthropic(api_key=settings.anthropic_api_key)
        response = client.beta.messages.create(
            model=settings.anthropic_model,
            max_tokens=16000,  # Claude's thinking shares this budget; brevity comes from the prompt
            system=system,
            output_config={"effort": "medium"},
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
            messages=messages,
        )
        if response.stop_reason == "refusal":
            return "The model declined to answer.", response.model
        return "\n".join(b.text for b in response.content if b.type == "text"), response.model
