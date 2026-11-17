/*
 * ffec_probe.c  --  §3 "the app that killed itself on attach" probe + neutralizer.
 *
 * Goal: find out whether the EARLY (~1s) death we hit on the first Frida/gadget attempts is the
 * classic iOS anti-debug / anti-inject family (ptrace(PT_DENY_ATTACH), sysctl(KERN_PROC)->P_TRACED,
 * csops entitlement inspection, getppid!=launchd, dyld-image enumeration, self-kill), and whether it
 * is defeatable with W^X-safe exported-symbol interposes ONLY -- the same mechanism as our exit/abort
 * hooks, touching ZERO __text (so it cannot wake the ~32s code-hash monitor, and cannot destabilize
 * boot the way thread-suspension did).
 *
 * This build runs on the boots-to-title UnityFramework (patches #1+#2 already applied). It will STILL
 * die at ~32s to the code-hash monitor -- that is expected and NOT what we are testing here. What we
 * read from the log:
 *   [ptrace]/[sysctl]/[csops]/[getppid]/[kill] lines  -> which §3 checks are actually ACTIVE, and when.
 *   "BLOCKED"/"cleared P_TRACED"                       -> we neutralized that check rootless, W^X-safe.
 *   >>> exit/abort(...) + bt[] +0x<UFoff>              -> if a check still calls exit, the caller's
 *                                                         UnityFramework offset pinpoints the §3 check.
 *   [alive] +Ns                                        -> survival timeline (did neutralizing §3 move it?).
 *
 * If §3 is active AND these interposes silence it, the Frida-GADGET path reopens: a gadget that keeps
 * __text pristine (no boot patches -> no 32s monitor) and neutralizes §3 + boot checks at runtime is
 * the real mod vehicle. If §3 never fires here, the early death was boot-integrity (check #1), not §3.
 *
 * Log -> <sandbox>/Documents/ffprobe.log (flushed per write so an uncatchable kill still leaves it).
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
#include <mach/mach.h>
#include <mach-o/dyld.h>

/* ---- prototypes not always in the iOS SDK ---- */
extern int ptrace(int request, pid_t pid, caddr_t addr, int data);
extern int csops(pid_t pid, unsigned int ops, void *useraddr, size_t usersize);
#ifndef PT_DENY_ATTACH
#define PT_DENY_ATTACH 31
#endif
#ifndef P_TRACED
#define P_TRACED 0x00000800
#endif

/* ---- logging ---- */
static char g_log[1200];
static uint64_t g_uf = 0;
static pthread_mutex_t g_lk = PTHREAD_MUTEX_INITIALIZER;
static void set_paths(void){ const char*h=getenv("HOME"); const char*b=(h&&*h)?h:"/tmp";
    snprintf(g_log,sizeof g_log,"%s/Documents/ffprobe.log",b); }
static void wstr(const char *s){ pthread_mutex_lock(&g_lk);
    int fd=open(g_log,O_WRONLY|O_APPEND|O_CREAT,0644); if(fd>=0){ (void)!write(fd,s,strlen(s)); close(fd);} pthread_mutex_unlock(&g_lk); }
static double now_ms(void){ struct timespec t; clock_gettime(CLOCK_MONOTONIC,&t); return t.tv_sec*1000.0 + t.tv_nsec/1e6; }
static uint64_t ufrel(uint64_t a){ if(!g_uf) return ~0ULL; uint64_t d=(a-g_uf)&0xFFFFFFFFULL; return d<0x0d000000ULL?d:~0ULL; }
static void resolve_uf(void){ uint32_t c=_dyld_image_count();
    for(uint32_t i=0;i<c;i++){ const char*n=_dyld_get_image_name(i);
        if(n && strstr(n,"UnityFramework")){ g_uf=(uint64_t)(uintptr_t)_dyld_get_image_header(i); return; } } }

/* ---- real fns resolved past our interpose (dlsym RTLD_NEXT avoids self-recursion) ---- */
typedef int   (*fn_ptrace_t)(int,pid_t,caddr_t,int);
typedef int   (*fn_sysctl_t)(int*,u_int,void*,size_t*,void*,size_t);
typedef int   (*fn_csops_t)(pid_t,unsigned int,void*,size_t);
typedef pid_t (*fn_getppid_t)(void);
typedef int   (*fn_kill_t)(pid_t,int);
typedef void  (*fn_exit_t)(int);
static fn_ptrace_t  g_ptrace=0;
static fn_sysctl_t  g_sysctl=0;
static fn_csops_t   g_csops=0;
static fn_getppid_t g_getppid=0;
static fn_kill_t    g_kill=0;
static fn_exit_t    g_real__exit=0;

