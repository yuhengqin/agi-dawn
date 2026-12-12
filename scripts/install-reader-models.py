"""Install the private reader's optional, local-only CPU models. No database access."""
import argparse
import hashlib
import os
from pathlib import Path
import subprocess
import tempfile

repo = Path(__file__).resolve().parents[1]
e5 = "https://huggingface.co/intfloat/multilingual-e5-small/resolve/614241f622f53c4eeff9890bdc4f31cfecc418b3/"
qwen = "https://huggingface.co/Qwen/Qwen3-1.7B-GGUF/resolve/90862c4b9d2787eaed51d12237eafdfe7c5f6077/"


def digest(path):
    checksum = hashlib.sha256()
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            checksum.update(chunk)
    return checksum.hexdigest()


def download(root, url, checksum):
    dest = root / url.rsplit("/", 1)[1]
    if dest.is_file():
        if digest(dest) == checksum:
            return
        raise SystemExit(f"{dest.name} 校验不匹配，请检查模型目录。未覆盖原文件。")
    with tempfile.NamedTemporaryFile(dir=root, prefix=dest.name + ".", delete=False) as partial:
        tmp = Path(partial.name)
    try:
        subprocess.run(["curl", "--disable", "--proto", "=https", "--proto-redir", "=https",
                        "--fail", "--location", "--retry", "3", "--connect-timeout", "30",
                        "--max-time", "1800", "--output", str(tmp), url], check=True)
        if digest(tmp) != checksum:
            raise SystemExit(f"{dest.name} 校验失败，未安装。")
        tmp.replace(dest)
    finally:
        tmp.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dir", type=Path, default=repo / ".data/research-model")
    parser.add_argument("--with-answers", action="store_true", help="额外安装本机问答模型")
    args = parser.parse_args()
    root = args.dir.resolve()
    root.mkdir(parents=True, mode=0o700, exist_ok=True)
    runtime = root / "runtime"
    python = runtime / "bin/python"
    if not runtime.exists():
        subprocess.run(["uv", "venv", "--python", "3.13", str(runtime)], check=True)
    if not (runtime / "pyvenv.cfg").is_file() or not python.is_file():
        raise SystemExit("模型运行目录不是有效的虚拟环境，请检查 --dir。")
    install = ["uv", "pip", "install", "--python", str(python)]
    subprocess.run(install + ["--only-binary", ":all:", "numpy==2.2.6", "onnxruntime==1.23.2",
                              "tokenizers==0.22.1"], check=True)
    download(root, e5 + "tokenizer.json", "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39")
    download(root, e5 + "onnx/model_qint8_avx512_vnni.onnx", "dd476dd0c2514e9b9be83aeb3853fac0763e0bdf4a71645407587d77c48a2d88")
    check = subprocess.run([python, "-I", repo / "modules/reader/research/encode.py", root],
                           input=b'["query: local test"]', stdout=subprocess.PIPE, check=True)
    if len(check.stdout) != 384 or not any(check.stdout):
        raise SystemExit("语义模型输出无效。")
    print(f"本地语义模型验证通过。目录为 {root}")
    if args.with_answers:
        # Build against the host's C/C++ runtime and CPU features. No GPU or HTTP backend.
        build = dict(os.environ, CMAKE_BUILD_PARALLEL_LEVEL="2",
                     CMAKE_ARGS="-DGGML_NATIVE=ON -DGGML_CUDA=OFF -DLLAMA_CURL=OFF -DGGML_OPENMP=OFF")
        subprocess.run(install + ["--no-binary", "llama-cpp-python", "llama-cpp-python==0.3.19"],
                       env=build, check=True)
        subprocess.run([python, "-I", "-c", "import llama_cpp"], check=True)
        download(root, qwen + "Qwen3-1.7B-Q8_0.gguf", "061b54daade076b5d3362dac252678d17da8c68f07560be70818cace6590cb1a")
        subprocess.run([python, "-I", "-c",
                        "from llama_cpp import Llama; import sys; Llama(model_path=sys.argv[1], n_ctx=512, verbose=False)",
                        root / "Qwen3-1.7B-Q8_0.gguf"], check=True)
        print("本机问答模型已载入。")


if __name__ == "__main__":
    main()
