/*
 * ffec_exitblock.c  --  run on the PRISTINE (unpatched) UnityFramework; BLOCK checks #1/#2's exits at
 * runtime and see how far boot gets, to validate the "dormant monitor on pristine __text" architecture.
 *
 * Established facts this build acts on:
 *   - Injection is TOLERATED (probe3 reached title + survived to the ~32s monitor). §3 is just a passive
 *     sysctl(KERN_PROC_PID) debugger poll that reads traced=0 -> not a barrier.
 *   - Two INDEPENDENT triggers: checks #1/#2 detect the RE-SIGN (fire at boot via exit on ANY re-signed
 *     build); the ~32s monitor detects __text MODIFICATION (code hash). Re-signing doesn't touch __text,
 *     so a PRISTINE-__text re-signed binary should leave the 32s monitor DORMANT.
 *
 * Architecture under test: keep __text pristine (no NOP patches) -> monitor asleep -> defeat #1/#2 at
 * RUNTIME. Here we defeat them the crudest way: interpose exit/_exit/abort and BLOCK them (log the
 * UnityFramework-offset backtrace of each, then return instead of terminating). Outcomes:
 *   - Reaches title AND survives past ~32s  -> CONFIRMS the monitor is dormant on pristine __text; the
 *     architecture works and we move to a clean, targeted #1/#2 runtime defeat (+ Frida gadget).
 *   - Dies after we block the exits (check #2's "fallback kill")  -> the crash handler + the exit
 *     backtraces pinpoint check #1/#2's call sites AND capture what the fallback actually is.
 *
 * Log -> <sandbox>/Documents/ffexitblock.log (flushed per write).  NOTE: blocking exit() globally is a
 * diagnostic hack (a real build would neutralize the specific check), acceptable for this test.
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

extern int ptrace(int request, pid_t pid, caddr_t addr, int data);
#ifndef SYS___sysctl
#define SYS___sysctl 202
#endif
#ifndef P_TRACED
#define P_TRACED 0x00000800
#endif

static char g_log[1200];
static uint64_t g_uf = 0;
static pthread_mutex_t g_lk = PTHREAD_MUTEX_INITIALIZER;
static void set_paths(void){ const char*h=getenv("HOME"); const char*b=(h&&*h)?h:"/tmp";
    snprintf(g_log,sizeof g_log,"%s/Documents/ffexitblock.log",b); }
static void wstr(const char *s){ pthread_mutex_lock(&g_lk);
    int fd=open(g_log,O_WRONLY|O_APPEND|O_CREAT,0644); if(fd>=0){ (void)!write(fd,s,strlen(s)); close(fd);} pthread_mutex_unlock(&g_lk); }
static double now_ms(void){ struct timespec t; clock_gettime(CLOCK_MONOTONIC,&t); return t.tv_sec*1000.0 + t.tv_nsec/1e6; }
static uint64_t ufrel(uint64_t a){ if(!g_uf) return ~0ULL; uint64_t d=(a-g_uf)&0xFFFFFFFFULL; return d<0x0d000000ULL?d:~0ULL; }
static void resolve_uf(void){ uint32_t c=_dyld_image_count();
    for(uint32_t i=0;i<c;i++){ const char*n=_dyld_get_image_name(i);
        if(n && strstr(n,"UnityFramework")){ g_uf=(uint64_t)(uintptr_t)_dyld_get_image_header(i); return; } } }
static const char* base(const char*p){ if(!p) return "?"; const char*s=strrchr(p,'/'); return s?s+1:p; }

/* ---- PASSIVE §3 sysctl logger (raw-syscall passthrough -> no recursion) ---- */
static int c_sysctl=0; static int c_ptrace=0;
#define CAP 16
static int my_ptrace(int req, pid_t pid, caddr_t addr, int data){
    if(c_ptrace++ < CAP){ char b[96]; snprintf(b,sizeof b,"[ptrace] %.1f req=%d (passthrough)\n",now_ms(),req); wstr(b); }
    return (int)syscall(SYS_ptrace, req, pid, addr, data);
}
static int my_sysctl(int *name, u_int nl, void *oldp, size_t *oldlenp, void *newp, size_t newlen){
    int r = (int)syscall(SYS___sysctl, name, nl, oldp, oldlenp, newp, newlen);
    if(name && nl>=3 && name[0]==CTL_KERN && name[1]==KERN_PROC && name[2]==KERN_PROC_PID && c_sysctl++ < CAP){
        int traced = (r==0 && oldp && oldlenp && *oldlenp>=sizeof(struct kinfo_proc)) ? ((((struct kinfo_proc*)oldp)->kp_proc.p_flag & P_TRACED)?1:0) : -1;
        char b[128]; snprintf(b,sizeof b,"[sysctl] %.1f KERN_PROC_PID debugger-check traced=%d\n",now_ms(),traced); wstr(b);
    }
    return r;
}