/* per-check log caps so periodic probes don't flood the log */
static int c_ptrace=0, c_sysctl=0, c_csops=0, c_getppid=0, c_kill=0, c_dyld=0;
#define CAP 12

/* ---- §3 interposes: LOG + neutralize (ptrace/sysctl/kill), LOG-only (csops/getppid) ---- */
static int my_ptrace(int req, pid_t pid, caddr_t addr, int data){
    if(req==PT_DENY_ATTACH){
        char b[96]; snprintf(b,sizeof b,"[ptrace] %.1f PT_DENY_ATTACH -> BLOCKED (returned 0)\n",now_ms()); wstr(b);
        return 0;
    }
    if(c_ptrace++ < CAP){ char b[96]; snprintf(b,sizeof b,"[ptrace] %.1f req=%d (passed)\n",now_ms(),req); wstr(b); }
    return g_ptrace ? g_ptrace(req,pid,addr,data) : 0;
}
static int my_sysctl(int *name, u_int nl, void *oldp, size_t *oldlenp, void *newp, size_t newlen){
    int r = g_sysctl ? g_sysctl(name,nl,oldp,oldlenp,newp,newlen) : -1;
    if(r==0 && name && nl>=4 && name[0]==CTL_KERN && name[1]==KERN_PROC && name[2]==KERN_PROC_PID
       && oldp && oldlenp && *oldlenp>=sizeof(struct kinfo_proc)){
        struct kinfo_proc *kp=(struct kinfo_proc*)oldp;
        if(kp->kp_proc.p_flag & P_TRACED){
            kp->kp_proc.p_flag &= ~P_TRACED;
            char b[112]; snprintf(b,sizeof b,"[sysctl] %.1f KERN_PROC_PID: cleared P_TRACED (debugger hidden)\n",now_ms()); wstr(b);
        } else if(c_sysctl++ < CAP){
            char b[112]; snprintf(b,sizeof b,"[sysctl] %.1f KERN_PROC_PID debugger-check (not traced)\n",now_ms()); wstr(b);
        }
    }
    return r;
}
static int my_csops(pid_t pid, unsigned int ops, void *addr, size_t sz){
    if(c_csops++ < CAP){ char b[112]; snprintf(b,sizeof b,"[csops] %.1f ops=%u pid=%d (entitlement/codesign probe)\n",now_ms(),ops,pid); wstr(b); }
    return g_csops ? g_csops(pid,ops,addr,sz) : -1;
}
static pid_t my_getppid(void){
    pid_t pp = g_getppid ? g_getppid() : 1;
    if(c_getppid++ < CAP){ char b[80]; snprintf(b,sizeof b,"[getppid] %.1f -> %d\n",now_ms(),pp); wstr(b); }
    return pp;
}
static int my_kill(pid_t pid, int sig){
    if(pid==getpid() && (sig==SIGKILL||sig==SIGABRT||sig==SIGILL||sig==SIGTRAP||sig==SIGSEGV)){
        char b[112]; snprintf(b,sizeof b,"[kill] %.1f SELF kill(sig=%d) -> BLOCKED\n",now_ms(),sig); wstr(b);
        return 0;
    }
    if(c_kill++ < CAP){ char b[96]; snprintf(b,sizeof b,"[kill] %.1f pid=%d sig=%d (passed)\n",now_ms(),pid,sig); wstr(b); }
    return g_kill ? g_kill(pid,sig) : 0;
}

/* ---- exit/abort net with UnityFramework-offset backtrace (pinpoints a §3 check that bails via exit) ---- */
static volatile int g_fired=0;
static void logexit(const char*w,int c){ if(__sync_lock_test_and_set(&g_fired,1)) return;
    char b[128]; snprintf(b,sizeof b,"\n>>> %s(%d) @%.1f\n",w,c,now_ms()); wstr(b);
    void*bt[48]; int k=backtrace(bt,48);
    for(int i=0;i<k;i++){ uint64_t o=ufrel((uint64_t)(uintptr_t)bt[i]); char f[96];
        if(o!=~0ULL) snprintf(f,sizeof f,"   bt[%d] UF+0x%llx\n",i,(unsigned long long)o);
        else         snprintf(f,sizeof f,"   bt[%d] %p\n",i,bt[i]);
        wstr(f);} }
