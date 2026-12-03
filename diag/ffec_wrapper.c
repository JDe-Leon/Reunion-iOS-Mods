/* ffec_wrapper.c -- the combo4+gadget architecture. THIS is libffecmods.dylib (the injected dylib).
 * It runs combo4's PROVEN thread-suspend (defend) to park the ~32s integrity monitor BEFORE it scans,
 * blocks the boot exit (interpose) as a safety, then dlopens the Frida gadget
 * (Frameworks/FridaGadget.dylib) for the mods -- so the monitor is already suspended and never detects
 * the gadget. Uses PATCH2 UnityFramework (NOPs boot it; the suspended monitor never checks them).
 * NO HW-BP, NO Mach exception ports, NO signal handlers -> nothing to clash with StikDebug's debugger.
 * Log -> <sandbox>/Documents/ffwrap.log. This is the SHIP wrapper; ffec_wrapper_resume.c is the same
 * code plus live resume-control exports for dev.
 *
 * CROSS-DEVICE WORK (2026-12-01):
 *  - ufrel(): 32-bit (a-g_uf)&0xFFFFFFFF mask REMOVED. On a device whose ASLR puts a system library far
 *    from / below UnityFramework, that mask WRAPPED a far address down into the kill band -> froze a
 *    system thread -> crash on "other" devices (the iPad worked by layout luck). Now: strip arm64e PAC,
 *    reject below-base, accept only true UF-span offsets. Can only REMOVE false band hits, never a real one.
 *  - defend(): FREEZE-ON-SIGHT, armed by a cross-device EVENT GATE instead of a fixed wall-clock guess.
 *    Arms when the app UI goes active AND il2cpp's s_TypeInfoTable (UF+0xc2924e8) is populated, +500ms
 *    settle -- the device's real boot-done -- else falls back to the proven boot-safe 12s floor. Once armed
 *    we suspend every known band candidate on sight, parked OR active (the active kill-loop monitor at
 *    +0xac6eff0 never parks; park-gating it let it fire the title kill on fast devices iPhone16PM/iOS 27.2).
 *    Arming before boot completes deadlocks boot (an earlier self-clocking build armed ~3.3s and the
 *    iPhone16PM died ~+4s); the event gate and 12s fallback both keep it strictly post-boot. named/spare
 *    carve-outs unchanged; NO hard freeze cap (freeze all 2-3 monitors).
 *  - gadget_loader(): logs csops(CS_DEBUGGED) so a failing device's log shows whether it had StikDebug JIT.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <stdatomic.h>
#include <dlfcn.h>
#include <execinfo.h>
#include <pthread.h>
#include <unistd.h>
#include <fcntl.h>
#include <time.h>
#include <sys/types.h>
#include <mach/mach.h>
#include <mach/thread_act.h>
#include <mach/thread_info.h>
#include <mach/arm/thread_status.h>
#include <mach-o/dyld.h>
#include <mach-o/loader.h>
#include <mach-o/nlist.h>
#include <sys/sysctl.h>
#include <sys/mman.h>
#include <libkern/OSCacheControl.h>
#include <objc/runtime.h>
#include <objc/message.h>

#define BAND_LO          0x0aaf0000ULL
#define BAND_HI          0x0ac80000ULL
/* ---- Cross-device event-driven boot gate (replaces the fixed 12s/14s wall-clock guesses) ----
 * Arm when the app's UI goes active AND il2cpp's s_TypeInfoTable is populated (metadata init done),
 * then settle POST_BOOT_GRACE_MS. If those events never fire (unknown device), fall back to the PROVEN
 * boot-safe 12s floor. This adapts the arm time to each device instead of guessing it. */
#define TYPEINFO_TABLE_RVA  0xc2924e8ULL  /* UF+this = s_TypeInfoTable ptr; null during boot, non-null post-init */
#define FALLBACK_ARM_MS     12000.0       /* arm here if UI/metadata events never fire -- proven boot-safe floor */
#define POST_BOOT_GRACE_MS  500.0         /* settle after UI+metadata ready before arming */
#define POST_BOOT_BAND_MS   3000.0        /* keep logging new band candidates until this long after boot-done */
#define SETTLE_KILL_MS      500.0         /* release the gadget once no new freeze for this long */
#define POST_GADGET_SCAN_MS 3000.0        /* keep scanning this long after gadget load to catch stragglers */
#define KILL_GUARD_MS       40000.0       /* keep the FAST scan open until here regardless of gadget load: the active
                                           * kill-loop monitor respawns with a fresh tid AFTER the gadget loads (~16s)
                                           * and fires its integrity kill ~33s, so a scan window that closes 3s post-
                                           * gadget (~19s) never sees the respawn. Fast-scan through 40s so pc_in_band
                                           * freezes the respawned monitor on sight before it can kill. 40<45s backstop. */
#define FORCE_FREEZE_MS     16000.0       /* gadget-load gate backstop */
#define GADGET_PATH      "@executable_path/Frameworks/FridaGadget.dylib"
#define STRIP_PAC(p)     ((uint64_t)(p) & 0x0000007fffffffffULL)

static char g_log[1200];
static char g_ffdir[1200];
static pthread_mutex_t g_lk = PTHREAD_MUTEX_INITIALIZER;
static void set_paths(void){ const char*h=getenv("HOME"); const char*b=(h&&*h)?h:"/tmp";
 snprintf(g_log,sizeof g_log,"%s/Documents/ffwrap.log",b);
 snprintf(g_ffdir,sizeof g_ffdir,"%s/Documents/ffec",b); }
/* A/B sentinels (create/remove in Documents/ffec, no reinstall): "no-killguard" reverts the fast scan to
 * close ~3s after gadget load (quiet during the gadget JIT brk handshake); "no-pcband" disables the
 * PC-in-band freeze (known-tid only). Read once at init. */
static int sentinel(const char*name){ char p[1320]; snprintf(p,sizeof p,"%s/%s",g_ffdir,name); return access(p,F_OK)==0; }
static int g_no_killguard=0, g_no_pcband=0;
static void wstr(const char *s){ pthread_mutex_lock(&g_lk);
 int fd=open(g_log,O_WRONLY|O_APPEND|O_CREAT,0644); if(fd>=0){ (void)!write(fd,s,strlen(s)); close(fd);} pthread_mutex_unlock(&g_lk); }
static double now_ms(void){ struct timespec t; clock_gettime(CLOCK_MONOTONIC,&t); return t.tv_sec*1000.0 + t.tv_nsec/1e6; }

static uint64_t g_uf=0, g_main_tid=0; static double g_start=0;

/* __DATA segment bounds of UnityFramework (filled by resolve_uf) -- so the s_TypeInfoTable read is
 * bounds-checked before we ever dereference it (the RVA could be stale on a future game build). */
#define MAX_DATA_SEGS 8
static struct { uint64_t lo, hi; } g_data_segs[MAX_DATA_SEGS];
static int g_ndata_segs = 0;
/* UI-active observers (retained to globals so the autoreleased tokens survive -- MRC: the dylib is -lobjc). */
static id g_obs_active = (id)0, g_obs_key = (id)0;
static atomic_int g_ui_active = 0;      /* set once by the NSNotificationCenter block on the main queue */
static atomic_int g_gadget_loaded = 0;  /* set by gadget_loader after dlopen */
static double g_gadget_loaded_ms = 0.0;

