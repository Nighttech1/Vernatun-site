"""Exit nonzero if the live index or approved factory pages differ from this build."""
import hashlib
import json
import sys
from pathlib import Path
from urllib.request import urlopen
from urllib.error import HTTPError

SITE = 'https://vernatunspeakclub.com/articles/'

def main():
    expected = json.loads(Path(sys.argv[1]).read_text())['articles']
    try:
        with urlopen(SITE+'releases.json', timeout=15) as res:
            if 'application/json' not in res.headers.get('Content-Type', ''):
                return 3
            actual = {row['url']: row['pageSha256'] for row in json.load(res)['articles']}
    except HTTPError as error:
        if error.code == 404:
            return 3
        raise
    if any(actual.get(row['url']) != row['pageSha256'] for row in expected):
        return 3
    for row in expected:
        if not row['url'].startswith(SITE):
            raise ValueError('Unexpected article URL')
        try:
            with urlopen(row['url'], timeout=15) as res:
                if res.geturl() != row['url'] or hashlib.sha256(res.read()).hexdigest() != row['pageSha256']:
                    return 3
        except HTTPError as error:
            if error.code == 404:
                return 3
            raise
    return 0

if __name__ == '__main__':
    sys.exit(main())
