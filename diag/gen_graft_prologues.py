#!/usr/bin/env py.exe -I
# gen_graft_prologues.py - measure each graft target's prologue length in UnityFramework and emit
# diag/graft_prologues.json {rva: byte_count}. gen_graft_manifest.py reads it to set short_prologue:
# a function whose first basic block is < SHORT_PROLOGUE (12) bytes can't host the gum-graft +32768
# island (too few displaceable prologue bytes) - those reroute off graft (virtual->swap, else skip).
#
# arm64 is fixed 4-byte instructions, so "prologue length" = bytes from the function entry until the
# first terminator (ret / br / unconditional b), capped at CAP. We disassemble the pristine binary with
# capstone; a target that doesn't decode (bad RVA) is reported as 0 (treated as short -> rerouted).
#
# Usage:  py.exe -I diag/gen_graft_prologues.py            (measures every route==graft RVA in the manifest)
#         py.exe -I diag/gen_graft_prologues.py <rva ...>  (measure specific RVAs)
import json, os, sys
import lief
from capstone import Cs, CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN

HERE = os.path.dirname(os.path.abspath(__file__))
def p(*a): return os.path.join(HERE, *a)
BIN = p('out', 'UnityFramework-pristine')
CAP = 20            # stop once we've covered comfortably more than the island needs
WINDOW = 64         # max bytes to disassemble looking for a terminator

# ---- reloc-safety screen (12-03, device-confirmed crash) --------------------------------------------
# gum-graft overwrites the function entry with a stub that branches to the +32768 island and DISPLACES the
# instructions it overwrote into that island. A near island is reachable with a single `b` (4 bytes -> 1
# instruction displaced); every island here lives in the appended segment >128 MB away, so the stub is
# `adrp x16,#page ; add x16,x16,#off ; br x16` = 12 bytes -> the FIRST 3 INSTRUCTIONS are displaced.
# gum-graft relocates the branch-BACK PC-relative (correct), but it materializes a displaced instruction's
# far TARGET (a cbz/b/bl/adr/adrp/ldr-literal that reaches outside the island) as an ABSOLUTE literal baked
# at link base 0 (the RVA). The island sits in __TEXT, which chained-fixups never rebase, so at runtime
# (base 0x1....) that literal still points at the bare RVA -> `ret x16`/branch jumps to an unmapped low
# address -> EXC_BAD_ACCESS. SingleTapButton::SetEnabled's `cbz w2,#0x8f2a64` at +4 crashed the iPad at Home.
# So: any PC-relative control-flow / address-gen instruction within the DISPLACED prologue makes the graft
# reloc-unsafe. We screen the first DISPLACED bytes and flag reloc_unsafe; the manifest reroutes those off
# graft (virtual -> swap, else skip) exactly like a short prologue.
DISPLACED = 12       # bytes gum-graft displaces for a far island (adrp/add/br stub) = 3 arm64 instructions
PCREL_MN = {'adr', 'adrp', 'b', 'bl', 'cbz', 'cbnz', 'tbz', 'tbnz'}  # + any 'b.<cond>'

def _reloc_unsafe(md, va, data):
    # True (+ reason) if a PC-relative branch / address / literal-load lands inside the displaced region.
    for ins in md.disasm(data[:DISPLACED], va):
        if (ins.address - va) >= DISPLACED:
            break
        mn = ins.mnemonic
        is_pcrel = mn in PCREL_MN or mn.startswith('b.')
        is_lit = mn in ('ldr', 'ldrsw') and '#0x' in ins.op_str and '[' not in ins.op_str
        if is_pcrel or is_lit:
            return True, '+%x %s %s' % (ins.address - va, mn, ins.op_str)
    return False, ''

def targets():
    if len(sys.argv) > 1:
        return [a.lower() if a.lower().startswith('0x') else '0x' + a.lower() for a in sys.argv[1:]]
    man = json.load(open(p('graft_manifest.json'), encoding='utf-8'))
    return sorted(r for r, v in man['rvas'].items() if v.get('route') == 'graft')

def is_terminator(mn):
    # unconditional control-flow that ends the entry basic block
    return mn in ('ret', 'br', 'braa', 'brab', 'b', 'brk')

def main():
    if not os.path.exists(BIN):
        raise SystemExit('missing pristine binary: ' + BIN)
    binf = lief.parse(BIN)
    base = binf.imagebase
    md = Cs(CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN)
    out = {}
    tg = targets()
    for rva in tg:
        try:
            va = base + int(rva, 16)
            data = bytes(binf.get_content_from_virtual_address(va, WINDOW))
        except Exception:
            out[rva] = {'bytes': 0, 'reloc_unsafe': False, 'reason': 'bad rva (no content)'}
            continue
        n = 0
        for insn in md.disasm(data, va):
            n += insn.size
            if is_terminator(insn.mnemonic) or n >= CAP:
                break
        unsafe, reason = _reloc_unsafe(md, va, data)
        out[rva] = {'bytes': n, 'reloc_unsafe': unsafe, 'reason': reason}
    json.dump(out, open(p('graft_prologues.json'), 'w', encoding='utf-8'), indent=0)
    short = sorted(r for r, v in out.items() if v['bytes'] < 12)
    unsafe = sorted(r for r, v in out.items() if v['reloc_unsafe'])
    print('[+] graft_prologues.json: measured %d graft targets' % len(out))
    print('    SHORT (<12 bytes, reroute off graft): %d' % len(short))
    for r in short:
        print('        short %-10s %d bytes' % (r, out[r]['bytes']))
    print('    RELOC-UNSAFE (PC-relative in first %d displaced bytes, reroute off graft): %d' % (DISPLACED, len(unsafe)))
    for r in unsafe:
        print('        unsafe %-10s %s' % (r, out[r]['reason']))

if __name__ == '__main__':
    main()
