/*
 * ffec_probe3.c  --  the §3 passive probe, with the recursion bug fixed.
 *
 * probe2 proved the ~11ms SIGSEGV in probe1/probe2 was MY bug, not the anti-tamper:
 * dlsym(RTLD_NEXT,"sysctl") returned our OWN my_sysctl (a known DYLD_INTERPOSE+dlsym gotcha), so
 * my_sysctl -> g_sysctl() -> my_sysctl ... recursed until the stack overflowed. Crash pc+lr were both
 * in libffecmods (my_sysctl); all five "real" pointers resolved inside our dylib. So §3 was never
 * actually tested yet.
 *
 * FIX: call the originals through the raw syscall() path, which we never interpose -> straight to the
 * kernel, cannot recurse. Fully PASSIVE (real behavior preserved, log-only) so we get a clean reading:
 *   - Boots to title (then ~32s code-hash death) -> an injected dylib that only OBSERVES is tolerated;
 *     the Frida-gadget deliverable is viable and we move to neutralizing checks #1/#2 at runtime.
 *   - Dies early with crash pc in UnityFramework -> mere injection/observation is actively killed
 *     (the real wall for a non-JB gadget IPA); the dladdr line says exactly where.
 *
 * Goal context: a sign-and-install, NON-jailbroken gadget IPA (like PC/Android). JB is out of scope.
 * Log -> <sandbox>/Documents/ffprobe3.log (flushed per write).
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
#include <mach/mach.h>
#include <mach/arm/thread_status.h>
#include <mach-o/dyld.h>

/* not declared in the iOS SDK headers; needed so the interpose can take their address */
extern int ptrace(int request, pid_t pid, caddr_t addr, int data);
extern int csops(pid_t pid, unsigned int ops, void *useraddr, size_t usersize);

#ifndef PT_DENY_ATTACH
#define PT_DENY_ATTACH 31
#endif
#ifndef P_TRACED
#define P_TRACED 0x00000800
#endif
/* raw syscall numbers (stable on Darwin/xnu); fall back to literals if the SDK lacks the macro */
#ifndef SYS___sysctl
#define SYS___sysctl 202
#endif
#ifndef SYS_ptrace
#define SYS_ptrace 26
#endif
#ifndef SYS_csops
#define SYS_csops 169
#endif
#ifndef SYS_getppid
#define SYS_getppid 39
#endif

static char g_log[1200];
static uint64_t g_uf = 0;
static pthread_mutex_t g_lk = PTHREAD_MUTEX_INITIALIZER;
static void set_paths(void){ const char*h=getenv("HOME"); const char*b=(h&&*h)?h:"/tmp";
    snprintf(g_log,sizeof g_log,"%s/Documents/ffprobe3.log",b); }
static void wstr(const char *s){ pthread_mutex_lock(&g_lk);
    int fd=open(g_log,O_WRONLY|O_APPEND|O_CREAT,0644); if(fd>=0){ (void)!write(fd,s,strlen(s)); close(fd);} pthread_mutex_unlock(&g_lk); }
static double now_ms(void){ struct timespec t; clock_gettime(CLOCK_MONOTONIC,&t); return t.tv_sec*1000.0 + t.tv_nsec/1e6; }
static uint64_t ufrel(uint64_t a){ if(!g_uf) return ~0ULL; uint64_t d=(a-g_uf)&0xFFFFFFFFULL; return d<0x0d000000ULL?d:~0ULL; }
static void resolve_uf(void){ uint32_t c=_dyld_image_count();
    for(uint32_t i=0;i<c;i++){ const char*n=_dyld_get_image_name(i);
        if(n && strstr(n,"UnityFramework")){ g_uf=(uint64_t)(uintptr_t)_dyld_get_image_header(i); return; } } }
static const char* base(const char*p){ if(!p) return "?"; const char*s=strrchr(p,'/'); return s?s+1:p; }

static int c_ptrace=0, c_sysctl=0, c_csops=0, c_getppid=0;
#define CAP 16

/* ---- PASSIVE §3 interposes: log (capped) + raw-syscall passthrough (no libc wrapper -> no recursion) ---- */
static int my_ptrace(int req, pid_t pid, caddr_t addr, int data){
    if(req==PT_DENY_ATTACH || c_ptrace++ < CAP){ char b[112]; snprintf(b,sizeof b,"[ptrace] %.1f req=%d%s (passthrough)\n",now_ms(),req,req==PT_DENY_ATTACH?" PT_DENY_ATTACH":""); wstr(b); }
    return (int)syscall(SYS_ptrace, req, pid, addr, data);
}
static int my_sysctl(int *name, u_int nl, void *oldp, size_t *oldlenp, void *newp, size_t newlen){
    int r = (int)syscall(SYS___sysctl, name, nl, oldp, oldlenp, newp, newlen);
    if(name && nl>=3 && name[0]==CTL_KERN && name[1]==KERN_PROC && name[2]==KERN_PROC_PID && c_sysctl++ < CAP){
        int traced = (r==0 && oldp && oldlenp && *oldlenp>=sizeof(struct kinfo_proc)) ? ((((struct kinfo_proc*)oldp)->kp_proc.p_flag & P_TRACED)?1:0) : -1;
        char b[128]; snprintf(b,sizeof b,"[sysctl] %.1f KERN_PROC_PID debugger-check traced=%d (passthrough)\n",now_ms(),traced); wstr(b);
    }
    return r;
}
static int my_csops(pid_t pid, unsigned int ops, void *addr, size_t sz){
    if(c_csops++ < CAP){ char b[112]; snprintf(b,sizeof b,"[csops] %.1f ops=%u pid=%d (passthrough)\n",now_ms(),ops,pid); wstr(b); }
    return (int)syscall(SYS_csops, pid, ops, addr, sz);
}
static pid_t my_getppid(void){
    pid_t pp = (pid_t)syscall(SYS_getppid);
    if(c_getppid++ < CAP){ char b[80]; snprintf(b,sizeof b,"[getppid] %.1f -> %d (passthrough)\n",now_ms(),pp); wstr(b); }
    return pp;
}

