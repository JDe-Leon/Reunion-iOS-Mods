#!/usr/bin/env py.exe -I
# gen_graft_manifest.py - unified build-time hook classifier + graft_manifest.json generator.
#
# One pipeline for every mod (existing and future). Scans each ffec-*-logic.js for the UnityFramework-
# relative targets it hooks / calls / patches, attributes each to its mod, flags DELAYED mods (whose
# installs/calls land at login/Home - the graft colliders), classifies each RVA against graft_audit.json
# (DIRECT / VTABLE / DEVIRT? / UNRESOLVED + vtable slot), and assigns a ROUTE:
#     graft  - DIRECT method: build-time gum-graft the prologue (zero runtime __text write)
#     swap   - VTABLE / DEVIRT?: vtable/MethodInfo pointer-swap (zero __text; the 61)
#     skip   - UNRESOLVED or anything we can't graft: under TXM the runtime guard logs + skips it
#
# Outputs (all in diag/):
#   graft_manifest.json   - full manifest: per-rva {mods, ops, category, slot, route, delayed} + per-mod
#   subsets/graft_targets_all.txt   - the route==graft RVAs (feed to build_graft_subset.py)
#   The bundle bakes graft_manifest.json as `var __GRAFTMAP=` (assemble.sh) so the runtime HOOK guard
#   (ffec-prelude.js) can look up each target's route + owning mod for the TXM skip + telemetry.
#
# Usage:  py.exe -I -u diag/gen_graft_manifest.py        (run from the ff7ec-ios-build root or diag/)
#
# No device, no dump needed beyond graft_audit.json (already resolved for the 237). A target not in the
# audit is still recorded (category UNRESOLVED, route skip) so the manifest never silently drops a hook.

import json, os, re, sys, collections, datetime

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

def p(*a): return os.path.join(HERE, *a)

# ---- which files are real mods (match assemble.sh MODS + LAZY). Probes/tests/diag are excluded. ----
# We scan every ffec-*-logic.js but tag non-shipped ones so the manifest can be filtered.
SHIPPED = set("""
ffec-mods-body ffec-modstab-logic ffec-bufftimers-logic ffec-atbeven-logic ffec-maxdamage-logic
ffec-scoredungeon-logic ffec-turbo-logic ffec-lbskip-logic ffec-misc-logic ffec-story-logic
ffec-partyshare-logic ffec-hb-logic ffec-drawoutfit-logic ffec-fps-logic ffec-coop-logic
ffec-coophost-logic ffec-coopfight-logic ffec-gcskip-logic ffec-reunionpc-logic ffec-shopcols-logic
ffec-swapspeed-logic ffec-homemusic-logic ffec-homewisp-logic ffec-reuniontitle-logic
ffec-storysynopsis-logic ffec-armtap-logic ffec-chocoboostall-logic ffec-chococollectall-logic
ffec-chocofarmbuttons-logic ffec-escalation-logic ffec-hudmirror-logic ffec-hudstationary-logic
ffec-solocards-logic ffec-quietstart-logic
""".split())

# A mod has a DELAYED START if it installs hooks / makes calls meaningfully after the ~5 s mod-load
# window, at login/Home (~30-45 s) where the graft colliders surface. STRONG signals only:
#   - setTimeout(fn, >=DELAY_MS)                 (fps: setTimeout(start,30000))
#   - an Addressables load gate with a long wait (homemusic/homewisp: get_IsDone loop, "after N s")
# NOT a delayed start: ffecR.onMain / later() main-thread pumps run on the NEXT frame (ms), so nearly
# every mod uses them - tracked separately as uses_pump (informational), never as a collider signal.
DELAY_MS = 8000
RE_BIGTIMEOUT = re.compile(r'setTimeout\s*\(\s*[A-Za-z_$][\w$]*\s*,\s*(\d{4,})\s*\)')
RE_ADDR_WAIT = re.compile(r'(get_IsDone|get_isDone)[^\n]{0,80}(1[0-9]{4}|[2-9][0-9]{3,})|after\s+\d+\s*s')  # Addressables wait >=~10s
RE_PUMP = re.compile(r'PerformUpdate pump|\bonMain\b|function later\s*\(')

