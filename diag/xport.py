#!/usr/bin/env python3
"""xport: port Reunion's PC mods (hardcoded GameAssembly.dll RVAs) to iOS and Android.

Reunion's PC mods hook by raw address (`RVA = { onBeginExecute: 0xAEB450, ... }`, `OFF_STATUS = 0xA0`). This tool
turns every such number back into the C# name it stands for (via an il2cpp dump of the PC build), then looks that
name up in the iOS dump (iOS RVA, ARM64 field offset) and prints the Android frida-il2cpp-bridge lookup for it.

  python3 -I diag/xport.py port <pc-mod.js> [--draft out.js]   # report (+ optional iOS draft with RVAs swapped)
  python3 -I diag/xport.py name 0xAEB450 [...]                  # PC RVA -> name -> iOS / Android
  python3 -I diag/xport.py find 'Class.Method' [...]            # name -> PC / iOS RVAs (substring match on class)
  python3 -I diag/xport.py fields Command.EntryPointSceneBehaviour   # field offsets PC vs iOS
  python3 -I diag/xport.py check <mod.js> [...] [--draft out.js] # bridge-style mod: names / hooks / iOS traps report

Dumps (Il2CppDumper output; regenerate after a game update, then delete the *.xport.pkl caches):
  PC : C:\\Ever Crisis\\pc-dump\\out\\{dump.cs,script.json}  (stock Il2CppDumper 6.7.46 misreads this build as
       il2cpp 29.1: it has >0x50000 generic methods. pc-dump\\tool\\Il2CppDumper-pc.exe has that limit raised to
       0x80000; run it on the Steam GameAssembly.dll + global-metadata.dat, which is plaintext on PC.)
  iOS: ff7ec-ios-build/il2cppdumper/out/{dump.cs,script.json}
Override with env XPORT_PC_DUMP / XPORT_IOS_DUMP (directories).

What it can't do for you (it flags each one): mid-method instruction patches (x64 code -> re-derive on ARM64),
il2cpp_* export calls (stripped on iOS), and PC's hidden return pointer on struct-returning methods
(UniTask etc.: PC a[1] is `this`; on ARM64 it is a[0]).
"""
import sys, os, re, pickle, bisect, json

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))                      # C:\Ever Crisis
PC_DIR = os.environ.get('XPORT_PC_DUMP', os.path.join(ROOT, 'pc-dump', 'out'))
IOS_DIR = os.environ.get('XPORT_IOS_DUMP', os.path.join(os.path.dirname(HERE), 'il2cppdumper', 'out'))

MODS = r'(?:public|private|internal|protected|static|virtual|override|sealed|abstract|readonly|extern|unsafe|new|async|partial|const|volatile|explicit|implicit)'
RE_IMAGE = re.compile(r'^// Image \d+: (.+?)\.dll - (\d+)')
RE_CLASS = re.compile(r'\b(class|struct|enum|interface)\s+(.+?)\s*//\s*TypeDefIndex:\s*(\d+)\s*$')
RE_NS = re.compile(r'^//\s*Namespace:\s*(.*)$')
RE_RVA = re.compile(r'^\s*//\s*RVA:\s*(0x[0-9A-Fa-f]+|-1)\b(?:.*Slot:\s*(\d+))?')
RE_FIELD = re.compile(r'^\s*(?:\[[^\]]*\]\s*)*((?:' + MODS + r'\s+)*)(.+?)\s+([A-Za-z_<][\w<>|.`]*)\s*;\s*//\s*(0x[0-9A-Fa-f]+)\s*$')
RE_MODS_LEAD = re.compile(r'^((?:' + MODS + r'\s+)+)')


def split_top(s):
    out, depth, cur = [], 0, ''
    for c in s:
        if c in '<([':
            depth += 1
        elif c in '>)]':
            depth -= 1
        if c == ',' and depth == 0:
            out.append(cur.strip()); cur = ''
        else:
            cur += c
    if cur.strip():
        out.append(cur.strip())
    return out


