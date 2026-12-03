"""Incremental generation for the WePM CUDA dashboard's resident worker."""
import re
from time import monotonic


class InputTooLong(ValueError):
    pass


class GenerationCancelled(Exception):
    pass


class AnswerText:
    """Hide reasoning, including tags split across decoded chunks."""

    tags = ("<think>", "</think>")
    tag_pattern = re.compile(r"</?think>", re.IGNORECASE)

    def __init__(self):
        self.pending = ""
        self.leading = ""
        self.depth = 0
        self.started = False
        self.reasoning_preamble = False

    def feed(self, chunk, *, final=False):
        text = self.pending + chunk
        self.pending = ""
        # Hold only a suffix that could still become a reasoning tag.
        start = text.rfind("<")
        if start >= 0 and not final:
            tail = text[start:].lower()
            if any(tag.startswith(tail) and tag != tail for tag in self.tags):
                self.pending, text = text[start:], text[:start]
        visible = []
        offset = 0
        for match in self.tag_pattern.finditer(text):
            if self.depth == 0:
                visible.append(text[offset:match.start()])
            if match.group(0).lower() == "<think>":
                if not self.started and not (self.leading + "".join(visible)).strip():
                    self.reasoning_preamble = True
                    self.leading = ""
                    visible.clear()
                self.depth += 1
            else:
                self.depth = max(0, self.depth - 1)
            offset = match.end()
        if self.depth == 0:
            visible.append(text[offset:])
        output = "".join(visible)
        if not self.started:
            output = self.leading + output
            if self.reasoning_preamble:
                output = output.lstrip("\r\n")
            if not output.strip():
                self.leading = output
                return ""
            self.started = True
            self.leading = ""
        return output


def count_text_tokens(model, content):
    if not content or any(item.get("type") != "text" or not isinstance(item.get("text"), str)
                          or not item["text"].strip() for item in content):
        raise ValueError("Token counting requires nonempty text content")
    rendered = model.processor.apply_chat_template(
        [{"role": "user", "content": content}], tokenize=False,
        add_generation_prompt=True, enable_thinking=False,
    )
    encoded = model.processor(text=[rendered], images=None, return_tensors="pt")
    return int(encoded["input_ids"].shape[1])


def repeated_suffix(tokens):
    # At least 64 consecutive tokens and eight identical periods, irrespective of indentation.
    if len(tokens) < 64:
        return False
    for period in range(1, 9):
        repeats = (63 // period) + 1
        size = repeats * period
        if len(tokens) >= size and tokens[-size:] == tokens[-period:] * repeats:
            return True
    return False


def generate(model, content, max_new_tokens, max_input_tokens, *, cancelled, first_token, delta):
    import torch
    from tokenizers.decoders import DecodeStream

    if not 1 <= max_new_tokens <= 512 or max_input_tokens < 1:
        raise ValueError("Invalid generation token limit")

    def check_cancelled():
        if cancelled():
            raise GenerationCancelled("Generation cancelled")

    def check_length(length):
        if length > max_input_tokens:
            raise InputTooLong(f"Prompt uses {length} tokens; limit is {max_input_tokens}")

    started = monotonic()
    check_cancelled()
    if all(item.get("type") == "text" for item in content):
        check_length(count_text_tokens(model, content))
    check_cancelled()
    tokens = []
    chunks = []
    first = first_text = None
    finish = "length"
    visible = AnswerText()
    decoder = DecodeStream(skip_special_tokens=True)
    tokenizer = model.processor.tokenizer.backend_tokenizer

    def publish(text):
        nonlocal first_text
        if text:
            if first_text is None:
                first_text = monotonic() - started
            chunks.append(text)
            delta(text)

    with torch.inference_mode():
        ids, embeds, positions, metadata = model._prepare_inputs(content, task="generate")
        check_length(metadata["input_tokens"])
        check_cancelled()
        language = model.model.model.language_model
        result = language(inputs_embeds=embeds, position_ids=positions, use_cache=True, return_dict=True)
        cache = result.past_key_values
        hidden = result.last_hidden_state[:, -1:, :]
        rope_start = int(positions[1:].max()) + 1
        stop = model._stop_token_ids()
        for index in range(max_new_tokens):
            check_cancelled()
            logits = model.model.lm_head(hidden)[:, -1, :].float()
            if not torch.isfinite(logits).all():
                raise ValueError("Nonfinite generation logits")
            token = logits.argmax(dim=-1)
            token_id = int(token[0])
            check_cancelled()
            tokens.append(token_id)
            if first is None:
                first = monotonic() - started
                first_token(first)
            if token_id in stop:
                finish = "eos"
                break
            piece = decoder.step(tokenizer, token_id)
            if piece:
                publish(visible.feed(piece))
            if repeated_suffix(tokens):
                finish = "repetition"
                break
            if index + 1 == max_new_tokens:
                break
            check_cancelled()
            pos = torch.full((4, 1, 1), rope_start + index, dtype=torch.long, device=model.device)
            pos[0] = ids.shape[1] + index
            result = language(input_ids=token[:, None], position_ids=pos, past_key_values=cache,
                              use_cache=True, return_dict=True)
            hidden, cache = result.last_hidden_state, result.past_key_values
    check_cancelled()
    if finish == "eos" or visible.pending == "<":
        publish(visible.feed("", final=True))
    return {"text": "".join(chunks), "token_ids": tokens, "finish_reason": finish,
            "seconds": monotonic() - started, "input": metadata, "ttft_seconds": first,
            "first_text_seconds": first_text}
