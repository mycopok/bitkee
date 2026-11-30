"""Host-side reference math for the GPU engine: secp256k1, hash160, Base58Check.

Pure Python on purpose: it is small, easy to read and independent from the OpenCL kernel,
so it can judge the kernel's results (self-test) and confirm every reported hit.
"""
import hashlib
import json
import os
import re

P = 2**256 - 2**32 - 977
N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141
G = (
    0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798,
    0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8,
)


def add(a, b):
    """Affine point addition. None is the point at infinity."""
    if a is None:
        return b
    if b is None:
        return a
    x1, y1 = a
    x2, y2 = b
    if x1 == x2:
        if (y1 + y2) % P == 0:
            return None
        lam = 3 * x1 * x1 * pow(2 * y1, -1, P) % P
    else:
        lam = (y2 - y1) * pow(x2 - x1, -1, P) % P
    x3 = (lam * lam - x1 - x2) % P
    return x3, (lam * (x1 - x3) - y1) % P


# 2^i * G, so a scalar multiplication is at most 256 additions
_DOUBLES = [G]
for _ in range(255):
    _DOUBLES.append(add(_DOUBLES[-1], _DOUBLES[-1]))


def mul(k):
    """k*G for 0 < k < N."""
    if not 0 < k < N:
        raise ValueError("private key out of range")
    r = None
    i = 0
    while k:
        if k & 1:
            r = add(r, _DOUBLES[i])
        k >>= 1
        i += 1
    return r


def add_many(points, q):
    """[p + q for p in points] with one modular inversion (Montgomery's trick)."""
    qx, qy = q
    n = len(points)
    prefix = [0] * n
    acc = 1
    for i, (x, _) in enumerate(points):
        acc = acc * (qx - x) % P
        prefix[i] = acc
    if acc == 0:
        return [add(p, q) for p in points]  # some point equals +-q: do it the plain way
    inv = pow(acc, -1, P)
    out = [None] * n
    for i in range(n - 1, -1, -1):
        x, y = points[i]
        inv_dx = inv * prefix[i - 1] % P if i else inv
        inv = inv * (qx - x) % P
        lam = (qy - y) * inv_dx % P
        x3 = (lam * lam - x - qx) % P
        out[i] = (x3, (lam * (x - x3) - y) % P)
    return out


def gen_points(k0, stride, n):
    """[(k0 + j*stride)*G for j in range(n)], by repeated doubling of the list."""
    pts = [mul(k0)]
    while len(pts) < n:
        m = min(len(pts), n - len(pts))
        pts.extend(add_many(pts[:m], mul(stride * len(pts))))
    return pts


def compressed(pt):
    x, y = pt
    return bytes([2 + (y & 1)]) + x.to_bytes(32, "big")


# ── hashes ──

def _load_tables():
    """SHA-256 / RIPEMD-160 constants: one source of truth, shared with the WebGPU shader."""
    path = os.path.join(os.path.dirname(__file__), "..", "..", "public", "wasm", "gpuTables.js")
    text = open(path, encoding="utf-8").read()
    tables = {}
    for name, body in re.findall(r"(\w+):\s*\[([^\]]*)\]", text):
        tables[name] = [int(v, 0) for v in re.findall(r"0x[0-9a-fA-F]+|\d+", body)]
    return tables


TABLES = _load_tables()


def _rol(x, n):
    return ((x << n) | (x >> (32 - n))) & 0xFFFFFFFF


def _rmd_f(j, x, y, z):
    if j < 16:
        return x ^ y ^ z
    if j < 32:
        return (x & y) | (~x & z)
    if j < 48:
        return (x | ~y) ^ z
    if j < 64:
        return (x & z) | (y & ~z)
    return x ^ (y | ~z)