def strip_base(decl):
    depth = 0
    for i, c in enumerate(decl):
        if c in '<([':
            depth += 1
        elif c in '>)]':
            depth -= 1
        elif c == ':' and depth == 0:
            return decl[:i].strip(), decl[i + 1:].strip()
    return decl.strip(), ''


def parse_sig(sig):
    depth, paren = 0, -1
    for i, c in enumerate(sig):
        if c in '<[':
            depth += 1
        elif c in '>]':
            depth -= 1
        elif c == '(' and depth == 0:
            paren = i; break
    if paren < 0:
        return None
    head = sig[:paren].strip()
    m = RE_MODS_LEAD.match(head)
    mods = m.group(1) if m else ''
    toks = head[len(mods):].split()
    if not toks:
        return None
    name, ret = toks[-1], (' '.join(toks[:-1]) or 'void')
    depth, close = 0, len(sig)
    for i in range(paren, len(sig)):
        if sig[i] in '<([':
            depth += 1
        elif sig[i] in '>)]':
            depth -= 1
            if depth == 0:
                close = i; break
    params = []
    for p in split_top(sig[paren + 1:close]):
        p = re.sub(r'^(?:ref|out|in|params)\s+', '', p).strip()
        p = re.sub(r'\s*=\s*.*$', '', p)                               # default values
        pt = p.rsplit(None, 1)
        params.append((pt[0], pt[1]) if len(pt) == 2 else (p, ''))
    return name, ret, params, 'static' in mods.split()


class Index:
    """One dump: classes by full name, every method start (sorted) for address -> name."""

    def __init__(self, d, label):
        self.label = label
        self.classes = {}      # full -> {asm, kind, idx, base, methods:[{rva,name,ret,params,static,slot}], fields:{name:(off,type,static)}}
        self.starts = []       # sorted method start RVAs
        self.at = {}           # rva -> [(full, method-dict | None, scriptName)]
        self.script = {}       # script.json name -> rva (generic instances etc.)
        self._load(d)

    def _load(self, d):
        cache = os.path.join(d, 'dump.xport.pkl')
        if os.path.exists(cache) and os.path.getmtime(cache) >= os.path.getmtime(os.path.join(d, 'dump.cs')):
            with open(cache, 'rb') as f:
                self.__dict__.update(pickle.load(f)); return
        sys.stderr.write('[xport] indexing %s dump (once; cached in %s)...\n' % (self.label, cache))
        images, ns, cur, rva, slot = [], '', None, None, None
        with open(os.path.join(d, 'dump.cs'), encoding='utf-8', errors='replace') as f:
            for line in f:
                s = line.rstrip('\n')
                m = RE_IMAGE.match(s)
                if m:
                    images.append((int(m.group(2)), m.group(1))); continue
                m = RE_NS.match(s)
                if m:
                    ns = m.group(1).strip(); continue
                m = RE_CLASS.search(s)
                if m and not s.startswith('\t'):
                    name, base = strip_base(m.group(2))
                    full = (ns + '.' + name) if ns else name
                    idx = int(m.group(3))
                    asm = ''
                    for start, a in images:
                        if start <= idx:
                            asm = a
                    cur = {'asm': asm, 'kind': m.group(1), 'idx': idx, 'base': base.split(',')[0].strip(), 'methods': [], 'fields': {}}
                    self.classes.setdefault(full, cur)
                    rva = None
                    continue
                if cur is None:
                    continue
                m = RE_RVA.match(s)
                if m:
                    rva = -1 if m.group(1) == '-1' else int(m.group(1), 16)
                    slot = int(m.group(2)) if m.group(2) else None
                    continue
                if rva is not None and s.rstrip().endswith('{ }'):
                    sg = parse_sig(s.rstrip()[:-3].strip())
                    if sg:   # rva -1: a generic definition (no code of its own) - kept so `check` knows the name exists
                        nm, ret, params, st = sg
                        cur['methods'].append({'rva': rva, 'name': nm, 'ret': ret, 'params': params, 'static': st, 'slot': slot})
                    rva = None
                    continue
                rva = None
                m = RE_FIELD.match(s)
                if m and 'const ' not in m.group(1):
                    cur['fields'][m.group(3)] = (int(m.group(4), 16), m.group(2).strip(), 'static' in m.group(1).split())
        for full, c in self.classes.items():
            for mt in c['methods']:
                if mt['rva'] >= 0:
                    self.at.setdefault(mt['rva'], []).append((full, mt, None))
        sp = os.path.join(d, 'script.json')
        if os.path.exists(sp):
            # stream the Address/Name pairs (the file is ~300 MB; json.load would need GBs)
            rx = re.compile(r'"Address":\s*(\d+),\s*"Name":\s*"((?:[^"\\]|\\.)*)"')
            with open(sp, encoding='utf-8', errors='replace') as f:
                buf = ''
                while True:
                    chunk = f.read(1 << 24)
                    if not chunk:
                        break
                    buf += chunk
                    last = 0
                    for m in rx.finditer(buf):
                        a, n = int(m.group(1)), json.loads('"' + m.group(2) + '"')
                        self.script.setdefault(n, a)
                        if a not in self.at:
                            self.at[a] = [(None, None, n)]
                        last = m.end()
                    buf = buf[last:] if last else buf[-4096:]
        self.starts = sorted(self.at)
        with open(cache, 'wb') as f:
            pickle.dump({k: self.__dict__[k] for k in ('classes', 'starts', 'at', 'script')}, f, protocol=4)

    def containing(self, rva):
        i = bisect.bisect_right(self.starts, rva) - 1
        if i < 0:
            return None, 0
        return self.starts[i], rva - self.starts[i]

    def field_chain(self, full):
        """fields of the class and its bases (base names are short: resolve by suffix)."""
        out, seen = {}, set()
        while full and full in self.classes and full not in seen:
            seen.add(full)
            for k, v in self.classes[full]['fields'].items():
                out.setdefault(k, v + (full,))
            b = self.classes[full]['base']
            full = self.resolve_short(b, near=full) if b else None
        return out

    def resolve_short(self, short, near=''):
        short = re.sub(r'<.*', '', short)
        if short in self.classes:
            return short
        ns = near.rsplit('.', 1)[0] if '.' in near else ''
        while True:
            cand = (ns + '.' + short) if ns else short
            if cand in self.classes:
                return cand
            if not ns:
                break
            ns = ns.rsplit('.', 1)[0] if '.' in ns else ''
        hits = [k for k in self.classes if k.endswith('.' + short)]
        return hits[0] if len(hits) == 1 else None


