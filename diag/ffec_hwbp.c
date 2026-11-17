/*
 * ffec_hwbp.c  --  validate HARDWARE-BREAKPOINT hooking on this non-JB, free-cert iOS 17.6.1 build.
 *
 * This is the technique RMZ's "Hardware Mode" uses ("hardware breakpoints — no JIT needed", 6-at-a-time =
 * the ARM64 breakpoint-register count). It hooks WITHOUT generating or modifying code: set the CPU debug
 * registers (ARM_DEBUG_STATE64) so an address traps, catch the Mach EXC_BREAKPOINT, run a handler (ordinary
 * signed code), resume. => the W^X wall (which only kills writing+executing new code) does NOT apply, and
 * __text is untouched so the ~32s code-hash monitor stays dormant. Needs only get-task-allow (we have it).
 *
 * Validation (controlled, conclusive for the device capability):
 *   - set a task-level EXC_BREAKPOINT exception port + server thread.
 *   - a caller thread arms a HW breakpoint on getpid() on ITSELF (thread_set_state ARM_DEBUG_STATE64),
 *     then calls getpid(); the server logs each [fire], disables the BP (one-shot), and resumes; the caller
 *     re-arms and repeats ~10 rounds.
 *   Success = repeated [fire] lines + the app survives to title/~32s. That proves self-set HW breakpoints
 *   are permitted on this iOS and EXC_BREAKPOINT is delivered -> real method hooking is available non-JB.
 *   (In-game hooking of the game's own threads is the same mechanism applied to those threads; follow-up.)
 *   If thread_set_state(ARM_DEBUG_STATE64) returns non-zero, the OS blocks self-debug -> technique unavailable.
 *
 * Log -> <sandbox>/Documents/ffhwbp.log.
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

#ifndef EXC_MASK_BREAKPOINT
#define EXC_MASK_BREAKPOINT (1u << EXC_BREAKPOINT)   /* EXC_BREAKPOINT = 6 -> 0x40 */
#endif
#ifndef MACH_EXCEPTION_CODES
#define MACH_EXCEPTION_CODES 0x80000000u
#endif

static char g_log[1200];
static pthread_mutex_t g_lk = PTHREAD_MUTEX_INITIALIZER;
static void set_paths(void){ const char*h=getenv("HOME"); const char*b=(h&&*h)?h:"/tmp";
    snprintf(g_log,sizeof g_log,"%s/Documents/ffhwbp.log",b); }
static void wstr(const char *s){ pthread_mutex_lock(&g_lk);
    int fd=open(g_log,O_WRONLY|O_APPEND|O_CREAT,0644); if(fd>=0){ (void)!write(fd,s,strlen(s)); close(fd);} pthread_mutex_unlock(&g_lk); }
static double now_ms(void){ struct timespec t; clock_gettime(CLOCK_MONOTONIC,&t); return t.tv_sec*1000.0 + t.tv_nsec/1e6; }

static mach_port_t g_exc_port = MACH_PORT_NULL;
static volatile int g_fires = 0;
static uint64_t g_target = 0;

/* mach_exception_raise message (EXCEPTION_DEFAULT + MACH_EXCEPTION_CODES, 64-bit codes) */
typedef struct {
    mach_msg_header_t Head; mach_msg_body_t body;
    mach_msg_port_descriptor_t thread, task;
    NDR_record_t NDR; exception_type_t exception; mach_msg_type_number_t codeCnt; int64_t code[2];
    mach_msg_trailer_t trailer; char pad[64];
} ExcRequest;
typedef struct { mach_msg_header_t Head; NDR_record_t NDR; kern_return_t RetCode; } ExcReply;

static void handle(mach_port_t thread, exception_type_t exc){
    arm_thread_state64_t ts; mach_msg_type_number_t c=ARM_THREAD_STATE64_COUNT;
    uint64_t pc=0, x0=0;
    if(thread_get_state(thread,ARM_THREAD_STATE64,(thread_state_t)&ts,&c)==KERN_SUCCESS){ pc=arm_thread_state64_get_pc(ts); x0=ts.__x[0]; }
    int n=++g_fires;
    char b[200]; snprintf(b,sizeof b,"[fire] #%d @%.1f exc=%d pc=0x%llx (target=0x%llx %s) x0=0x%llx\n",
        n,now_ms(),exc,(unsigned long long)pc,(unsigned long long)g_target,
        (pc==g_target?"== TARGET: HW BP FIRED":"(other)"),(unsigned long long)x0); wstr(b);
    /* one-shot: clear all debug regs so the instruction re-executes without re-trapping */
    arm_debug_state64_t ds; memset(&ds,0,sizeof ds);
    thread_set_state(thread,ARM_DEBUG_STATE64,(thread_state_t)&ds,ARM_DEBUG_STATE64_COUNT);
}