/* ---- loader-thread backtrace-on-hang (TXM diagnostic) ----
 * If dlopen never returns (TXM stalls Frida's exec pages), defend() dumps the loader thread's stack ONCE
 * so ffwrap.log shows where it's stuck, with NO debugger. iOS rarely writes an .ips for a non-main-thread
 * hang, so this is our own source. Symbolized against a pre-captured image snapshot (NOT dladdr: the loader
 * thread holds the dyld loader lock while hung, so a dladdr here would deadlock). Stack read via
 * vm_read_overwrite (bounded, returns an error instead of faulting on a bad fp). Never fires on the iPad
 * (dlopen returns in ~1s -> g_gadget_loaded set long before the 8s threshold). */
static volatile mach_port_t g_loader_port = 0;   /* loader thread port (self), set in gadget_loader before dlopen */
static volatile double g_loader_dlopen_ms = 0.0; /* when the dlopen attempt began */
static int g_loaderhang_dumped = 0;              /* one-shot guard */

#define MAX_IMGS 320
static struct { uint64_t lo, hi; char name[48]; } g_imgs[MAX_IMGS];
static int g_nimgs = 0;
/* TXM JIT-bridge diagnostic counters (declared early so defend()'s [alive] line can print them). c_* = total
 * calls to each hooked VM fn; g_prep = brk prepares issued; g_skip = prepare calls skipped by the fresh guard. */
static atomic_int g_prep=0, g_skip=0, g_remap=0;
static atomic_int c_mvp=0, c_vp=0, c_mp=0, c_mvr=0, c_vr=0, c_mva=0, c_va=0, c_mm=0;
/* Snapshot loaded images (basename + __TEXT span) ONCE, early, so the hang dump can symbolize without any
 * dyld call. Covers libsystem/Foundation/UIKit/UF (the frames that reveal blocked-on-what); a gum frame in
 * an image not yet registered falls through to a raw address. */
static void snapshot_images(void){
 if(g_nimgs) return; uint32_t c=_dyld_image_count();
 for(uint32_t i=0;i<c && g_nimgs<MAX_IMGS;i++){
  const struct mach_header_64 *mh=(const struct mach_header_64*)_dyld_get_image_header(i);
  const char *n=_dyld_get_image_name(i); if(!mh||!n) continue;
  uint64_t base=(uint64_t)(uintptr_t)mh, textsz=0;
  const uint8_t *p=(const uint8_t*)mh+sizeof(struct mach_header_64);
  for(uint32_t lc=0; lc<mh->ncmds; lc++){ const struct load_command *cmd=(const struct load_command*)p;
   if(cmd->cmd==LC_SEGMENT_64){ const struct segment_command_64 *seg=(const struct segment_command_64*)cmd;
    if(strcmp(seg->segname,"__TEXT")==0){ textsz=seg->vmsize; } }
   p+=cmd->cmdsize; }
  if(textsz==0) textsz=0x1000;
  const char *bn=strrchr(n,'/'); bn=bn?bn+1:n;
  g_imgs[g_nimgs].lo=base; g_imgs[g_nimgs].hi=base+textsz;
  snprintf(g_imgs[g_nimgs].name,sizeof g_imgs[g_nimgs].name,"%s",bn);
  g_nimgs++;
 }
}
/* PAC strip for saved LRs (system dylibs are arm64e even when FF7EC is arm64). iOS user VA is 39-bit
 * (T0SZ=25), so PAC starts at bit 39 -> the project's 39-bit STRIP_PAC removes all of it while keeping the
 * full address (iOS user addresses all sit below 2^39). A wider mask would leave PAC bits in and misresolve. */
/* UF-relative first, then image snapshot, then raw. No locks, no dyld calls. */
static uint64_t ufrel(uint64_t a);  /* defined after resolve_uf below */
static void sym_addr(uint64_t a, char *out, int n){
 uint64_t s=STRIP_PAC(a); uint64_t uo=ufrel(a);
 if(uo!=~0ULL){ snprintf(out,n,"UF+0x%llx",(unsigned long long)uo); return; }
 for(int i=0;i<g_nimgs;i++){ if(s>=g_imgs[i].lo && s<g_imgs[i].hi){ snprintf(out,n,"%s+0x%llx",g_imgs[i].name,(unsigned long long)(s-g_imgs[i].lo)); return; } }
 snprintf(out,n,"0x%llx",(unsigned long long)s);
}
static uint64_t rd64(uint64_t addr, int *ok){ uint64_t v=0; vm_size_t got=0;
 if(vm_read_overwrite(mach_task_self(),(vm_address_t)addr,sizeof v,(vm_address_t)&v,&got)==KERN_SUCCESS && got==sizeof v){ *ok=1; return v; } *ok=0; return 0; }
static void dump_loader_backtrace(void){
 mach_port_t th=g_loader_port; if(th==0) return;
 /* run state read WITHOUT suspending (no lock needed) */
 struct thread_basic_info bi; mach_msg_type_number_t bc=THREAD_BASIC_INFO_COUNT; int rs=-1,cpu=-1;
 if(thread_info(th,THREAD_BASIC_INFO,(thread_info_t)&bi,&bc)==KERN_SUCCESS){ rs=bi.run_state; cpu=bi.cpu_usage; }

 /* ---- COLLECT-ONLY while suspended: no malloc / stdio / logging in this window (the suspended loader
  * thread may hold the malloc or stdio lock). Just thread_get_state + bounded vm_read_overwrite into a
  * stack array. Format and log happen AFTER thread_resume. ---- */
 uint64_t frames[32]; int nf=0; uint64_t pc=0,lr=0,fp=0,sp=0; int have_state=0;
 thread_suspend(th);
 arm_thread_state64_t st; mach_msg_type_number_t c=ARM_THREAD_STATE64_COUNT;
 if(thread_get_state(th,ARM_THREAD_STATE64,(thread_state_t)&st,&c)==KERN_SUCCESS){
  have_state=1;
  pc=(uint64_t)arm_thread_state64_get_pc(st); lr=(uint64_t)arm_thread_state64_get_lr(st);
  fp=(uint64_t)arm_thread_state64_get_fp(st); sp=(uint64_t)arm_thread_state64_get_sp(st);
  frames[nf++]=pc; frames[nf++]=lr;
  uint64_t cur=fp; int ok=1;
  for(int i=0;i<28 && cur && nf<32;i++){
   uint64_t nextfp=rd64(cur,&ok); if(!ok) break;
   uint64_t ret=rd64(cur+8,&ok); if(!ok) break;
   if(ret) frames[nf++]=ret;
   if(nextfp<=cur) break;  /* fp chain must ascend; stops loops/garbage */
   cur=nextfp;
  }
 }
 thread_resume(th);  /* RESUME before any formatting/logging */

 /* ---- now safe to format + log ---- */
 char b[256]; char s1[80];
 snprintf(b,sizeof b,"\n[loaderhang] %.1f dlopen not returned after %.1fs; run_state=%d cpu=%d/1000 (%s)\n",
  now_ms(),(now_ms()-g_loader_dlopen_ms)/1000.0,rs,cpu,
  rs==TH_STATE_RUNNING?"RUNNING/spinning":(rs==TH_STATE_WAITING?"WAITING/blocked":"other")); wstr(b);
 if(!have_state){ wstr("[loaderhang] thread_get_state failed; end\n"); return; }
 snprintf(b,sizeof b," fp=0x%llx sp=0x%llx frames=%d\n",(unsigned long long)fp,(unsigned long long)sp,nf); wstr(b);
 for(int i=0;i<nf;i++){ sym_addr(frames[i],s1,sizeof s1);
  if(i==0)      snprintf(b,sizeof b," #0 pc %s  (abs 0x%llx)\n",s1,(unsigned long long)STRIP_PAC(frames[i]));
  else if(i==1) snprintf(b,sizeof b," #1 lr %s\n",s1);
  else          snprintf(b,sizeof b," #%d %s\n",i,s1);
  wstr(b); }
 wstr("[loaderhang] end\n");
}

