"""Local multilingual E5 inference. No downloads or model-supplied Python."""
import json
import sys
from pathlib import Path

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

root = Path(sys.argv[1])
tokenizer = Tokenizer.from_file(str(root / "tokenizer.json"))
tokenizer.enable_truncation(max_length=512)
tokenizer.enable_padding(pad_id=tokenizer.token_to_id("<pad>"), pad_token="<pad>")
options = ort.SessionOptions()
options.intra_op_num_threads = 2
options.inter_op_num_threads = 1
session = ort.InferenceSession(str(root / "model_qint8_avx512_vnni.onnx"),
                               options, providers=["CPUExecutionProvider"])


def embed(lines):
    encoded = tokenizer.encode_batch(lines)
    mask = np.asarray([s.attention_mask for s in encoded], dtype=np.int64)
    features = session.run(["last_hidden_state"], {
        "input_ids": np.asarray([s.ids for s in encoded], dtype=np.int64),
        "attention_mask": mask, "token_type_ids": np.zeros_like(mask),
    })[0]
    pooled = (features * mask[:, :, None]).sum(axis=1) / mask.sum(axis=1, keepdims=True)
    pooled /= np.linalg.norm(pooled, axis=1, keepdims=True)
    if not np.isfinite(pooled).all() or pooled.shape != (len(lines), 384):
        raise ValueError("Invalid local model output")
    # Each row is scaled independently. Search normalizes it again for cosine similarity.
    scale = 127 / np.abs(pooled).max(axis=1, keepdims=True)
    return np.rint(pooled * scale).astype(np.int8)


lines = json.load(sys.stdin)
# Group similar lengths to avoid padding a whole batch to the size of a code listing.
order = sorted(range(len(lines)), key=lambda i: len(lines[i]))
out = np.empty((len(lines), 384), dtype=np.int8)
for start in range(0, len(lines), 8):
    batch = order[start:start + 8]
    out[batch] = embed([lines[i] for i in batch])
sys.stdout.buffer.write(out.tobytes())