# ---- A18/TXM cold-page routing ----------------------------------------------------------------------
# A grafted (route==graft) DIRECT method is safe on the M1 iPad but trips the per-page integrity check on
# the A18 iPhone when its page is first paged-in COLD (login/Home first-paint). See ffec-ios-frozen-stage-
# reads / ffec-ios-graft-bisect. We flag such RVAs cold_home at BUILD TIME so the prelude guard auto-skips
# them under TXM (route stays graft for the iPad). Two signals, unioned:
#   (a) data-driven: the RVA first EXECUTES in the Home-idle window of a first-fire telemetry pass (--cold).
#   (b) static: the RVA's C# class is a known Home-first-paint lifecycle class (catches a NEW PC-mod port
#       hooking Home before any device run). Extend this set as new Home hooks appear.
HOME_COLD_CLASSES = set("""
HomeBackgroundController HomeBackgroundSwitcher HomeTopScreenPresenter HomeTopScreenView
AnnouncementModal AnnouncementScrollList GuideMissionPopupManager DropdownOptionCell
NewArrivalSaveParameter MultiAreaBattleNewArrivalSaveUpdater SystemOperator
""".split())
# WARM user-interaction classes: the Menu / Settings modal + its widgets exist ONLY after the user taps the
# menu button, so they never page in at Home first-paint and are NOT a real A18 cold-page risk. The --cold
# telemetry wrongly flags them when the harvest run happened to open the menu inside COLD_WINDOW (12-03: the
# whole Mods menu broke under TXM because GlobalMenuModalView::Setup / OptionModalPresenter::ActivateContentAsync
# / OptionLeftContent::Select / ToggleButtonGroup::Select got cold_home-skipped, so the row/toggle builders
# never ran and taps fell through to the stock Settings window). These classes are force-WARM (never cold_home)
# so they graft and the menu works under TXM; still reloc-screened + grafted only in graft_targets_ipa.txt.
WARM_MENU_CLASSES = set("""
GlobalMenuModalView GlobalMenuModalPresenter
OptionModalPresenter OptionModalView OptionLeftContent OptionRightContent
ToggleButtonGroup
NumericStepper
""".split())
# NumericStepper (12-03): the stepper rows' save path hooks NumericStepper.RefreshView (0x7b3b84); the --cold
# telemetry false-flagged it (harvest opened the menu in COLD_WINDOW), so it was cold_home-skipped under TXM and
# stepper choices (speed/turbo/swaptime) never persisted. It's a menu-only widget, never at Home first-paint.
COLD_WINDOW = (20.0, 60.0)   # seconds after launch = unattended title->Home->idle (the Arxan kill zone)
RE_FIRE = re.compile(r'^\+([\d.]+)s FIRE \S+ UF\+(0x[0-9a-fA-F]+) route=graft')
SHORT_PROLOGUE = 12          # gum-graft needs >= this many prologue bytes to install the +32768 island

# ---- hook/call/patch target extraction ----
# UF-base aliases: identifiers assigned from UnityFramework's module base.
RE_BASEALIAS = re.compile(
    r'\bvar\s+([A-Za-z_$][\w$]*)\s*=\s*(?:'
    r'Process\.(?:get|find)ModuleByName\(\s*[\'"]UnityFramework[\'"]\s*\)\.base'
    r'|[A-Za-z_$][\w$]*\.base'           # var base = m.base  (m already the UF module)
    r')')
