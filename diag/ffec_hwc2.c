/*
 * ffec_hwc2.c  --  first real application of HW-breakpoint hooking (validated in ffhwbp.log): defeat
 * check #2 at RUNTIME on the PRISTINE UnityFramework, with ZERO __text change.
 *
 * check #2 = a deferred main-queue block @~2.9s whose chain does blr x8 at UF+0x887bbdc (FUNC_C -> FUNC_B
 * -> FUNC_A -> exit(0)); patch #2 NOP'd that blr so FUNC_A/B never run. We reproduce the NOP at runtime:
 * arm a HW breakpoint on UF+0x887bbdc across all threads; when it traps (on whatever thread runs the block),
 * advance PC by 4 (skip the blr) so FUNC_B/A never execute -> no exit, no fallback. No code written, no
 * __text modified => the ~32s code-hash monitor stays DORMANT (pristine binary).
 *
 * Success = boots PAST ~2.9s (where exitblock/dispdrop died) AND survives PAST ~32s = the clean foundation
 * for the whole non-JB deliverable (pristine code + HW-BP engine; add mod-trigger hooks next). Also proves
 * in-app hooking of the game's own threads + PC manipulation (the core of modding).
 *
 * Log -> <sandbox>/Documents/ffhwc2.log.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <dlfcn.h>
#include <pthread.h>
#include <unistd.h>
#include <signal.h>
#include <fcntl.h>
#include <time.h>
#include <mach/mach.h>
#include <mach/exception_types.h>
#include <mach/arm/thread_status.h>
#include <mach-o/dyld.h>
#include <execinfo.h>

#ifndef EXC_MASK_BREAKPOINT
#define EXC_MASK_BREAKPOINT (1u << EXC_BREAKPOINT)
#endif
#ifndef MACH_EXCEPTION_CODES
#define MACH_EXCEPTION_CODES 0x80000000u
#endif
#define C2_OFF 0x0887bbdcULL     /* the check #2 blr x8 (patch #2 site) */

static char g_log[1200];
static pthread_mutex_t g_lk = PTHREAD_MUTEX_INITIALIZER;
static void set_paths(void){ const char*h=getenv("HOME"); const char*b=(h&&*h)?h:"/tmp";
    snprintf(g_log,sizeof g_log,"%s/Documents/ffhwc2.log",b); }
static void wstr(const char *s){ pthread_mutex_lock(&g_lk);
    int fd=open(g_log,O_WRONLY|O_APPEND|O_CREAT,0644); if(fd>=0){ (void)!write(fd,s,strlen(s)); close(fd);} pthread_mutex_unlock(&g_lk); }
static double now_ms(void){ struct timespec t; clock_gettime(CLOCK_MONOTONIC,&t); return t.tv_sec*1000.0 + t.tv_nsec/1e6; }

static uint64_t g_uf=0, g_bp=0;
static mach_port_t g_exc_port=MACH_PORT_NULL, g_main_tid_port=0;
static volatile int g_c2_hits=0, g_other=0;
static void resolve_uf(void){ uint32_t c=_dyld_image_count();
    for(uint32_t i=0;i<c;i++){ const char*n=_dyld_get_image_name(i);
        if(n && strstr(n,"UnityFramework")){ g_uf=(uint64_t)(uintptr_t)_dyld_get_image_header(i); return; } } }
static uint64_t ufrel(uint64_t a){ if(!g_uf) return ~0ULL; uint64_t d=(a-g_uf)&0xFFFFFFFFULL; return d<0x0d000000ULL?d:~0ULL; }

typedef struct { mach_msg_header_t Head; mach_msg_body_t body; mach_msg_port_descriptor_t thread, task;
    NDR_record_t NDR; exception_type_t exception; mach_msg_type_number_t codeCnt; int64_t code[2];
    mach_msg_trailer_t trailer; char pad[64]; } ExcRequest;
typedef struct { mach_msg_header_t Head; NDR_record_t NDR; kern_return_t RetCode; } ExcReply;