def ptypes(mt):
    return tuple(t for t, _ in mt['params'])


def sig_str(full, mt):
    ps = ', '.join((t + ' ' + n).strip() for t, n in mt['params'])
    return '%s%s %s.%s(%s)' % ('static ' if mt['static'] else '', mt['ret'], full, mt['name'], ps)


def match_ios(ios, full, mt):
    """PC method -> iOS method (same class, name and parameter types; falls back to the argument count)."""
    c = ios.classes.get(full)
    if not c:
        return None, 'class not in iOS build'
    same = [m for m in c['methods'] if m['name'] == mt['name']]
    exact = [m for m in same if ptypes(m) == ptypes(mt)]
    if len(exact) == 1:
        return exact[0], ''
    byc = [m for m in same if len(m['params']) == len(mt['params'])]
    if len(byc) == 1:
        return byc[0], 'parameter types differ: check'
    if not same:
        # compiler-generated names (<X>b__29_0, <>c__DisplayClass) get renumbered between builds
        if '<' in mt['name']:
            base = re.sub(r'_\d+(_\d+)?$', '', mt['name'])
            near = [m for m in c['methods'] if re.sub(r'_\d+(_\d+)?$', '', m['name']) == base and ptypes(m) == ptypes(mt)]
            if len(near) == 1:
                return near[0], 'compiler-generated name renumbered (%s -> %s): check' % (mt['name'], near[0]['name'])
        return None, 'method not in iOS build'
    return None, 'ambiguous (%d overloads)' % len(same)


STRUCT_RET_OK = {'void', 'bool', 'byte', 'sbyte', 'short', 'ushort', 'int', 'uint', 'long', 'ulong', 'float', 'double',
                 'char', 'IntPtr', 'UIntPtr', 'string', 'object'}