/* csops check for CS_DEBUGGED (0x10000000) to verify JIT before dlopen -- DIAGNOSTIC ONLY, never gates. */
#define CS_OPS_STATUS 0
#define CS_DEBUGGED   0x10000000U
extern int csops(pid_t pid, unsigned int ops, void *useraddr, size_t usersize);
static int is_jit_enabled(void){ uint32_t flags=0;
 if(csops(getpid(),CS_OPS_STATUS,&flags,sizeof flags)!=0) return -1;
 return (flags&CS_DEBUGGED)?1:0; }

static void resolve_uf(void){ if(g_uf) return; uint32_t c=_dyld_image_count();
 for(uint32_t i=0;i<c;i++){ const char*n=_dyld_get_image_name(i);
  if(n && strstr(n,"UnityFramework")){
   const struct mach_header_64 *mh=(const struct mach_header_64*)_dyld_get_image_header(i);
   g_uf=STRIP_PAC((uintptr_t)mh);
   intptr_t slide=_dyld_get_image_vmaddr_slide(i);
   const uint8_t *p=(const uint8_t*)mh + sizeof(struct mach_header_64);
   for(uint32_t lc=0; lc<mh->ncmds; lc++){
    const struct load_command *cmd=(const struct load_command*)p;
    if(cmd->cmd==LC_SEGMENT_64){
     const struct segment_command_64 *seg=(const struct segment_command_64*)cmd;
     /* matches __DATA, __DATA_CONST, __DATA_DIRTY -- s_TypeInfoTable lives in one of them */
     if(strncmp(seg->segname,"__DATA",6)==0 && seg->vmsize>0 && g_ndata_segs<MAX_DATA_SEGS){
      g_data_segs[g_ndata_segs].lo=(uint64_t)(seg->vmaddr+slide);
      g_data_segs[g_ndata_segs].hi=g_data_segs[g_ndata_segs].lo+seg->vmsize;
      g_ndata_segs++;
     }
    }
    p+=cmd->cmdsize;
   }
   return;
  } } }

/* True UF-relative offset: strip PAC, reject below-base (no 32-bit wrap alias), accept only UF span. */
static uint64_t ufrel(uint64_t a){ if(!g_uf) return ~0ULL; a=STRIP_PAC(a);
 if(a<g_uf) return ~0ULL; uint64_t d=a-g_uf; return d<0x0d000000ULL?d:~0ULL; }

/* il2cpp metadata ready = UF+TYPEINFO_TABLE_RVA (s_TypeInfoTable) is mapped AND non-null. Bounds-checked
 * against the __DATA segments so a stale RVA on a future build can never fault. */
static int il2cpp_metadata_ready(void){
 if(!g_uf || g_ndata_segs==0) return 0;
 uint64_t addr=g_uf + TYPEINFO_TABLE_RVA;
 int mapped=0;
 for(int i=0;i<g_ndata_segs;i++){ if(addr>=g_data_segs[i].lo && (addr+sizeof(uintptr_t))<=g_data_segs[i].hi){ mapped=1; break; } }
 if(!mapped) return 0;
 return (*(volatile uintptr_t*)(uintptr_t)addr)!=0;
}

/* Register for UIApplicationDidBecomeActive / UIWindowDidBecomeKey on the main queue -- the earliest
 * signal that boot reached a live UI. The block flips g_ui_active; tokens are retained to globals so the
 * autoreleased observer survives (dylib is built -lobjc / MRC, not ARC). objc_msgSend, no UIKit link. */
static void register_ui_observers(void){
 Class clsNC=objc_getClass("NSNotificationCenter");
 Class clsQ=objc_getClass("NSOperationQueue");
 Class nsStr=objc_getClass("NSString");
 if(!clsNC||!clsQ||!nsStr) return;
 id nc=((id(*)(Class,SEL))objc_msgSend)(clsNC, sel_registerName("defaultCenter"));
 id mainQ=((id(*)(Class,SEL))objc_msgSend)(clsQ, sel_registerName("mainQueue"));
 id (*strWithUTF8)(Class,SEL,const char*)=(id(*)(Class,SEL,const char*))objc_msgSend;
 id (*retainMsg)(id,SEL)=(id(*)(id,SEL))objc_msgSend;
 SEL selStr=sel_registerName("stringWithUTF8String:");
 SEL selAdd=sel_registerName("addObserverForName:object:queue:usingBlock:");
 SEL selRetain=sel_registerName("retain");
 void (^handler)(id)=^(id note){ (void)note;
  if(atomic_exchange(&g_ui_active,1)==0){ char b[112]; snprintf(b,sizeof b,"[boot] %.1f NSNotificationCenter UI active\n",now_ms()); wstr(b); } };
 id n1=strWithUTF8(nsStr, selStr, "UIApplicationDidBecomeActiveNotification");
 id n2=strWithUTF8(nsStr, selStr, "UIWindowDidBecomeKeyNotification");
 id t1=((id(*)(id,SEL,id,id,id,void(^)(id)))objc_msgSend)(nc, selAdd, n1, (id)0, mainQ, handler);
 id t2=((id(*)(id,SEL,id,id,id,void(^)(id)))objc_msgSend)(nc, selAdd, n2, (id)0, mainQ, handler);
 if(t1) g_obs_active=retainMsg(t1, selRetain);
 if(t2) g_obs_key=retainMsg(t2, selRetain);
}

static uint64_t thread_pc(mach_port_t th){ arm_thread_state64_t st; mach_msg_type_number_t c=ARM_THREAD_STATE64_COUNT;
 if(thread_get_state(th,ARM_THREAD_STATE64,(thread_state_t)&st,&c)!=KERN_SUCCESS) return 0; return (uint64_t)arm_thread_state64_get_pc(st); }
static uint64_t thread_tid(mach_port_t th){ thread_identifier_info_data_t ii; mach_msg_type_number_t c=THREAD_IDENTIFIER_INFO_COUNT;
 if(thread_info(th,THREAD_IDENTIFIER_INFO,(thread_info_t)&ii,&c)!=KERN_SUCCESS) return 0; return ii.thread_id; }
static void thread_name(mach_port_t th,char*out,int n){ thread_extended_info_data_t ei; mach_msg_type_number_t c=THREAD_EXTENDED_INFO_COUNT;
 if(thread_info(th,THREAD_EXTENDED_INFO,(thread_info_t)&ei,&c)==KERN_SUCCESS && ei.pth_name[0]) snprintf(out,n,"%s",ei.pth_name); else snprintf(out,n,"-"); }

