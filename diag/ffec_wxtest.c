/*
 * ffec_wxtest.c  --  THE decisive non-JB question, tested in our proven-working C-dylib harness
 * (our C dylibs boot to title and log; the Frida gadget won't even start). Does this re-signed,
 * free-cert, non-jailbroken build allow modifying / creating EXECUTABLE code? That single capability
 * gates Frida's runtime, inline hooks, and every il2cpp mod.
 *
 * Tests, all logged to <sandbox>/Documents/ffwx.log:
 *   [cs]  csops(CS_OPS_STATUS) -> the process code-signing flags (get-task-allow? debugged?).
 *   [T1]  vm_allocate a page, vm_protect it RWX, write a stub (mov w0,#0x42; ret), EXECUTE it. This is
 *         exactly what Frida's codegen/trampolines need. Guarded by a signal handler + sigsetjmp so a
 *         catchable fault is logged, not silent.
 *   [T2]  make an EXISTING code page (getpid) writable (vm_protect RW+COPY) and write its own bytes back
 *         (identity) -> what inline hooking needs. Guarded. Restores RX after.
 *   [T3]  mmap(MAP_JIT) + exec -> the sanctioned JIT path (needs the dynamic-codesigning entitlement).
 *
 * VERDICT: if T1 (or T3) executes and returns 0x42, code creation works -> Frida is viable (the gadget's
 * failure is injection/entitlements, i.e. the Sideloadly-inject route) . If T1/T2/T3 all fail/fault, the
 * W^X wall is absolute on this build -> rootless Frida/mods are impossible; the deliverable needs JB.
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
#ifndef CS_OPS_STATUS
#define CS_OPS_STATUS 0
#endif
#ifndef CS_GET_TASK_ALLOW
#define CS_GET_TASK_ALLOW 0x00000004
#endif
#ifndef CS_DEBUGGED
#define CS_DEBUGGED 0x10000000
#endif
#ifndef CS_VALID
#define CS_VALID 0x00000001
#endif
#ifndef MAP_JIT
#define MAP_JIT 0x0800
#endif

static char g_log[1200];
static pthread_mutex_t g_lk = PTHREAD_MUTEX_INITIALIZER;
static void set_paths(void){ const char*h=getenv("HOME"); const char*b=(h&&*h)?h:"/tmp";
    snprintf(g_log,sizeof g_log,"%s/Documents/ffwx.log",b); }
static void wstr(const char *s){ pthread_mutex_lock(&g_lk);
    int fd=open(g_log,O_WRONLY|O_APPEND|O_CREAT,0644); if(fd>=0){ (void)!write(fd,s,strlen(s)); close(fd);} pthread_mutex_unlock(&g_lk); }
static double now_ms(void){ struct timespec t; clock_gettime(CLOCK_MONOTONIC,&t); return t.tv_sec*1000.0 + t.tv_nsec/1e6; }

/* fault guard so a catchable CS/exec fault is logged instead of killing us silently */
static sigjmp_buf g_jb; static volatile int g_inguard=0, g_faulted=0;
static void on_signal(int sig, siginfo_t*info, void*u){
    if(g_inguard){ g_faulted=sig; siglongjmp(g_jb,1); }
    char h[160]; int n=snprintf(h,sizeof h,"\n=== UNGUARDED SIGNAL %d si_addr=%p @%.1f ===\n",sig,info?info->si_addr:0,now_ms());
    int fd=open(g_log,O_WRONLY|O_APPEND|O_CREAT,0644); if(fd>=0){ (void)!write(fd,h,n); close(fd);} signal(sig,SIG_DFL); raise(sig);
}

#define GUARD(ok_stmt, fault_fmt) do{ g_faulted=0; g_inguard=1; \
    if(sigsetjmp(g_jb,1)==0){ ok_stmt; g_inguard=0; } \
    else { g_inguard=0; char b[120]; snprintf(b,sizeof b,fault_fmt,g_faulted); wstr(b); } }while(0)

static const uint32_t STUB[2] = { 0x52800840u /* mov w0,#0x42 */, 0xd65f03c0u /* ret */ };

static void test1_rwx_alloc(void){
    wstr("[T1] vm_allocate + vm_protect RWX + write + exec\n");
    vm_address_t mem=0; vm_size_t ps=(vm_size_t)getpagesize();
    kern_return_t kr=vm_allocate(mach_task_self(),&mem,ps,VM_FLAGS_ANYWHERE);
    { char b[96]; snprintf(b,sizeof b,"[T1] vm_allocate kr=%d (%s)\n",kr,kr==KERN_SUCCESS?"ok":"FAIL"); wstr(b);} if(kr!=KERN_SUCCESS) return;
    kern_return_t kp=vm_protect(mach_task_self(),mem,ps,FALSE,VM_PROT_READ|VM_PROT_WRITE|VM_PROT_EXECUTE);
    { char b[112]; snprintf(b,sizeof b,"[T1] vm_protect RWX kr=%d (%s)\n",kp,kp==KERN_SUCCESS?"ok":"FAIL"); wstr(b);} if(kp!=KERN_SUCCESS){ vm_deallocate(mach_task_self(),mem,ps); return; }
    int wrote=0; GUARD(({ memcpy((void*)mem,STUB,sizeof STUB); __builtin___clear_cache((char*)mem,(char*)mem+sizeof STUB); wrote=1; }), "[T1] WRITE faulted sig=%d\n");
    if(!wrote){ vm_deallocate(mach_task_self(),mem,ps); return; }
    wstr("[T1] wrote stub OK; executing...\n");
    int r=-1; GUARD(({ int(*f)(void)=(int(*)(void))mem; r=f(); }), "[T1] EXEC faulted sig=%d (W^X blocks executing self-written code)\n");
    if(!g_faulted){ char b[96]; snprintf(b,sizeof b,"[T1] EXEC returned 0x%x %s\n",r,r==0x42?"=> RWX CODEGEN WORKS":"(unexpected)"); wstr(b);}
    vm_deallocate(mach_task_self(),mem,ps);
}

