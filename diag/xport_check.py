"""xport check: read a bridge-style PC / Android mod before porting it to iOS (11-28).

  python3 -I diag/xport.py check <mod.js> [...]

Reunion's newer PC mods and the Android ports are written against frida-il2cpp-bridge (classes / methods / fields by
name). On iOS they run on our shim (diag/ffec-bridge.js) against the iOS build, and every port so far met the same kinds
of problems one at a time on the device. This lists them up front:

  1. NAMES  every class, method (+ argument count / overload types) and field the mod looks up, checked against the iOS
            dump: missing on iOS (and whether PC has it: stripped / moved), present only in another class, overloaded
            (".method(name, n)" takes the FIRST overload - name the types with .overload(...)).
  2. HOOKS  hooked methods shorter than 16 bytes on iOS (a Frida hook overwrites 16 bytes: the next function breaks).
  3. TRAPS  patterns that behave differently on iOS, each with the fix that worked on the device.

It reads names, not program flow: a lookup on an object whose class it can't tell (go.method("GetComponent")) is
checked against every class. Read the report as a list of things to look at, not a verdict.
"""
import os, re

# C# short names in dump.cs <-> the full names mods use in .overload(...)
SHORT = {'System.String': 'string', 'System.Int32': 'int', 'System.UInt32': 'uint', 'System.Int64': 'long',
         'System.UInt64': 'ulong', 'System.Int16': 'short', 'System.UInt16': 'ushort', 'System.Byte': 'byte',
         'System.SByte': 'sbyte', 'System.Boolean': 'bool', 'System.Single': 'float', 'System.Double': 'double',
         'System.Char': 'char', 'System.Object': 'object', 'System.Void': 'void'}


def short_type(t):
    t = t.strip()
    if t in SHORT:
        return SHORT[t]
    t = re.sub(r'`\d+.*$', '', t)
    return t.rsplit('.', 1)[-1]


def dump_type(t):
    return re.sub(r'<.*', '', t.strip()).rsplit('.', 1)[-1]


# ---- iOS traps: (regex, what happens on iOS, what to do) - each one met on the device
TRAPS = [
    (r'Interceptor\.(attach|replace)\s*\(', 'works, but a refused hook throws and stops every mod after it',
     'HOOK.attach / HOOK.replace (prelude: logged and retried once a second later)'),
    (r'WaitForCompletion', 'a synchronous Addressables load: a main-thread stall (11-28: a pop in the music)',
     'start the load, read get_IsDone / get_Result on a later tick'),
    (r'\.classes\.(filter|find|forEach)|domain\.assemblies\.forEach', 'walks every class / assembly: slow on the iOS shim',
     'look the class up by full name: image.class("Namespace.Name")'),
    (r'\.parameters\[\d+\]\.name', 'parameter NAMES are not read on iOS (they are "argN")', 'match by .type.name instead'),
    (r'Il2Cpp\.exports|il2cpp_[a-z_]+', 'the il2cpp C API is stripped on iOS', 'the bridge\'s managed equivalents'),
    (r'kernel32|steam_api64|drivers\\\\etc\\\\hosts|Process\.mainModule\.path|\\\\ffec-', 'PC-only (Windows paths, hosts file, Steam)',
     'drop it: phones only play on the Reunion server; files under HOME/Documents/ffec'),
    (r'/storage/emulated|Android/data', 'Android path', "getenv('HOME') + '/Documents/ffec'"),
    (r'new File\([^)]*\.log', 'its own log file', "send('[tag] ...') - every line goes to Reunion-log.txt (ffec-log.js)"),
    (r'LoadImage|Texture2D|Sprite\.Create|LoadRawTextureData', 'texture building: ~15 ms each, a stall if many in one frame; '
     'one made first inside a game callback (a tap) stopped the caller without an error (11-28 music box icons)',
     'make them ahead, one per tick, from the pump - never first inside a delegate'),
    (r'I\.delegate|Il2Cpp\.delegate', 'a game callback runs JS: keep it short; game calls made from it fire no hooks',
     'do the work in later(0, ...) on the next frame'),
    (r'\.implementation\s*=', 'patches the method\'s code: identical-code-folded methods share it on iOS',
     'only on specific, non-generic methods; check the RVA is not shared (dump.cs)'),
    (r'setTimeout\(\s*install\s*,\s*\d+', 'a fixed start delay', 'on iOS bridge mods start when the bridge is built (LAZY list, '
     '10 s after the mods load): call install() directly'),
]
SELF_CALL = ('Frida fires no hooks for game code the mod calls itself (from a hook, a delegate or the pump): state the mod '
             'keeps from its own hooks (what is playing, what is open) is NOT updated by its own calls - set it by hand '
             'after the call (11-28 music box: picking the first track again did nothing)')