/* ---- exit/abort net: LOG UF-offset backtrace, then BLOCK (return) instead of terminating ---- */
static int g_nexit=0;
static void logbt(const char*w,int c){
    char b[128]; snprintf(b,sizeof b,"\n>>> %s(%d) @%.1f BLOCKED (#%d)\n",w,c,now_ms(),++g_nexit); wstr(b);
    void*bt[48]; int k=backtrace(bt,48);
    for(int i=0;i<k && i<24;i++){ uint64_t o=ufrel((uint64_t)(uintptr_t)bt[i]); Dl_info di; char f[160];
        if(o!=~0ULL) snprintf(f,sizeof f,"   bt[%d] UF+0x%llx\n",i,(unsigned long long)o);
        else if(dladdr(bt[i],&di)) snprintf(f,sizeof f,"   bt[%d] %s+0x%lx (%s)\n",i,base(di.dli_fname),(unsigned long)((uintptr_t)bt[i]-(uintptr_t)di.dli_fbase),di.dli_sname?di.dli_sname:"?");
        else snprintf(f,sizeof f,"   bt[%d] %p\n",i,bt[i]);
        wstr(f);} }
static void my_exit (int c){ logbt("exit", c); }       /* return -> caller continues as if exit returned */
static void my__exit(int c){ logbt("_exit",c); }
static void my_abort(void) { logbt("abort",0); }

#define DYLD_INTERPOSE(_r,_e) __attribute__((used)) static struct{const void*r;const void*e;} \
    _ip_##_e __attribute__((section("__DATA,__interpose")))={(const void*)(unsigned long)&_r,(const void*)(unsigned long)&_e};
DYLD_INTERPOSE(my_ptrace, ptrace)
DYLD_INTERPOSE(my_sysctl, sysctl)
DYLD_INTERPOSE(my_exit,   exit)
DYLD_INTERPOSE(my__exit,  _exit)
DYLD_INTERPOSE(my_abort,  abort)

/* ---- crash handler: faulting pc/lr + their images (captures check #2's fallback kill) ---- */
static void idline(const char*tag, uint64_t a){ Dl_info di; char b[224]; uint64_t o=ufrel(a);
    if(o!=~0ULL) snprintf(b,sizeof b,"   %s=0x%llx = UF+0x%llx\n",tag,(unsigned long long)a,(unsigned long long)o);
    else if(dladdr((void*)(uintptr_t)a,&di)) snprintf(b,sizeof b,"   %s=0x%llx = %s+0x%lx (%s)\n",tag,(unsigned long long)a,base(di.dli_fname),(unsigned long)(a-(uintptr_t)di.dli_fbase),di.dli_sname?di.dli_sname:"?");
    else snprintf(b,sizeof b,"   %s=0x%llx = (unmapped/anon)\n",tag,(unsigned long long)a);
    wstr(b); }
static void on_signal(int sig,siginfo_t*info,void*u){
    char h[200]; int n=snprintf(h,sizeof h,"\n=== SIGNAL %d si_addr=%p @%.1f ===\n",sig,info?info->si_addr:0,now_ms()); wstr(h);
    if(u){ ucontext_t *uc=(ucontext_t*)u;
        idline("pc",arm_thread_state64_get_pc(uc->uc_mcontext->__ss));
        idline("lr",(uint64_t)arm_thread_state64_get_lr(uc->uc_mcontext->__ss));
    }
    signal(sig,SIG_DFL); raise(sig);
}

static void *beat(void *_){ double t0=now_ms();
    for(;;){ usleep(3000000); char b[80]; snprintf(b,sizeof b,"[alive] %.1f (+%.1fs) exitsBlocked=%d\n",now_ms(),(now_ms()-t0)/1000.0,g_nexit); wstr(b);} return 0; }

__attribute__((constructor))
static void init(void){
    set_paths();
    resolve_uf();
    static char alt[128*1024]; stack_t ss={.ss_sp=alt,.ss_size=sizeof alt,.ss_flags=0}; sigaltstack(&ss,0);
    struct sigaction sa; memset(&sa,0,sizeof sa); sa.sa_sigaction=on_signal; sa.sa_flags=SA_SIGINFO|SA_ONSTACK; sigemptyset(&sa.sa_mask);
    int sg[]={SIGSEGV,SIGBUS,SIGILL,SIGTRAP}; for(unsigned i=0;i<sizeof sg/sizeof sg[0];i++) sigaction(sg[i],&sa,0);
    char hdr[200]; snprintf(hdr,sizeof hdr,"\n=== ffec_exitblock (PRISTINE __text, exits BLOCKED) loaded @%.1f  UF base=%p ===\n",now_ms(),(void*)g_uf); wstr(hdr);
    pthread_t h; if(pthread_create(&h,0,beat,0)==0) pthread_detach(h);
}
