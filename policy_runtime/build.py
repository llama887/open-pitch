"""Build the fixed Linux x86_64 WASI interpreter. No submission participates in this build."""
import hashlib
import io
from pathlib import Path
import subprocess
import sys
import tarfile
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parent / "bin"
WASI = "python-3.12.0.wasm"
ENGINE = "wasmtime-v48.0.11-x86_64-linux"
OPTIONS = ["-W", "max-memory-size=100663296", "-W", "trap-on-grow-failure=y"]


def artifact(url, sha):
    data = (Path(sys.argv[1])/url.split("/")[-1]).read_bytes() if len(sys.argv) > 1 else urlopen(url, timeout=90).read()
    if hashlib.sha256(data).hexdigest() != sha:
        raise ValueError("Runtime artifact digest mismatch")
    return data


def build():
    ROOT.mkdir(exist_ok=True)
    python = artifact("https://github.com/vmware-labs/webassembly-language-runtimes/releases/download/"
                      "python/3.12.0+20231211-040d5a6/" + WASI,
                      "e5dc5a398b07b54ea8fdb503bf68fb583d533f10ec3f930963e02b9505f7a763")
    tar = artifact("https://github.com/bytecodealliance/wasmtime/releases/download/v48.0.11/" + ENGINE + ".tar.xz",
                   "662d75719d9619feb70f4b365592c195dc9f62adf9707d4c7f10b0feac938192")
    with tarfile.open(fileobj=io.BytesIO(tar), mode="r:xz") as archive:
        runtime = ROOT / "wasmtime"
        runtime.write_bytes(archive.extractfile(ENGINE + "/wasmtime").read())
        runtime.chmod(0o755)
    (ROOT / WASI).write_bytes(python)
    # Only this pinned interpreter is compiled. Never accept precompiled modules from users.
    (ROOT / "python.cwasm").unlink(missing_ok=True)
    subprocess.run([runtime, "compile", "--target", "x86_64-unknown-linux-gnu", *OPTIONS,
                    "-W", "fuel=1", "-o", ROOT/"python.cwasm", ROOT/WASI], check=True)
    (ROOT / WASI).unlink()
    (ROOT / "python.cwasm").chmod(0o444)


if __name__ == "__main__":
    build()
