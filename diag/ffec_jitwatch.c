/*
 * ffec_jitwatch.c  --  confirm whether JIT-enablement (StikJIT/SideJITServer, or FlareStore) actually
 * grants code-execution for THIS app on THIS non-JB device (iOS 17.6.1). In our proven C-dylib harness.
 *
 * Background from ffwx.log: GET_TASK_ALLOW=1 but DEBUGGED=0 and no JIT => creating/executing code was an
 * uncatchable kill. JIT-enablement attaches a debugger via the Developer Disk Image, which should flip the
 * process into a code-exec-capable state (CS_DEBUGGED set, and/or MAP_JIT usable).
 *
 * This dylib does NOT attempt code-exec up front (that crashed before). Instead a watcher thread polls the
 * code-signing flags every second (SAFE) and logs the timeline, and only ATTEMPTS code-exec once a JIT
 * signal appears:
 *   - MAP_JIT probe: mmap(PROT_RWX, MAP_JIT) fails gracefully (MAP_FAILED) without JIT; when it SUCCEEDS,
 *     write a stub + execute it (with the W^X toggle). SAFE to poll.
 *   - CS_DEBUGGED: when csops(CS_OPS_STATUS) shows CS_DEBUGGED (0x10000000), run the vm_protect(RWX)+write+
 *     exec test (the exact thing that was killed in ffwx) — it should now succeed.
 * Each risky op is guarded (sigsetjmp) so a catchable fault is logged.
 *
 * USE: install this build, LAUNCH it (it boots to title; ~32s before the code-hash monitor kills it, so
 * enable JIT promptly), then enable JIT for FF7EC in StikJIT. Watch for:
 *   [MAP_JIT] exec=0x42 => JIT WORKS   or   [dbg rwx] exec=0x42 => CODE-EXEC WORKS
 * => code execution is available on this device -> Frida + mods become possible. If flags never change and
 * neither test fires, JIT-enablement didn't take for this app.
 * Log -> <sandbox>/Documents/ffjit.log.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <dlfcn.h>
#include <pthread.h>
#include <unistd.h>
#include <signal.h>
#include <setjmp.h>
#include <fcntl.h>
#include <time.h>
#include <sys/mman.h>
#include <mach/mach.h>
#include <mach-o/dyld.h>

extern int csops(pid_t pid, unsigned int ops, void *useraddr, size_t usersize);
/* pthread_jit_write_protect_np is marked unavailable-on-iOS in the SDK header but exists at runtime;
 * resolve it dynamically so we can toggle MAP_JIT W^X when present (NULL -> skip the toggle). */
static void (*g_jitwp)(int) = 0;
#define CS_OPS_STATUS 0
#define CS_VALID 0x00000001u
#define CS_GET_TASK_ALLOW 0x00000004u
#define CS_DEBUGGED 0x10000000u
#ifndef MAP_JIT
#define MAP_JIT 0x0800
#endif

static char g_log[1200];
static pthread_mutex_t g_lk = PTHREAD_MUTEX_INITIALIZER;
static void set_paths(void){ const char*h=getenv("HOME"); const char*b=(h&&*h)?h:"/tmp";
    snprintf(g_log,sizeof g_log,"%s/Documents/ffjit.log",b); }
static void wstr(const char *s){ pthread_mutex_lock(&g_lk);
    int fd=open(g_log,O_WRONLY|O_APPEND|O_CREAT,0644); if(fd>=0){ (void)!write(fd,s,strlen(s)); close(fd);} pthread_mutex_unlock(&g_lk); }
static double now_ms(void){ struct timespec t; clock_gettime(CLOCK_MONOTONIC,&t); return t.tv_sec*1000.0 + t.tv_nsec/1e6; }

static sigjmp_buf g_jb; static volatile int g_inguard=0, g_faulted=0;
static void on_signal(int sig, siginfo_t*info, void*u){
    if(g_inguard){ g_faulted=sig; siglongjmp(g_jb,1); }
    char h[160]; int n=snprintf(h,sizeof h,"\n=== UNGUARDED SIGNAL %d si_addr=%p @%.1f ===\n",sig,info?info->si_addr:0,now_ms());
    int fd=open(g_log,O_WRONLY|O_APPEND|O_CREAT,0644); if(fd>=0){ (void)!write(fd,h,n); close(fd);} signal(sig,SIG_DFL); raise(sig);
}
#define GUARD(stmt,fmt) do{ g_faulted=0; g_inguard=1; if(sigsetjmp(g_jb,1)==0){ stmt; g_inguard=0; } \
    else { g_inguard=0; char b[120]; snprintf(b,sizeof b,fmt,g_faulted); wstr(b); } }while(0)

static const uint32_t STUB[2] = { 0x52800840u /*mov w0,#0x42*/, 0xd65f03c0u /*ret*/ };
static uint32_t cs_flags(void){ uint32_t f=0; csops(getpid(),CS_OPS_STATUS,&f,sizeof f); return f; }

