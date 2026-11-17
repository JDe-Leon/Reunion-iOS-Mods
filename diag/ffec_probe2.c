/*
 * ffec_probe2.c  --  isolate the ~11ms SIGSEGV that ffec_probe (neutralizing §3 build) caused.
 *
 * ffec_probe added 5 interposes (ptrace/sysctl/csops/getppid/kill) WITH neutralization and the app
 * died ~11ms in (SIGSEGV, si_addr in the stack region), whereas the SAME UnityFramework with the
 * spawnfind/suspend dylibs (exit/abort interposes only) boots to title. So the 5 new interposes broke
 * startup. Two hypotheses:
 *   (1) the RASP self-verifies its anti-debug primitives -> crashes when ptrace/sysctl are hooked or
 *       when PT_DENY_ATTACH "succeeds" without really taking  (a real §3 finding), OR
 *   (2) our neutralization disturbed a legit early dependency (a plain bug, not a defense).
 *
 * This build splits them:
 *   - §3 interposes are now PASSIVE: log-and-passthrough, ZERO behavior change (no PT_DENY_ATTACH
 *     block, no P_TRACED clear, no self-kill block). If it now boots to title -> the crash was our
 *     NEUTRALIZATION (hyp 2), and we re-add defeats one family at a time. If it STILL dies ~11ms ->
 *     mere interposition is being detected/kills (hyp 1).
 *   - The signal handler now reads the FAULTING pc/lr/sp from the ucontext and runs dladdr() on them,
 *     so we get the exact IMAGE + offset of the crash site: our dylib (my bug), UnityFramework+off
 *     (deliberate anti-tamper crash), or libsystem (bad call). That line resolves which hypothesis.
 *
 * Still boots on patches #1+#2 and will die ~32s to the code-hash monitor if it survives startup.
 * Log -> <sandbox>/Documents/ffprobe2.log (flushed per write).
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
#include <sys/ucontext.h>
#include <mach/mach.h>
#include <mach/arm/thread_status.h>
#include <mach-o/dyld.h>

extern int ptrace(int request, pid_t pid, caddr_t addr, int data);
extern int csops(pid_t pid, unsigned int ops, void *useraddr, size_t usersize);
#ifndef PT_DENY_ATTACH
#define PT_DENY_ATTACH 31
#endif
#ifndef P_TRACED
#define P_TRACED 0x00000800
#endif

static char g_log[1200];
static uint64_t g_uf = 0;
static pthread_mutex_t g_lk = PTHREAD_MUTEX_INITIALIZER;
static void set_paths(void){ const char*h=getenv("HOME"); const char*b=(h&&*h)?h:"/tmp";
    snprintf(g_log,sizeof g_log,"%s/Documents/ffprobe2.log",b); }
static void wstr(const char *s){ pthread_mutex_lock(&g_lk);
    int fd=open(g_log,O_WRONLY|O_APPEND|O_CREAT,0644); if(fd>=0){ (void)!write(fd,s,strlen(s)); close(fd);} pthread_mutex_unlock(&g_lk); }
static double now_ms(void){ struct timespec t; clock_gettime(CLOCK_MONOTONIC,&t); return t.tv_sec*1000.0 + t.tv_nsec/1e6; }
static uint64_t ufrel(uint64_t a){ if(!g_uf) return ~0ULL; uint64_t d=(a-g_uf)&0xFFFFFFFFULL; return d<0x0d000000ULL?d:~0ULL; }
static void resolve_uf(void){ uint32_t c=_dyld_image_count();
    for(uint32_t i=0;i<c;i++){ const char*n=_dyld_get_image_name(i);
        if(n && strstr(n,"UnityFramework")){ g_uf=(uint64_t)(uintptr_t)_dyld_get_image_header(i); return; } } }
/* basename of a path */
static const char* base(const char*p){ if(!p) return "?"; const char*s=strrchr(p,'/'); return s?s+1:p; }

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

static int c_ptrace=0, c_sysctl=0, c_csops=0, c_getppid=0, c_kill=0;
#define CAP 16