/* 1 if thread PC or LR is inside [BAND_LO, BAND_HI), sets *out_off. LR catches a monitor parked in a syscall. */
static int thread_in_band(mach_port_t th, uint64_t *out_off){
 arm_thread_state64_t st; mach_msg_type_number_t c=ARM_THREAD_STATE64_COUNT;
 if(thread_get_state(th,ARM_THREAD_STATE64,(thread_state_t)&st,&c)!=KERN_SUCCESS) return 0;
 uint64_t pc_off=ufrel((uint64_t)arm_thread_state64_get_pc(st));
 if(pc_off>=BAND_LO && pc_off<BAND_HI){ if(out_off)*out_off=pc_off; return 1; }
 uint64_t lr_off=ufrel((uint64_t)arm_thread_state64_get_lr(st));
 if(lr_off>=BAND_LO && lr_off<BAND_HI){ if(out_off)*out_off=lr_off; return 1; }
 return 0;
}

/* ---------- combo4 thread-suspend of the monitor (defend) ---------- */
static uint64_t g_susp[1024]; static int g_nsusp=0;
static uint64_t g_band[4096], g_bandpc[4096]; static double g_bandtime[4096]; static int g_nband=0;
static volatile int g_monitors_frozen = 0;

static int in_set(const uint64_t*s,int n,uint64_t tid){ for(int i=0;i<n;i++) if(s[i]==tid) return 1; return 0; }
static int band_logged(uint64_t tid,uint64_t pc){ for(int i=0;i<g_nband;i++) if(g_band[i]==tid) return 1; if(g_nband<4096){ g_bandpc[g_nband]=pc; g_bandtime[g_nband]=now_ms()-g_start; g_band[g_nband++]=tid;} return 0; }
static int band_contains(uint64_t tid){ for(int i=0;i<g_nband;i++) if(g_band[i]==tid) return 1; return 0; }
static int spare_region(uint64_t o){ return (o>=0x0aba0000ULL&&o<0x0aba3000ULL)||(o>=0x0ab3b000ULL&&o<0x0ab3c000ULL)||(o>=0x0ac06000ULL&&o<0x0ac07000ULL); }

/* defend(): FREEZE-ON-SIGHT, armed by the cross-device EVENT GATE (UI-active + il2cpp metadata ready +
 * 500ms settle; 12s fallback if those never fire). Candidate = an unnamed, non-spare thread seen in the
 * kill band before arm or within 3s after boot-done. Once armed we suspend every known candidate ON SIGHT,
 * parked OR active -- the active kill-loop monitor at +0xac6eff0 never parks, and park-gating it was what let
 * it survive to fire the title kill on fast devices (iPhone16PM). Arming is kept strictly post-boot: the
 * event gate arms at the device's real boot-done, and the 12s fallback is the proven boot-safe floor
 * (an earlier self-clocking build armed ~3.3s and the iPhone16PM deadlocked boot ~+4s). named-thread +
 * spare-region (+0xaba/+0xab3b/+0xac06) carve-outs still protect legit engine workers. */
static void *defend(void *_){
 double t0=now_ms(), lasthb=t0, uf_found_ms=0;
 double boot_ready_since=0.0, boot_done_ms=0.0, last_kill_ms=0.0;
 int kills=0, armed=0;
 for(;;){
  if(!g_uf){ resolve_uf(); if(g_uf){ uf_found_ms=now_ms(); char b[140]; snprintf(b,sizeof b,"[uf] %.1f resolved UF=0x%llx data_segs=%d\n",uf_found_ms,(unsigned long long)g_uf,g_ndata_segs); wstr(b);} }
  else if(uf_found_ms==0){ uf_found_ms=t0; }

  double now=now_ms();
  double elapsed=now-t0;
  double since_uf=now-uf_found_ms;

  /* ---- event-driven arm: UI active AND il2cpp metadata ready, then settle; 12s fallback net ----
   * Adapts the arm time per device. On a device where those events never fire we still arm at the
   * proven boot-safe 12s floor, so this is never worse than the old fixed-12s build. */
  if(!armed && g_uf){
   int ev_ready=(atomic_load(&g_ui_active) && il2cpp_metadata_ready());
   if(ev_ready){
    if(boot_ready_since==0.0){ boot_ready_since=now; char b[120]; snprintf(b,sizeof b,"[boot] %.1f UI+TypeInfo ready; settling %.0fms\n",now,POST_BOOT_GRACE_MS); wstr(b); }
    else if((now-boot_ready_since)>=POST_BOOT_GRACE_MS){ armed=1; boot_done_ms=now; char b[128]; snprintf(b,sizeof b,"[arm] %.1f suspension ENABLED reason=event (candidates=%d)\n",now,g_nband); wstr(b); }
   } else if(since_uf>=FALLBACK_ARM_MS){ armed=1; boot_done_ms=now; char b[168]; snprintf(b,sizeof b,"[arm] %.1f suspension ENABLED reason=fallback_12s ui=%d meta=%d (candidates=%d)\n",now,atomic_load(&g_ui_active),il2cpp_metadata_ready(),g_nband); wstr(b); }
  }

  /* scan through boot and a window after the gadget loads (catch stragglers); 45s hard backstop */
  int phase=((!atomic_load(&g_gadget_loaded) || (now-g_gadget_loaded_ms)<POST_GADGET_SCAN_MS || (!g_no_killguard && elapsed<KILL_GUARD_MS)) && (elapsed<45000.0));

  thread_act_array_t arr=0; mach_msg_type_number_t n=0;
  if(phase && g_uf && task_threads(mach_task_self(),&arr,&n)==KERN_SUCCESS){
   for(mach_msg_type_number_t i=0;i<n;i++){
    mach_port_t th=arr[i]; uint64_t tid=thread_tid(th);
    if(tid==0||tid==g_main_tid){ mach_port_deallocate(mach_task_self(),th); continue; }

    char nm[64]; thread_name(th,nm,sizeof nm); int named=(strcmp(nm,"-")!=0);
    uint64_t off=~0ULL; int inband=thread_in_band(th,&off); int known=band_contains(tid);

    /* Record a candidate only while in the early window, unnamed, and NOT in an engine sub-band.
     * (named workers + the +0xaba/+0xab3b/+0xac06 engine sub-bands are never frozen.) */
    int in_window=(!armed || (now-boot_done_ms)<POST_BOOT_BAND_MS);
    if(inband && !named && in_window && !spare_region(off)){
     if(!band_logged(tid,off)){ char b[180]; snprintf(b,sizeof b,"[band] %.1f tid=%llu off=+0x%llx name=%s\n",now_ms(),(unsigned long long)tid,(unsigned long long)off,nm); wstr(b); }
    }

    /* Freeze a known candidate ON SIGHT once armed, parked OR active. The ACTIVE monitor -- the one in
     * the kill loop (+0xac6eff0) -- never parks, so a "wait until it parks" gate permanently spares exactly
     * the thread that fires the title kill (iPhone16PM / iOS 27.2). named + spare_region carve-outs protect
     * legit engine workers; the 12s arm keeps this strictly post-boot. */
    uint64_t cur_pc=ufrel(thread_pc(th));
    /* Freeze on sight. `known` (pre-recorded tid, matched via lr) catches the parked home monitor. But the ACTIVE
     * kill-loop monitor (+0xac6e/+0xac70) RESPAWNS with fresh tids (seen 32x in the band across a session), so its
     * recorded tid goes stale and `known` misses it every run (log proof: 49 freezes, 0 ever ACTIVE) -> it survives
     * to fire the ~33s title kill. So also freeze any thread whose PC is ACTIVELY in the kill band right now, minus
     * the named + spare-region carve-outs that protect legit engine workers. This is the "parked OR active" the
     * header always intended; `known` alone only ever delivered "parked". */
    int pc_in_band=(!g_no_pcband && cur_pc>=BAND_LO && cur_pc<BAND_HI && !spare_region(cur_pc));
    if(armed && !named && !in_set(g_susp,g_nsusp,tid) && (known || pc_in_band)){
     kern_return_t kr=thread_suspend(th);
     if(kr==KERN_SUCCESS){ if(g_nsusp<1024) g_susp[g_nsusp++]=tid; kills++; last_kill_ms=now_ms();
      char b[200]; snprintf(b,sizeof b,"[susp] %.1f tid=%llu pc=+0x%llx kr=0 FROZEN (#%d)%s\n",now_ms(),(unsigned long long)tid,(unsigned long long)cur_pc,kills,cur_pc==~0ULL?" parked":" ACTIVE"); wstr(b); }
    }
    mach_port_deallocate(mach_task_self(),th);
   }
   vm_deallocate(mach_task_self(),(vm_address_t)arr,n*sizeof(thread_act_t));
  }

  /* gadget may load once >=2 monitors are frozen AND the freeze set has settled (no new freeze for
   * SETTLE_KILL_MS), or at the FORCE_FREEZE backstop -- so it adapts instead of always waiting 16.5s */
  if(!g_monitors_frozen && armed && kills>=2 && ((now-last_kill_ms)>=SETTLE_KILL_MS || since_uf>=(FORCE_FREEZE_MS+500.0))) g_monitors_frozen=1;

  /* one-shot: dump the loader thread's stack if dlopen has hung >8s (TXM). Never fires on a device where
   * dlopen returns (g_gadget_loaded set first). Safe: read-only, snapshot-symbolized, bounded vm reads. */
  if(!g_loaderhang_dumped && g_loader_port!=0 && !atomic_load(&g_gadget_loaded)
     && g_loader_dlopen_ms>0.0 && (now_ms()-g_loader_dlopen_ms)>=8000.0){
   g_loaderhang_dumped=1; dump_loader_backtrace();
  }

  double t=now_ms(); if(t-lasthb>=3000.0){ char b[256];
   snprintf(b,sizeof b,"[alive] +%.1fs suspended=%d armed=%d ui=%d%s vm[mvp=%d vp=%d mp=%d mvr=%d vr=%d mva=%d va=%d mm=%d] prep=%d skip=%d\n",
    (t-t0)/1000.0,kills,armed,atomic_load(&g_ui_active),phase?"":" [idle]",
    atomic_load(&c_mvp),atomic_load(&c_vp),atomic_load(&c_mp),atomic_load(&c_mvr),atomic_load(&c_vr),
    atomic_load(&c_mva),atomic_load(&c_va),atomic_load(&c_mm),atomic_load(&g_prep),atomic_load(&g_skip));
   wstr(b); lasthb=t; }
  usleep(phase?2000:3000000);
 }
 return 0;
}