def hidden_return(idx, full, ret):
    """PC x64: a returned struct that isn't 1/2/4/8 bytes comes back through a hidden pointer (a[0]); args shift +1."""
    r = re.sub(r'<.*', '', ret).strip()
    if r in STRUCT_RET_OK or r.endswith('[]'):
        return False
    if r.startswith('UniTask') or r in ('Vector2', 'Vector3', 'Vector4', 'Quaternion', 'Color', 'Rect', 'Bounds', 'Matrix4x4', 'ValueTuple', 'KeyValuePair', 'Nullable', 'CancellationToken', 'Decimal', 'DateTime', 'TimeSpan'):
        return r not in ('Vector2', 'CancellationToken', 'DateTime', 'TimeSpan')   # 8-byte structs return in rax
    k = idx.resolve_short(r, near=full)
    if k and idx.classes[k]['kind'] == 'struct':
        n = len([v for v in idx.classes[k]['fields'].values() if not v[2]])
        return n > 1                                                      # rough: one 8-byte field fits rax
    return False


def android_expr(full, mt, asm):
    return 'I.domain.assembly("%s").image.class("%s").method("%s", %d)' % (asm, full, mt['name'], len(mt['params']))


def describe(pc, ios, rva, want_fields=None):
    """-> dict with the translation of one PC RVA."""
    start, off = pc.containing(rva)
    r = {'pc': rva, 'off': off}
    if start is None or off > 0x20000:
        r['err'] = 'not inside any known method'
        return r
    full, mt, sname = pc.at[start][0]
    r['start'] = start
    if mt is None:                                                         # generic instance etc. (script.json only)
        r['name'] = sname
        a = ios.script.get(sname)
        r['ios'] = (a + off) if a is not None else None
        r['note'] = 'generic instance / runtime method (script.json name)' + ('' if a is not None else ': not in iOS script.json')
        return r
    r['full'], r['mt'], r['sig'] = full, mt, sig_str(full, mt)
    r['asm'] = pc.classes[full]['asm']
    im, why = match_ios(ios, full, mt)
    r['ios_mt'] = im
    r['ios'] = im['rva'] if im else None
    r['note'] = why
    if len(pc.at[start]) > 1:
        r['note'] = (r['note'] + '; ' if r['note'] else '') + 'PC address shared by %d methods (identical code folded): picked %s' % (
            len(pc.at[start]), full + '.' + mt['name'])
    if off:
        r['note'] = (r['note'] + '; ' if r['note'] else '') + 'MID-METHOD +0x%x: an x64 instruction address, re-derive the ARM64 one (scan/disassemble)' % off
    r['hidden'] = hidden_return(pc, full, mt['ret'])
    return r


def fmt(r):
    out = []
    if 'err' in r:
        return ['0x%X  ??  %s' % (r['pc'], r['err'])]
    if 'sig' in r:
        out.append('0x%X  %s%s' % (r['pc'], r['sig'], ('  +0x%x' % r['off']) if r['off'] else ''))
        out.append('    iOS     %s' % (('0x%X' % r['ios']) if r['ios'] is not None else '-- none --'))
        out.append('    Android %s' % android_expr(r['full'], r['mt'], r['asm']))
        if r['mt'].get('slot') is not None:
            out.append('    vtable slot %d (PC)%s' % (r['mt']['slot'], (' / %s (iOS)' % r['ios_mt']['slot']) if r.get('ios_mt') else ''))
        if r['hidden']:
            out.append('    !! returns %s: on PC the hook args are shifted (a[0] = hidden return, this = a[1]); on ARM64 this = a[0]' % r['mt']['ret'])
    else:
        out.append('0x%X  %s%s' % (r['pc'], r['name'], ('  +0x%x' % r['off']) if r['off'] else ''))
        out.append('    iOS     %s' % (('0x%X' % r['ios']) if r['ios'] is not None else '-- none --'))
    if r.get('note'):
        out.append('    note: ' + r['note'])
    return out


