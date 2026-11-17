/*
 * ffec_hwc2b.c  --  isolate the ~32s time-based kill on the PRISTINE binary (ffhwc2 reached title + passed
 * 32s once, then died ~32-35s idle). Pristine __text => NOT the code-hash monitor. Two suspects:
 *   (A) the anti-tamper detecting our HARDWARE BREAKPOINTS (we left debug regs armed on all threads 32s), or
 *   (B) the INJECTION DETECTOR finding libffecmods (~32s timer, dylib present).
 *
 * This build is ffec_hwc2 + ONE change: as soon as check #2 is handled (its blr skipped), DISARM all debug
 * registers on every thread and stop arming -> from ~3s onward there are ZERO hardware breakpoints set.
 *   - survives PAST 32s now  => (A) debug-register detection -> hook transiently (arm/catch/disarm), don't leave BPs standing.
 *   - still dies ~32s          => (B) injection detector on the dylib -> neutralize it by name (ACTk, via dump.cs).
 *
 * Still: block check #1's boot exit (interpose) + HW-BP skip check #2. Log -> <sandbox>/Documents/ffhwc2b.log.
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
#include <execinfo.h>
#include <mach/mach.h>
#include <mach/exception_types.h>
#include <mach/arm/thread_status.h>
#include <mach-o/dyld.h>

#ifndef EXC_MASK_BREAKPOINT
#define EXC_MASK_BREAKPOINT (1u << EXC_BREAKPOINT)
#endif
#ifndef MACH_EXCEPTION_CODES
#define MACH_EXCEPTION_CODES 0x80000000u
#endif
#define C2_OFF 0x0887bbdcULL

static char g_log[1200];
static pthread_mutex_t g_lk = PTHREAD_MUTEX_INITIALIZER;
static void set_paths(void){ const char*h=getenv("HOME"); const char*b=(h&&*h)?h:"/tmp";
    snprintf(g_log,sizeof g_log,"%s/Documents/ffhwc2b.log",b); }
static void wstr(const char *s){ pthread_mutex_lock(&g_lk);
    int fd=open(g_log,O_WRONLY|O_APPEND|O_CREAT,0644); if(fd>=0){ (void)!write(fd,s,strlen(s)); close(fd);} pthread_mutex_unlock(&g_lk); }
static double now_ms(void){ struct timespec t; clock_gettime(CLOCK_MONOTONIC,&t); return t.tv_sec*1000.0 + t.tv_nsec/1e6; }

static uint64_t g_uf=0, g_bp=0;
static mach_port_t g_exc_port=MACH_PORT_NULL;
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
        arm_thread_state64_set_pc_fptr(ts,(void*)(uintptr_t)(pc+4));
        thread_set_state(thread,ARM_THREAD_STATE64,(thread_state_t)&ts,c);
        if(++g_c2_hits<=5){ char b[160]; snprintf(b,sizeof b,"[c2] %.1f blr SKIPPED hit#%d  <== check #2 defeated\n",now_ms(),g_c2_hits); wstr(b); }
    } else {
        arm_debug_state64_t ds; memset(&ds,0,sizeof ds); thread_set_state(thread,ARM_DEBUG_STATE64,(thread_state_t)&ds,ARM_DEBUG_STATE64_COUNT);
        if(++g_other<=5){ char b[160]; snprintf(b,sizeof b,"[fire?] %.1f pc=0x%llx (unexpected)\n",now_ms(),(unsigned long long)pc); wstr(b); }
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

static void set_all(uint64_t bvr, uint32_t bcr){
    thread_act_array_t arr=0; mach_msg_type_number_t n=0;
    if(task_threads(mach_task_self(),&arr,&n)!=KERN_SUCCESS) return;
    arm_debug_state64_t ds; memset(&ds,0,sizeof ds); ds.__bvr[0]=bvr; ds.__bcr[0]=bcr;
    for(mach_msg_type_number_t i=0;i<n;i++){ thread_set_state(arr[i],ARM_DEBUG_STATE64,(thread_state_t)&ds,ARM_DEBUG_STATE64_COUNT); mach_port_deallocate(mach_task_self(),arr[i]); }
    vm_deallocate(mach_task_self(),(vm_address_t)arr,n*sizeof(thread_act_t));
}
static void *armer(void *_){
    double t0=now_ms(); char b[120]; snprintf(b,sizeof b,"[armer] g_bp=0x%llx arming all threads until check #2 fires\n",(unsigned long long)g_bp); wstr(b);
    while(g_c2_hits==0 && now_ms()-t0<12000){ set_all(g_bp,0x1e5); usleep(120000); }
    /* THE KEY CHANGE: check #2 handled -> clear ALL debug regs so no hardware breakpoints remain set */
    set_all(0,0); usleep(120000); set_all(0,0);   /* twice, catch races */
    char e[160]; snprintf(e,sizeof e,"[disarm] %.1f cleared ALL debug state after check #2 (c2_hits=%d) -> NO HW breakpoints from here; survival past 32s => debug-reg detection, else => injection detector\n",now_ms(),g_c2_hits); wstr(e);
    return 0;
}
static void *beat(void *_){ double t0=now_ms();
    for(;;){ usleep(3000000); char b[120]; snprintf(b,sizeof b,"[alive] +%.1fs c2_hits=%d other=%d\n",(now_ms()-t0)/1000.0,g_c2_hits,g_other); wstr(b);} return 0; }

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