# op(  <alias>.add( 0xRVA
def rva_calls(text, aliases):
    alt = '|'.join(re.escape(a) for a in sorted(aliases, key=len, reverse=True)) or r'base'
    pats = {
        'attach':  re.compile(r'(?:HOOK|Interceptor)\.attach\(\s*(?:' + alt + r')\.add\(\s*(0x[0-9a-fA-F]+)'),
        'replace': re.compile(r'(?:HOOK|Interceptor)\.replace(?:Fast)?\(\s*(?:' + alt + r')\.add\(\s*(0x[0-9a-fA-F]+)'),
        'patch':   re.compile(r'(?:Memory|HOOK)\.patchCode\(\s*(?:' + alt + r')\.add\(\s*(0x[0-9a-fA-F]+)'),
        'call':    re.compile(r'new\s+NativeFunction\(\s*(?:' + alt + r')\.add\(\s*(0x[0-9a-fA-F]+)'),
    }
    out = []  # (op, rva_norm)
    for op, pat in pats.items():
        for m in pat.finditer(text):
            out.append((op, '0x' + m.group(1)[2:].lower()))
    return out

RE_ANYRVA = re.compile(r'0x[0-9a-fA-F]{5,8}\b')
def audit_rvas_in(text, audit):
    # Catch array/loop hooks like [[0x150d1c8,'Play',4],...].forEach(h => HOOK.attach(UFB.add(h[0]))):
    # any RVA literal that is a KNOWN audit hook target is attributed (op 'array'); the audit cross-ref
    # rejects RVA-shaped constants that aren't real targets.
    found = set()
    for m in RE_ANYRVA.finditer(text):
        rva = '0x' + m.group(0)[2:].lower()
        if rva in audit:
            found.add(rva)
    return found

def load_audit():
    try:
        d = json.load(open(p('graft_audit.json'), encoding='utf-8'))
    except FileNotFoundError:
        return {}
    rows = d if isinstance(d, list) else (d.get('targets') or d.get('entries') or [])
    by_rva = {}
    for r in rows:
        rva = str(r.get('rva', '')).lower()
        if not rva.startswith('0x'):
            continue
        by_rva[rva] = {
            'category': r.get('class') or r.get('category') or 'UNRESOLVED',
            'slot': r.get('slot') if isinstance(r.get('slot'), int) else None,
            'method': r.get('method'),
        }
    return by_rva

def route_for(category):
    if category in ('VTABLE', 'DEVIRT?', 'DEVIRT'):
        return 'swap'
    if category == 'DIRECT':
        return 'graft'
    return 'skip'   # UNRESOLVED / unknown

def simple_class(method):
    # "Command.OutGame.HomeBackground.HomeBackgroundController :: Setup" -> "HomeBackgroundController"
    if not method:
        return None
    cls = re.sub(r'<.*', '', method.split('::')[0]).strip().rstrip('.')
    seg = cls.split('.')[-1] if cls else ''
    return seg or None

RE_UFRVA = re.compile(r'UF\+(0x[0-9a-fA-F]+)')
def parse_harvest(path):
    # Pull every UF-relative RVA seen in a runtime hook-runtime.txt (the guard logs them all, incl. the
    # ffecR/bridge name-resolved targets the static scan can't see). Returns {rva_lower: set(ops)}.
    seen = {}
    try:
        for ln in open(path, encoding='utf-8', errors='replace'):
            m = RE_UFRVA.search(ln)
            if not m:
                continue
            rva = '0x' + m.group(1)[2:].lower()
            op = (ln.split() + ['?'])[1]  # +Ns <op> ...
            seen.setdefault(rva, set()).add(op if op in ('attach', 'replace', 'patch', 'call', 'FIRE') else 'runtime')
    except FileNotFoundError:
        return {}
    return seen

def parse_cold(path):
    # first-fire telemetry -> set of graft RVAs that first EXECUTED in the Home-idle window (cold).
    cold = set()
    try:
        for ln in open(path, encoding='utf-8', errors='replace'):
            m = RE_FIRE.match(ln)
            if m and COLD_WINDOW[0] <= float(m.group(1)) <= COLD_WINDOW[1]:
                cold.add('0x' + m.group(2)[2:].lower())
    except FileNotFoundError:
        pass
    return cold