# ---------------------------------------------------------------------------------------------------- port
RE_HEX = re.compile(r'(?<![\w.])0x([0-9A-Fa-f]+)\b')
PC_ISMS = [
    (re.compile(r'il2cpp_resolve_icall'), 'il2cpp_resolve_icall: stripped on iOS. The icall target is a normal method in the dump (see icalls below); call it by its iOS RVA.'),
    (re.compile(r'getExportByName\(\s*"il2cpp_|findExportByName\([^)]*"il2cpp_'), 'il2cpp_* export: stripped on iOS -> ffecR (diag/ffec-reflect.js) or a dump RVA.'),
    (re.compile(r'GameAssembly\.dll', re.I), 'module: GameAssembly.dll -> UnityFramework (iOS) / libil2cpp.so (Android).'),
    (re.compile(r'Process\.mainModule\.path|\\\\ffec-'), 'PC paths: game folder + backslashes -> iOS $HOME/Documents/ffec (see ffec-misc-logic.js getenv).'),
    (re.compile(r'Il2Cpp\.perform|Il2Cpp\.domain'), 'frida-il2cpp-bridge: fine on Android as is; on iOS use the adapter (il2.cls) / ffecR.'),
    (re.compile(r'Interceptor\.(attach|replace)'), 'Interceptor: on iOS go through globalThis.HOOK (same .attach/.replace).'),
]
RE_ICALL = re.compile(r'"([\w.]+)::(\w+)\(([^)]*)\)"')


def port(pc, ios, path, draft=None):
    src = open(path, encoding='utf-8', errors='replace').read()
    lines = src.split('\n')
    print('== %s' % path)
    found, classes = {}, set()
    for ln, line in enumerate(lines, 1):
        code = line.split('//')[0] if '//' in line and 'http' not in line else line
        for m in RE_HEX.finditer(code):
            v = int(m.group(1), 16)
            if 0x1000 <= v < 0x9000000 and len(m.group(1)) >= 5:
                found.setdefault(v, []).append(ln)
    res = {}
    print('\n-- addresses (%d)' % len(found))
    for v in sorted(found, key=lambda x: found[x][0]):
        r = describe(pc, ios, v)
        res[v] = r
        if r.get('full'):
            classes.add(r['full'])
        print('line %s:' % ','.join(map(str, found[v])))
        for s in fmt(r):
            print('  ' + s)

    # small hex constants = field offsets. Show what they are in the classes the mod touches, and the iOS offset.
    offs = {}
    for ln, line in enumerate(lines, 1):
        code = line.split('//')[0]
        for m in RE_HEX.finditer(code):
            v = int(m.group(1), 16)
            if 0x10 <= v < 0x1000:
                offs.setdefault(v, []).append(ln)
    if offs:
        print('\n-- small constants (field offsets?) vs the classes this mod hooks')
        chains = {c: pc.field_chain(c) for c in classes}
        for v in sorted(offs):
            hits = []
            for c, ch in chains.items():
                for fname, (o, t, st, owner) in ch.items():
                    if o == v and not st:
                        io = ios.field_chain(c).get(fname)
                        hits.append('%s.%s (%s)  iOS %s%s' % (owner.split('.')[-1], fname, t,
                                    ('0x%X' % io[0]) if io else '-- none --', '' if (io and io[0] == v) else '  !! DIFFERS' if io else ''))
            print('0x%X  line %s%s' % (v, ','.join(map(str, offs[v][:6])), ('' if hits else '  (no match in hooked classes: look it up with `fields`)')))
            for h in hits[:6]:
                print('    ' + h)

    if classes:
        print('\n-- field layout PC vs iOS for the hooked classes (only differences)')
        anyd = False
        for c in sorted(classes):
            a, b = pc.field_chain(c), ios.field_chain(c)
            for k, (o, t, st, owner) in sorted(a.items(), key=lambda x: x[1][0]):
                if st:
                    continue
                if k not in b:
                    print('  %s.%s @0x%X: not in iOS' % (c, k, o)); anyd = True
                elif b[k][0] != o:
                    print('  %s.%s PC 0x%X -> iOS 0x%X' % (c, k, o, b[k][0])); anyd = True
        if not anyd:
            print('  (identical)')

    icalls = RE_ICALL.findall(src)
    if icalls:
        print('\n-- icalls')
        for cls, meth, args in icalls:
            c = ios.classes.get(cls)
            hits = [m for m in (c['methods'] if c else []) if m['name'] == meth]
            print('  %s::%s(%s) -> iOS %s' % (cls, meth, args, ', '.join('0x%X %s' % (m['rva'], sig_str(cls, m)) for m in hits) or '-- none --'))

    notes = []
    for rx, msg in PC_ISMS:
        lns = [str(i) for i, l in enumerate(lines, 1) if rx.search(l.split('//')[0])]
        if lns:
            notes.append('  line %s: %s' % (','.join(lns[:8]), msg))
    if notes:
        print('\n-- PC-specific code to rewrite')
        print('\n'.join(notes))

    if draft:
        out = src
        for v, r in sorted(res.items(), key=lambda x: -x[0]):
            if r.get('ios') is None or r.get('off'):
                rep = None
            else:
                rep = '0x%X' % r['ios']
            pat = re.compile(r'(?<![\w.])0x0*%X\b' % v, re.I)
            label = r.get('full', '') + ('.' + r['mt']['name'] if r.get('mt') else '') if r.get('full') else r.get('name', '?')
            if rep:
                out = pat.sub(rep + ' /*' + label.replace('*/', '') + '*/', out)
            else:
                out = pat.sub(lambda m: m.group(0) + ' /*TODO xport: ' + (r.get('note') or r.get('err') or 'no iOS match').replace('*/', '') + '*/', out)
        hdr = ('/* xport DRAFT from %s: PC RVAs swapped for iOS ones (comments name each target). Still to do by hand:\n'
               ' * TODO markers, field offsets (see the report), and the PC-specific code (module, paths, il2cpp exports). */\n') % os.path.basename(path)
        open(draft, 'w', encoding='utf-8').write(hdr + out)
        print('\nwrote draft %s' % draft)