def ripemd160(data):
    """RIPEMD-160 (pure Python: OpenSSL 3 no longer ships it by default)."""
    t = TABLES
    msg = bytearray(data) + b"\x80"
    msg += b"\x00" * ((56 - len(msg)) % 64) + (8 * len(data)).to_bytes(8, "little")
    h = list(t["RMD_H0"])
    for off in range(0, len(msg), 64):
        m = [int.from_bytes(msg[off + 4 * i:off + 4 * i + 4], "little") for i in range(16)]
        al, bl, cl, dl, el = h
        ar, br, cr, dr, er = h
        for j in range(80):
            rnd = j >> 4
            tt = (_rol((al + _rmd_f(j, bl, cl, dl) + m[t["RMD_RL"][j]] + t["RMD_KL"][rnd]) & 0xFFFFFFFF, t["RMD_SL"][j]) + el) & 0xFFFFFFFF
            al, el, dl, cl, bl = el, dl, _rol(cl, 10), bl, tt
            tt = (_rol((ar + _rmd_f(79 - j, br, cr, dr) + m[t["RMD_RR"][j]] + t["RMD_KR"][rnd]) & 0xFFFFFFFF, t["RMD_SR"][j]) + er) & 0xFFFFFFFF
            ar, er, dr, cr, br = er, dr, _rol(cr, 10), br, tt
        h = [
            (h[1] + cl + dr) & 0xFFFFFFFF, (h[2] + dl + er) & 0xFFFFFFFF, (h[3] + el + ar) & 0xFFFFFFFF,
            (h[4] + al + br) & 0xFFFFFFFF, (h[0] + bl + cr) & 0xFFFFFFFF,
        ]
    return b"".join(v.to_bytes(4, "little") for v in h)


def hash160(data):
    return ripemd160(hashlib.sha256(data).digest())


def key_hash160(k):
    return hash160(compressed(mul(k)))


# ── Base58Check ──

_B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"


def b58check_encode(payload):
    data = payload + hashlib.sha256(hashlib.sha256(payload).digest()).digest()[:4]
    n = int.from_bytes(data, "big")
    out = ""
    while n:
        n, r = divmod(n, 58)
        out = _B58[r] + out
    return "1" * (len(data) - len(data.lstrip(b"\x00"))) + out


def b58check_decode(text):
    n = 0
    for ch in text:
        n = n * 58 + _B58.index(ch)
    raw = n.to_bytes((n.bit_length() + 7) // 8, "big")
    raw = b"\x00" * (len(text) - len(text.lstrip("1"))) + raw
    payload, check = raw[:-4], raw[-4:]
    if hashlib.sha256(hashlib.sha256(payload).digest()).digest()[:4] != check:
        raise ValueError("bad checksum")
    return payload


def address_to_hash160(addr):
    payload = b58check_decode(addr)
    if len(payload) != 21 or payload[0] != 0:
        raise ValueError("not a mainnet P2PKH address")
    return payload[1:]


def hash160_to_address(h):
    return b58check_encode(b"\x00" + h)


def key_to_address(k):
    return hash160_to_address(key_hash160(k))


def key_to_wif(k):
    return b58check_encode(b"\x80" + k.to_bytes(32, "big") + b"\x01")


def self_check():
    """Known-answer tests for everything above. Raises on any mismatch."""
    assert ripemd160(b"") .hex() == "9c1185a5c5e9fc54612808977ee8f548b2258d31"
    assert ripemd160(b"abc").hex() == "8eb208f7e05d987a9b044a8e98c6b087f15a0bfc"
    assert ripemd160(b"a" * 100).hex() == ripemd160(bytes(b"a" * 100)).hex()
    assert mul(1) == G
    assert key_to_address(1) == "1BgGZ9tcN4rm9KBzDn7KprQz87SZ26SAMH"
    assert key_to_wif(1) == "KwDiBf89QgGbjEhKnhXJuH7LrciVrZi3qYjgd9M7rFU73sVHnoWn"
    assert key_to_address(0x1ABCD) == "187NV15KwFeijFa4EHCXyTFJA9Hvdjo4y8"   # the app's test puzzle
    assert key_to_address(0xC936) == "1BDyrQ6WoF8VN3g9SAS1iKZcPzFfnDVieY"    # Bitcoin Puzzle #16
    assert address_to_hash160("1BgGZ9tcN4rm9KBzDn7KprQz87SZ26SAMH").hex() == "751e76e8199196d454941c45d1b3a323f1433bd6"
    # scalar multiplication is consistent with repeated addition
    assert add(mul(5), mul(7)) == mul(12)
    # batched generation equals direct multiplication, including tiny keys (collision path)
    for k0, stride, n in ((1, 1, 70), (3, 257, 300), (2**70 + 12345, 513, 1100)):
        pts = gen_points(k0, stride, n)
        for j in (0, 1, 2, n // 3, n - 2, n - 1):
            assert pts[j] == mul(k0 + j * stride), (k0, stride, j)
    return True


if __name__ == "__main__":
    self_check()
    print(json.dumps({"self_check": "ok"}))