static void *server(void *_){
    for(;;){
        ExcRequest req; memset(&req,0,sizeof req);
        kern_return_t kr=mach_msg(&req.Head,MACH_RCV_MSG,0,sizeof req,g_exc_port,MACH_MSG_TIMEOUT_NONE,MACH_PORT_NULL);
        if(kr!=KERN_SUCCESS){ char b[96]; snprintf(b,sizeof b,"[server] mach_msg rcv kr=%d\n",kr); wstr(b); continue; }
        handle(req.thread.name, req.exception);
        ExcReply rep; memset(&rep,0,sizeof rep);
        rep.Head.msgh_bits = MACH_MSGH_BITS(MACH_MSGH_BITS_REMOTE(req.Head.msgh_bits),0);
        rep.Head.msgh_size = sizeof rep; rep.Head.msgh_remote_port = req.Head.msgh_remote_port;
        rep.Head.msgh_local_port = MACH_PORT_NULL; rep.Head.msgh_id = req.Head.msgh_id + 100;
        rep.NDR = req.NDR; rep.RetCode = KERN_SUCCESS;
        mach_msg(&rep.Head,MACH_SEND_MSG,sizeof rep,0,MACH_PORT_NULL,MACH_MSG_TIMEOUT_NONE,MACH_PORT_NULL);
    }
    return 0;
}

static void *caller(void *_){
    g_target=(uint64_t)(uintptr_t)dlsym(RTLD_DEFAULT,"getpid");
    char b[120]; snprintf(b,sizeof b,"[caller] getpid target=0x%llx\n",(unsigned long long)g_target); wstr(b);
    if(!g_target){ wstr("[caller] no getpid; abort\n"); return 0; }
    for(int round=1; round<=10; round++){
        arm_debug_state64_t ds; memset(&ds,0,sizeof ds);
        ds.__bvr[0]=g_target; ds.__bcr[0]=0x1e5;   /* enable(0) | PMC=EL0(1:2) | BAS=0xf(5:8) */
        mach_port_t self=mach_thread_self();
        kern_return_t kr=thread_set_state(self,ARM_DEBUG_STATE64,(thread_state_t)&ds,ARM_DEBUG_STATE64_COUNT);
        mach_port_deallocate(mach_task_self(),self);
        char c[140]; snprintf(c,sizeof c,"[caller] round %d set_debug_state kr=%d%s\n",round,kr,kr?"  <== OS BLOCKS SELF-DEBUG (HW BP unavailable)":""); wstr(c);
        if(kr!=KERN_SUCCESS) break;
        volatile int pid=getpid();     /* should trap on the BP -> [fire] in the server */
        char d[120]; snprintf(d,sizeof d,"[caller] round %d getpid()=%d (survived, fires so far=%d)\n",round,pid,g_fires); wstr(d);
        usleep(400000);
    }
    char e[160]; snprintf(e,sizeof e,"=== VERDICT: fires=%d -> %s ===\n",g_fires,
        g_fires>0?"HARDWARE BREAKPOINTS WORK on this non-JB device (hooking available, no JIT)":"NO fires (self-debug blocked or exc not delivered)"); wstr(e);
    return 0;
}

static void *beat(void *_){ double t0=now_ms();
    for(;;){ usleep(3000000); char b[80]; snprintf(b,sizeof b,"[alive] +%.1fs fires=%d\n",(now_ms()-t0)/1000.0,g_fires); wstr(b);} return 0; }

__attribute__((constructor))
static void init(void){
    set_paths();
    char hdr[120]; snprintf(hdr,sizeof hdr,"\n=== ffec_hwbp @%.1f pid=%d ===\n",now_ms(),getpid()); wstr(hdr);
    kern_return_t kr=mach_port_allocate(mach_task_self(),MACH_PORT_RIGHT_RECEIVE,&g_exc_port);
    char b1[96]; snprintf(b1,sizeof b1,"[init] port alloc kr=%d port=0x%x\n",kr,g_exc_port); wstr(b1);
    mach_port_insert_right(mach_task_self(),g_exc_port,g_exc_port,MACH_MSG_TYPE_MAKE_SEND);
    kr=task_set_exception_ports(mach_task_self(),EXC_MASK_BREAKPOINT,g_exc_port,
        EXCEPTION_DEFAULT|MACH_EXCEPTION_CODES,ARM_THREAD_STATE64);
    char b2[96]; snprintf(b2,sizeof b2,"[init] task_set_exception_ports kr=%d%s\n",kr,kr?"  <== could not install handler":""); wstr(b2);
    pthread_t s,c,h;
    if(pthread_create(&s,0,server,0)==0) pthread_detach(s);
    usleep(50000);
    if(pthread_create(&c,0,caller,0)==0) pthread_detach(c);
    if(pthread_create(&h,0,beat,0)==0) pthread_detach(h);
}