def main(argv):
    if len(argv) < 2 or argv[0] not in ('port', 'name', 'find', 'fields', 'check'):
        print(__doc__); return 2
    pc, ios = Index(PC_DIR, 'PC'), Index(IOS_DIR, 'iOS')
    cmd, args = argv[0], argv[1:]
    if cmd == 'check':
        sys.path.insert(0, HERE)
        import xport_check
        draft = None
        if '--draft' in args:
            i = args.index('--draft'); draft = args[i + 1]; del args[i:i + 2]
        for p in args:
            xport_check.check(pc, ios, p, draft if len(args) == 1 else None)
        return 0
    if cmd == 'port':
        draft = None
        if '--draft' in args:
            i = args.index('--draft'); draft = args[i + 1]; del args[i:i + 2]
        for p in args:
            port(pc, ios, p, draft)
    elif cmd == 'name':
        for a in args:
            for s in fmt(describe(pc, ios, int(a, 16))):
                print(s)
    elif cmd == 'find':
        for q in args:
            cq, _, mq = q.rpartition('.')
            for full, c in pc.classes.items():
                if cq and not (full == cq or full.endswith('.' + cq)):
                    continue
                for mt in c['methods']:
                    if mt['name'] == mq:
                        im, why = match_ios(ios, full, mt)
                        print('PC 0x%X  iOS %s  %s%s' % (mt['rva'], ('0x%X' % im['rva']) if im else '--', sig_str(full, mt), ('  [' + why + ']') if why else ''))
    elif cmd == 'fields':
        for q in args:
            full = q if q in pc.classes else pc.resolve_short(q)
            if not full:
                print('no class %s' % q); continue
            a, b = pc.field_chain(full), ios.field_chain(full)
            print('== %s' % full)
            for k, (o, t, st, owner) in sorted(a.items(), key=lambda x: (x[1][2], x[1][0])):
                io = b.get(k)
                print('  %s0x%-5X iOS %-8s %s %s%s' % ('static ' if st else '', o, ('0x%X' % io[0]) if io else '--', t, k,
                      '' if owner == full else '  (' + owner.split('.')[-1] + ')'))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
