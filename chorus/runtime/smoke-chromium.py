#!/usr/bin/python3
"""Keep Chromium's thread count within the isolated two-CPU workspace budget."""

import os
import sys


if __name__ == "__main__":
    os.sched_setaffinity(0, sorted(os.sched_getaffinity(0))[:2])
    chromium = "/usr/bin/chromium"
    os.execv(chromium, [chromium, *sys.argv[1:]])
