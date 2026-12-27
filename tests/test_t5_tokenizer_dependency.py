"""The declared dependencies must be enough to read a T5 ``spiece.model``."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

import sentencepiece
from transformers import T5Tokenizer


class T5TokenizerDependencyTests(unittest.TestCase):
    def test_sentencepiece_only_tokenizer_loads(self) -> None:
        # CogVideoX ships spiece.model without tokenizer.json. transformers 5
        # converts it with protobuf and otherwise fails with a tiktoken error.
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            corpus = root / "corpus.txt"
            corpus.write_text(
                "\n".join(f"a cat number {i} walks over the hill {i * 7}" for i in range(400)),
                encoding="utf-8",
            )
            sentencepiece.SentencePieceTrainer.train(
                input=str(corpus),
                model_prefix=str(root / "spiece"),
                vocab_size=80,
                pad_id=0,
                eos_id=1,
                unk_id=2,
                bos_id=-1,
                minloglevel=2,
            )
            (root / "tokenizer_config.json").write_text(
                json.dumps({"tokenizer_class": "T5Tokenizer"}), encoding="utf-8"
            )

            tokenizer = T5Tokenizer.from_pretrained(str(root), local_files_only=True)
            ids = tokenizer("a cat walks")["input_ids"]

        self.assertEqual(ids[-1], tokenizer.eos_token_id)
        self.assertEqual(tokenizer.decode(ids, skip_special_tokens=True), "a cat walks")


if __name__ == "__main__":
    unittest.main()