/* ---------- check #1 exit block (compile-time interpose; belt-and-suspenders on patch2) ---------- */
static int g_nexit=0;
static void logbt(const char*w,int c){ char b[80]; snprintf(b,sizeof b,"\n>>> %s(%d) @%.1f BLOCKED (#%d)\n",w,c,now_ms(),++g_nexit); wstr(b);
 void*bt[16]; int k=backtrace(bt,16); for(int i=0;i<k&&i<8;i++){ uint64_t o=ufrel((uint64_t)(uintptr_t)bt[i]); char f[60]; if(o!=~0ULL) snprintf(f,sizeof f," bt[%d] UF+0x%llx\n",i,(unsigned long long)o); else snprintf(f,sizeof f," bt[%d] %p\n",i,bt[i]); wstr(f);} }
static void my_exit(int c){ logbt("exit",c); } static void my__exit(int c){ logbt("_exit",c); } static void my_abort(void){ logbt("abort",0); }
#define DYLD_INTERPOSE(_r,_e) __attribute__((used)) static struct{const void*r;const void*e;} \
 _ip_##_e __attribute__((section("__DATA,__interpose")))={(const void*)(unsigned long)&_r,(const void*)(unsigned long)&_e};
DYLD_INTERPOSE(my_exit,exit) DYLD_INTERPOSE(my__exit,_exit) DYLD_INTERPOSE(my_abort,abort)

/* ================= TXM gadget JIT bridge (gadget-SCOPED fishhook; Apparition design A) =================
 * [loaderhang] proved gum spins retrying inside its own initializer because its freshly-protected RX code
 * pages won't execute under TXM (A17/A18, iOS26/27) until the debugger prepares them (brk #0xf00d). gum
 * reaches the kernel via libSystem IMPORTS (confirmed: mach_vm_protect/allocate/remap are undefined symbols,
 * not direct svc), and the loaded slice is plain arm64 (no __auth_got PAC), so we rebind ONLY FridaGadget's
 * mach_vm_protect import (classic fishhook) and, when gum flips a region to include EXECUTE, issue the brk
 * prepare on that still-empty RX region -- the proven JIT26 shape (gum's order is allocate -> remap RW alias
 * -> protect RX -> write via alias -> execute, so protect-RX lands before any code write: no clobber).
 * Installed from a dyld add-image callback that fires ONLY for the gadget, so NOTHING runs during boot (that
 * was what killed the process-wide DYLD_INTERPOSE build). P_TRACED-guarded: brk with no debugger = SIGTRAP. */

/* mach/mach_vm.h is #error-guarded on the iOS SDK; the functions exist in libSystem -- declare them.
 * (vm_* non-mach variants + vm_remap come from <mach/mach.h> already.) */
extern kern_return_t mach_vm_protect(vm_map_t, mach_vm_address_t, mach_vm_size_t, boolean_t, vm_prot_t);
extern kern_return_t mach_vm_allocate(vm_map_t, mach_vm_address_t*, mach_vm_size_t, int);
extern kern_return_t mach_vm_remap(vm_map_t, mach_vm_address_t*, mach_vm_size_t, mach_vm_offset_t, int,
  vm_map_t, mach_vm_address_t, boolean_t, vm_prot_t*, vm_prot_t*, vm_inherit_t);

/* P_TRACED (JIT attached) guard -- never brk without a debugger serving it. */
static int traced(void){ struct kinfo_proc ip; size_t sz=sizeof ip; int mib[4]={CTL_KERN,KERN_PROC,KERN_PROC_PID,getpid()};
 memset(&ip,0,sizeof ip); if(sysctl(mib,4,&ip,&sz,0,0)!=0) return 0; return (ip.kp_proc.p_flag & P_TRACED)!=0; }

/* brk #0xf00d ABI (Apparition core/src/jit.rs + JITProbe). x0/x1/x2 are already in place by AAPCS. */
__attribute__((naked,noinline)) static void* jit26_prepare(void* base, size_t len){        /* x16=1  : prepare [base,base+len) RX. x0=base ok / 0 fail; INVALID ENDS SESSION */
 __asm__ volatile("mov x16, #1\n\tbrk #0xf00d\n\tret\n\t"); }
__attribute__((used,naked,noinline)) static long jit26_textcopy(void* dst, const void* src, unsigned long n){ /* x16=0x4150: debugger copies n<=4096 bytes src->dst (VM_PROT_COPY). HARD-DISABLED: kept compiled, never called */
 __asm__ volatile("movz x16, #0x4150\n\tbrk #0xf00d\n\tret\n\t"); }