def mname_of(m):
    return re.sub(r'(?<=\w)<[^<>]*>$', '', m['name'])   # LoadAssetAsync<TObject> -> LoadAssetAsync (generic definitions)


def strip_comments(src):
    src = re.sub(r'/\*.*?\*/', lambda m: '\n' * m.group(0).count('\n'), src, flags=re.S)
    return re.sub(r'(^|[^:\\"\'])//[^\n]*', r'\1', src)


class Lookup:
    def __init__(self, ios, pc):
        self.ios, self.pc = ios, pc
        self.by_short = {}
        for full in ios.classes:
            self.by_short.setdefault(full.rsplit('.', 1)[-1], []).append(full)

    def cls(self, name):
        if name in self.ios.classes:
            return name
        hits = self.by_short.get(name, [])
        return hits[0] if len(hits) == 1 else None

    def chain(self, idx, full):
        out, seen = [], set()
        gen = getattr(idx, '_gen', None)
        if gen is None:   # generic classes by their name without <...>: ModalBase -> Command.OutGame.ModalBase<TResult>
            gen = idx._gen = {}
            for k in idx.classes:
                if '<' in k:
                    gen.setdefault(re.sub(r'<.*', '', k).rsplit('.', 1)[-1], []).append(k)
        while full and full in idx.classes and full not in seen:
            seen.add(full); out.append(full)
            b = idx.classes[full]['base']
            nxt = idx.resolve_short(b, near=full) if b else None
            if not nxt and b:
                hits = gen.get(re.sub(r'<.*', '', b).rsplit('.', 1)[-1], [])
                nxt = hits[0] if len(hits) == 1 else None
            full = nxt
        return out

    def methods(self, idx, full, name):
        # most-derived first; an override of a base method is the same method (one per parameter list)
        out, sigs = [], set()
        for k in self.chain(idx, full):
            for m in idx.classes[k]['methods']:
                if mname_of(m) != name:
                    continue
                sg = tuple(dump_type(t) for t, _ in m['params'])
                if sg in sigs:
                    continue
                sigs.add(sg); out.append((k, m))
        return out

    def anywhere(self, idx, name, field=False):
        out = []
        for full, c in idx.classes.items():
            if field:
                if name in c['fields']:
                    out.append(full)
            elif any(mname_of(m) == name for m in c['methods']):
                out.append(full)
        return out


