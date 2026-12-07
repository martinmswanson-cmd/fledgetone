# Download the recordings each set uses (sets.py) into dl/<set>/, with dl/<set>/plan.json saying
# which note, loudness and take each file is. Run from an empty working folder:
#   python3 fetch.py                 every set
#   python3 fetch.py harp flute      just these
#   python3 fetch.py --list harp     only show what would be fetched
#
# A library on GitHub is read through git: a clone without the files' contents lists them, and
# checking out just the files a set uses fetches only those (`FETCH=raw` downloads each from
# raw.githubusercontent.com instead, as this once did, where that address is reachable and git is
# slow). A library on GitLab is downloaded file by file, and one on a website ('url:' in REPOS)
# too, its files named by the set. A library that is one zip on a website ('zip:' in REPOS) is
# listed from the zip's central directory and each file it uses read out of the zip by HTTP range
# requests, so only those files are downloaded, not the whole archive.
import os, sys, json, shutil, struct, zlib, subprocess, urllib.request, urllib.parse, concurrent.futures as cf
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sets import SETS, REPOS, layer_index, match
from soundfont import unpack

RAW = 'https://raw.githubusercontent.com/'
#: How many paths one checkout is given at once
CHUNK = 200
#: The User-Agent a website is asked with: a plain, generic one
AGENT = 'Mozilla/5.0'


def repo_url(key):
    """A library's repository: on GitHub, or on GitLab when REPOS says 'gitlab:<owner>/<name>'."""
    repo = REPOS[key]
    return f'https://gitlab.com/{repo[7:]}' if repo.startswith('gitlab:') else f'https://github.com/{repo}'


def by_git(key):
    """Whether a library's files are fetched by checking them out (GitHub, unless FETCH=raw)."""
    return not REPOS[key].startswith(('gitlab:', 'url:', 'zip:')) and os.environ.get('FETCH') != 'raw'


def by_range(url, a, b):
    """Bytes a..b (inclusive) of the file at `url`, by an HTTP range request (retried: the connection drops now and then)."""
    for _ in range(6):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': AGENT, 'Range': f'bytes={a}-{b}'}), timeout=120) as r:
                data = r.read()
            if len(data) == b - a + 1:
                return data
            err = f'{len(data)} bytes for a range of {b - a + 1}'
        except Exception as e:
            err = e
    raise RuntimeError(f'{url} bytes {a}-{b}: {err}')


#: The 'zip:' libraries' listings read so far (see zip_listing)
ZIPS = {}


def zip_listing(key):
    """
    A 'zip:' library's files: {name: (method, compressed size, offset of its local header)}, read
    from the zip's central directory (its end record found in the archive's last 64 KiB, zip64
    too), and the archive's size and date, which plan.json keeps as its version. Kept in
    repos/<key>.json, so the directory is read once.
    """
    if key in ZIPS:
        return ZIPS[key]
    path = os.path.join('repos', key + '.json')
    if os.path.exists(path):
        kept = json.load(open(path))
        ZIPS[key] = kept['version'], {n: tuple(v) for n, v in kept['files'].items()}
        return ZIPS[key]
    url = REPOS[key][4:]
    with urllib.request.urlopen(urllib.request.Request(url, method='HEAD', headers={'User-Agent': AGENT}), timeout=60) as r:
        size, date = int(r.headers['Content-Length']), r.headers.get('Last-Modified', '')
    tail = by_range(url, max(0, size - 65536), size - 1)
    i = tail.rfind(b'PK\x05\x06')
    if i < 0:
        raise RuntimeError(f'{url}: no zip end record in its last 64 KiB')
    cdsize, cdoff = struct.unpack('<II', tail[i + 12:i + 20])
    if i >= 20 and tail[i - 20:i - 16] == b'PK\x06\x07':  # (zip64: the sizes are in its own end record, which this locator points to)
        at = struct.unpack('<Q', tail[i - 12:i - 4])[0]
        cdsize, cdoff = struct.unpack('<QQ', by_range(url, at, at + 55)[40:56])
    cd, p, files = by_range(url, cdoff, cdoff + cdsize - 1), 0, {}
    while cd[p:p + 4] == b'PK\x01\x02':
        meth, = struct.unpack('<H', cd[p + 10:p + 12])
        csize, usize = struct.unpack('<II', cd[p + 20:p + 28])
        nl, el, cl = struct.unpack('<HHH', cd[p + 28:p + 34])
        at, = struct.unpack('<I', cd[p + 42:p + 46])
        extra, q = cd[p + 46 + nl:p + 46 + nl + el], 0
        while q < len(extra):  # (zip64 sizes and offset, for those too big for 32 bits)
            hid, hl = struct.unpack('<HH', extra[q:q + 4])
            if hid == 1:
                vals, k = extra[q + 4:q + 4 + hl], 0
                if usize == 0xFFFFFFFF:
                    usize, = struct.unpack('<Q', vals[k:k + 8]); k += 8
                if csize == 0xFFFFFFFF:
                    csize, = struct.unpack('<Q', vals[k:k + 8]); k += 8
                if at == 0xFFFFFFFF:
                    at, = struct.unpack('<Q', vals[k:k + 8]); k += 8
            q += 4 + hl
        name = cd[p + 46:p + 46 + nl].decode('utf8', 'replace')
        if not name.endswith('/'):
            files[name] = (meth, csize, at)
        p += 46 + nl + el + cl
    version = f'{size} bytes, {date}'.strip(', ')
    os.makedirs('repos', exist_ok=True)
    json.dump({'version': version, 'files': files}, open(path, 'w'), indent=1)
    ZIPS[key] = version, files
    return ZIPS[key]