static void finish(int c){ if(g_real__exit) g_real__exit(c); _Exit(c); }
static void my_exit (int c){ logexit("exit", c); finish(c); }
static void my__exit(int c){ logexit("_exit",c); finish(c); }
static void my_abort(void) { logexit("abort",0); finish(134); }

#define DYLD_INTERPOSE(_r,_e) __attribute__((used)) static struct{const void*r;const void*e;} \
    _ip_##_e __attribute__((section("__DATA,__interpose")))={(const void*)(unsigned long)&_r,(const void*)(unsigned long)&_e};
DYLD_INTERPOSE(my_ptrace, ptrace)
DYLD_INTERPOSE(my_sysctl, sysctl)
DYLD_INTERPOSE(my_csops,  csops)
DYLD_INTERPOSE(my_getppid,getppid)
DYLD_INTERPOSE(my_kill,   kill)
DYLD_INTERPOSE(my_exit,   exit)
DYLD_INTERPOSE(my__exit,  _exit)
DYLD_INTERPOSE(my_abort,  abort)

/* ---- signal net: catches a crash-style kill (the ~32s null-jump is uncatchable CS, but others log) ---- */
static void on_signal(int sig,siginfo_t*info,void*u){ char h[200];
    int n=snprintf(h,sizeof h,"\n=== SIGNAL %d si_addr=%p @%.1f ===\n",sig,info?info->si_addr:0,now_ms());
    int fd=open(g_log,O_WRONLY|O_APPEND|O_CREAT,0644);
    if(fd>=0){ (void)!write(fd,h,n); void*bt[64]; int k=backtrace(bt,64); backtrace_symbols_fd(bt,k,fd); close(fd);} signal(sig,SIG_DFL); raise(sig); }

/* ---- heartbeat: survival timeline (did neutralizing §3 move the death?) ---- */
static void *beat(void *_){ double t0=now_ms();
    for(;;){ usleep(3000000); char b[80]; snprintf(b,sizeof b,"[alive] %.1f (+%.1fs)\n",now_ms(),(now_ms()-t0)/1000.0); wstr(b);} return 0; }

__attribute__((constructor))
static void init(void){
    set_paths();
    resolve_uf();
    g_ptrace =(fn_ptrace_t) dlsym(RTLD_NEXT,"ptrace");
    g_sysctl =(fn_sysctl_t) dlsym(RTLD_NEXT,"sysctl");
    g_csops  =(fn_csops_t)  dlsym(RTLD_NEXT,"csops");
    g_getppid=(fn_getppid_t)dlsym(RTLD_NEXT,"getppid");
    g_kill   =(fn_kill_t)   dlsym(RTLD_NEXT,"kill");
    g_real__exit=(fn_exit_t)dlsym(RTLD_NEXT,"_exit");
    static char alt[64*1024]; stack_t ss={.ss_sp=alt,.ss_size=sizeof alt,.ss_flags=0}; sigaltstack(&ss,0);
    struct sigaction sa; memset(&sa,0,sizeof sa); sa.sa_sigaction=on_signal; sa.sa_flags=SA_SIGINFO|SA_ONSTACK; sigemptyset(&sa.sa_mask);
    int sg[]={SIGSEGV,SIGBUS,SIGILL,SIGTRAP,SIGABRT}; for(unsigned i=0;i<sizeof sg/sizeof sg[0];i++) sigaction(sg[i],&sa,0);
    char hdr[200]; snprintf(hdr,sizeof hdr,"\n=== ffec_probe loaded @%.1f  UF base=%p  (ptrace=%p sysctl=%p csops=%p) ===\n",
        now_ms(),(void*)g_uf,(void*)g_ptrace,(void*)g_sysctl,(void*)g_csops); wstr(hdr);
    pthread_t h; if(pthread_create(&h,0,beat,0)==0) pthread_detach(h);
}
