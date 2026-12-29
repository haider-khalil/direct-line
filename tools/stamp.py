"""Run from the repo root after editing any .css or .js file, before you commit.
It updates the ?v= tags in index.html so browsers never mix old and new files."""
import hashlib, re
page = open('index.html').read()
def tag(m):
    return f'"{m[1]}?v={hashlib.sha256(open(m[1], "rb").read()).hexdigest()[:10]}"'
open('index.html', 'w').write(re.sub(r'"([\w./-]+\.(?:css|js))(?:\?v=\w+)?"', tag, page))