#define JIT_PAGE 0x4000ULL
static int g_jbudget=0;
static uint64_t g_gadget_text_lo=0, g_gadget_text_hi=0;  /* the gadget's own __TEXT, set in on_add_image */
static kern_return_t (*real_mach_vm_protect)(vm_map_t,mach_vm_address_t,mach_vm_size_t,boolean_t,vm_prot_t)=0;
static kern_return_t (*real_vm_protect)(vm_map_t,vm_address_t,vm_size_t,boolean_t,vm_prot_t)=0;
static int          (*real_mprotect)(void*,size_t,int)=0;
static kern_return_t (*real_mach_vm_remap)(vm_map_t,mach_vm_address_t*,mach_vm_size_t,mach_vm_offset_t,int,
  vm_map_t,mach_vm_address_t,boolean_t,vm_prot_t*,vm_prot_t*,vm_inherit_t)=0;
static kern_return_t (*real_vm_remap)(vm_map_t,vm_address_t*,vm_size_t,vm_address_t,int,
  vm_map_t,vm_address_t,boolean_t,vm_prot_t*,vm_prot_t*,vm_inherit_t)=0;
static kern_return_t (*real_mach_vm_allocate)(vm_map_t,mach_vm_address_t*,mach_vm_size_t,int)=0;
static kern_return_t (*real_vm_allocate)(vm_map_t,vm_address_t*,vm_size_t,int)=0;
static void* (*real_mmap)(void*,size_t,int,int,int,off_t)=0;

/* budgeted log line, timestamp prepended; <=3 %llx args */
static void jlog(const char* fmt, uint64_t a, uint64_t b, uint64_t c){ if(g_jbudget++>=140) return;
 char s[220]; int k=snprintf(s,sizeof s,"%.1f ",now_ms());
 snprintf(s+k,sizeof s-k,fmt,(unsigned long long)a,(unsigned long long)b,(unsigned long long)c); wstr(s); }

/* safe 4-byte read; *ok=0 if the page is unreadable (distinguish from a genuine zero word) */
static uint32_t rd32ok(uint64_t a,int*ok){ uint32_t v=0; vm_size_t got=0;
 if(vm_read_overwrite(mach_task_self(),(vm_address_t)a,sizeof v,(vm_address_t)&v,&got)==KERN_SUCCESS && got==sizeof v){*ok=1;return v;} *ok=0; return 0; }

/* [lo,hi) overlaps any loaded image __TEXT (init snapshot) or the gadget's __TEXT -> never prepare (would zero real code) */
static int range_hits_text(uint64_t lo, uint64_t hi){
 for(int i=0;i<g_nimgs;i++) if(lo<g_imgs[i].hi && g_imgs[i].lo<hi) return 1;
 if(g_gadget_text_hi && lo<g_gadget_text_hi && g_gadget_text_lo<hi) return 1;
 return 0;
}

/* Prepare an executable range ONLY if every page is fresh (readable AND all-zero first word) and no page sits
 * inside any __TEXT. If anything is off, SKIP the whole call and log it -- no partial prepare, no two-brk restore
 * race. Prepares in <=1024-page (16 MiB) chunks so a large range is never truncated. P_TRACED-guarded: brk with
 * no debugger = SIGTRAP, so if the JIT session has detached we simply skip (game hangs as before, never crashes). */
static void prepare_exec_range(uint64_t addr, uint64_t size){
 if(!traced()){ jlog("[jitprep] SKIP not-traced addr=0x%llx len=0x%llx\n",addr,size,0); return; }
 uint64_t base=addr & ~(JIT_PAGE-1);
 uint64_t end=(addr+size+JIT_PAGE-1) & ~(JIT_PAGE-1);
 if(end<=base) return;
 uint64_t len=end-base, npages=len/JIT_PAGE;
 if(base==0 || len==0) return;                 /* x0=0 would mean "allocate pool" to the debugger -- never that */
 if(range_hits_text(base,end)){ atomic_fetch_add(&g_skip,1); jlog("[jitprep] SKIP __TEXT base=0x%llx len=0x%llx\n",base,len,0); return; }
 /* scan ALL pages first: each must be readable and zero, or we skip the entire call */
 for(uint64_t i=0;i<npages;i++){ int ok=0; uint32_t w=rd32ok(base+i*JIT_PAGE,&ok);
  if(!ok){ atomic_fetch_add(&g_skip,1); jlog("[jitprep] SKIP unreadable base=0x%llx page=0x%llx\n",base,base+i*JIT_PAGE,0); return; }
  if(w!=0){ atomic_fetch_add(&g_skip,1); jlog("[jitprep] SKIP nonzero base=0x%llx page=0x%llx word=0x%llx\n",base,base+i*JIT_PAGE,(uint64_t)w); return; }
 }
 /* all fresh -> prepare in <=1024-page chunks until the whole range is done (never truncate) */
 for(uint64_t done=0; done<npages; ){
  uint64_t chunk=npages-done; if(chunk>1024) chunk=1024;
  uint64_t cbase=base+done*JIT_PAGE, clen=chunk*JIT_PAGE;
  void* r=jit26_prepare((void*)(uintptr_t)cbase,(size_t)clen);
  atomic_fetch_add(&g_prep,1);
  jlog("[jitprep] base=0x%llx len=0x%llx x0=0x%llx\n",cbase,clen,(uint64_t)(uintptr_t)r);
  done+=chunk;
 }
}

/* RX flips through all three libSystem entries gum can use (mach_vm_protect / vm_protect / mprotect -- gum_try_mprotect
 * on Darwin calls mprotect). real call first; prepare only on success, EXECUTE requested, own-task, set_maximum==FALSE. */
static kern_return_t my_mach_vm_protect(vm_map_t task, mach_vm_address_t addr, mach_vm_size_t size, boolean_t set_max, vm_prot_t prot){
 atomic_fetch_add(&c_mvp,1);
 kern_return_t kr = real_mach_vm_protect ? real_mach_vm_protect(task,addr,size,set_max,prot) : mach_vm_protect(task,addr,size,set_max,prot);
 if(kr==KERN_SUCCESS && !set_max && (prot & VM_PROT_EXECUTE) && task==mach_task_self()) prepare_exec_range((uint64_t)addr,(uint64_t)size);
 return kr;
}
static kern_return_t my_vm_protect(vm_map_t task, vm_address_t addr, vm_size_t size, boolean_t set_max, vm_prot_t prot){
 atomic_fetch_add(&c_vp,1);
 kern_return_t kr = real_vm_protect ? real_vm_protect(task,addr,size,set_max,prot) : vm_protect(task,addr,size,set_max,prot);
 if(kr==KERN_SUCCESS && !set_max && (prot & VM_PROT_EXECUTE) && task==mach_task_self()) prepare_exec_range((uint64_t)addr,(uint64_t)size);
 return kr;
}
static int my_mprotect(void* addr, size_t len, int prot){
 atomic_fetch_add(&c_mp,1);
 int rc = real_mprotect ? real_mprotect(addr,len,prot) : mprotect(addr,len,prot);
 if(rc==0 && (prot & PROT_EXEC)) prepare_exec_range((uint64_t)(uintptr_t)addr,(uint64_t)len);
 return rc;
}
/* mmap can hand back executable memory directly (PROT_EXEC / MAP_JIT). gum's import list didn't show it, but
 * count+prepare anyway so the trace is complete and nothing executable slips past unprepared. */