def zip_member(job):
    """One file of a 'zip:' library (key, name, dest) read out of the zip by range: its local header for where its data starts, then its data, inflated. Returns an error, as get() does."""
    key, name, dest = job
    if os.path.exists(dest) and os.path.getsize(dest) > 1000:
        return None
    url = REPOS[key][4:]
    try:
        meth, csize, at = zip_listing(key)[1][name]
        nl, el = struct.unpack('<HH', by_range(url, at, at + 29)[26:30])
        start = at + 30 + nl + el
        data = by_range(url, start, start + csize - 1)
        data = data if meth == 0 else zlib.decompress(data, -15)
        with open(dest + '.part', 'wb') as out:
            out.write(data)
        os.replace(dest + '.part', dest)
        return None
    except Exception as e:
        return f'{name}: {e}'


def checkout(key, jobs):
    """
    Each (path in the repository, file) of `jobs` copied out of the library's clone (listing's,
    without the files' contents): the paths checked out of HEAD, CHUNK at a time, which fetches
    only those files' contents. The paths are passed NUL-separated and literally, so names with
    '#', spaces or commas come through. Returns the errors, as get() gives them.
    """
    repo = os.path.join('repos', key)
    todo = [(p, dest) for p, dest in jobs if not (os.path.exists(dest) and os.path.getsize(dest) > 1000)]
    errs = []
    for i in range(0, len(todo), CHUNK):
        chunk = todo[i: i + CHUNK]
        for _ in range(3):  # (the connection drops now and then)
            r = subprocess.run(['git', '-C', repo, '--literal-pathspecs', 'checkout', 'HEAD', '--pathspec-from-file=-', '--pathspec-file-nul'],
                               input=b'\0'.join(p.encode() for p, _ in chunk), capture_output=True)
            if r.returncode == 0:
                break
        for p, dest in chunk:
            src = os.path.join(repo, p)
            if os.path.exists(src):
                shutil.copyfile(src, dest)
            else:
                errs.append(f"{p}: {r.stderr.decode(errors='replace').strip()[-200:]}")
    return errs


def raw_url(key, head, path):
    """One file of a library's repository at commit `head` (or of a website's library)."""
    repo = REPOS[key]
    if repo.startswith('url:'):
        return repo[4:] + urllib.parse.quote(path)
    if repo.startswith('gitlab:'):
        return f'https://gitlab.com/{repo[7:]}/-/raw/{head}/' + urllib.parse.quote(path)
    return RAW + repo + '/' + head + '/' + urllib.parse.quote(path)


def listing(key):
    """Every file path in a library's repository (from a clone without the files' contents), or in its zip."""
    if REPOS[key].startswith('zip:'):
        version, files = zip_listing(key)
        return version, sorted(files)
    path = os.path.join('repos', key)
    if not os.path.isdir(path):
        subprocess.run(['git', 'clone', '-q', '--filter=blob:none', '--no-checkout', repo_url(key), path], check=True)
    head = subprocess.run(['git', '-C', path, 'rev-parse', 'HEAD'], capture_output=True, text=True, check=True).stdout.strip()
    files = subprocess.run(['git', '-C', path, 'ls-tree', '-r', '--name-only', 'HEAD'], capture_output=True, text=True, check=True).stdout.splitlines()
    return head, files


def sf2_files(st, head):
    """
    A set whose recordings come in a SoundFont (sets.py `sf2`): the SoundFont downloaded and the
    recordings its sources match unpacked into dl/<set>/ (the SoundFont itself is then deleted).
    Their names, which the sources match, and files.
    """
    d = os.path.join('dl', st['folder'])
    os.makedirs(d, exist_ok=True)
    index = os.path.join(d, 'unpacked.json')
    if not os.path.exists(index):
        sf2 = os.path.join(d, 'source.sf2')
        err = get((raw_url(st['repo'], head, st['sf2']), sf2))
        if err:
            raise RuntimeError(err)
        json.dump(unpack(sf2, d, lambda name: match(st, name) is not None), open(index, 'w'), indent=1)
        os.remove(sf2)
    return {name: file for name, file in json.load(open(index))}


