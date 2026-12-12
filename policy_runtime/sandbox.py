"""One WebAssembly container per team. The trusted parent speaks bounded binary frames only."""
import math
import os
from pathlib import Path
import select
import struct
import subprocess
import time

ROOT = Path(__file__).resolve().parent
BIN = ROOT / "bin"
GUEST = (ROOT / "guest.txt").read_text(encoding="utf-8")
MAX_BYTES = 32768
LIMITS = {"puffer-grf": (115, 1), "quadruped": (78, 12)}
RUNTIME = "cpython-wasi-3.12.0/wasmtime-48.0.11"


class PolicyError(Exception):
    pass


def check_actions(track, values):
    if track == "puffer-grf":
        if not all(x.is_integer() and 0 <= x <= 18 for x in values):
            raise PolicyError("Expected one integer action from 0 to 18.")
    elif not all(math.isfinite(x) and -1 <= x <= 1 for x in values):
        raise PolicyError("Expected 12 finite joint actions in [-1, 1].")


class Policy:
    def __init__(self, track, source, *, check=False):
        self.width, self.outputs = LIMITS[track]
        self.track = track
        self.steps = 0
        if not 0 < len(source) <= MAX_BYTES or b"\0" in source:
            raise PolicyError("Provide a single UTF-8 Python file up to 32 KiB.")
        try:
            source.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise PolicyError("Policy must be UTF-8.") from exc
        # No WASI directory grants, environment, sockets, credentials, subprocesses or devices.
        # The only executable artifact is our locally compiled, checksum-pinned CPython image.
        self.process = subprocess.Popen([
            BIN/"wasmtime", "run", "--allow-precompiled", "-C", "cache=n",
            "-W", "max-memory-size=100663296", "-W", "trap-on-grow-failure=y",
            "-W", "fuel=" + ("1200000000" if check else "250000000000"),
            "-S", "inherit-network=n", "-S", "tcp=n", "-S", "udp=n", "-S", "allow-ip-name-lookup=n",
            "-S", "inherit-env=n", "-S", "inherit-stderr=n",
            BIN/"python.cwasm", "-I", "-S", "-B", "-u", "-c", GUEST, str(self.width),
        ], env={}, cwd=BIN, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            close_fds=True, bufsize=0)
        try:
            for stream in (self.process.stdin, self.process.stdout):
                os.set_blocking(stream.fileno(), False)
            self.exchange(struct.pack("<I", len(source)) + source, b"R", 0, 5)
        except BaseException:
            self.close()
            raise

    def exchange(self, message, tag, size, seconds):
        deadline = time.monotonic() + seconds
        inp, out = self.process.stdin.fileno(), self.process.stdout.fileno()
        pending = memoryview(message)
        reply = bytearray()
        try:
            while pending or len(reply) < size + 1:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise PolicyError("Policy exceeded its time budget.")
                readable, writable, _ = select.select([out], [inp] if pending else [], [], remaining)
                if writable:
                    pending = pending[os.write(inp, pending):]
                if readable:
                    data = os.read(out, size + 2 - len(reply))
                    if not data:
                        raise PolicyError("Policy stopped or exceeded its resource limits.")
                    reply.extend(data)
                    if reply[:1] != tag or len(reply) > size + 1:
                        raise PolicyError("Could not load policy(obs)." if not self.steps else
                                          "Policy raised an exception or returned an invalid action.")
            return reply[1:]
        except OSError as exc:
            self.close()
            raise PolicyError("Sandbox communication failed.") from exc
        except PolicyError:
            self.close()
            raise

    def act(self, rows):
        count = len(rows)
        if not 1 <= count <= 128 or any(len(row) != self.width for row in rows):
            raise PolicyError("Incorrect observation shape.")
        self.steps += 1
        request = struct.pack("<I%df" % (count * self.width), count, *(x for row in rows for x in row))
        n = count * self.outputs
        response = self.exchange(request, b"A", 4*n, 0.5)
        values = struct.unpack("<%df" % n, response)
        # Guest code controls every output byte, including its own interpreter.
        check_actions(self.track, values)
        if self.outputs == 1:
            return [int(x) for x in values]
        return [list(values[i:i+12]) for i in range(0, n, 12)]

    def close(self):
        if self.process.poll() is None:
            self.process.kill()
        self.process.wait()
        self.process.stdin.close()
        self.process.stdout.close()

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()


def check_policy(track, source):
    try:
        with Policy(track, source, check=True) as guest:
            count = 11 if track == "puffer-grf" else 2
            for frame in range(3):
                rows = [[math.sin(i*0.1 + j + frame)*0.25 for i in range(guest.width)] for j in range(count)]
                if track == "puffer-grf":
                    for j, row in enumerate(rows):
                        row[97:108] = [int(j == k) for k in range(11)]
                guest.act(rows)
            return {"ok": True, "runtime": RUNTIME, "frames": guest.steps, "width": guest.width,
                    "message": "Passed three sandbox checks. Match results require a separate evaluation."}
    except PolicyError as exc:
        return {"ok": False, "message": str(exc)}