def check(pc, ios, path, draft=None):
    raw = open(path, encoding='utf-8', errors='replace').read()
    src = strip_comments(raw)
    L = Lookup(ios, pc)
    print('== %s' % path)
    notes = {'names': [], 'hooks': [], 'traps': []}

    # variables bound to classes: var X = <...>.class("Full.Name") / tryClass / find("Name") / ACS.classes...name === "N"
    binds = []   # (position, variable, class name): a variable reused in another block is bound by the nearest assignment
    for m in re.finditer(r'\b(\w+)\s*=\s*[^;\n]*?\.(?:tryClass|class)\(\s*["\']([^"\']+)["\']\s*\)', src):
        binds.append((m.start(), m.group(1), m.group(2)))
    for m in re.finditer(r'\b(\w+)\s*=\s*find\(\s*["\']([^"\']+)["\']\s*\)', src):
        binds.append((m.start(), m.group(1), m.group(2)))
    for m in re.finditer(r'\b(\w+)\s*=\s*\w+\.classes\.(?:filter|find)\(\s*function\s*\(\s*\w+\s*\)\s*\{\s*return\s+\w+\.name\s*===?\s*["\']([^"\']+)["\']', src):
        binds.append((m.start(), m.group(1), m.group(2)))
    binds.sort()
    var_cls = {v: c for _, v, c in binds}
    def cls_at(var, pos):
        c = None
        for p_, v, n in binds:
            if p_ > pos:
                break
            if v == var:
                c = n if pos - p_ < 4000 else None   # bound far above: likely another block's variable of that name
        return c

    seen = set()
    def note(kind, s):
        if s not in seen:
            seen.add(s); notes[kind].append(s)

    # classes
    for name in sorted(set(var_cls.values()) | set(re.findall(r'\.(?:tryClass|class)\(\s*["\']([^"\']+)["\']', src))):
        if '`' in name or name.endswith('.') or name.startswith('System.') and L.cls(name):
            continue
        full = L.cls(name)
        if not full:
            pcf = name if name in pc.classes else None
            note('names', 'CLASS %s: not in the iOS build%s' % (name, ' (PC has it)' if pcf else ''))
        elif full != name and '.' in name:
            note('names', 'CLASS %s: iOS name is %s' % (name, full))

    # methods on known classes: X.method("m"[, n]) [.overload(...)], X.tryMethod, X.methods.filter(m.name === "m")
    hooked = {}
    rx = re.compile(r'\b(\w+)\.(tryMethod|method)\(\s*["\']([^"\']+)["\']\s*(?:,\s*(\d+))?\s*\)(\.overload\(([^)]*)\))?')
    for m in rx.finditer(src):
        var, kind, mname, argc, ov = m.group(1), m.group(2), m.group(3), m.group(4), m.group(6)
        cname = cls_at(var, m.start())
        tail = src[m.end():m.end() + 40]
        ctx = src[max(0, m.start() - 40):m.start()]
        is_hook = '.virtualAddress' in tail and re.search(r'(HOOK|Interceptor)\.(attach|replace)\s*\(\s*$', ctx)
        if cname:
            full = L.cls(cname)
            if not full:
                continue
            ms = L.methods(ios, full, mname)
            if not ms:
                pcm = L.methods(pc, cname if cname in pc.classes else (pc.resolve_short(cname) or ''), mname) if pc else []
                other = L.anywhere(ios, mname)
                note('names', 'METHOD %s.%s: not in the iOS build%s%s' % (full, mname,
                     ' (PC has it: stripped on iOS)' if pcm else '',
                     ('; iOS has it on ' + ', '.join(o.rsplit('.', 1)[-1] for o in other[:4])) if other else ''))
                continue
            if argc is not None:
                ms_n = [x for x in ms if len(x[1]['params']) == int(argc)]
                if not ms_n:
                    note('names', 'METHOD %s.%s(%s args): iOS has only %s' % (full, mname, argc,
                         ', '.join(str(len(x[1]['params'])) for x in ms)))
                    continue
                ms = ms_n
            if ov:
                want = [short_type(t.strip(' "\'')) for t in ov.split(',') if t.strip()]
                hit = [x for x in ms if [dump_type(t) for t, _ in x[1]['params']] == want]
                if not hit:
                    note('names', 'OVERLOAD %s.%s(%s): no such overload on iOS (has %s)' % (full, mname, ', '.join(want),
                         '; '.join('(' + ', '.join(dump_type(t) for t, _ in x[1]['params']) + ')' for x in ms)))
                ms = hit or ms
            elif len(ms) > 1 and kind == 'method':
                note('names', 'OVERLOAD %s.%s%s: %d overloads on iOS - .method() takes the first; name the types with '
                     '.overload(...)' % (full, mname, '(%s args)' % argc if argc else '', len(ms)))
            if is_hook:
                hooked[mname] = ms[0]
                rva = ms[0][1]['rva']
                i = __import__('bisect').bisect_right(ios.starts, rva)
                if i < len(ios.starts):
                    size = ios.starts[i] - rva
                    if rva >= 0 and size < 16:
                        note('hooks', 'HOOK %s.%s @0x%X is %d bytes on iOS (often a tail jump into the next function): Frida '
                             'overwrites 4-16 bytes, so the start of the next function (%s) can break. Hook the function it '
                             'jumps to instead (11-28: HomeTopScreenPresenter.OnOpenComplete -> SetEvent)'
                             % (full, mname, rva, size, ' / '.join((x[0] or '').rsplit('.', 1)[-1] + '.' + (x[1]['name'] if x[1] else x[2] or '?') for x in ios.at.get(ios.starts[i], [])[:1])))
                    if rva < 0:
                        note('hooks', 'HOOK %s.%s: a generic definition (no code of its own on iOS) - hook an inflated instance' % (full, mname))
        else:
            if not L.anywhere(ios, mname):
                pc_has = L.anywhere(pc, mname) if pc else []
                note('names', 'METHOD %s(...) on %s: no iOS class has a method of that name%s' % (mname, var,
                     ' (PC does: stripped on iOS)' if pc_has else ''))

    for m in re.finditer(r'\b(\w+)\.methods\.(?:filter|find)\(\s*function\s*\(\s*(\w+)\s*\)\s*\{\s*return\s+\2\.name\s*===?\s*["\']([^"\']+)["\']', src):
        cname = cls_at(m.group(1), m.start())
        full = L.cls(cname) if cname else None
        if full and not L.methods(ios, full, m.group(3)):
            note('names', 'METHOD %s.%s (methods.filter): not in the iOS build' % (full, m.group(3)))

    # fields
    for m in re.finditer(r'\b(\w+)\.(?:tryField|field)\(\s*["\']([^"\']+)["\']\s*\)', src):
        var, fname = m.group(1), m.group(2)
        cname = cls_at(var, m.start())
        if cname and L.cls(cname):
            full = L.cls(cname)
            if fname not in ios.field_chain(full):
                note('names', 'FIELD %s.%s: not in the iOS build' % (full, fname))
        elif not L.anywhere(ios, fname, field=True) and not re.match(r'^(x|y|z|w|r|g|b|a|value__|m_\w+)$', fname):
            note('names', 'FIELD %s on %s: no iOS class has a field of that name' % (fname, var))

    # self-calls: a method both hooked and invoked by the mod
    invoked = set(re.findall(r'\.method\(\s*["\'](\w+)["\'][^)]*\)(?:\.overload\([^)]*\))?(?:\.bind\([^)]*\))?\.invoke\(', src))
    both = sorted(set(hooked) & invoked)
    if both:
        note('traps', 'SELF-CALL %s: %s' % (', '.join(both), SELF_CALL))
    if re.search(r'\bours\s*=\s*true', src):
        note('traps', 'SELF-CALL (an "ours = true" guard: the mod expects its own call to reach its hook): ' + SELF_CALL)

    for rx_, what, fix in TRAPS:
        lines = [i + 1 for i, ln in enumerate(src.split('\n')) if re.search(rx_, ln)]
        if lines:
            note('traps', 'line %s: %s -> %s' % (', '.join(map(str, lines[:6])) + (' ...' if len(lines) > 6 else ''), what, fix))

    if draft:
        d = raw
        d = re.sub(r'\bInterceptor\.(attach|replace)\s*\(', r'HOOK.\1(', d)
        d = re.sub(r'(["\'])/storage/emulated/0/Android/data/[^"\']*/files/ffec\1', "getenv('HOME') + '/Documents/ffec'", d)
        d = re.sub(r'setTimeout\(\s*install\s*,\s*\d+\s*\)', 'install()', d)
        if "getenv('HOME')" in d and 'function getenv' not in d:
            d = ("function getenv(n) { try { var g = new NativeFunction(Module.findGlobalExportByName('getenv'), 'pointer', "
                 "['pointer']); var h = g(Memory.allocUtf8String(n)); return h.isNull() ? null : h.readUtf8String(); } "
                 "catch (e) { return null; } }\n") + d
        d = ('/* DRAFT from %s by xport check (%s): Interceptor -> HOOK, Android path -> Documents/ffec, fixed start delay -> '
             'install(). Everything in the report above still needs a look; add the file to assemble.sh LAZY. */\n'
             % (os.path.basename(path), __import__('time').strftime('%Y-%m-%d'))) + d
        open(draft, 'w', encoding='utf-8').write(d)
        print('-- draft written: %s' % draft)
    for k, title in (('names', 'NAMES (iOS build)'), ('hooks', 'HOOKS'), ('traps', 'iOS TRAPS')):
        print('-- %s: %s' % (title, len(notes[k]) or 'nothing found'))
        for s in notes[k]:
            print('   ' + s)
    print()
    return sum(len(v) for v in notes.values())
