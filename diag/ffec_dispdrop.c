/*
 * ffec_dispdrop.c  (v2)  --  defeat check #2 at RUNTIME, no __text patch, on the PRISTINE UnityFramework.
 *
 * v1 gave NO log => it crashed before the constructor could even write its header. Cause: interposing
 * dispatch_async, which is called constantly and VERY early (during startup, possibly before our
 * constructor resolves the real pointer), so an interposed dispatch_async forwarding to a NULL original
 * crashes instantly. FIX in v2:
 *   - interpose ONLY dispatch_after / dispatch_after_f (check #2 is a ~2.9s DEFERRED main-queue block =
 *     dispatch_after; the _after variants are low-volume and not on the dyld/early-init hot path);
 *   - write the header FIRST so we always get a log proving the constructor ran;
 *   - NULL-guard the wrappers (if the real isn't resolved yet, log once and drop rather than call NULL);
 *   - resolve the reals from libdispatch by explicit handle and VERIFY (dladdr) they aren't our dylib.
 *
 * check #2 (from ffexitblock): deferred main-queue block -> FUNC_C(UF+0x887bbe0) -> FUNC_B(0xaabde48)
 * -> FUNC_A(0xaabc050) -> exit(0); running FUNC_A/B arms a silent fallback. We DROP the dispatch_after
 * whose target invoke is in the check-#2 window [0x887b000,0x887c000) so FUNC_C/B/A never run.
 *
 * Success = reaches title AND survives past ~32s  -> pristine __text => dormant 32s monitor, AND a real
 * runtime defeat of check #2. If check #2 instead arrives via dispatch_async, we'll see NO drop line and
 * the exit backtrace returns -> then we add a guarded async interpose.
 *
 * Log -> <sandbox>/Documents/ffdispdrop.log (flushed per write).
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <dlfcn.h>
#include <execinfo.h>
#include <pthread.h>
#include <unistd.h>
#include <signal.h>
#include <fcntl.h>
#include <time.h>
#include <sys/types.h>
#include <sys/sysctl.h>
#include <sys/syscall.h>
#include <sys/ucontext.h>
#include <dispatch/dispatch.h>
#include <mach/mach.h>
#include <mach/arm/thread_status.h>
#include <mach-o/dyld.h>

#ifndef SYS___sysctl
#define SYS___sysctl 202
#endif
#ifndef P_TRACED
#define P_TRACED 0x00000800
#endif
#define C2_LO 0x0887b000ULL
#define C2_HI 0x0887c000ULL

static char g_log[1200];
static uint64_t g_uf = 0;
static pthread_mutex_t g_lk = PTHREAD_MUTEX_INITIALIZER;
static void set_paths(void){ const char*h=getenv("HOME"); const char*b=(h&&*h)?h:"/tmp";
    snprintf(g_log,sizeof g_log,"%s/Documents/ffdispdrop.log",b); }
static void wstr(const char *s){ pthread_mutex_lock(&g_lk);
    int fd=open(g_log,O_WRONLY|O_APPEND|O_CREAT,0644); if(fd>=0){ (void)!write(fd,s,strlen(s)); close(fd);} pthread_mutex_unlock(&g_lk); }
static double now_ms(void){ struct timespec t; clock_gettime(CLOCK_MONOTONIC,&t); return t.tv_sec*1000.0 + t.tv_nsec/1e6; }
static uint64_t ufrel(uint64_t a){ if(!g_uf||!a) return ~0ULL; uint64_t d=(a-g_uf)&0xFFFFFFFFULL; return d<0x0d000000ULL?d:~0ULL; }
static void resolve_uf(void){ uint32_t c=_dyld_image_count();
    for(uint32_t i=0;i<c;i++){ const char*n=_dyld_get_image_name(i);
        if(n && strstr(n,"UnityFramework")){ g_uf=(uint64_t)(uintptr_t)_dyld_get_image_header(i); return; } } }
static const char* base(const char*p){ if(!p) return "?"; const char*s=strrchr(p,'/'); return s?s+1:p; }
static uint64_t block_invoke(void *blk){ if(!blk) return 0; return *(uint64_t*)((char*)blk + 16); }

typedef void (*after_t)(dispatch_time_t,dispatch_queue_t,dispatch_block_t);
typedef void (*afterf_t)(dispatch_time_t,dispatch_queue_t,void*,dispatch_function_t);
static after_t  g_after=0;  static afterf_t g_afterf=0;
static volatile int g_warn_after=0;

static int g_dropped=0, c_log=0;
#define LOGCAP 100
static int drop_target(uint64_t fn, const char *via){
    uint64_t o=ufrel(fn);
    if(o==~0ULL) return 0;
    int drop=(o>=C2_LO && o<C2_HI);
    if(drop || c_log++ < LOGCAP){ char b[160]; snprintf(b,sizeof b,"[disp] %.1f %s UF+0x%llx%s\n",
        now_ms(),via,(unsigned long long)o,drop?"  <== DROP (check #2)":""); wstr(b); }
    if(drop) g_dropped++;
    return drop;
}
static void my_after(dispatch_time_t w, dispatch_queue_t q, dispatch_block_t b){
    if(drop_target(block_invoke(b),"after ")) return;
    if(g_after){ g_after(w,q,b); return; }
    if(!g_warn_after){ g_warn_after=1; wstr("[warn] dispatch_after before real resolved; forwarding skipped\n"); }
}
static void my_afterf(dispatch_time_t w, dispatch_queue_t q, void*c, dispatch_function_t f){
    if(drop_target((uint64_t)(uintptr_t)f,"afterf")) return;
    if(g_afterf){ g_afterf(w,q,c,f); return; }
    if(f) f(c);   /* _f has a plain function; running it inline is safe enough as a fallback */
}

