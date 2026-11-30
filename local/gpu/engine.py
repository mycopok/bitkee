"""Native GPU engine for the puzzle search (OpenCL via pyopencl).

Runs as a child process of local/serve.mjs and talks JSON lines:

  stdin   {"cmd": "start", "target": "<address>", "start": "<hex>", "end": "<hex>",
           "mode": "sequential" | "random", "throttle": <ms>}
          {"cmd": "throttle", "ms": <ms>}   {"cmd": "stop"}   {"cmd": "quit"}
  stdout  {"ev": "ready", ...}  {"ev": "info", ...}  {"ev": "stats", ...}
          {"ev": "log", "code": ...}   things worth a line in the dashboard journal
          {"ev": "gpu", ...}           card telemetry (temperature, power, load), every few seconds
          {"ev": "found", ...}  {"ev": "error", ...}  {"ev": "stopped"}

Also usable by hand:  python engine.py bench [seconds]   /   python engine.py selftest

The GPU never has the last word:
  - before every search a self-test plants known keys in the real key region and requires
    the kernel to report exactly those hits;
  - a reported hit is re-derived in pure Python (secp.py) before it is announced.
"""
import json
import os
import queue
import secrets
import subprocess
import sys
import threading
import time

import numpy as np
import pyopencl as cl

import secp
from coverage import Coverage
from kernel import build_source

MAX_HITS = 32
HITS_WORDS = 2 + MAX_HITS * 3
# Threads and pairs per thread. One pass covers N * (2H + 1) consecutive keys.
DEFAULT_N = int(os.environ.get("BITKEE_GPU_THREADS", 1 << 18))
DEFAULT_H = int(os.environ.get("BITKEE_GPU_PAIRS", 256))
MIN_START = 1 << 40   # below this a center could collide with the table
ROOT_DIR = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
FOUND_DIR = os.path.join(ROOT_DIR, "found")
# coverage files: which keys are already checked (BITKEE_DATA: another folder, used by the tests)
DATA_DIR = os.environ.get("BITKEE_DATA") or os.path.join(ROOT_DIR, "data")
CHUNK = 1 << 36       # random mode: keys checked in one spot before jumping to another (~20 s)
SAVE_EVERY = 10.0     # seconds between saves of the stretch in progress

_out_lock = threading.Lock()


def emit(ev, **fields):
    with _out_lock:
        sys.stdout.write(json.dumps({"ev": ev, **fields}) + "\n")
        sys.stdout.flush()


def pick_device():
    """The strongest GPU across all OpenCL platforms (override: BITKEE_GPU=<part of name>)."""
    want = os.environ.get("BITKEE_GPU", "").lower()
    best = None
    for platform in cl.get_platforms():
        for dev in platform.get_devices():
            if not dev.type & cl.device_type.GPU:
                continue
            if want and want not in dev.name.lower():
                continue
            score = dev.max_compute_units * dev.max_clock_frequency + dev.global_mem_size / 2**20
            if best is None or score > best[0]:
                best = (score, dev)
    if best is None:
        raise RuntimeError("no OpenCL GPU found")
    return best[1]


