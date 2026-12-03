import unittest
from types import SimpleNamespace
from unittest.mock import Mock

from wepm_stream import AnswerText, count_text_tokens, repeated_suffix


class StreamTests(unittest.TestCase):
    def test_reasoning_split_across_chunks_never_reaches_display(self):
        text = AnswerText()
        emitted = [text.feed(chunk) for chunk in
                   ("\n<TH", "INK>hidden", "<think>", "also hidden</thi", "nk>", "</tHi", "Nk>\n",
                    "你", "好，", "a < b", " 继续")]
        self.assertEqual(emitted, ["", "", "", "", "", "", "", "你", "好，", "a < b", " 继续"])

    def test_incomplete_reasoning_stays_hidden(self):
        text = AnswerText()
        self.assertEqual(text.feed("答<think>unfinished"), "答")
        self.assertEqual(text.feed("", final=True), "")

    def test_first_visible_chunk_preserves_markdown_indentation_and_prefix_space(self):
        for prefix in (" ", "\n    "):
            text = AnswerText()
            self.assertEqual(text.feed(prefix), "")
            self.assertEqual(text.feed("hello "), prefix + "hello ")
            self.assertEqual(text.feed("world"), "world")
        text = AnswerText()
        self.assertEqual(text.feed("  <think>x</think>\n    "), "")
        self.assertEqual(text.feed("code"), "    code")

    def test_literal_angle_bracket_survives_natural_stop(self):
        text = AnswerText()
        self.assertEqual(text.feed("符号 <"), "符号 ")
        self.assertEqual(text.feed("", final=True), "<")

    def test_short_or_infrequent_repeats_do_not_end_generation(self):
        self.assertFalse(repeated_suffix([1, 2] * 31))
        self.assertFalse(repeated_suffix(list(range(100))))
        self.assertTrue(repeated_suffix([0] + [6, 7, 8] * 23))

    def test_count_uses_generation_template_without_running_model(self):
        model = SimpleNamespace(processor=Mock())
        model.processor.apply_chat_template.return_value = "formatted"
        model.processor.return_value = {"input_ids": SimpleNamespace(shape=(1, 3090))}
        content = [{"type": "text", "text": "正文"}]
        self.assertEqual(count_text_tokens(model, content), 3090)
        model.processor.apply_chat_template.assert_called_once_with(
            [{"role": "user", "content": content}], tokenize=False,
            add_generation_prompt=True, enable_thinking=False,
        )
        model.processor.assert_called_once_with(text=["formatted"], images=None, return_tensors="pt")
        with self.assertRaises(ValueError):
            count_text_tokens(model, [{"type": "image", "path": "ignored.png"}])


if __name__ == "__main__":
    unittest.main()