/* ---- PASSIVE §3 interposes: log (capped) + straight passthrough, NO behavior change ---- */
static int my_ptrace(int req, pid_t pid, caddr_t addr, int data){
    if(req==PT_DENY_ATTACH || c_ptrace++ < CAP){ char b[112]; snprintf(b,sizeof b,"[ptrace] %.1f req=%d%s (passthrough)\n",now_ms(),req,req==PT_DENY_ATTACH?" PT_DENY_ATTACH":""); wstr(b); }
    return g_ptrace ? g_ptrace(req,pid,addr,data) : 0;
}
static int my_sysctl(int *name, u_int nl, void *oldp, size_t *oldlenp, void *newp, size_t newlen){
    int r = g_sysctl ? g_sysctl(name,nl,oldp,oldlenp,newp,newlen) : -1;
    if(name && nl>=3 && name[0]==CTL_KERN && name[1]==KERN_PROC && name[2]==KERN_PROC_PID && c_sysctl++ < CAP){
        int traced = (r==0 && oldp && oldlenp && *oldlenp>=sizeof(struct kinfo_proc)) ? ((((struct kinfo_proc*)oldp)->kp_proc.p_flag & P_TRACED)?1:0) : -1;
        char b[128]; snprintf(b,sizeof b,"[sysctl] %.1f KERN_PROC_PID debugger-check traced=%d (passthrough)\n",now_ms(),traced); wstr(b);
    }
    return r;
}
static int my_csops(pid_t pid, unsigned int ops, void *addr, size_t sz){
    if(c_csops++ < CAP){ char b[112]; snprintf(b,sizeof b,"[csops] %.1f ops=%u pid=%d (passthrough)\n",now_ms(),ops,pid); wstr(b); }
    return g_csops ? g_csops(pid,ops,addr,sz) : -1;
}
static pid_t my_getppid(void){
    pid_t pp = g_getppid ? g_getppid() : 1;
    if(c_getppid++ < CAP){ char b[80]; snprintf(b,sizeof b,"[getppid] %.1f -> %d (passthrough)\n",now_ms(),pp); wstr(b); }
    return pp;
}
static int my_kill(pid_t pid, int sig){
    if((pid==getpid()) || c_kill++ < CAP){ char b[112]; snprintf(b,sizeof b,"[kill] %.1f pid=%d(self=%d) sig=%d (passthrough)\n",now_ms(),pid,pid==getpid(),sig); wstr(b); }
    return g_kill ? g_kill(pid,sig) : 0;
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

/* ---- crash handler: report the FAULTING pc/lr/sp + their images (dladdr) -> pinpoints the crash site ---- */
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
        uint64_t fp=(uint64_t)arm_thread_state64_get_fp(uc->uc_mcontext->__ss);
        idline("pc",pc); idline("lr",lr); { char b[64]; snprintf(b,sizeof b,"   sp=0x%llx fp=0x%llx\n",(unsigned long long)sp,(unsigned long long)fp); wstr(b); }
    }
    signal(sig,SIG_DFL); raise(sig);
}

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
    static char alt[128*1024]; stack_t ss={.ss_sp=alt,.ss_size=sizeof alt,.ss_flags=0}; sigaltstack(&ss,0);
    struct sigaction sa; memset(&sa,0,sizeof sa); sa.sa_sigaction=on_signal; sa.sa_flags=SA_SIGINFO|SA_ONSTACK; sigemptyset(&sa.sa_mask);
    int sg[]={SIGSEGV,SIGBUS,SIGILL,SIGTRAP}; for(unsigned i=0;i<sizeof sg/sizeof sg[0];i++) sigaction(sg[i],&sa,0);
    char hdr[220]; snprintf(hdr,sizeof hdr,"\n=== ffec_probe2 (PASSIVE) loaded @%.1f  UF base=%p (ptrace=%p sysctl=%p csops=%p getppid=%p kill=%p) ===\n",
        now_ms(),(void*)g_uf,(void*)g_ptrace,(void*)g_sysctl,(void*)g_csops,(void*)g_getppid,(void*)g_kill); wstr(hdr);
    pthread_t h; if(pthread_create(&h,0,beat,0)==0) pthread_detach(h);
}
