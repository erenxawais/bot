#!/usr/bin/env python3
"""Server speed test against Cloudflare. Standard library only.

    python3 speed.py          readable result
    python3 speed.py --json   one line of JSON (used by the .speed command)
"""
import json
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor

HOST = "https://speed.cloudflare.com"
HEADERS = {"User-Agent": "Mozilla/5.0 (speed.py)", "Referer": HOST + "/"}
STREAMS = 4
DOWN_BYTES = 10_000_000  # per stream
UP_BYTES = 3_000_000  # per stream


def call(path, data=None):
    req = urllib.request.Request(HOST + path, data=data, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=30) as res:
        size = 0
        while True:
            chunk = res.read(65536)
            if not chunk:
                return size
            size += len(chunk)


def latency(samples=5):
    times = []
    for _ in range(samples):
        start = time.perf_counter()
        call("/__down?bytes=0")
        times.append((time.perf_counter() - start) * 1000)
    return sorted(times)[len(times) // 2]


def mbps(job, sent_bytes=None):
    start = time.perf_counter()
    with ThreadPoolExecutor(STREAMS) as pool:
        sizes = list(pool.map(lambda _: job(), range(STREAMS)))
    seconds = time.perf_counter() - start
    total = sent_bytes * STREAMS if sent_bytes else sum(sizes)
    return total * 8 / seconds / 1_000_000


def main():
    payload = bytes(UP_BYTES)
    result = {
        "ping_ms": round(latency()),
        "download_mbps": round(mbps(lambda: call(f"/__down?bytes={DOWN_BYTES}")), 1),
        "upload_mbps": round(mbps(lambda: call("/__up", payload), UP_BYTES), 1),
    }
    if "--json" in sys.argv:
        print(json.dumps(result))
    else:
        print(f"Ping      {result['ping_ms']} ms")
        print(f"Download  {result['download_mbps']} Mbit/s")
        print(f"Upload    {result['upload_mbps']} Mbit/s")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:  # report one clear line to the bot
        print(f"Speed test failed: {error}", file=sys.stderr)
        sys.exit(1)
