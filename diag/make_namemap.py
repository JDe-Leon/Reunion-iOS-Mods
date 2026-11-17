#!/usr/bin/env python3
"""Offline name-map generator for the FF7EC iOS name-based adapter.
Parses Il2CppDumper's dump.cs -> JSON: full-class-name -> { idx, methods{name:[{rva,argc,ret,params}]}, fields{name:{off,type}} }.
RVA/offsets are decimal ints (hex isn't valid JSON). Methods with RVA -1 (no body / not callable) are skipped.
Usage: python -I make_namemap.py <dump.cs> <out.json>
"""
import sys, re, json

DUMP, OUT = sys.argv[1], sys.argv[2]

MODS = r'(?:public|private|internal|protected|static|virtual|override|sealed|abstract|readonly|extern|unsafe|new|async|partial|const|volatile|explicit|implicit)'
# class line: "...(class|struct|enum|interface) NAME[ : base] // TypeDefIndex: N"
RE_CLASS = re.compile(r'\b(?:class|struct|enum|interface)\s+(.+?)\s*//\s*TypeDefIndex:\s*(\d+)\s*$')
RE_NS = re.compile(r'^//\s*Namespace:\s*(.*)$')
RE_RVA = re.compile(r'^\s*//\s*RVA:\s*(0x[0-9A-Fa-f]+|-1)\b')
RE_FIELD = re.compile(r'^\s*(?:\[[^\]]*\]\s*)*(?:' + MODS + r'\s+)*(.+?)\s+([A-Za-z_]\w*)\s*;\s*//\s*(0x[0-9A-Fa-f]+)\s*$')
RE_MODS_LEAD = re.compile(r'^(?:' + MODS + r'\s+)+')


def strip_base(decl):
    # NAME possibly "Outer.Inner", "Gen<T, U>"; drop a trailing " : base, iface" (colon at bracket depth 0)
    depth = 0
    for i, c in enumerate(decl):
        if c in '<([':
            depth += 1
        elif c in '>)]':
            depth -= 1
        elif c == ':' and depth == 0:
            return decl[:i].strip()
    return decl.strip()


def split_top(s):
    # split on top-level commas (ignore commas inside <> () [])
    out, depth, cur = [], 0, ''
    for c in s:
        if c in '<([':
            depth += 1; cur += c
        elif c in '>)]':
            depth -= 1; cur += c
        elif c == ',' and depth == 0:
            out.append(cur.strip()); cur = ''
        else:
            cur += c
    if cur.strip():
        out.append(cur.strip())
    return out


def parse_sig(sig):
    # sig = "RET NAME(PARAMS)" (modifiers already present); return (name, ret, [param_types]) or None
    # find the '(' that opens the param list at bracket depth 0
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
    before = RE_MODS_LEAD.sub('', sig[:paren].strip()).strip()
    toks = before.split()
    if not toks:
        return None
    name = toks[-1]
    ret = ' '.join(toks[:-1]) if len(toks) > 1 else 'void'
    # param list up to the matching ')'
    depth, close = 0, len(sig)
    for i in range(paren, len(sig)):
        c = sig[i]
        if c in '<([':
            depth += 1
        elif c in '>)]':
            depth -= 1
            if depth == 0:
                close = i; break
    params_s = sig[paren + 1:close].strip()
    ptypes = []
    if params_s:
        for p in split_top(params_s):
            p = re.sub(r'^(?:ref|out|in|params)\s+', '', p).strip()
            pt = p.split()
            ptypes.append(' '.join(pt[:-1]) if len(pt) > 1 else p)
    return name, ret, ptypes


def main():
    classes = {}
    ns = ''
    cur = None            # current class dict
    pending_rva = None    # rva int from the preceding // RVA line (None, or -1 means skip)
    n_cls = n_meth = n_fld = 0
    with open(DUMP, 'r', encoding='utf-8', errors='replace') as f:
        for line in f:
            s = line.rstrip('\n')
            m = RE_NS.match(s)
            if m:
                ns = m.group(1).strip(); continue
            m = RE_CLASS.search(s)
            if m and ('class ' in s or 'struct ' in s or 'enum ' in s or 'interface ' in s):
                name = strip_base(m.group(1))
                full = (ns + '.' + name) if ns else name
                cur = classes.setdefault(full, {'idx': int(m.group(2)), 'methods': {}, 'fields': {}})
                pending_rva = None
                n_cls += 1
                continue
            if cur is None:
                continue
            m = RE_RVA.match(s)
            if m:
                pending_rva = -1 if m.group(1) == '-1' else int(m.group(1), 16)
                continue
            # a signature line follows a // RVA line and ends with "{ }"
            if pending_rva is not None and s.rstrip().endswith('{ }'):
                body = s.rstrip()[:-3].rstrip()
                if pending_rva != -1:
                    sg = parse_sig(body)
                    if sg:
                        nm, ret, ptypes = sg
                        cur['methods'].setdefault(nm, []).append(
                            {'rva': pending_rva, 'argc': len(ptypes), 'ret': ret, 'params': ptypes})
                        n_meth += 1
                pending_rva = None
                continue
            pending_rva = None
            m = RE_FIELD.match(s)
            if m:
                cur['fields'][m.group(2)] = {'off': int(m.group(3), 16), 'type': m.group(1).strip()}
                n_fld += 1
    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump(classes, f, separators=(',', ':'))
    print('classes=%d methods=%d fields=%d -> %s' % (n_cls, n_meth, n_fld, OUT))


if __name__ == '__main__':
    main()