static int c_sysctl=0;
static int my_sysctl(int *name, u_int nl, void *oldp, size_t *oldlenp, void *newp, size_t newlen){
    int r = (int)syscall(SYS___sysctl, name, nl, oldp, oldlenp, newp, newlen);
    if(name && nl>=3 && name[0]==CTL_KERN && name[1]==KERN_PROC && name[2]==KERN_PROC_PID && c_sysctl++ < 16){
        int traced = (r==0 && oldp && oldlenp && *oldlenp>=sizeof(struct kinfo_proc)) ? ((((struct kinfo_proc*)oldp)->kp_proc.p_flag & P_TRACED)?1:0) : -1;
        char b[128]; snprintf(b,sizeof b,"[sysctl] %.1f KERN_PROC_PID traced=%d\n",now_ms(),traced); wstr(b);
    }
    return r;
}

static int g_nexit=0;
static void logbt(const char*w,int c){ char b[128]; snprintf(b,sizeof b,"\n>>> %s(%d) @%.1f BLOCKED (#%d)\n",w,c,now_ms(),++g_nexit); wstr(b);
    void*bt[40]; int k=backtrace(bt,40);
    for(int i=0;i<k&&i<20;i++){ uint64_t o=ufrel((uint64_t)(uintptr_t)bt[i]); Dl_info di; char f[160];
        if(o!=~0ULL) snprintf(f,sizeof f,"   bt[%d] UF+0x%llx\n",i,(unsigned long long)o);
        else if(dladdr(bt[i],&di)) snprintf(f,sizeof f,"   bt[%d] %s+0x%lx\n",i,base(di.dli_fname),(unsigned long)((uintptr_t)bt[i]-(uintptr_t)di.dli_fbase));
        else snprintf(f,sizeof f,"   bt[%d] %p\n",i,bt[i]); wstr(f);} }
static void my_exit(int c){ logbt("exit",c); }
static void my__exit(int c){ logbt("_exit",c); }
static void my_abort(void){ logbt("abort",0); }

#define DYLD_INTERPOSE(_r,_e) __attribute__((used)) static struct{const void*r;const void*e;} \
    _ip_##_e __attribute__((section("__DATA,__interpose")))={(const void*)(unsigned long)&_r,(const void*)(unsigned long)&_e};