/* ---- exit/abort net ---- */
static volatile int g_fired=0;
static void logexit(const char*w,int c){ if(__sync_lock_test_and_set(&g_fired,1)) return;
    char b[128]; snprintf(b,sizeof b,"\n>>> %s(%d) @%.1f\n",w,c,now_ms()); wstr(b);
    void*bt[48]; int k=backtrace(bt,48);
    for(int i=0;i<k;i++){ uint64_t o=ufrel((uint64_t)(uintptr_t)bt[i]); Dl_info di; char f[160];
        if(o!=~0ULL) snprintf(f,sizeof f,"   bt[%d] UF+0x%llx\n",i,(unsigned long long)o);
        else if(dladdr(bt[i],&di)) snprintf(f,sizeof f,"   bt[%d] %s+0x%lx\n",i,base(di.dli_fname),(unsigned long)((uintptr_t)bt[i]-(uintptr_t)di.dli_fbase));
        else snprintf(f,sizeof f,"   bt[%d] %p\n",i,bt[i]);
        wstr(f);} }
static void finish(int c){ _Exit(c); }   /* _Exit is a distinct, un-interposed symbol -> no recursion */
static void my_exit (int c){ logexit("exit", c); finish(c); }
static void my__exit(int c){ logexit("_exit",c); finish(c); }
static void my_abort(void) { logexit("abort",0); finish(134); }

#define DYLD_INTERPOSE(_r,_e) __attribute__((used)) static struct{const void*r;const void*e;} \
    _ip_##_e __attribute__((section("__DATA,__interpose")))={(const void*)(unsigned long)&_r,(const void*)(unsigned long)&_e};
DYLD_INTERPOSE(my_ptrace, ptrace)
DYLD_INTERPOSE(my_sysctl, sysctl)
DYLD_INTERPOSE(my_csops,  csops)
DYLD_INTERPOSE(my_getppid,getppid)
DYLD_INTERPOSE(my_exit,   exit)
DYLD_INTERPOSE(my__exit,  _exit)
DYLD_INTERPOSE(my_abort,  abort)

/* ---- crash handler: faulting pc/lr + their images (dladdr) ---- */
static void idline(const char*tag, uint64_t a){ Dl_info di; char b[224]; uint64_t o=ufrel(a);
    if(o!=~0ULL) snprintf(b,sizeof b,"   %s=0x%llx = UF+0x%llx\n",tag,(unsigned long long)a,(unsigned long long)o);
    else if(dladdr((void*)(uintptr_t)a,&di)) snprintf(b,sizeof b,"   %s=0x%llx = %s+0x%lx (%s)\n",tag,(unsigned long long)a,base(di.dli_fname),(unsigned long)(a-(uintptr_t)di.dli_fbase),di.dli_sname?di.dli_sname:"?");
    else snprintf(b,sizeof b,"   %s=0x%llx = (unmapped/anon)\n",tag,(unsigned long long)a);
    wstr(b); }
static void on_signal(int sig,siginfo_t*info,void*u){
    char h[200]; int n=snprintf(h,sizeof h,"\n=== SIGNAL %d si_addr=%p @%.1f ===\n",sig,info?info->si_addr:0,now_ms()); wstr(h);
    if(u){ ucontext_t *uc=(ucontext_t*)u;
        uint64_t pc=arm_thread_state64_get_pc(uc->uc_mcontext->__ss);
        uint64_t lr=(uint64_t)arm_thread_state64_get_lr(uc->uc_mcontext->__ss);
        uint64_t sp=(uint64_t)arm_thread_state64_get_sp(uc->uc_mcontext->__ss);
        idline("pc",pc); idline("lr",lr); { char b[64]; snprintf(b,sizeof b,"   sp=0x%llx\n",(unsigned long long)sp); wstr(b); }
    }
    signal(sig,SIG_DFL); raise(sig);
}

static void *beat(void *_){ double t0=now_ms();
    for(;;){ usleep(3000000); char b[80]; snprintf(b,sizeof b,"[alive] %.1f (+%.1fs)\n",now_ms(),(now_ms()-t0)/1000.0); wstr(b);} return 0; }

__attribute__((constructor))
static void init(void){
    set_paths();
    resolve_uf();
    static char alt[128*1024]; stack_t ss={.ss_sp=alt,.ss_size=sizeof alt,.ss_flags=0}; sigaltstack(&ss,0);
    struct sigaction sa; memset(&sa,0,sizeof sa); sa.sa_sigaction=on_signal; sa.sa_flags=SA_SIGINFO|SA_ONSTACK; sigemptyset(&sa.sa_mask);
    int sg[]={SIGSEGV,SIGBUS,SIGILL,SIGTRAP}; for(unsigned i=0;i<sizeof sg/sizeof sg[0];i++) sigaction(sg[i],&sa,0);
    char hdr[200]; snprintf(hdr,sizeof hdr,"\n=== ffec_probe3 (PASSIVE, raw-syscall) loaded @%.1f  UF base=%p ===\n",now_ms(),(void*)g_uf); wstr(hdr);
    pthread_t h; if(pthread_create(&h,0,beat,0)==0) pthread_detach(h);
}