def plan(st):
    """The files a set uses: [{path, nominal, layer, take}], at most two takes per note and loudness."""
    if REPOS[st['repo']].startswith('url:'):
        head, files = None, st['files']
    else:
        head, files = listing(st['repo'])
    if st['sf2']:
        files = list(sf2_files(st, head))
    found = {}
    for path in files:
        m = match(st, path)
        if not m:
            continue
        nominal, ltok, ttok, src = m
        layer = layer_index(st, ltok, st['sources'][src])
        if layer is None:
            continue
        keep = st['takes'][st['layers'][layer]] if isinstance(st['takes'], dict) else st['takes']
        if keep is not None and ttok not in keep:
            continue
        if nominal is not None and (st['lo'] is not None and nominal < st['lo'] or st['hi'] is not None and nominal > st['hi']):
            continue
        # Sources are in priority order: a note an earlier source has keeps that source's files
        found.setdefault((nominal if nominal is not None else path, layer), []).append({'path': path, 'nominal': nominal, 'layer': layer, 'take': ttok, 'src': src})
    # Chromatic libraries: every few semitones is plenty (the sampler shifts the rest)
    notes = sorted({k[0] for k in found if isinstance(k[0], int)})
    if st['every'] > 1 and notes:
        keep_notes = {n for n in notes if (n - notes[0]) % st['every'] == 0}
        found = {k: v for k, v in found.items() if not isinstance(k[0], int) or k[0] in keep_notes}
    out = []
    for _, entries in sorted(found.items(), key=lambda kv: (str(kv[0][0]), kv[0][1])):
        first = min(e['src'] for e in entries)
        out += sorted((e for e in entries if e['src'] == first), key=lambda e: e['take'])[:2]
    return head, out


def get(job):
    url, dest = job
    if os.path.exists(dest) and os.path.getsize(dest) > 1000:
        return None
    for _ in range(4):
        try:
            # (written whole or not at all: a dropped connection leaves no half file to keep)
            with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': AGENT}), timeout=120) as r, open(dest + '.part', 'wb') as out:
                shutil.copyfileobj(r, out)
            os.replace(dest + '.part', dest)
            return None
        except Exception as e:  # retry: the connection drops now and then
            err = e
    return f'{url}: {err}'


def main(args):
    only = [a for a in args if not a.startswith('--')]
    for st in SETS:
        if only and st['folder'] not in only:
            continue
        if st['kit']:
            print(f"{st['folder']:20s} mixed by kit.py")
            continue
        if st['made']:
            print(f"{st['folder']:20s} made by {st['made']}")
            continue
        if st['iowa']:
            print(f"{st['folder']:20s} fetched by iowa.py")
            continue
        head, files = plan(st)
        print(f"{st['folder']:20s} {len(files):4d} files, {len({f['nominal'] for f in files})} notes")
        if '--list' in args:
            for f in files:
                print('   ', f['nominal'], f['layer'], f['take'], f['path'])
            continue
        d = os.path.join('dl', st['folder'])
        os.makedirs(d, exist_ok=True)
        jobs = []
        unpacked = sf2_files(st, head) if st['sf2'] else None
        for f in files:
            if unpacked is not None:  # (already unpacked from the set's SoundFont)
                f['file'] = unpacked[f['path']]
                continue
            f['file'] = f['path'].replace('/', '__')
            jobs.append((f['path'], os.path.join(d, f['file'])))
        if by_git(st['repo']):
            errs = checkout(st['repo'], jobs)
        elif REPOS[st['repo']].startswith('zip:'):
            # (a few files at a time out of a website's zip)
            with cf.ThreadPoolExecutor(4) as ex:
                errs = [e for e in ex.map(zip_member, [(st['repo'], p, dest) for p, dest in jobs]) if e]
        else:
            # (a website a few files at a time, so as not to burden it)
            with cf.ThreadPoolExecutor(4 if REPOS[st['repo']].startswith('url:') else 12) as ex:
                errs = [e for e in ex.map(get, [(raw_url(st['repo'], head, p), dest) for p, dest in jobs]) if e]
        json.dump({'repo': REPOS[st['repo']], 'commit': head, **({'sf2': st['sf2']} if st['sf2'] else {}), 'files': files}, open(os.path.join(d, 'plan.json'), 'w'), indent=1)
        if errs:
            print('  errors:', *errs[:10], sep='\n   ')


if __name__ == '__main__':
    main(sys.argv[1:])
