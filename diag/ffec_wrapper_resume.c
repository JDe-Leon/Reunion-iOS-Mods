/* ffec_wrapper_resume.c -- the PROVEN combo4 wrapper (ffec_wrapper.c) + live resume control.
 * Identical boot/run behaviour (defend thread-suspend of the monitor threads, exit block,
 * dlopen gadget). ADDS three exported functions I drive live from Frida (gadget in LISTEN mode):
 *   int                ffec_list_frozen(void)        -> logs + returns the count of frozen tids
 *   unsigned long long ffec_resume_frozen(int idx)   -> thread_resume the idx-th frozen thread, returns tid
 *   unsigned long long ffec_refreeze(int idx)        -> thread_suspend it again
 * Purpose: resume ONE frozen monitor after the gadget is up and observe (a) does a kill fire, and
 * (b) does the il2cpp metadata-read deadlock clear -> i.e. was that thread the lock-holder.
 * NO pthread_create interpose (that path is dead on this target: dlsym returns our interposer -> recursion).
 * Log -> <sandbox>/Documents/ffwrap.log.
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
 *    +0xac6eff0 never parks; park-gating it let it fire the title kill on fast devices). named + spare-region
 *    carve-outs unchanged; NO hard freeze cap (launches show 2-3 monitors -- freeze them all).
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
#define FORCE_FREEZE_MS     16000.0       /* gadget-load gate backstop */
#define GADGET_PATH      "@executable_path/Frameworks/FridaGadget.dylib"
#define STRIP_PAC(p)     ((uint64_t)(p) & 0x0000007fffffffffULL)