def load_prologues():
    # optional diag/graft_prologues.json, emitted by gen_graft_prologues.py (capstone over the pristine binary).
    # New form: {rva: {"bytes": n, "reloc_unsafe": bool, "reason": str}}. Old form {rva: byte_count} still loads.
    # Returns {rva: {"bytes": int|None, "reloc_unsafe": bool, "reason": str}}. Absent -> {} (flags reported as
    # 'prologue data unavailable' rather than silently skipped).
    try:
        d = json.load(open(p('graft_prologues.json'), encoding='utf-8'))
    except (FileNotFoundError, ValueError):
        return {}
    out = {}
    for k, v in d.items():
        rva = str(k).lower()
        if isinstance(v, dict):
            out[rva] = {'bytes': v.get('bytes'), 'reloc_unsafe': bool(v.get('reloc_unsafe')),
                        'reason': v.get('reason', '')}
        else:
            out[rva] = {'bytes': int(v), 'reloc_unsafe': False, 'reason': ''}
    return out

# ---- vtable-swap enrichment (for the prelude's vtable/MethodInfo pointer-swap adapter) ---------------
# A swap-route (VTABLE/DEVIRT?) target is hooked under TXM by overwriting the declaring class's vtable
# slot (+ every subclass whose slot still holds the original methodPointer) with a trampoline - zero __text.
# The adapter needs three facts per target, which we resolve HERE (build time) from ffec-namemap-swap.json
# and bake into the manifest, so individual mod files stay standard cross-platform Frida JS and the prelude
# needs no runtime namemap:
#   idx  = typeDefIndex; s_TypeInfoTable[idx] is the declaring Il2CppClass*.
#   argc = C# param count; native vtable arity = argc + 2 (this + params + MethodInfo*).
#   passthrough = True when every arg + the return rides an integer/pointer (x) register, so an all-pointer
#     trampoline is ABI-identical to what Interceptor.attach already handed these mods on the iPad. False for
#     float/double params/returns (v-registers) or by-value struct returns (UniTask/UniTask<T>/FrameData,
#     x0:x1 or x8-sret): those need a typed trampoline, so the adapter SKIPS them under TXM (route stays
#     swap, so they still run on the non-TXM iPad). 49 of the 61 are passthrough-safe.
RE_FLOAT = re.compile(r'\b(float|double|single)\b', re.I)
RE_STRUCT_RET = re.compile(r'^\s*(UniTask|FrameData)\b')
def _passthrough(ret, params):
    if RE_STRUCT_RET.match(ret or ''):
        return False
    for t in [ret or ''] + list(params or []):
        if RE_FLOAT.search(t):
            return False
    return True

# Native ABI type for one C# type, for the prelude's TYPED vtable trampoline (non-passthrough swap targets).
# Non-float/non-double stay 'pointer' exactly as the passthrough trampoline treats them (int/enum/ref ride
# x-registers, so pointer-width pass-through is ABI-identical); only float/double need the v-register type.
# Small ints map to 'int' to match the mods' own callback declarations (e.g. GetCellSize's int dataIndex).
_INT32 = {'int', 'int32', 'uint', 'uint32', 'short', 'int16', 'ushort', 'uint16', 'sbyte', 'byte', 'char'}
_INT64 = {'long', 'int64', 'ulong', 'uint64'}
def _nattype(t):
    low = (t or '').strip().lower()
    if 'double' in low:
        return 'double'
    if re.search(r'\b(float|single)\b', low):
        return 'float'
    base = (low.split()[0] if low else '').rsplit('.', 1)[-1]   # drop param name/default + namespace
    if base in ('bool', 'boolean'):
        return 'bool'
    if base in _INT32:
        return 'int'
    if base in _INT64:
        return 'int64'
    return 'pointer'
def _natsig(ret, params):
    # A flat native signature {ret, args} the prelude can hand NativeCallback/NativeFunction. Returns None for
    # by-value struct returns (UniTask/UniTask<T>/FrameData -> x0:x1 or x8-sret): not expressible flat, stays skip.
    ret = (ret or '').strip()
    if RE_STRUCT_RET.match(ret):
        return None
    r = 'void' if ret.lower() in ('', 'void', 'system.void') else _nattype(ret)
    args = ['pointer'] + [_nattype(p) for p in (params or [])] + ['pointer']   # this + params + MethodInfo*
    return {'ret': r, 'args': args}

