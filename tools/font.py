#!/usr/bin/env python3
"""Cut Zhuque Fangsong down to the characters the page uses, into fonts/zhuque-page.woff2.
Usage: python3 tools/font.py ZhuqueFangsong-Regular.ttf   (needs fonttools and brotli)
Run it after changing the words in index.html or src/tell.js, then raise the ?v= of the font in
index.html, twice: browsers keep fonts for a month. The font: https://github.com/TrionesType/zhuque"""
import subprocess, sys
from pathlib import Path
from fontTools.ttLib import TTFont

root = Path(__file__).resolve().parent.parent
text = "".join((root / f).read_text(encoding="utf-8") for f in ("index.html", "src/tell.js"))
chars = sorted({c for c in text if 32 <= ord(c) < 127 or c in "°·“”‘’…—↓" or ord(c) >= 0x2E80})
missing = [c for c in chars if ord(c) not in TTFont(sys.argv[1]).getBestCmap()]
out = root / "fonts" / "zhuque-page.woff2"
subprocess.run([sys.executable, "-m", "fontTools.subset", sys.argv[1], "--unicodes=" + ",".join(f"U+{ord(c):04X}" for c in chars),
                "--flavor=woff2", "--layout-features=*", f"--output-file={out}"], check=True)
print(f"{len(chars)} characters, {out.stat().st_size // 1024} KB" + (f"; not in the font: {''.join(missing)}" if missing else ""))