class Telemetry:
    """Card temperature / power / load from nvidia-smi while a search is running.

    Best effort: on a card without nvidia-smi it simply stays silent.
    """

    def __init__(self, device_name):
        self.device_name = device_name
        self.active = False
        self.broken = False
        threading.Thread(target=self._loop, daemon=True).start()

    def _read(self):
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)   # no console window flashing on Windows
        out = subprocess.run(
            ["nvidia-smi", "--query-gpu=name,temperature.gpu,power.draw,utilization.gpu",
             "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=5, creationflags=flags).stdout
        rows = [[c.strip() for c in line.split(",")] for line in out.splitlines() if line.strip()]
        rows = [r for r in rows if len(r) == 4]
        if not rows:
            raise RuntimeError("no rows")
        row = next((r for r in rows if r[0] in self.device_name or self.device_name in r[0]), rows[0])
        return {"temp": int(float(row[1])), "power": int(float(row[2])), "load": int(float(row[3]))}

    def _loop(self):
        while not self.broken:
            if self.active:
                try:
                    emit("gpu", **self._read())
                except Exception:  # noqa: BLE001 - not an NVIDIA card or no nvidia-smi: stay silent
                    self.broken = True
            time.sleep(3)


def limbs(points):
    """[(x, y), ...] -> uint64 array, 8 little-endian limbs per point."""
    raw = b"".join(x.to_bytes(32, "little") + y.to_bytes(32, "little") for x, y in points)
    return np.frombuffer(raw, dtype=np.uint64).copy()


class Gpu:
    def __init__(self, n=DEFAULT_N, h=DEFAULT_H):
        self.dev = pick_device()
        self.ctx = cl.Context([self.dev])
        self.queue = cl.CommandQueue(self.ctx)
        # scratch must fit one allocation
        while n > 4096 and n * (h + 1) * 32 > self.dev.max_mem_alloc_size:
            n >>= 1
        self.n, self.h = n, h
        self.span = 2 * h + 1                 # keys per thread per pass
        self.jump = n * self.span             # keys per pass
        t0 = time.perf_counter()
        options = ["-D", f"H={h}", "-D", f"MAX_HITS={MAX_HITS}"]
        self.prg = cl.Program(self.ctx, build_source()).build(options=options)
        self.build_s = time.perf_counter() - t0
        self.knl = cl.Kernel(self.prg, "search")
        self.knl_shift = cl.Kernel(self.prg, "shift")
        self.dpoint = cl.Buffer(self.ctx, cl.mem_flags.READ_WRITE, 64)
        mf = cl.mem_flags
        self.centers = cl.Buffer(self.ctx, mf.READ_WRITE, n * 64)
        self.scratch = cl.Buffer(self.ctx, mf.READ_WRITE, n * (h + 1) * 32)
        self.hits = cl.Buffer(self.ctx, mf.READ_WRITE, HITS_WORDS * 4)
        # table: 1G .. HG, then the jump point
        table = secp.gen_points(1, 1, h) + [secp.mul(self.jump)]
        self.table = cl.Buffer(self.ctx, mf.READ_ONLY | mf.COPY_HOST_PTR, hostbuf=limbs(table))
        self.zero_hits = np.zeros(HITS_WORDS, dtype=np.uint32)
        self.read_hits = np.zeros(HITS_WORDS, dtype=np.uint32)
        self.target = [np.uint32(0)] * 5
        self.pass_s = 0.0      # measured seconds per pass, for sleeping while the GPU works
        self.warm = False

    def set_target(self, h160):
        self.target = [np.uint32(int.from_bytes(h160[4 * k:4 * k + 4], "little")) for k in range(5)]

    def centers_for(self, low_key):
        """Host array of centers so that pass 0 covers keys low_key .. low_key + jump - 1."""
        return limbs(secp.gen_points(low_key + self.h, self.span, self.n))

    def upload_centers(self, arr):
        cl.enqueue_copy(self.queue, self.centers, arr)

    def run(self, passes):
        """Run `passes` chained passes. Returns (count, err, [(pass, thread, code), ...])."""
        cl.enqueue_copy(self.queue, self.hits, self.zero_hits)
        for p in range(passes):
            self.knl.set_args(self.centers, self.table, self.scratch, self.hits, np.uint32(p), *self.target)
            cl.enqueue_nd_range_kernel(self.queue, self.knl, (self.n,), None)
        self.queue.flush()
        # A blocking OpenCL call on NVIDIA spins one CPU core for the whole wait. So sleep through
        # most of the launch and block only for its tail. The estimate of the launch time must be
        # able to come down again: when the blocking call returns at once we overslept (the GPU
        # sat idle), and the estimate is cut.
        t0 = time.perf_counter()
        expect = passes * self.pass_s
        nap = max(0.0, expect - max(0.003, 0.06 * expect))
        if nap:
            time.sleep(nap)
        t1 = time.perf_counter()
        cl.enqueue_copy(self.queue, self.read_hits, self.hits)   # blocking read = wait for the passes
        t2 = time.perf_counter()
        if nap and t2 - t1 < 0.001:
            self.pass_s *= 0.7
        elif self.warm:
            actual = (t2 - t0) / passes
            self.pass_s = actual if not self.pass_s else 0.7 * self.pass_s + 0.3 * actual
        self.warm = True       # the very first launch includes one-time set-up: do not learn from it
        count, err = int(self.read_hits[0]), int(self.read_hits[1])
        hits = [tuple(int(v) for v in self.read_hits[2 + 3 * k:5 + 3 * k]) for k in range(min(count, MAX_HITS))]
        return count, err, hits

    def shift(self, old_low, new_low):
        """Move the centers from "pass covers old_low.." to "pass covers new_low..".

        One point addition per thread on the GPU. The result is checked against the CPU:
        the first center is read back and compared with a direct scalar multiplication.
        """
        delta = new_low - old_low
        if delta == 0:
            return
        x, y = secp.mul(abs(delta))
        if delta < 0:
            y = secp.P - y                                # -D
        cl.enqueue_copy(self.queue, self.dpoint, limbs([(x, y)]))
        cl.enqueue_copy(self.queue, self.hits, self.zero_hits)
        self.knl_shift.set_args(self.centers, self.dpoint, self.hits)
        cl.enqueue_nd_range_kernel(self.queue, self.knl_shift, (self.n,), None)
        cl.enqueue_copy(self.queue, self.read_hits, self.hits)
        if int(self.read_hits[1]):
            raise RuntimeError("shift hit a degenerate point")
        got = np.zeros(8, dtype=np.uint64)
        cl.enqueue_copy(self.queue, got, self.centers)   # first 64 bytes: center of thread 0
        if got.tobytes() != limbs([secp.mul(new_low + self.h)]).tobytes():
            raise RuntimeError("shift produced a wrong center (GPU and CPU disagree)")

    def hit_key(self, low_key, hit):
        """Private key of a hit, for passes that started with centers_for(low_key)."""
        p, j, code = hit
        center = low_key + self.h + p * self.jump + j * self.span
        if code == 0:
            return center
        i = (code - 1) // 2 + 1
        return center + i if code & 1 else center - i

    def probe(self, arr):
        """What the kernel computes for the first center: sha256 words, hash160, field checks."""
        out = cl.Buffer(self.ctx, cl.mem_flags.READ_WRITE, 32 * 4)
        self.upload_centers(arr)
        cl.Kernel(self.prg, "probe")(self.queue, (1,), None, self.centers, out)
        res = np.zeros(32, dtype=np.uint32)
        cl.enqueue_copy(self.queue, res, out)
        return res

    def self_test(self, low_key):
        """Plant known keys (center, +side, -side, after jumps) and demand exactly those hits."""
        arr = self.centers_for(low_key)
        h, n = self.h, self.n
        cases = [
            (0, 0, 0),                     # first thread, center
            (0, n - 1, 2 * (h - 1) + 1),   # last thread, highest key of the pass
            (0, 7 % n, 2 * (h - 1) + 2),   # lowest key of a thread
            (1, 1, 1),                     # after one jump, +1
            (2, (n >> 1) + 3, 2 * min(100, h - 1) + 2),  # after two jumps, minus side
        ]
        for case in cases:
            key = self.hit_key(low_key, case)
            self.set_target(secp.key_hash160(key))
            self.upload_centers(arr)
            count, err, hits = self.run(3)
            if err or count != 1 or hits[0] != case:
                # say which stage disagrees with the CPU
                res = self.probe(arr)
                center = low_key + h
                pt = secp.mul(center)
                want = secp.hash160(secp.compressed(pt))
                got = b"".join(int(v).to_bytes(4, "little") for v in res[8:13])
                x, y = pt
                sq = pow(x * y, 2, secp.P)
                got_sq = sum(int(res[16 + k]) << (32 * k) for k in range(8))
                got_one = sum(int(res[24 + k]) << (32 * k) for k in range(8))
                stage = "field_mul" if got_sq != sq else "field_inv" if got_one != 1 else "hash" if got != want else "curve_or_reporting"
                raise RuntimeError(f"gpu self-test failed at {stage}: case={case} count={count} err={err} hits={hits}")

        # jumps: forward and backward, each followed by a planted key at the new place
        low = low_key
        moves = [(12345678901234567 + 3 * self.jump, (0, 5 % n, 3)), (-999_999_937, (1, n - 2, 4))]
        self.upload_centers(arr)
        for delta, case in moves:
            self.shift(low, low + delta)
            low += delta
            self.set_target(secp.key_hash160(self.hit_key(low, case)))
            count, err, hits = self.run(2)
            if err or count != 1 or hits[0] != case:
                raise RuntimeError(f"gpu self-test failed after a jump: delta={delta} case={case} count={count} err={err} hits={hits}")
            low += 2 * self.jump                         # the two passes moved the centers on
        return arr, len(cases) + len(moves)


class Search:
    """One running search. `poll()` is called between GPU launches to pick up commands.

    The range is walked in stretches. A stretch always starts at a key that was never checked
    before (see coverage.py) and ends where checked keys begin, so nothing is checked twice:
      sequential - the next unchecked piece after the previous one;
      random     - an unchecked piece at a random spot, CHUNK keys at most, then another spot.
    Jumping between spots is one point addition per GPU thread (Gpu.shift), so it costs nothing.
    """

    def __init__(self, gpu, cmd, poll):
        self.gpu, self.cmd, self.poll = gpu, cmd, poll
        self.throttle = max(0, int(cmd.get("throttle", 0)))
        self.running = True

    def run(self):
        g = self.gpu
        start, end = int(self.cmd["start"], 16), int(self.cmd["end"], 16)
        mode = self.cmd.get("mode", "random")
        address = self.cmd["target"]
        if start < MIN_START:
            raise RuntimeError("range too small for the GPU")
        if not 0 < start <= end < secp.N:
            raise RuntimeError("bad range")
        target = secp.address_to_hash160(address)
        span = end - start + 1
        limit = end + 1                                  # exclusive end of the range

        emit("info", device=g.dev.name.strip(), backend="OpenCL", threads=g.n, pairs=g.h,
             keysPerPass=g.jump, stage="selftest")
        t_test = time.perf_counter()
        first, cases = g.self_test(start)
        emit("log", code="selftest_ok", cases=cases, seconds=round(time.perf_counter() - t_test, 1))
        g.set_target(target)

        cov = Coverage(os.path.join(DATA_DIR, "coverage", address + ".txt"))
        before = cov.covered(start, limit)               # checked in earlier sessions
        if before:
            emit("log", code="coverage", total=before, percent=before * 100 / span, pieces=len(cov.lo))

        gpu_low = None           # the key the GPU centers currently start at (None: not uploaded)
        pos = None               # next key to check in the current stretch (None: pick a stretch)
        stretch_lo = stretch_end = 0
        seq_from = start
        announced = False
        last_save = time.perf_counter()
        passes = 1
        checked = 0
        t_report = t_begin = time.perf_counter()
        window = [(t_begin, 0)]
        done = False

        try:
            while self.running and not done:
                if pos is None:
                    if mode == "random":
                        seg = cov.next_free(start + secrets.randbelow(span), limit) or cov.next_free(start, limit)
                    else:
                        seg = cov.next_free(seq_from, limit)
                    if seg is None:
                        done = True                      # every key of the range is checked
                        break
                    pos, stretch_end = seg
                    if mode == "random":
                        stretch_end = min(stretch_end, pos + CHUNK)
                    stretch_lo = pos
                    if gpu_low is None:
                        g.upload_centers(first)
                        gpu_low = start
                    if gpu_low != pos:
                        g.shift(gpu_low, pos)
                        gpu_low = pos
                    if not announced:
                        # where the search begins; later positions are shown live, not logged
                        emit("log", code="position", percent=round((pos - start) * 100 / span, 4), key=f"{pos:x}")
                        announced = True

                # do not run far past the end of the stretch
                run_passes = max(1, min(passes, -(-(stretch_end - pos) // g.jump)))
                t0 = time.perf_counter()
                count, err, hits = g.run(run_passes)
                elapsed = time.perf_counter() - t0
                if err:
                    raise RuntimeError("degenerate batch (center collided with the table)")
                if count:
                    for hit in hits:
                        key = g.hit_key(pos, hit)
                        if secp.key_to_address(key) == address:      # CPU confirmation
                            self.found(key, address, checked)
                            return
                    raise RuntimeError("GPU reported a hit that the CPU did not confirm")

                advance = g.jump * run_passes
                pos += advance
                gpu_low = pos
                checked += advance

                now = time.perf_counter()
                finished = pos >= stretch_end
                if finished or now - last_save >= SAVE_EVERY:
                    cov.add(stretch_lo, pos)
                    last_save = now
                cur = pos
                if finished:
                    seq_from, pos = pos, None

                # keep one launch near the target slice (shorter when a pause is requested)
                if run_passes == passes:
                    slice_s = 0.04 if self.throttle else 0.25
                    ideal = passes * slice_s / max(elapsed, 1e-4)
                    passes = max(1, min(64, round((passes + ideal) / 2)))

                window.append((now, checked))
                while len(window) > 2 and now - window[0][0] > 2.0:
                    window.pop(0)
                if now - t_report >= 0.5:
                    dt = now - window[0][0]
                    speed = int((checked - window[0][1]) / dt) if dt > 0 else 0
                    position = min(100.0, max(0.0, (cur - start) * 100 / span))
                    emit("stats", checked=checked, speed=speed, position=position,
                         progress=position if mode != "random" else None,
                         covered=before + checked, done=False)
                    t_report = now

                self.poll(self)
                if self.throttle:
                    time.sleep(self.throttle / 1000)
        finally:
            # stopped in the middle of a stretch (or failed): what was checked stays checked
            if pos is not None and pos > stretch_lo:
                cov.add(stretch_lo, pos)

        if done:
            emit("stats", checked=checked, speed=0, position=100.0, progress=100.0,
                 covered=before + checked, done=True)

    def found(self, key, address, checked):
        wif = secp.key_to_wif(key)
        hexkey = f"{key:064x}"
        # Write to disk first: a find must survive a closed tab or a crashed browser.
        try:
            os.makedirs(FOUND_DIR, exist_ok=True)
            with open(os.path.join(FOUND_DIR, "found.txt"), "a", encoding="utf-8") as f:
                f.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')}\naddress: {address}\nhex: {hexkey}\nwif: {wif}\n\n")
        except OSError as e:
            emit("error", msg=f"could not write the found key to disk: {e}")
        emit("found", hex=hexkey, wif=wif, address=address, checked=checked)


def serve():
    commands = queue.Queue()

    def reader():
        for line in sys.stdin:
            line = line.strip()
            if line:
                try:
                    commands.put(json.loads(line))
                except ValueError:
                    pass
        commands.put({"cmd": "quit"})       # parent went away

    threading.Thread(target=reader, daemon=True).start()

    try:
        secp.self_check()
        gpu = Gpu()
    except Exception as e:  # noqa: BLE001 - report anything that prevents start-up
        emit("error", msg=f"engine start failed: {e}", fatal=True)
        return 1
    emit("ready", device=gpu.dev.name.strip(), backend="OpenCL", threads=gpu.n, pairs=gpu.h,
         buildSeconds=round(gpu.build_s, 2))
    telemetry = Telemetry(gpu.dev.name.strip())

    pending = []

    def poll(search):
        while True:
            try:
                cmd = commands.get_nowait()
            except queue.Empty:
                return
            name = cmd.get("cmd")
            if name == "throttle":
                search.throttle = max(0, int(cmd.get("ms", 0)))
            elif name in ("stop", "quit", "start"):
                search.running = False
                if name != "stop":
                    pending.append(cmd)

    while True:
        cmd = pending.pop(0) if pending else commands.get()
        name = cmd.get("cmd")
        if name == "quit":
            return 0
        if name != "start":
            if name == "stop":
                emit("stopped")
            continue
        telemetry.active = True
        try:
            Search(gpu, cmd, poll).run()
        except Exception as e:  # noqa: BLE001
            emit("error", msg=str(e))
        telemetry.active = False
        emit("stopped")


def bench(seconds=6.0, n=DEFAULT_N, h=DEFAULT_H):
    secp.self_check()
    gpu = Gpu(n, h)
    start = 1 << 70
    t0 = time.perf_counter()
    arr, _ = gpu.self_test(start)
    selftest_s = time.perf_counter() - t0
    cpu0 = time.process_time()
    gpu.set_target(b"\xee" * 20)
    gpu.upload_centers(arr)
    gpu.run(1)
    passes, checked, t_begin = 4, 0, time.perf_counter()
    while time.perf_counter() - t_begin < seconds:
        gpu.run(passes)
        checked += gpu.jump * passes
    dt = time.perf_counter() - t_begin
    print(json.dumps({"device": gpu.dev.name.strip(), "threads": gpu.n, "pairs": gpu.h,
                      "build_s": round(gpu.build_s, 2), "selftest_s": round(selftest_s, 2),
                      "host_cpu_pct": round((time.process_time() - cpu0) / max(dt, 1e-9) * 100),
                      "keys_per_s": int(checked / dt), "mkeys": round(checked / dt / 1e6, 1)}))


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "bench":
        a = sys.argv[2:]
        bench(float(a[0]) if a else 6.0, int(a[1]) if len(a) > 1 else DEFAULT_N, int(a[2]) if len(a) > 2 else DEFAULT_H)
    elif len(sys.argv) > 1 and sys.argv[1] == "selftest":
        secp.self_check()
        Gpu().self_test(1 << 70)
        print(json.dumps({"selftest": "ok"}))
    else:
        sys.exit(serve())
