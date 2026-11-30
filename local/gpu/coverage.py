"""Which keys have already been checked for a target address.

A sorted list of disjoint intervals [lo, hi) kept in memory and mirrored to an append-only text
file (one "lo hi" pair of hex numbers per line). The search asks it for the next piece of the
range that was never checked, so no key is ever checked twice, across restarts too.

The file only grows by one line per saved stretch. Lines of the same stretch overlap (it is
saved again as it gets longer); they are merged on load and the file is rewritten when it has
become much longer than the merged list.
"""
import bisect
import os


class Coverage:
    def __init__(self, path=None):
        self.path = path
        self.lo = []          # interval starts, sorted
        self.hi = []          # matching ends (exclusive)
        if path and os.path.exists(path):
            self._load()

    def _load(self):
        lines = 0
        with open(self.path, encoding="ascii", errors="ignore") as f:
            for line in f:
                parts = line.split()
                if len(parts) != 2:
                    continue          # a torn last line after a crash
                try:
                    self._insert(int(parts[0], 16), int(parts[1], 16))
                except ValueError:
                    continue
                lines += 1
        if lines > 2 * len(self.lo) + 1000:
            self._rewrite()

    def _rewrite(self):
        tmp = self.path + ".tmp"
        with open(tmp, "w", encoding="ascii") as f:
            for lo, hi in zip(self.lo, self.hi):
                f.write(f"{lo:x} {hi:x}\n")
        os.replace(tmp, self.path)

    def _insert(self, lo, hi):
        if hi <= lo:
            return
        i = bisect.bisect_left(self.hi, lo)      # first interval that ends at or after lo
        j = bisect.bisect_right(self.lo, hi)     # intervals that start at or before hi
        if i < j:                                # overlapping or touching: merge them all
            lo = min(lo, self.lo[i])
            hi = max(hi, self.hi[j - 1])
        self.lo[i:j] = [lo]
        self.hi[i:j] = [hi]

    def add(self, lo, hi):
        """Record that every key in [lo, hi) has been checked."""
        if hi <= lo:
            return
        self._insert(lo, hi)
        if self.path:
            os.makedirs(os.path.dirname(self.path), exist_ok=True)
            with open(self.path, "a", encoding="ascii") as f:
                f.write(f"{lo:x} {hi:x}\n")

    def covered(self, lo, hi):
        """How many keys of [lo, hi) are already checked."""
        total = 0
        i = bisect.bisect_right(self.hi, lo)
        while i < len(self.lo) and self.lo[i] < hi:
            total += min(self.hi[i], hi) - max(self.lo[i], lo)
            i += 1
        return total

    def next_free(self, p, end):
        """The unchecked piece [a, b) that starts at the first unchecked key >= p, with b <= end.
        None when everything from p to end is checked."""
        i = bisect.bisect_right(self.lo, p) - 1
        if i >= 0 and self.hi[i] > p:
            p = self.hi[i]                       # p is inside a checked interval: skip to its end
        if p >= end:
            return None
        k = bisect.bisect_right(self.lo, p)
        b = min(self.lo[k], end) if k < len(self.lo) else end
        return p, b


def self_check():
    c = Coverage()
    assert c.next_free(0, 100) == (0, 100)
    c.add(10, 20)
    c.add(30, 40)
    assert (c.lo, c.hi) == ([10, 30], [20, 40])
    assert c.next_free(0, 100) == (0, 10)
    assert c.next_free(10, 100) == (20, 30)
    assert c.next_free(15, 100) == (20, 30)
    assert c.next_free(20, 100) == (20, 30)
    assert c.next_free(35, 100) == (40, 100)
    assert c.next_free(35, 40) is None
    assert c.next_free(99, 100) == (99, 100)
    assert c.covered(0, 100) == 20 and c.covered(15, 35) == 10 and c.covered(20, 30) == 0
    c.add(20, 30)                                # fills the gap: everything merges
    assert (c.lo, c.hi) == ([10], [40])
    c.add(5, 12)                                 # overlap on the left
    c.add(38, 50)                                # overlap on the right
    c.add(60, 70)
    c.add(50, 60)                                # touching on both sides
    assert (c.lo, c.hi) == ([5], [70])
    c.add(0, 1000)                               # swallows everything
    assert (c.lo, c.hi) == ([0], [1000]) and c.next_free(0, 1000) is None
    # growing stretch saved several times (the way the engine does it)
    d = Coverage()
    for hi in (110, 150, 190):
        d.add(100, hi)
    assert (d.lo, d.hi) == ([100], [190])
    # randomized comparison with a plain set
    import random
    rnd = random.Random(7)
    e, seen = Coverage(), set()
    for _ in range(400):
        a = rnd.randrange(0, 2000)
        b = a + rnd.randrange(1, 40)
        e.add(a, b)
        seen.update(range(a, b))
        assert all(e.hi[k] < e.lo[k + 1] for k in range(len(e.lo) - 1))
    assert e.covered(0, 3000) == len(seen)
    for p in range(0, 2100, 7):
        got = e.next_free(p, 2100)
        want = next((k for k in range(p, 2100) if k not in seen), None)
        assert (got[0] if got else None) == want, (p, got, want)
        if got:
            assert all(k not in seen for k in range(got[0], got[1]))
            assert got[1] == 2100 or got[1] in seen
    return True


if __name__ == "__main__":
    self_check()
    print("coverage self_check ok")
