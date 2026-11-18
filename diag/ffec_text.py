#!/usr/bin/env python3
"""Look up FF7 Ever Crisis client text and master data offline (costume / weapon / character names and ids).

The game's LocalizeText (<lang>/<Table>.json) and MasterData (<Table>.bin) files are AES-128-CBC encrypted (IV = the
first 16 bytes, PKCS7) and then LZ4-frame or gzip compressed; LocalizeText is JSON {"data": [{"id", "value"}]},
MasterData is a msgpack row list.

The decryption key is NOT in this repo. It is read at run time from, in order:
  --key <hex>  |  env FFEC_FILE_KEY (hex)  |  FILE_KEY in a local codec.py (--codec, or env FFEC_CODEC, or Ed's
  Reawakened copy under C:\\Ever Crisis\\Ed's\\...\\engine\\codec.py, found automatically).
Data: --data <folder holding LocalizeText/ and MasterData/>; default: the newest C:\\Ever Crisis\\reunion-masterdata\\*.

Needs pycryptodome + lz4 (+ msgpack for MasterData). Ed's bundled Python has all three:
  "C:\\Ever Crisis\\Ed's\\Mobile access 2.134.3\\Reawakened-Prototype\\python\\python.exe" -I diag\\ffec_text.py find parasol   (Android repo: tools\\ffec_text.py)

Commands
  find <regex> [--table T]   texts matching (case-insensitive), every LocalizeText table unless --table
  id <id> [--table T]        a text by id: the full id (102000000020006) or a short one (20006 = id % 1e9, the
                             costume / weapon id the draw-intro data and the asset paths use)
  dump <Table> [--master]    a whole table as JSON (LocalizeText; --master: MasterData <Table>.bin)
  tables [--master]          the table names

Id shapes (seen 11-18): CharacterCostume 1020_00000_CCC_NNN -> outfit CCCNNN (Zack's "Tropical Beach"
102000000020006 -> 20006); Weapon 5100_00000_CCC_NNN -> weapon CCCNNN ("Beach Parasol" 510000000020003 -> 20003).
"""
import argparse, glob, gzip, importlib.util, json, os, re, sys

EVER = r"C:\Ever Crisis"


def find_codec():
    for p in [os.environ.get('FFEC_CODEC')] + sorted(glob.glob(os.path.join(EVER, "Ed's", '*', '*', 'engine', 'codec.py'))):
        if p and os.path.isfile(p):
            return p
    return None


def file_key(args):
    if args.key:
        return bytes.fromhex(args.key)
    if os.environ.get('FFEC_FILE_KEY'):
        return bytes.fromhex(os.environ['FFEC_FILE_KEY'])
    path = args.codec or find_codec()
    if not path:
        sys.exit('no key: pass --key, set FFEC_FILE_KEY, or point --codec / FFEC_CODEC at a codec.py with FILE_KEY')
    spec = importlib.util.spec_from_file_location('ffec_codec_keyonly', path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    key = getattr(mod, 'FILE_KEY', None)
    if not key:
        sys.exit('no FILE_KEY in ' + path)
    return key if isinstance(key, bytes) else bytes(key, 'latin-1')


def data_root(args):
    if args.data:
        return args.data
    roots = sorted(glob.glob(os.path.join(EVER, 'reunion-masterdata', '*')))
    roots = [r for r in roots if os.path.isdir(os.path.join(r, 'LocalizeText')) or os.path.isdir(os.path.join(r, 'MasterData'))]
    if not roots:
        sys.exit('no data folder: pass --data <folder with LocalizeText/ and MasterData/>')
    return roots[-1]


def decode(raw, key):
    from Crypto.Cipher import AES
    from Crypto.Util.Padding import unpad
    plain = unpad(AES.new(key, AES.MODE_CBC, raw[:16]).decrypt(raw[16:]), 16)
    if plain[:4] == b'\x04"M\x18':
        import lz4.frame
        return lz4.frame.decompress(plain)
    if plain[:2] == b'\x1f\x8b':
        return gzip.decompress(plain)
    return plain


def text_dir(args):
    return os.path.join(data_root(args), 'LocalizeText', args.lang)


def load_text(args, key, table):
    with open(os.path.join(text_dir(args), table + '.json'), 'rb') as f:
        return json.loads(decode(f.read(), key))['data']


def load_master(args, key, table):
    import msgpack
    with open(os.path.join(data_root(args), 'MasterData', table + '.bin'), 'rb') as f:
        return msgpack.unpackb(decode(f.read(), key), raw=False, strict_map_key=False)


def text_tables(args):
    return sorted(os.path.splitext(n)[0] for n in os.listdir(text_dir(args)) if n.endswith('.json'))


def short(i):
    try:
        return int(i) % 1000000000
    except (TypeError, ValueError):
        return None


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('cmd', choices=['find', 'id', 'dump', 'tables'])
    ap.add_argument('arg', nargs='?')
    ap.add_argument('--table'); ap.add_argument('--master', action='store_true')
    ap.add_argument('--data'); ap.add_argument('--lang', default='En')
    ap.add_argument('--key'); ap.add_argument('--codec')
    a = ap.parse_args()
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8')
    if a.cmd == 'tables':
        names = sorted(os.path.splitext(n)[0] for n in os.listdir(os.path.join(data_root(a), 'MasterData'))) if a.master else text_tables(a)
        print('\n'.join(names)); return
    key = file_key(a)
    if a.cmd == 'dump':
        if not a.arg: sys.exit('dump <Table>')
        rows = load_master(a, key, a.arg) if a.master else load_text(a, key, a.arg)
        print(json.dumps(rows, ensure_ascii=False, indent=1, default=repr)); return
    if not a.arg: sys.exit(a.cmd + ' needs an argument')
    want_id = None
    if a.cmd == 'id':
        want_id = int(a.arg)
    else:
        rx = re.compile(a.arg, re.I)
    hits = 0
    for t in ([a.table] if a.table else text_tables(a)):
        try:
            rows = load_text(a, key, t)
        except Exception as e:
            if a.table: print('! %s: %s' % (t, e), file=sys.stderr)
            continue   # not a text table (text_catalog is the list of them)
        for r in rows:
            i, v = r.get('id'), r.get('value')
            if want_id is not None:
                if i != want_id and short(i) != want_id: continue
            elif not rx.search(str(v)): continue
            hits += 1
            print('%-24s %-18s short %-9s %s' % (t, i, short(i), v))
    if not hits:
        print('no match', file=sys.stderr)


if __name__ == '__main__':
    main()
