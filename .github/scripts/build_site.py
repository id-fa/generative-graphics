"""公開用の _site を組み立てる。Jekyll は使わない（skill.md を HTML に変換してしまうため）。

GA 環境変数に Google Analytics の測定 ID があれば、index.html にタグを入れ、
その通信に必要な分だけ CSP を広げる。ID がなければ index.html はリポジトリのまま。

    python .github/scripts/build_site.py [出力先]   # 既定は _site
"""
import os
import re
import shutil
import sys

FILES = ["index.html", "app.js", "style.css", "skill.md", "analytics.js", "ogimage.webp"]
DIRS = ["sample"]

# CSP の書き換え。左辺が index.html に 1 回だけ現れることを前提にし、崩れていたらビルドを失敗させる。
# script-src はパスまで指定して gtag/js だけを許可する（gtm.js のコンテナ読み込みは許可しない）。
CSP_EDITS = [
    ("script-src 'self';", "script-src 'self' https://www.googletagmanager.com/gtag/js;"),
    ("img-src 'self' blob: data:;", "img-src 'self' blob: data: https://*.google-analytics.com https://*.googletagmanager.com;"),
    ("connect-src 'self';", "connect-src 'self' https://*.google-analytics.com https://*.analytics.google.com https://*.googletagmanager.com;"),
]


def with_analytics(html: str, ga: str) -> str:
    if not re.fullmatch(r"G-[A-Z0-9]{4,20}", ga):
        sys.exit("GA_MEASUREMENT_ID does not look like a GA4 measurement ID (G-XXXXXXXXXX).")
    for old, new in CSP_EDITS:
        if html.count(old) != 1:
            sys.exit(f"CSP in index.html no longer contains {old!r}; update CSP_EDITS in build_site.py.")
        html = html.replace(old, new)
    tags = (
        f'<script async src="https://www.googletagmanager.com/gtag/js?id={ga}"></script>\n'
        f'<script src="analytics.js" data-ga-id="{ga}"></script>\n'
    )
    if html.count("</head>") != 1:
        sys.exit("index.html must contain exactly one </head>.")
    return html.replace("</head>", tags + "</head>")


def main() -> None:
    out = sys.argv[1] if len(sys.argv) > 1 else "_site"
    shutil.rmtree(out, ignore_errors=True)
    os.makedirs(out)
    for name in FILES:
        shutil.copy2(name, os.path.join(out, name))
    for name in DIRS:
        shutil.copytree(name, os.path.join(out, name))
    open(os.path.join(out, ".nojekyll"), "w").close()

    ga = (os.environ.get("GA") or "").strip()
    if ga:
        path = os.path.join(out, "index.html")
        with open(path, encoding="utf-8") as f:
            html = f.read()
        with open(path, "w", encoding="utf-8", newline="\n") as f:
            f.write(with_analytics(html, ga))
        print("Google Analytics: enabled")
    else:
        print("Google Analytics: GA not set, index.html left unchanged")
    print("Site files:", sorted(os.listdir(out)))


if __name__ == "__main__":
    main()