static void handle(mach_port_t thread){
    arm_thread_state64_t ts; mach_msg_type_number_t c=ARM_THREAD_STATE64_COUNT;
    if(thread_get_state(thread,ARM_THREAD_STATE64,(thread_state_t)&ts,&c)!=KERN_SUCCESS) return;
    uint64_t pc=arm_thread_state64_get_pc(ts); uint64_t o=ufrel(pc);
    if(o==C2_OFF){
        arm_thread_state64_set_pc_fptr(ts,(void*)(uintptr_t)(pc+4));   /* skip the blr (runtime NOP) */
        thread_set_state(thread,ARM_THREAD_STATE64,(thread_state_t)&ts,c);
        if(++g_c2_hits<=5){ char b[160]; snprintf(b,sizeof b,"[c2] %.1f blr@UF+0x%llx SKIPPED (PC->+4) hit#%d  <== check #2 defeated\n",now_ms(),(unsigned long long)o,g_c2_hits); wstr(b); }
    } else {
        /* unexpected trap: disable this thread's BP so we don't loop */
        arm_debug_state64_t ds; memset(&ds,0,sizeof ds); thread_set_state(thread,ARM_DEBUG_STATE64,(thread_state_t)&ds,ARM_DEBUG_STATE64_COUNT);
        if(++g_other<=5){ char b[160]; snprintf(b,sizeof b,"[fire?] %.1f pc=0x%llx UF+0x%llx (unexpected, BP disabled on thread)\n",now_ms(),(unsigned long long)pc,(unsigned long long)o); wstr(b); }
    }
}
static void *server(void *_){
    for(;;){ ExcRequest req; memset(&req,0,sizeof req);
        if(mach_msg(&req.Head,MACH_RCV_MSG,0,sizeof req,g_exc_port,MACH_MSG_TIMEOUT_NONE,MACH_PORT_NULL)!=KERN_SUCCESS) continue;
        handle(req.thread.name);
        ExcReply rep; memset(&rep,0,sizeof rep);
        rep.Head.msgh_bits=MACH_MSGH_BITS(MACH_MSGH_BITS_REMOTE(req.Head.msgh_bits),0);
        rep.Head.msgh_size=sizeof rep; rep.Head.msgh_remote_port=req.Head.msgh_remote_port;
        rep.Head.msgh_local_port=MACH_PORT_NULL; rep.Head.msgh_id=req.Head.msgh_id+100; rep.NDR=req.NDR; rep.RetCode=KERN_SUCCESS;
        mach_msg(&rep.Head,MACH_SEND_MSG,sizeof rep,0,MACH_PORT_NULL,MACH_MSG_TIMEOUT_NONE,MACH_PORT_NULL);
    } return 0;
}

/* arm the check-#2 breakpoint on every current thread (catches new threads too, called repeatedly) */
static void arm_all(void){
    thread_act_array_t arr=0; mach_msg_type_number_t n=0;
    if(task_threads(mach_task_self(),&arr,&n)!=KERN_SUCCESS) return;
    arm_debug_state64_t ds; memset(&ds,0,sizeof ds); ds.__bvr[0]=g_bp; ds.__bcr[0]=0x1e5;
    for(mach_msg_type_number_t i=0;i<n;i++){ thread_set_state(arr[i],ARM_DEBUG_STATE64,(thread_state_t)&ds,ARM_DEBUG_STATE64_COUNT); mach_port_deallocate(mach_task_self(),arr[i]); }
    vm_deallocate(mach_task_self(),(vm_address_t)arr,n*sizeof(thread_act_t));
}
static void *armer(void *_){
    double t0=now_ms(); char b[120]; snprintf(b,sizeof b,"[armer] g_bp=0x%llx (UF+0x%llx) arming all threads\n",(unsigned long long)g_bp,(unsigned long long)C2_OFF); wstr(b);
    int laps=0; while(now_ms()-t0<12000){ arm_all(); if(laps==0){ thread_act_array_t a=0; mach_msg_type_number_t n=0; if(task_threads(mach_task_self(),&a,&n)==KERN_SUCCESS){ char c[80]; snprintf(c,sizeof c,"[armer] %u threads armed\n",n); wstr(c); vm_deallocate(mach_task_self(),(vm_address_t)a,n*sizeof(thread_act_t)); } } laps++; usleep(120000); }
    char e[96]; snprintf(e,sizeof e,"[armer] done arming (12s); c2 hits=%d\n",g_c2_hits); wstr(e); return 0;
}
static void *beat(void *_){ double t0=now_ms();
    for(;;){ usleep(3000000); char b[120]; snprintf(b,sizeof b,"[alive] +%.1fs c2_hits=%d other=%d\n",(now_ms()-t0)/1000.0,g_c2_hits,g_other); wstr(b);} return 0; }