DYLD_INTERPOSE(my_after,  dispatch_after)
DYLD_INTERPOSE(my_afterf, dispatch_after_f)
DYLD_INTERPOSE(my_sysctl, sysctl)
DYLD_INTERPOSE(my_exit,   exit)
DYLD_INTERPOSE(my__exit,  _exit)
DYLD_INTERPOSE(my_abort,  abort)

static void idline(const char*tag, uint64_t a){ Dl_info di; char b[224]; uint64_t o=ufrel(a);
    if(o!=~0ULL) snprintf(b,sizeof b,"   %s=0x%llx = UF+0x%llx\n",tag,(unsigned long long)a,(unsigned long long)o);
    else if(dladdr((void*)(uintptr_t)a,&di)) snprintf(b,sizeof b,"   %s=0x%llx = %s+0x%lx (%s)\n",tag,(unsigned long long)a,base(di.dli_fname),(unsigned long)(a-(uintptr_t)di.dli_fbase),di.dli_sname?di.dli_sname:"?");
    else snprintf(b,sizeof b,"   %s=0x%llx = (unmapped)\n",tag,(unsigned long long)a); wstr(b); }
static void on_signal(int sig,siginfo_t*info,void*u){ char h[200]; int n=snprintf(h,sizeof h,"\n=== SIGNAL %d si_addr=%p @%.1f ===\n",sig,info?info->si_addr:0,now_ms()); wstr(h);
    if(u){ ucontext_t *uc=(ucontext_t*)u; idline("pc",arm_thread_state64_get_pc(uc->uc_mcontext->__ss)); idline("lr",(uint64_t)arm_thread_state64_get_lr(uc->uc_mcontext->__ss)); }
    signal(sig,SIG_DFL); raise(sig); }

static void *beat(void *_){ double t0=now_ms();
    for(;;){ usleep(3000000); char b[96]; snprintf(b,sizeof b,"[alive] %.1f (+%.1fs) dropped=%d exits=%d\n",now_ms(),(now_ms()-t0)/1000.0,g_dropped,g_nexit); wstr(b);} return 0; }

__attribute__((constructor))
static void init(void){
    set_paths(); resolve_uf();
    char hdr[160]; snprintf(hdr,sizeof hdr,"\n=== ffec_dispdrop v2 loaded @%.1f UF=%p ===\n",now_ms(),(void*)g_uf); wstr(hdr);
    void *h=dlopen("/usr/lib/system/libdispatch.dylib",RTLD_NOW|RTLD_NOLOAD);
    if(!h) h=dlopen("/usr/lib/libSystem.B.dylib",RTLD_NOW|RTLD_NOLOAD);
    if(h){ g_after=(after_t)dlsym(h,"dispatch_after"); g_afterf=(afterf_t)dlsym(h,"dispatch_after_f"); }
    Dl_info di; const char*wa=(g_after&&dladdr((void*)g_after,&di))?base(di.dli_fname):"NULL";
    char r[160]; snprintf(r,sizeof r,"[resolve] after=%p(%s) afterf=%p  (must be libdispatch, not libffecmods)\n",(void*)g_after,wa,(void*)g_afterf); wstr(r);
    static char alt[128*1024]; stack_t ss={.ss_sp=alt,.ss_size=sizeof alt,.ss_flags=0}; sigaltstack(&ss,0);
    struct sigaction sa; memset(&sa,0,sizeof sa); sa.sa_sigaction=on_signal; sa.sa_flags=SA_SIGINFO|SA_ONSTACK; sigemptyset(&sa.sa_mask);
    int sg[]={SIGSEGV,SIGBUS,SIGILL,SIGTRAP}; for(unsigned i=0;i<sizeof sg/sizeof sg[0];i++) sigaction(sg[i],&sa,0);
    pthread_t t; if(pthread_create(&t,0,beat,0)==0) pthread_detach(t);
}