static char g_log[1200];
static pthread_mutex_t g_lk = PTHREAD_MUTEX_INITIALIZER;
static void set_paths(void){ const char*h=getenv("HOME"); const char*b=(h&&*h)?h:"/tmp";
 snprintf(g_log,sizeof g_log,"%s/Documents/ffwrap.log",b); }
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
 * 500ms settle; 12s fallback if those never fire). Once armed we suspend every known band candidate on
 * sight, parked OR active. The active kill-loop monitor (+0xac6eff0) never parks, and park-gating it let it
 * survive to fire the title kill on fast devices (iPhone16PM). Arming is kept strictly post-boot (an earlier
 * self-clocking build armed ~3.3s and the iPhone16PM deadlocked boot ~+4s). named + spare-region
 * (+0xaba/+0xab3b/+0xac06) carve-outs still protect legit engine workers. */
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

  /* ---- event-driven arm: UI active AND il2cpp metadata ready, then settle; 12s fallback net ---- */
  if(!armed && g_uf){
   int ev_ready=(atomic_load(&g_ui_active) && il2cpp_metadata_ready());
   if(ev_ready){
    if(boot_ready_since==0.0){ boot_ready_since=now; char b[120]; snprintf(b,sizeof b,"[boot] %.1f UI+TypeInfo ready; settling %.0fms\n",now,POST_BOOT_GRACE_MS); wstr(b); }
    else if((now-boot_ready_since)>=POST_BOOT_GRACE_MS){ armed=1; boot_done_ms=now; char b[128]; snprintf(b,sizeof b,"[arm] %.1f suspension ENABLED reason=event (candidates=%d)\n",now,g_nband); wstr(b); }
   } else if(since_uf>=FALLBACK_ARM_MS){ armed=1; boot_done_ms=now; char b[168]; snprintf(b,sizeof b,"[arm] %.1f suspension ENABLED reason=fallback_12s ui=%d meta=%d (candidates=%d)\n",now,atomic_load(&g_ui_active),il2cpp_metadata_ready(),g_nband); wstr(b); }
  }

  /* scan through boot and a window after the gadget loads (catch stragglers); 45s hard backstop */
  int phase=((!atomic_load(&g_gadget_loaded) || (now-g_gadget_loaded_ms)<POST_GADGET_SCAN_MS) && (elapsed<45000.0));

  thread_act_array_t arr=0; mach_msg_type_number_t n=0;
  if(phase && g_uf && task_threads(mach_task_self(),&arr,&n)==KERN_SUCCESS){
   for(mach_msg_type_number_t i=0;i<n;i++){
    mach_port_t th=arr[i]; uint64_t tid=thread_tid(th);
    if(tid==0||tid==g_main_tid){ mach_port_deallocate(mach_task_self(),th); continue; }

    char nm[64]; thread_name(th,nm,sizeof nm); int named=(strcmp(nm,"-")!=0);
    uint64_t off=~0ULL; int inband=thread_in_band(th,&off); int known=band_contains(tid);

    /* Record a candidate only while in the early window, unnamed, and NOT in an engine sub-band. */
    int in_window=(!armed || (now-boot_done_ms)<POST_BOOT_BAND_MS);
    if(inband && !named && in_window && !spare_region(off)){
     if(!band_logged(tid,off)){ char b[180]; snprintf(b,sizeof b,"[band] %.1f tid=%llu off=+0x%llx name=%s\n",now_ms(),(unsigned long long)tid,(unsigned long long)off,nm); wstr(b); }
    }

    /* Freeze a known candidate ON SIGHT once armed, parked OR active (active kill-loop monitor never parks). */
    if(armed && known && !named && !in_set(g_susp,g_nsusp,tid)){
     uint64_t cur_pc=ufrel(thread_pc(th));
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

  double t=now_ms(); if(t-lasthb>=3000.0){ char b[128]; snprintf(b,sizeof b,"[alive] +%.1fs suspended=%d armed=%d ui=%d%s\n",(t-t0)/1000.0,kills,armed,atomic_load(&g_ui_active),phase?"":" [idle]"); wstr(b); lasthb=t; }
  usleep(phase?2000:3000000);
 }
 return 0;
}

/* ---------- LIVE RESUME CONTROL (exported; called from Frida) ---------- */
__attribute__((visibility("default"))) int ffec_list_frozen(void){
 char b[96]; snprintf(b,sizeof b,"[list] %.1f nsusp=%d\n",now_ms(),g_nsusp); wstr(b);
 for(int i=0;i<g_nsusp;i++){ char c[96]; snprintf(c,sizeof c,"[list] #%d tid=%llu\n",i,(unsigned long long)g_susp[i]); wstr(c);}
 return g_nsusp;
}
__attribute__((visibility("default"))) unsigned long long ffec_resume_frozen(int idx){
 if(idx<0 || idx>=g_nsusp){ char b[80]; snprintf(b,sizeof b,"[resume] %.1f bad idx=%d (nsusp=%d)\n",now_ms(),idx,g_nsusp); wstr(b); return 0; }
 uint64_t tid=g_susp[idx]; kern_return_t kr=KERN_FAILURE; uint64_t pc=~0ULL;
 thread_act_array_t arr=0; mach_msg_type_number_t n=0;
 if(task_threads(mach_task_self(),&arr,&n)==KERN_SUCCESS){
  for(mach_msg_type_number_t i=0;i<n;i++){
   if(thread_tid(arr[i])==tid){ pc=ufrel(thread_pc(arr[i])); kr=thread_resume(arr[i]); }
   mach_port_deallocate(mach_task_self(),arr[i]);
  }
  vm_deallocate(mach_task_self(),(vm_address_t)arr,n*sizeof(thread_act_t));
 }
 char b[180]; snprintf(b,sizeof b,"[resume] %.1f #%d tid=%llu pc=+0x%llx kr=%d%s\n",now_ms(),idx,(unsigned long long)tid,(unsigned long long)pc,kr,kr==KERN_SUCCESS?" RESUMED":" fail"); wstr(b);
 return tid;
}
__attribute__((visibility("default"))) unsigned long long ffec_refreeze(int idx){
 if(idx<0 || idx>=g_nsusp){ char b[80]; snprintf(b,sizeof b,"[refreeze] %.1f bad idx=%d (nsusp=%d)\n",now_ms(),idx,g_nsusp); wstr(b); return 0; }
 uint64_t tid=g_susp[idx]; kern_return_t kr=KERN_FAILURE; uint64_t pc=~0ULL;
 thread_act_array_t arr=0; mach_msg_type_number_t n=0;
 if(task_threads(mach_task_self(),&arr,&n)==KERN_SUCCESS){
  for(mach_msg_type_number_t i=0;i<n;i++){
   if(thread_tid(arr[i])==tid){ pc=ufrel(thread_pc(arr[i])); kr=thread_suspend(arr[i]); }
   mach_port_deallocate(mach_task_self(),arr[i]);
  }
  vm_deallocate(mach_task_self(),(vm_address_t)arr,n*sizeof(thread_act_t));
 }
 char b[180]; snprintf(b,sizeof b,"[refreeze] %.1f #%d tid=%llu pc=+0x%llx kr=%d%s\n",now_ms(),idx,(unsigned long long)tid,(unsigned long long)pc,kr,kr==KERN_SUCCESS?" FROZEN":" fail"); wstr(b);
 return tid;
}

/* ---------- check #1 exit block (compile-time interpose) ---------- */
static int g_nexit=0;
static void logbt(const char*w,int c){ char b[80]; snprintf(b,sizeof b,"\n>>> %s(%d) @%.1f BLOCKED (#%d)\n",w,c,now_ms(),++g_nexit); wstr(b);
 void*bt[16]; int k=backtrace(bt,16); for(int i=0;i<k&&i<8;i++){ uint64_t o=ufrel((uint64_t)(uintptr_t)bt[i]); char f[60]; if(o!=~0ULL) snprintf(f,sizeof f," bt[%d] UF+0x%llx\n",i,(unsigned long long)o); else snprintf(f,sizeof f," bt[%d] %p\n",i,bt[i]); wstr(f);} }
static void my_exit(int c){ logbt("exit",c); } static void my__exit(int c){ logbt("_exit",c); } static void my_abort(void){ logbt("abort",0); }
#define DYLD_INTERPOSE(_r,_e) __attribute__((used)) static struct{const void*r;const void*e;} \
 _ip_##_e __attribute__((section("__DATA,__interpose")))={(const void*)(unsigned long)&_r,(const void*)(unsigned long)&_e};
DYLD_INTERPOSE(my_exit,exit) DYLD_INTERPOSE(my__exit,_exit) DYLD_INTERPOSE(my_abort,abort)

/* ---------- load the Frida gadget AFTER defend() has frozen the monitors ---------- */
static void *gadget_loader(void *_){
 double wait_start=now_ms();
 while(!g_monitors_frozen && (now_ms()-wait_start)<25000.0) usleep(100000);
 usleep(500000); /* settle */
 int jit=is_jit_enabled();
 char b[320]; snprintf(b,sizeof b,"[gadget] %.1f frozen=%d jit=%d (%s) dlopen %s ...\n",now_ms(),g_monitors_frozen,jit,
  jit==1?"JIT_ON":(jit==0?"NO_JIT_will_grey_crash":"csops_unknown"),GADGET_PATH); wstr(b);
 void *h=dlopen(GADGET_PATH,RTLD_NOW|RTLD_GLOBAL);
 snprintf(b,sizeof b,"[gadget] %.1f dlopen -> %p%s%s\n",now_ms(),h,h?"":" err=",h?"":dlerror()); wstr(b);
 if(h){ g_gadget_loaded_ms=now_ms(); atomic_store(&g_gadget_loaded,1); }
 return 0;
}

__attribute__((constructor))
static void init(void){
 set_paths(); g_start=now_ms(); resolve_uf();
 g_main_tid=thread_tid(pthread_mach_thread_np(pthread_self()));
 char hdr[240]; snprintf(hdr,sizeof hdr,"\n=== ffec_wrapper_resume (combo4 + event-gate + live resume control) @%.1f UF=0x%llx main_tid=%llu ===\n",now_ms(),(unsigned long long)g_uf,(unsigned long long)g_main_tid); wstr(hdr);
 register_ui_observers();
 pthread_t d,g;
 if(pthread_create(&d,0,defend,0)==0) pthread_detach(d);
 if(pthread_create(&g,0,gadget_loader,0)==0) pthread_detach(g);
}