static void test_map_jit(void){
    size_t ps=(size_t)getpagesize();
    void *m=mmap(NULL,ps,PROT_READ|PROT_WRITE|PROT_EXEC,MAP_PRIVATE|MAP_ANON|MAP_JIT,-1,0);
    if(m==MAP_FAILED) return;   /* JIT not available yet -> stay silent, keep polling */
    wstr("[MAP_JIT] mmap(MAP_JIT RWX) SUCCEEDED -> writing + executing\n");
    int r=-1;
    GUARD(({ if(g_jitwp) g_jitwp(0); memcpy(m,STUB,sizeof STUB); if(g_jitwp) g_jitwp(1);
             __builtin___clear_cache((char*)m,(char*)m+sizeof STUB); int(*f)(void)=(int(*)(void))m; r=f(); }),
          "[MAP_JIT] write/exec faulted sig=%d\n");
    if(!g_faulted){ char b[100]; snprintf(b,sizeof b,"[MAP_JIT] exec returned 0x%x %s\n",r,r==0x42?"=> JIT WORKS (code-exec available)":""); wstr(b); }
    munmap(m,ps);
}
static void test_dbg_rwx(void){
    wstr("[dbg rwx] CS_DEBUGGED set -> vm_protect(RWX)+write+exec (the ffwx test, retried under JIT)\n");
    vm_address_t mem=0; vm_size_t ps=(vm_size_t)getpagesize();
    if(vm_allocate(mach_task_self(),&mem,ps,VM_FLAGS_ANYWHERE)!=KERN_SUCCESS){ wstr("[dbg rwx] vm_allocate FAIL\n"); return; }
    if(vm_protect(mach_task_self(),mem,ps,FALSE,VM_PROT_READ|VM_PROT_WRITE|VM_PROT_EXECUTE)!=KERN_SUCCESS){ wstr("[dbg rwx] vm_protect RWX FAIL\n"); vm_deallocate(mach_task_self(),mem,ps); return; }
    int r=-1;
    GUARD(({ memcpy((void*)mem,STUB,sizeof STUB); __builtin___clear_cache((char*)mem,(char*)mem+sizeof STUB); int(*f)(void)=(int(*)(void))mem; r=f(); }),
          "[dbg rwx] write/exec faulted sig=%d\n");
    if(!g_faulted){ char b[100]; snprintf(b,sizeof b,"[dbg rwx] exec returned 0x%x %s\n",r,r==0x42?"=> CODE-EXEC WORKS":""); wstr(b); }
    vm_deallocate(mach_task_self(),mem,ps);
}

static void *watch(void *_){
    double t0=now_ms(), lasthb=t0; uint32_t last=0xffffffffu; int done_jit=0, done_dbg=0;
    for(;;){
        uint32_t f=cs_flags();
        if(f!=last){ char b[160]; snprintf(b,sizeof b,"[cs] +%.1fs flags=0x%08x VALID=%d GTA=%d DEBUGGED=%d\n",
            (now_ms()-t0)/1000.0,f,!!(f&CS_VALID),!!(f&CS_GET_TASK_ALLOW),!!(f&CS_DEBUGGED)); wstr(b); last=f; }
        if(!done_jit){ void*probe=mmap(NULL,getpagesize(),PROT_READ|PROT_WRITE|PROT_EXEC,MAP_PRIVATE|MAP_ANON|MAP_JIT,-1,0);
            if(probe!=MAP_FAILED){ munmap(probe,getpagesize()); done_jit=1; test_map_jit(); } }
        if(!done_dbg && (f&CS_DEBUGGED)){ done_dbg=1; test_dbg_rwx(); }
        double t=now_ms();
        if(t-lasthb>=3000){ char b[120]; snprintf(b,sizeof b,"[watch] +%.1fs flags=0x%08x (enable JIT in StikJIT now if not yet)\n",(t-t0)/1000.0,f); wstr(b); lasthb=t; }
        if(t-t0>300000) break;
        usleep(1000000);
    }
    wstr("=== jitwatch done (5 min) ===\n"); return 0;
}

__attribute__((constructor))
static void init(void){
    set_paths();
    g_jitwp = (void(*)(int))dlsym(RTLD_DEFAULT,"pthread_jit_write_protect_np");
    static char alt[128*1024]; stack_t ss={.ss_sp=alt,.ss_size=sizeof alt,.ss_flags=0}; sigaltstack(&ss,0);
    struct sigaction sa; memset(&sa,0,sizeof sa); sa.sa_sigaction=on_signal; sa.sa_flags=SA_SIGINFO|SA_ONSTACK; sigemptyset(&sa.sa_mask);
    int sg[]={SIGSEGV,SIGBUS,SIGILL,SIGTRAP}; for(unsigned i=0;i<sizeof sg/sizeof sg[0];i++) sigaction(sg[i],&sa,0);
    char hdr[140]; snprintf(hdr,sizeof hdr,"\n=== ffec_jitwatch @%.1f pid=%d  (launch, then Enable JIT in StikJIT) ===\n",now_ms(),getpid()); wstr(hdr);
    pthread_t t; if(pthread_create(&t,0,watch,0)==0) pthread_detach(t);
}