static void* my_mmap(void* addr, size_t len, int prot, int flags, int fd, off_t off){
 atomic_fetch_add(&c_mm,1);
 void* r = real_mmap ? real_mmap(addr,len,prot,flags,fd,off) : mmap(addr,len,prot,flags,fd,off);
 if(r && r!=MAP_FAILED){ jlog("[mmap] prot=0x%llx flags=0x%llx addr=0x%llx\n",(uint64_t)(uint32_t)prot,(uint64_t)(uint32_t)flags,(uint64_t)(uintptr_t)r);
  if(prot & PROT_EXEC) prepare_exec_range((uint64_t)(uintptr_t)r,(uint64_t)len); }
 return r;
}
/* gum's dual-mapping: alloc RX pool -> remap an RW ALIAS for writing -> exec from the RX. The RX side is created
 * with EXECUTE in cur/max here (no later protect flip -- which is why the protect hooks never fired on A18). So
 * prepare when the resulting mapping is executable. Log every remap with its prot either way (trace). */
static kern_return_t my_mach_vm_remap(vm_map_t tt, mach_vm_address_t* ta, mach_vm_size_t size, mach_vm_offset_t mask,
  int flags, vm_map_t st, mach_vm_address_t sa, boolean_t copy, vm_prot_t* cur, vm_prot_t* max, vm_inherit_t inh){
 atomic_fetch_add(&c_mvr,1);
 kern_return_t kr = real_mach_vm_remap ? real_mach_vm_remap(tt,ta,size,mask,flags,st,sa,copy,cur,max,inh)
                                        : mach_vm_remap(tt,ta,size,mask,flags,st,sa,copy,cur,max,inh);
 if(kr==KERN_SUCCESS && ta){ atomic_fetch_add(&g_remap,1);
  int ex=((cur?*cur:0)|(max?*max:0))&VM_PROT_EXECUTE;
  jlog("[jitremap] dest=0x%llx src=0x%llx size=0x%llx\n",(uint64_t)*ta,(uint64_t)sa,(uint64_t)size);
  jlog("[jitremap] flags=0x%llx cur=0x%llx max=0x%llx\n",(uint64_t)(uint32_t)flags,(uint64_t)(cur?*cur:0),(uint64_t)(max?*max:0));
  if(ex) jlog("[jitremap] EXEC dest=0x%llx size=0x%llx\n",(uint64_t)*ta,(uint64_t)size,0);
  if(ex && tt==mach_task_self()) prepare_exec_range((uint64_t)*ta,(uint64_t)size); }
 return kr;
}
static kern_return_t my_vm_remap(vm_map_t tt, vm_address_t* ta, vm_size_t size, vm_address_t mask,
  int flags, vm_map_t st, vm_address_t sa, boolean_t copy, vm_prot_t* cur, vm_prot_t* max, vm_inherit_t inh){
 atomic_fetch_add(&c_vr,1);
 kern_return_t kr = real_vm_remap ? real_vm_remap(tt,ta,size,mask,flags,st,sa,copy,cur,max,inh)
                                   : vm_remap(tt,ta,size,mask,flags,st,sa,copy,cur,max,inh);
 if(kr==KERN_SUCCESS && ta){ atomic_fetch_add(&g_remap,1);
  int ex=((cur?*cur:0)|(max?*max:0))&VM_PROT_EXECUTE;
  jlog("[vmremap] dest=0x%llx src=0x%llx size=0x%llx\n",(uint64_t)*ta,(uint64_t)sa,(uint64_t)size);
  jlog("[vmremap] flags=0x%llx cur=0x%llx max=0x%llx\n",(uint64_t)(uint32_t)flags,(uint64_t)(cur?*cur:0),(uint64_t)(max?*max:0));
  if(ex) jlog("[vmremap] EXEC dest=0x%llx size=0x%llx\n",(uint64_t)*ta,(uint64_t)size,0);
  if(ex && tt==mach_task_self()) prepare_exec_range((uint64_t)*ta,(uint64_t)size); }
 return kr;
}
/* trace-only: mach_vm_allocate/vm_allocate return RW (VM_PROT_DEFAULT) regions, so they can't be prepared here --
 * but logging them shows whether gum's loop is an allocate it keeps retrying (the missing piece on the A18 run). */
static kern_return_t my_mach_vm_allocate(vm_map_t t, mach_vm_address_t* a, mach_vm_size_t size, int flags){
 atomic_fetch_add(&c_mva,1);
 kern_return_t kr = real_mach_vm_allocate ? real_mach_vm_allocate(t,a,size,flags) : mach_vm_allocate(t,a,size,flags);
 if(t==mach_task_self()) jlog("[vmalloc] mach flags=0x%llx addr=0x%llx size=0x%llx\n",(uint64_t)(uint32_t)flags,(uint64_t)(a?*a:0),(uint64_t)size);
 return kr;
}
static kern_return_t my_vm_allocate(vm_map_t t, vm_address_t* a, vm_size_t size, int flags){
 atomic_fetch_add(&c_va,1);
 kern_return_t kr = real_vm_allocate ? real_vm_allocate(t,a,size,flags) : vm_allocate(t,a,size,flags);
 if(t==mach_task_self()) jlog("[vmalloc] vm flags=0x%llx addr=0x%llx size=0x%llx\n",(uint64_t)(uint32_t)flags,(uint64_t)(a?*a:0),(uint64_t)size);
 return kr;
}

/* ---- minimal fishhook: rebind named imports in ONE image. Classic indirect-symtab method; valid on
 * chained-fixups arm64 binaries (LC_SYMTAB/LC_DYSYMTAB + section reserved1 are still emitted). ---- */
struct rbind { const char* name; void* repl; void** orig; };
static void rebind_image(const struct mach_header_64* mh, intptr_t slide, struct rbind* b, int nb){
 const struct symtab_command* sc=0; const struct dysymtab_command* dc=0; uint64_t le=0; int have_le=0;
 const uint8_t* p=(const uint8_t*)mh + sizeof(struct mach_header_64);
 for(uint32_t i=0;i<mh->ncmds;i++){ const struct load_command* lc=(const struct load_command*)p;
  if(lc->cmd==LC_SEGMENT_64){ const struct segment_command_64* s=(const struct segment_command_64*)lc;
   if(strcmp(s->segname,"__LINKEDIT")==0){ le=(uint64_t)slide + s->vmaddr - s->fileoff; have_le=1; } }
  else if(lc->cmd==LC_SYMTAB) sc=(const struct symtab_command*)lc;
  else if(lc->cmd==LC_DYSYMTAB) dc=(const struct dysymtab_command*)lc;
  p+=lc->cmdsize; }
 if(!sc||!dc||!have_le) return;
 const struct nlist_64* symtab=(const struct nlist_64*)(uintptr_t)(le + sc->symoff);
 const char* strtab=(const char*)(uintptr_t)(le + sc->stroff);
 const uint32_t* indirect=(const uint32_t*)(uintptr_t)(le + dc->indirectsymoff);
 p=(const uint8_t*)mh + sizeof(struct mach_header_64);
 for(uint32_t i=0;i<mh->ncmds;i++){ const struct load_command* lc=(const struct load_command*)p;
  if(lc->cmd==LC_SEGMENT_64){ const struct segment_command_64* s=(const struct segment_command_64*)lc;
   const struct section_64* sect=(const struct section_64*)((const uint8_t*)s + sizeof(struct segment_command_64));
   for(uint32_t j=0;j<s->nsects;j++){ const struct section_64* se=&sect[j];
    uint32_t t=se->flags & SECTION_TYPE;
    if(t!=S_LAZY_SYMBOL_POINTERS && t!=S_NON_LAZY_SYMBOL_POINTERS) continue;
    uint32_t cnt=(uint32_t)(se->size/sizeof(void*));
    void** slots=(void**)(uintptr_t)((uint64_t)slide + se->addr);
    const uint32_t* idx=indirect + se->reserved1;
    for(uint32_t k=0;k<cnt;k++){ uint32_t sym=idx[k];
     if(sym==INDIRECT_SYMBOL_ABS || sym==INDIRECT_SYMBOL_LOCAL || sym==(INDIRECT_SYMBOL_ABS|INDIRECT_SYMBOL_LOCAL)) continue;
     const char* nm=strtab + symtab[sym].n_un.n_strx;
     for(int q=0;q<nb;q++){ if(nm[0]==b[q].name[0] && strcmp(nm,b[q].name)==0){
       if(b[q].orig && !*b[q].orig) *b[q].orig=slots[k];
       uint64_t pg=((uint64_t)(uintptr_t)&slots[k]) & ~(JIT_PAGE-1);
       mach_vm_protect(mach_task_self(),pg,JIT_PAGE,0,VM_PROT_READ|VM_PROT_WRITE);  /* __DATA is RW; harmless */
       slots[k]=b[q].repl;
       break; } }
    }
   }
  }
  p+=lc->cmdsize; }
}