/* check #1 fires at BOOT via exit(135) BEFORE our HW-BP can arm (dyld initializer) -> block it with an
 * interpose (active at load). check #2 is handled by the HW-BP blr-skip, so its exit/fallback never runs. */
static int g_nexit=0;
static void logbt(const char*w,int c){ char b[96]; snprintf(b,sizeof b,"\n>>> %s(%d) @%.1f BLOCKED (#%d)\n",w,c,now_ms(),++g_nexit); wstr(b);
    void*bt[24]; int k=backtrace(bt,24);
    for(int i=0;i<k&&i<12;i++){ uint64_t o=ufrel((uint64_t)(uintptr_t)bt[i]); char f[80];
        if(o!=~0ULL) snprintf(f,sizeof f,"   bt[%d] UF+0x%llx\n",i,(unsigned long long)o); else snprintf(f,sizeof f,"   bt[%d] %p\n",i,bt[i]); wstr(f);} }
static void my_exit(int c){ logbt("exit",c); }
static void my__exit(int c){ logbt("_exit",c); }
static void my_abort(void){ logbt("abort",0); }
#define DYLD_INTERPOSE(_r,_e) __attribute__((used)) static struct{const void*r;const void*e;} \
    _ip_##_e __attribute__((section("__DATA,__interpose")))={(const void*)(unsigned long)&_r,(const void*)(unsigned long)&_e};
DYLD_INTERPOSE(my_exit,exit) DYLD_INTERPOSE(my__exit,_exit) DYLD_INTERPOSE(my_abort,abort)

static void on_signal(int sig,siginfo_t*info,void*u){ char h[160]; int n=snprintf(h,sizeof h,"\n=== SIGNAL %d si_addr=%p @%.1f c2_hits=%d ===\n",sig,info?info->si_addr:0,now_ms(),g_c2_hits);
    int fd=open(g_log,O_WRONLY|O_APPEND|O_CREAT,0644); if(fd>=0){ (void)!write(fd,h,n); close(fd);} signal(sig,SIG_DFL); raise(sig); }

__attribute__((constructor))
static void init(void){
    set_paths(); resolve_uf(); g_bp=g_uf+C2_OFF;
    static char alt[128*1024]; stack_t ss={.ss_sp=alt,.ss_size=sizeof alt,.ss_flags=0}; sigaltstack(&ss,0);
    struct sigaction sa; memset(&sa,0,sizeof sa); sa.sa_sigaction=on_signal; sa.sa_flags=SA_SIGINFO|SA_ONSTACK; sigemptyset(&sa.sa_mask);
    int sg[]={SIGSEGV,SIGBUS,SIGILL,SIGTRAP}; for(unsigned i=0;i<sizeof sg/sizeof sg[0];i++) sigaction(sg[i],&sa,0);
    char hdr[140]; snprintf(hdr,sizeof hdr,"\n=== ffec_hwc2 @%.1f UF=0x%llx (HW-BP check #2 defeat, pristine) ===\n",now_ms(),(unsigned long long)g_uf); wstr(hdr);
    mach_port_allocate(mach_task_self(),MACH_PORT_RIGHT_RECEIVE,&g_exc_port);
    mach_port_insert_right(mach_task_self(),g_exc_port,g_exc_port,MACH_MSG_TYPE_MAKE_SEND);
    kern_return_t kr=task_set_exception_ports(mach_task_self(),EXC_MASK_BREAKPOINT,g_exc_port,EXCEPTION_DEFAULT|MACH_EXCEPTION_CODES,ARM_THREAD_STATE64);
    char b2[96]; snprintf(b2,sizeof b2,"[init] exc_ports kr=%d\n",kr); wstr(b2);
    pthread_t s,a,h; if(pthread_create(&s,0,server,0)==0) pthread_detach(s);
    usleep(30000);
    if(pthread_create(&a,0,armer,0)==0) pthread_detach(a);
    if(pthread_create(&h,0,beat,0)==0) pthread_detach(h);
}