static void on_signal(int sig,siginfo_t*info,void*u){ char h[160]; int n=snprintf(h,sizeof h,"\n=== SIGNAL %d si_addr=%p @%.1f ===\n",sig,info?info->si_addr:0,now_ms());
    int fd=open(g_log,O_WRONLY|O_APPEND|O_CREAT,0644); if(fd>=0){ (void)!write(fd,h,n); close(fd);} signal(sig,SIG_DFL); raise(sig); }

__attribute__((constructor))
static void init(void){
    set_paths(); resolve_uf(); g_bp=g_uf+C2_OFF;
    static char alt[128*1024]; stack_t ss={.ss_sp=alt,.ss_size=sizeof alt,.ss_flags=0}; sigaltstack(&ss,0);
    struct sigaction sa; memset(&sa,0,sizeof sa); sa.sa_sigaction=on_signal; sa.sa_flags=SA_SIGINFO|SA_ONSTACK; sigemptyset(&sa.sa_mask);
    int sg[]={SIGSEGV,SIGBUS,SIGILL,SIGTRAP}; for(unsigned i=0;i<sizeof sg/sizeof sg[0];i++) sigaction(sg[i],&sa,0);
    char hdr[140]; snprintf(hdr,sizeof hdr,"\n=== ffec_hwc2b @%.1f UF=0x%llx (HW-BP c2 + DISARM after) ===\n",now_ms(),(unsigned long long)g_uf); wstr(hdr);
    mach_port_allocate(mach_task_self(),MACH_PORT_RIGHT_RECEIVE,&g_exc_port);
    mach_port_insert_right(mach_task_self(),g_exc_port,g_exc_port,MACH_MSG_TYPE_MAKE_SEND);
    kern_return_t kr=task_set_exception_ports(mach_task_self(),EXC_MASK_BREAKPOINT,g_exc_port,EXCEPTION_DEFAULT|MACH_EXCEPTION_CODES,ARM_THREAD_STATE64);
    char b2[96]; snprintf(b2,sizeof b2,"[init] exc_ports kr=%d\n",kr); wstr(b2);
    pthread_t s,a,h; if(pthread_create(&s,0,server,0)==0) pthread_detach(s);
    usleep(30000);
    if(pthread_create(&a,0,armer,0)==0) pthread_detach(a);
    if(pthread_create(&h,0,beat,0)==0) pthread_detach(h);
}