static void test2_modify_code(void){
    wstr("[T2] make existing code (getpid) writable + identity write\n");
    void *fn=dlsym(RTLD_DEFAULT,"getpid"); if(!fn){ wstr("[T2] getpid not found\n"); return; }
    uintptr_t ps=(uintptr_t)getpagesize(); uintptr_t page=(uintptr_t)fn & ~(ps-1);
    uint32_t orig = *(volatile uint32_t*)fn;
    kern_return_t kp=vm_protect(mach_task_self(),(vm_address_t)page,ps,FALSE,VM_PROT_READ|VM_PROT_WRITE|VM_PROT_COPY);
    { char b[112]; snprintf(b,sizeof b,"[T2] vm_protect RW+COPY kr=%d (%s)\n",kp,kp==KERN_SUCCESS?"ok":"FAIL"); wstr(b);} if(kp!=KERN_SUCCESS) return;
    int wrote=0; GUARD(({ *(volatile uint32_t*)fn = orig; __builtin___clear_cache((char*)fn,(char*)fn+4); wrote=1; }), "[T2] WRITE to code faulted sig=%d (W^X blocks modifying signed code)\n");
    if(wrote) wstr("[T2] wrote original bytes back OK => CAN MODIFY SIGNED CODE\n");
    vm_protect(mach_task_self(),(vm_address_t)page,ps,FALSE,VM_PROT_READ|VM_PROT_EXECUTE);
}

static void test3_map_jit(void){
    wstr("[T3] mmap(MAP_JIT) + exec (sanctioned JIT path)\n");
    size_t ps=(size_t)getpagesize();
    void *mem=mmap(NULL,ps,PROT_READ|PROT_WRITE|PROT_EXEC,MAP_PRIVATE|MAP_ANON|MAP_JIT,-1,0);
    if(mem==MAP_FAILED){ wstr("[T3] mmap(MAP_JIT RWX) FAILED (no dynamic-codesigning entitlement)\n"); return; }
    wstr("[T3] mmap(MAP_JIT) OK; writing+exec...\n");
    int r=-1; GUARD(({ memcpy(mem,STUB,sizeof STUB); __builtin___clear_cache((char*)mem,(char*)mem+sizeof STUB); int(*f)(void)=(int(*)(void))mem; r=f(); }), "[T3] faulted sig=%d\n");
    if(!g_faulted){ char b[96]; snprintf(b,sizeof b,"[T3] exec returned 0x%x %s\n",r,r==0x42?"=> JIT WORKS":""); wstr(b);}
    munmap(mem,ps);
}

__attribute__((constructor))
static void init(void){
    set_paths();
    static char alt[128*1024]; stack_t ss={.ss_sp=alt,.ss_size=sizeof alt,.ss_flags=0}; sigaltstack(&ss,0);
    struct sigaction sa; memset(&sa,0,sizeof sa); sa.sa_sigaction=on_signal; sa.sa_flags=SA_SIGINFO|SA_ONSTACK; sigemptyset(&sa.sa_mask);
    int sg[]={SIGSEGV,SIGBUS,SIGILL,SIGTRAP}; for(unsigned i=0;i<sizeof sg/sizeof sg[0];i++) sigaction(sg[i],&sa,0);
    char hdr[120]; snprintf(hdr,sizeof hdr,"\n=== ffec_wxtest @%.1f pid=%d page=%d ===\n",now_ms(),getpid(),getpagesize()); wstr(hdr);
    uint32_t cs=0; int cr=csops(getpid(),CS_OPS_STATUS,&cs,sizeof cs);
    char b[200]; snprintf(b,sizeof b,"[cs] csops rc=%d flags=0x%08x  VALID=%d GET_TASK_ALLOW=%d DEBUGGED=%d\n",
        cr,cs,!!(cs&CS_VALID),!!(cs&CS_GET_TASK_ALLOW),!!(cs&CS_DEBUGGED)); wstr(b);
    test1_rwx_alloc();
    test2_modify_code();
    test3_map_jit();
    wstr("=== VERDICT: if any of T1/T3 printed 'WORKS', code creation is allowed -> Frida viable; else W^X wall is absolute (JB needed) ===\n");
}