static int image_is_gadget(const struct mach_header_64* mh){
 const uint8_t* p=(const uint8_t*)mh + sizeof(struct mach_header_64);
 for(uint32_t i=0;i<mh->ncmds;i++){ const struct load_command* lc=(const struct load_command*)p;
  if(lc->cmd==LC_ID_DYLIB){ const struct dylib_command* d=(const struct dylib_command*)lc;
   const char* nm=(const char*)lc + d->dylib.name.offset; return strstr(nm,"FridaGadget")?1:0; }
  p+=lc->cmdsize; }
 return 0; }

static int g_bridge_installed=0;
static struct rbind g_binds[]={
 {"_mach_vm_protect", (void*)my_mach_vm_protect, (void**)&real_mach_vm_protect},
 {"_vm_protect",      (void*)my_vm_protect,      (void**)&real_vm_protect},
 {"_mprotect",        (void*)my_mprotect,        (void**)&real_mprotect},
 {"_mach_vm_remap",   (void*)my_mach_vm_remap,   (void**)&real_mach_vm_remap},
 {"_vm_remap",        (void*)my_vm_remap,        (void**)&real_vm_remap},
 {"_mach_vm_allocate",(void*)my_mach_vm_allocate,(void**)&real_mach_vm_allocate},
 {"_vm_allocate",     (void*)my_vm_allocate,     (void**)&real_vm_allocate},
 {"_mmap",            (void*)my_mmap,            (void**)&real_mmap},
};
/* Gum self-serves TXM page blessing via its OWN brk #0x539 page-plan hypercall (verified 2026-12-02;
   Apparition 44a0b77+ services it). Our mach_vm_* GOT rebind is OBSOLETE and can make
   gum_memory_can_remap_writable() return FALSE -> gum leaves its stock path. Default OFF = stock gum.
   Re-enable with -DJITBRIDGE_REBIND=1. */
#ifndef JITBRIDGE_REBIND
#define JITBRIDGE_REBIND 0
#endif
static void on_add_image(const struct mach_header* mh0, intptr_t slide){
 if(g_bridge_installed) return;
 const struct mach_header_64* mh=(const struct mach_header_64*)mh0;
 if(!image_is_gadget(mh)) return;
 g_bridge_installed=1;
 /* record the gadget's own __TEXT span so prepare_exec_range never zeroes its signed code */
 { const uint8_t* q=(const uint8_t*)mh + sizeof(struct mach_header_64);
   for(uint32_t i=0;i<mh->ncmds;i++){ const struct load_command* lc=(const struct load_command*)q;
    if(lc->cmd==LC_SEGMENT_64){ const struct segment_command_64* s=(const struct segment_command_64*)lc;
     if(strcmp(s->segname,"__TEXT")==0){ g_gadget_text_lo=(uint64_t)slide+s->vmaddr; g_gadget_text_hi=g_gadget_text_lo+s->vmsize; } }
    q+=lc->cmdsize; } }
 int nb = JITBRIDGE_REBIND ? (int)(sizeof g_binds/sizeof g_binds[0]) : 0;
 rebind_image(mh,slide,g_binds,nb);
 char b[220]; snprintf(b,sizeof b,"[jitbridge] %.1f FridaGadget; rebind=%s (stock gum, page-plan served by Apparition) text=[0x%llx,0x%llx) traced=%d\n",
  now_ms(), nb?"ON":"OFF",
  (unsigned long long)g_gadget_text_lo,(unsigned long long)g_gadget_text_hi,traced()); wstr(b);
}

/* ---------- load the Frida gadget AFTER defend() has frozen the monitors ---------- */
static void *gadget_loader(void *_){
 double wait_start=now_ms();
 while(!g_monitors_frozen && (now_ms()-wait_start)<25000.0) usleep(100000);
 usleep(500000); /* settle */
 int jit=is_jit_enabled();
 char b[320]; snprintf(b,sizeof b,"[gadget] %.1f frozen=%d jit=%d (%s) dlopen %s ...\n",now_ms(),g_monitors_frozen,jit,
  jit==1?"JIT_ON":(jit==0?"NO_JIT_will_grey_crash":"csops_unknown"),GADGET_PATH); wstr(b);
 g_loader_port=pthread_mach_thread_np(pthread_self());  /* so defend() can backtrace us if dlopen hangs (TXM) */
 g_loader_dlopen_ms=now_ms();
 void *h=dlopen(GADGET_PATH,RTLD_NOW|RTLD_GLOBAL);
 snprintf(b,sizeof b,"[gadget] %.1f dlopen -> %p%s%s\n",now_ms(),h,h?"":" err=",h?"":dlerror()); wstr(b);
 if(h){ g_gadget_loaded_ms=now_ms(); atomic_store(&g_gadget_loaded,1); }
 return 0;
}

__attribute__((constructor))
static void init(void){
 set_paths(); g_start=now_ms(); resolve_uf(); snapshot_images();
 g_no_killguard=sentinel("no-killguard"); g_no_pcband=sentinel("no-pcband");
 g_main_tid=thread_tid(pthread_mach_thread_np(pthread_self()));
 char hdr[260]; snprintf(hdr,sizeof hdr,"\n=== ffec_wrapper (combo4 defend + event-gate + dlopen gadget) @%.1f UF=0x%llx main_tid=%llu killguard=%d pcband=%d ===\n",now_ms(),(unsigned long long)g_uf,(unsigned long long)g_main_tid,!g_no_killguard,!g_no_pcband); wstr(hdr);
 register_ui_observers();
 _dyld_register_func_for_add_image(on_add_image);  /* installs the TXM JIT bridge when FridaGadget loads */
 pthread_t d,g;
 if(pthread_create(&d,0,defend,0)==0) pthread_detach(d);
 if(pthread_create(&g,0,gadget_loader,0)==0) pthread_detach(g);
}