def load_swap_namemap():
    try:
        m = json.load(open(p('ffec-namemap-swap.json'), encoding='utf-8'))
    except (FileNotFoundError, ValueError):
        return {}
    out = {}
    for cls, info in m.items():
        idx = info.get('idx')
        for meth, ovs in (info.get('methods') or {}).items():
            for o in (ovs or []):
                try:
                    rva = '0x' + format(int(o['rva']), 'x')
                except (KeyError, ValueError, TypeError):
                    continue
                out[rva] = {'idx': idx, 'argc': o.get('argc'),
                            'passthrough': _passthrough(o.get('ret'), o.get('params')),
                            'natsig': _natsig(o.get('ret'), o.get('params'))}
    return out

def main():
    harvest_path = cold_path = None
    av = sys.argv[1:]
    if '--harvest' in av:
        i = av.index('--harvest'); harvest_path = av[i + 1] if i + 1 < len(av) else None
    if '--cold' in av:
        i = av.index('--cold'); cold_path = av[i + 1] if i + 1 < len(av) else None
    cold_rvas = parse_cold(cold_path) if cold_path else set()
    prologues = load_prologues()
    audit = load_audit()
    swap_meta = load_swap_namemap()   # rva -> {idx, argc, passthrough} for the vtable adapter
    # simple class names the audit knows about -> for inferring the owner of a runtime-harvested RVA whose
    # static literal the scanner never saw (ffecR/bridge name-resolved hooks). Only distinctive class names.
    audit_classes = {c for c in (simple_class(a.get('method')) for a in audit.values()) if c and len(c) >= 6}
    class_mods = collections.defaultdict(set)   # simple class name -> mods whose source references it
    rvas = {}          # rva -> {mods:set, ops:set, category, slot, method, route, source}
    mods = {}          # mod -> {shipped, delayed, delay_ms, signals, rvas:set, ops:Counter}
    for fn in sorted(os.listdir(HERE)):
        if not (fn.startswith('ffec-') and fn.endswith('-logic.js')):
            continue
        mod = fn[:-3]
        text = open(p(fn), encoding='utf-8', errors='replace').read()
        # index which audit class names this mod's source references (whole word) for inferred attribution
        for cls in audit_classes:
            if re.search(r'\b' + re.escape(cls) + r'\b', text):
                class_mods[cls].add(mod)
        aliases = set(RE_BASEALIAS.findall(text)) | {'base', 'B', 'UFB'}
        calls = rva_calls(text, aliases)
        # array/loop hooks: attribute any audit-known RVA literal not already caught inline
        inline_rvas = {rva for _, rva in calls}
        for rva in audit_rvas_in(text, audit):
            if rva not in inline_rvas:
                calls.append(('array', rva))
        # delayed start? strong signals only
        big = [int(m) for m in RE_BIGTIMEOUT.findall(text)]
        big_delay = [x for x in big if x >= DELAY_MS]
        addr_wait = bool(RE_ADDR_WAIT.search(text))
        pump = bool(RE_PUMP.search(text))
        delayed = bool(big_delay) or addr_wait
        signals = []
        if big_delay:
            signals.append('setTimeout>=%dms(%d)' % (DELAY_MS, max(big_delay)))
        if addr_wait:
            signals.append('addressables-wait')
        mrec = mods[mod] = {
            'shipped': mod in SHIPPED,
            'delayed': delayed,
            'uses_pump': pump,
            'delay_ms': max(big) if big else 0,
            'signals': signals,
            'rvas': set(),
            'ops': collections.Counter(),
        }
        for op, rva in calls:
            mrec['rvas'].add(rva); mrec['ops'][op] += 1
            rr = rvas.get(rva)
            if rr is None:
                a = audit.get(rva, {})
                cat = a.get('category', 'UNRESOLVED')
                rr = rvas[rva] = {
                    'mods': set(), 'ops': set(),
                    'category': cat, 'slot': a.get('slot'),
                    'method': a.get('method'), 'route': route_for(cat), 'source': 'static',
                }
            rr['mods'].add(mod); rr['ops'].add(op)

    # ---- absorb runtime-harvested RVAs (ffecR/bridge name-resolved; static scan can't see them) ----
    harvested = 0
    if harvest_path:
        for rva, ops in parse_harvest(harvest_path).items():
            if rva in rvas:
                rvas[rva]['ops'] |= {o for o in ops if o != 'runtime'}
                continue
            a = audit.get(rva, {})
            cat = a.get('category', 'UNRESOLVED')
            rvas[rva] = {
                'mods': set(), 'ops': set(ops),
                'category': cat, 'slot': a.get('slot'),
                'method': a.get('method'), 'route': route_for(cat), 'source': 'runtime',
            }
            harvested += 1

    # ---- infer the owner of any RVA with no static literal (runtime-harvested) from its C# class. The
    # runtime guard mis-labels these as __ffecMod (the last lazy mod); resolving class -> mod-source fixes it.
    inferred = 0
    for rva, r in rvas.items():
        if r['mods']:
            continue
        owners = class_mods.get(simple_class(r.get('method')))
        if owners:
            r['mods'] = set(owners); r['attribution'] = 'inferred'
            for mod in owners:
                mods[mod]['rvas'].add(rva)
            inferred += 1

    # ---- A18/TXM build-time routing flags: cold_home + short_prologue + reloc_unsafe ----
    cold_cnt = short_cnt = unsafe_cnt = 0
    for rva, r in rvas.items():
        cls = simple_class(r.get('method'))
        delayed_owner = any(mods[m]['delayed'] for m in r['mods'])   # fps/homemusic/homewisp: cold by construction
        r['cold_home'] = r['route'] == 'graft' and (cls not in WARM_MENU_CLASSES) and bool(
            (cls in HOME_COLD_CLASSES) or (rva in cold_rvas) or delayed_owner)
        if r['cold_home']:
            cold_cnt += 1
        pro = prologues.get(rva) or {}
        nbytes = pro.get('bytes')
        r['short_prologue'] = (nbytes is not None and nbytes < SHORT_PROLOGUE)
        # reloc_unsafe: a PC-relative branch/address in the displaced prologue; gum-graft bakes its far target
        # as a bare-RVA literal in the (un-rebased) island -> runtime jump to an unmapped address -> SIGSEGV.
        # Confirmed on device 12-03 (SingleTapButton::SetEnabled cbz -> 0x8f2a64). Reroute off graft, like short.
        r['reloc_unsafe'] = bool(pro.get('reloc_unsafe'))
        r['reloc_reason'] = pro.get('reason', '')
        if (r['short_prologue'] or r['reloc_unsafe']) and r['route'] == 'graft':
            if r['short_prologue']:
                short_cnt += 1
            if r['reloc_unsafe']:
                unsafe_cnt += 1
            # can't safely gum-graft: virtual -> vtable/MethodInfo swap, else -> runtime guard skip
            r['route'] = 'swap' if r['category'] in ('VTABLE', 'DEVIRT?', 'DEVIRT') else 'skip'

    # ---- serialize ----
    def ser_rva(rva, r):
        delayed_owners = sorted(m for m in r['mods'] if mods[m]['delayed'])
        d = {
            'rva': rva,
            'mods': sorted(r['mods']),
            'ops': sorted(r['ops']),
            'category': r['category'],
            'slot': r['slot'],
            'method': r['method'],
            'route': r['route'],
            'source': r.get('source', 'static'),
            'attribution': r.get('attribution', 'static' if r['mods'] else 'none'),
            'cold_home': r['cold_home'],        # graft on M1 iPad, guard-SKIP under TXM (A18 cold-page kill)
            'short_prologue': r['short_prologue'],
            'reloc_unsafe': r['reloc_unsafe'],  # PC-relative in displaced prologue -> gum-graft bakes bare RVA
            'reloc_reason': r['reloc_reason'],
            'delayed_mods': delayed_owners,   # the graft-collision suspects
        }
        # vtable-adapter facts for swap targets (idx/argc/passthrough from ffec-namemap-swap.json). The
        # prelude reads these to swap the declaring class's vtable slot; passthrough=False -> adapter skips
        # under TXM (needs a typed trampoline), None -> namemap didn't cover it (treated as not-passthrough).
        if r['route'] == 'swap':
            sm = swap_meta.get(rva)
            d['idx'] = sm['idx'] if sm else None
            d['argc'] = sm['argc'] if sm else None
            d['passthrough'] = bool(sm['passthrough']) if sm else None
            # typed-trampoline signature for non-passthrough swaps the prelude CAN now hook (float/int/pointer);
            # absent for struct returns (still skip under TXM). Harmless on passthrough rows (fast path wins).
            ns = sm.get('natsig') if sm else None
            if ns:
                d['natsig'] = ns
        return d
    rva_out = {rva: ser_rva(rva, r) for rva, r in sorted(rvas.items())}
    mod_out = {}
    for mod, m in sorted(mods.items()):
        mod_out[mod] = {
            'shipped': m['shipped'],
            'delayed': m['delayed'],
            'uses_pump': m['uses_pump'],
            'delay_ms': m['delay_ms'],
            'signals': m['signals'],
            'ops': dict(m['ops']),
            'rvas': sorted(m['rvas']),
            # routes this mod touches, so a delayed mod's graft targets jump out
            'routes': dict(collections.Counter(rvas[x]['route'] for x in m['rvas'])),
        }
    counts = collections.Counter(r['route'] for r in rvas.values())
    cat_counts = collections.Counter(r['category'] for r in rvas.values())
    # delayed mods that own at least one graftable (route==graft) target = the prime colliders
    colliders = {}
    for rva, r in rvas.items():
        if r['route'] in ('graft', 'swap'):
            for mod in r['mods']:
                if mods[mod]['delayed']:
                    colliders.setdefault(mod, {'graft': [], 'swap': []})
                    if r['route'] == 'graft':
                        colliders[mod]['graft'].append(rva)
                    else:
                        colliders[mod]['swap'].append(rva)

    manifest = {
        'meta': {
            'generated': datetime.datetime.now().isoformat(timespec='seconds'),
            'note': 'build-time hook classifier; route graft=gum-graft prologue, swap=vtable/MethodInfo swap, skip=runtime guard logs+skips under TXM',
            'rva_count': len(rvas), 'mod_count': len(mods),
            'route_counts': dict(counts), 'category_counts': dict(cat_counts),
            'delay_ms_threshold': DELAY_MS,
        },
        'colliders': {m: {'graft': sorted(v['graft']), 'swap': sorted(v['swap'])} for m, v in sorted(colliders.items())},
        'rvas': rva_out,
        'mods': mod_out,
    }
    outp = p('graft_manifest.json')
    json.dump(manifest, open(outp, 'w', encoding='utf-8'), indent=1)
    # route==graft target lists for the builder:
    #   graft_targets_all.txt - every route==graft RVA (164; the M1-iPad-only set, grafts cold pages too)
    #   graft_targets_ipa.txt - graft MINUS cold_home: the set safe to gum-graft into the SHIPPING IPA so it
    #                           survives Home on BOTH the M1 iPad and the A18 iPhone (cold_home stays ungrafted
    #                           -> runtime guard skips it under TXM, runs it on the iPad). This is the list the
    #                           build should feed to gum-graft.
    os.makedirs(p('subsets'), exist_ok=True)
    graft_list = sorted(rva for rva, r in rvas.items() if r['route'] == 'graft')
    graft_ipa = sorted(rva for rva, r in rvas.items() if r['route'] == 'graft' and not r['cold_home'])
    open(p('subsets', 'graft_targets_all.txt'), 'w').write('\n'.join(graft_list) + '\n')
    open(p('subsets', 'graft_targets_ipa.txt'), 'w').write('\n'.join(graft_ipa) + '\n')

    # ---- report ----
    print('[+] graft_manifest.json: %d RVAs (%d from runtime harvest), %d mods' % (len(rvas), harvested, len(mods)))
    print('    routes:', dict(counts), '| categories:', dict(cat_counts))
    src_counts = collections.Counter(r.get('source', 'static') for r in rvas.values())
    print('    sources:', dict(src_counts), '| inferred owners for %d runtime RVAs' % inferred)
    unattr = [rva for rva, r in rvas.items() if not r['mods']]
    print('    still unattributed: %d' % len(unattr))
    # A18/TXM build-time flags
    print('\n[!] A18/TXM: %d cold_home graft RVAs (safe on M1 iPad, guard-SKIPPED under TXM):' % cold_cnt)
    cold_by = collections.defaultdict(list)
    for rva, r in rvas.items():
        if r['cold_home']:
            for m in (r['mods'] or ['(unattributed)']):
                cold_by[m].append(rva)
    for m in sorted(cold_by, key=lambda m: -len(cold_by[m])):
        print('    %-28s %d  [%s]' % (m, len(cold_by[m]), ' '.join(sorted(cold_by[m]))))
    if prologues:
        print('    short prologues (<%d bytes, rerouted off graft): %d' % (SHORT_PROLOGUE, short_cnt))
        print('    reloc-unsafe prologues (PC-relative in displaced bytes, rerouted off graft): %d' % unsafe_cnt)
        for rva, r in sorted(rvas.items()):
            if r.get('reloc_unsafe'):
                print('        unsafe %-10s -> %-5s  %s  [%s]' % (
                    rva, r['route'], (r.get('method') or '')[:48], r['reloc_reason']))
    else:
        print('    short-prologue/reloc flags: prologue data unavailable (run gen_graft_prologues.py first)')
    print('    graft_targets_all.txt: %d route==graft RVAs (iPad-only; grafts cold pages)' % len(graft_list))
    print('    graft_targets_ipa.txt: %d RVAs (graft - cold_home; survives Home on iPad + A18) <- feed to gum-graft' % len(graft_ipa))
    # vtable-adapter readiness (swap route)
    swap_rvas = [r for r in rvas.values() if r['route'] == 'swap']
    sw_ready = sum(1 for rva, r in rvas.items() if r['route'] == 'swap' and swap_meta.get(rva) and swap_meta[rva]['passthrough'])
    sw_natsig = sum(1 for rva, r in rvas.items() if r['route'] == 'swap' and swap_meta.get(rva) and not swap_meta[rva]['passthrough'] and swap_meta[rva].get('natsig'))
    sw_struct = sum(1 for rva, r in rvas.items() if r['route'] == 'swap' and swap_meta.get(rva) and not swap_meta[rva]['passthrough'] and not swap_meta[rva].get('natsig'))
    sw_nomap = sum(1 for rva, r in rvas.items() if r['route'] == 'swap' and not swap_meta.get(rva))
    print('\n[*] vtable adapter: %d swap RVAs -> %d passthrough-ready + %d typed-trampoline (natsig) = %d hooked under TXM; %d struct-return (skip under TXM, run on iPad), %d missing from namemap' % (
        len(swap_rvas), sw_ready, sw_natsig, sw_ready + sw_natsig, sw_struct, sw_nomap))
    print('\n[*] DELAYED mods owning graftable/swap targets (prime graft colliders):')
    for mod in sorted(colliders, key=lambda m: -(len(colliders[m]['graft']) + len(colliders[m]['swap']))):
        c = colliders[mod]
        ship = '' if mods[mod]['shipped'] else ' (unshipped)'
        print('    %-28s graft=%-2d swap=%-2d  [%s]%s' % (
            mod, len(c['graft']), len(c['swap']), ','.join(mods[mod]['signals']) or 'delayed', ship))
        if c['graft']:
            print('        graft rvas:', ' '.join(c['graft'][:12]) + (' ...' if len(c['graft']) > 12 else ''))

if __name__ == '__main__':
    main()
