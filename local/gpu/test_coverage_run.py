"""End-to-end test of "no key is checked twice, no key is skipped" on the real GPU engine.

Runs engine.py as the server does (JSON lines over stdin/stdout) with a temporary data folder:

  1. sequential search with a planted key, stopped half way, then started again:
     the second run must continue where the first stopped and find the key;
  2. random search over a small range with no key in it, until the engine says the range is
     done: the keys checked must add up to the range and the coverage file must be one piece;
  3. the same range again: nothing left to check.

About one minute of full GPU load.   python test_coverage_run.py
"""
import json
import os
import subprocess
import sys
import tempfile
import threading
import queue
import time

import secp
from coverage import Coverage

HERE = os.path.dirname(os.path.abspath(__file__))
BURN = "1BitcoinEaterAddressDontSendf59kuE"


class Engine:
    def __init__(self, data_dir):
        env = dict(os.environ, BITKEE_DATA=data_dir)
        self.proc = subprocess.Popen([sys.executable, "-W", "ignore", os.path.join(HERE, "engine.py")],
                                     stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env=env, cwd=HERE)
        self.events = queue.Queue()
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        for line in self.proc.stdout:
            line = line.strip()
            if line:
                self.events.put(json.loads(line))

    def send(self, **cmd):
        self.proc.stdin.write(json.dumps(cmd) + "\n")
        self.proc.stdin.flush()

    def run(self, until, timeout=180, **start):
        """Start a search and collect events until `until(event, log)` is true, then until 'stopped'."""
        self.send(cmd="start", **start)
        log, t0, stopping = [], time.time(), False
        while time.time() - t0 < timeout:
            ev = self.events.get(timeout=timeout)
            log.append(ev)
            if ev["ev"] == "stopped":
                return log
            if ev["ev"] == "error":
                raise RuntimeError(ev["msg"])
            if not stopping and until(ev, log):
                stopping = True
                self.send(cmd="stop")
        raise TimeoutError("search did not finish")

    def close(self):
        self.send(cmd="quit")
        self.proc.wait(timeout=20)


def last(log, name):
    return next((e for e in reversed(log) if e["ev"] == name), None)


def main():
    secp.self_check()
    found_file = os.path.join(HERE, "..", "..", "found", "found.txt")
    had_found = os.path.exists(found_file)
    results = {}
    with tempfile.TemporaryDirectory() as data:
        eng = Engine(data)
        try:
            # 1. stop and continue
            start = 1 << 44
            size = 60_000_000_000
            key = start + 45_000_000_123
            address = secp.key_to_address(key)
            rng = dict(target=address, start=f"{start:x}", end=f"{start + size - 1:x}", mode="sequential", throttle=0)
            log1 = eng.run(lambda ev, log: ev["ev"] == "stats" and ev["checked"] >= 15_000_000_000, **rng)
            first = last(log1, "stats")["checked"]
            assert not last(log1, "found"), "the first run must stop before the key"
            log2 = eng.run(lambda ev, log: False, **rng)
            cov = next(e for e in log2 if e["ev"] == "log" and e["code"] == "coverage")
            pos = next(e for e in log2 if e["ev"] == "log" and e["code"] == "position")
            hit = last(log2, "found")
            assert hit and int(hit["hex"], 16) == key and hit["address"] == address, hit
            assert cov["total"] >= first, (cov, first)                      # run 1 was remembered
            assert int(pos["key"], 16) >= start + first, (pos, first)       # run 2 began after it
            assert hit["checked"] <= 45_000_000_123 - first + 2 * 134_479_872 + 1, hit   # and redid nothing
            results["resume"] = {"first_run_keys": first, "second_run_started_at_%": pos["percent"],
                                 "second_run_keys_to_find": hit["checked"], "key_found": True}

            # 2. random search until the whole small range is done
            start2 = 1 << 45
            size2 = 100_000_000_000
            rng2 = dict(target=BURN, start=f"{start2:x}", end=f"{start2 + size2 - 1:x}", mode="random", throttle=0)
            t0 = time.time()
            log3 = eng.run(lambda ev, log: False, **rng2)
            done = last(log3, "stats")
            assert done and done["done"], done
            c = Coverage(os.path.join(data, "coverage", BURN + ".txt"))
            assert c.covered(start2, start2 + size2) == size2, "a key of the range was skipped"
            assert c.next_free(start2, start2 + size2) is None
            extra = done["checked"] - size2          # keys beyond the range end / stretch ends
            assert 0 <= extra < size2 * 0.02, (done["checked"], size2)
            results["random_full_range"] = {"range_keys": size2, "keys_checked": done["checked"],
                                            "overshoot_%": round(extra * 100 / size2, 3),
                                            "pieces_in_file_after_merge": len(c.lo), "seconds": round(time.time() - t0, 1)}

            # 3. nothing left
            log4 = eng.run(lambda ev, log: False, **rng2)
            done2 = last(log4, "stats")
            assert done2 and done2["done"] and done2["checked"] == 0, done2
            results["second_pass_over_done_range"] = {"keys_checked": done2["checked"]}
        finally:
            eng.close()
    if not had_found and os.path.exists(found_file):
        os.remove(found_file)                # the planted test key, not a real find
        try:
            os.rmdir(os.path.dirname(found_file))
        except OSError:
            pass
    print(json.dumps(results, indent=1))


if __name__ == "__main__":
    main()
