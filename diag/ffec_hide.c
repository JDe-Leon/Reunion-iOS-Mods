/*
 * ffec_hide.c  --  hwc2 (check-#2 HW-BP defeat on pristine) + HIDE our dylib from the dyld image list, to
 * beat the ~32s INJECTION DETECTOR (isolated in ffhwc2b: pristine __text + no debug regs still died ~32s =>
 * the monitor is detecting libffecmods itself).
 *
 * Hide = remove our entry from dyld_all_image_infos->infoArray (swap-remove + decrement count). A W^X-safe
 * DATA write. Our code stays loaded/executable (dlsym/our threads keep working); it just vanishes from the
 * reported image list that enumeration reads. Re-applied periodically in case dyld re-touches it.
 *   survives past 32s now  => the monitor read the dyld image list -> HIDE WORKS (clean, non-fragile).
 *   still dies ~32s        => the monitor uses _dyld_image_count() internal state / memory scan -> hide was
 *                            insufficient; fall back to HW-BP-hooking the dyld APIs, or thread-suspend.
 *
 * Log -> <sandbox>/Documents/ffhide.log.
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
#include <mach/task_info.h>
#include <mach/exception_types.h>
#include <mach/arm/thread_status.h>
#include <mach-o/dyld.h>
#include <mach-o/dyld_images.h>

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
    snprintf(g_log,sizeof g_log,"%s/Documents/ffhide.log",b); }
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

/* ---------- check #2 HW-BP defeat (from hwc2) ---------- */
typedef struct { mach_msg_header_t Head; mach_msg_body_t body; mach_msg_port_descriptor_t thread, task;
    NDR_record_t NDR; exception_type_t exception; mach_msg_type_number_t codeCnt; int64_t code[2];
    mach_msg_trailer_t trailer; char pad[64]; } ExcRequest;
typedef struct { mach_msg_header_t Head; NDR_record_t NDR; kern_return_t RetCode; } ExcReply;
static void handle(mach_port_t thread){
    arm_thread_state64_t ts; mach_msg_type_number_t c=ARM_THREAD_STATE64_COUNT;
    if(thread_get_state(thread,ARM_THREAD_STATE64,(thread_state_t)&ts,&c)!=KERN_SUCCESS) return;
    uint64_t pc=arm_thread_state64_get_pc(ts); uint64_t o=ufrel(pc);
    if(o==C2_OFF){ arm_thread_state64_set_pc_fptr(ts,(void*)(uintptr_t)(pc+4)); thread_set_state(thread,ARM_THREAD_STATE64,(thread_state_t)&ts,c);
        if(++g_c2_hits<=5){ char b[128]; snprintf(b,sizeof b,"[c2] %.1f blr SKIPPED hit#%d\n",now_ms(),g_c2_hits); wstr(b);} }
    else { arm_debug_state64_t ds; memset(&ds,0,sizeof ds); thread_set_state(thread,ARM_DEBUG_STATE64,(thread_state_t)&ds,ARM_DEBUG_STATE64_COUNT);
        if(++g_other<=5){ char b[120]; snprintf(b,sizeof b,"[fire?] %.1f pc=0x%llx\n",now_ms(),(unsigned long long)pc); wstr(b);} }
}
static void *server(void *_){ for(;;){ ExcRequest req; memset(&req,0,sizeof req);
    if(mach_msg(&req.Head,MACH_RCV_MSG,0,sizeof req,g_exc_port,MACH_MSG_TIMEOUT_NONE,MACH_PORT_NULL)!=KERN_SUCCESS) continue;
    handle(req.thread.name);
    ExcReply rep; memset(&rep,0,sizeof rep); rep.Head.msgh_bits=MACH_MSGH_BITS(MACH_MSGH_BITS_REMOTE(req.Head.msgh_bits),0);
    rep.Head.msgh_size=sizeof rep; rep.Head.msgh_remote_port=req.Head.msgh_remote_port; rep.Head.msgh_local_port=MACH_PORT_NULL;
    rep.Head.msgh_id=req.Head.msgh_id+100; rep.NDR=req.NDR; rep.RetCode=KERN_SUCCESS;
    mach_msg(&rep.Head,MACH_SEND_MSG,sizeof rep,0,MACH_PORT_NULL,MACH_MSG_TIMEOUT_NONE,MACH_PORT_NULL);} return 0; }
static void set_all(uint64_t bvr, uint32_t bcr){ thread_act_array_t arr=0; mach_msg_type_number_t n=0;
    if(task_threads(mach_task_self(),&arr,&n)!=KERN_SUCCESS) return;
    arm_debug_state64_t ds; memset(&ds,0,sizeof ds); ds.__bvr[0]=bvr; ds.__bcr[0]=bcr;
    for(mach_msg_type_number_t i=0;i<n;i++){ thread_set_state(arr[i],ARM_DEBUG_STATE64,(thread_state_t)&ds,ARM_DEBUG_STATE64_COUNT); mach_port_deallocate(mach_task_self(),arr[i]); }
    vm_deallocate(mach_task_self(),(vm_address_t)arr,n*sizeof(thread_act_t)); }
static void *armer(void *_){ double t0=now_ms(); char b[96]; snprintf(b,sizeof b,"[armer] g_bp=0x%llx\n",(unsigned long long)g_bp); wstr(b);
    while(now_ms()-t0<12000){ set_all(g_bp,0x1e5); usleep(120000); } return 0; }

/* ---------- hide our dylib from dyld's reported image list ---------- */
static void *hider(void *_){
    uint64_t mybase=0; const char*myname="?"; uint32_t cnt=_dyld_image_count();
    for(uint32_t i=0;i<cnt;i++){ const char*n=_dyld_get_image_name(i); if(n&&strstr(n,"libffecmods")){ mybase=(uint64_t)(uintptr_t)_dyld_get_image_header(i); myname=n; break; } }
    char b0[220]; snprintf(b0,sizeof b0,"[hide] mybase=0x%llx name=%s dyldcount=%u\n",(unsigned long long)mybase,myname,cnt); wstr(b0);
    struct task_dyld_info di; mach_msg_type_number_t c=TASK_DYLD_INFO_COUNT;
    if(task_info(mach_task_self(),TASK_DYLD_INFO,(task_info_t)&di,&c)!=KERN_SUCCESS){ wstr("[hide] task_info(TASK_DYLD_INFO) FAILED\n"); return 0; }
    struct dyld_all_image_infos *aii=(struct dyld_all_image_infos*)(uintptr_t)di.all_image_info_addr;
    if(!aii){ wstr("[hide] no all_image_infos\n"); return 0; }
    char b1[160]; snprintf(b1,sizeof b1,"[hide] aii=%p ver=%u infoArray=%p count=%u\n",(void*)aii,aii->version,(void*)aii->infoArray,aii->infoArrayCount); wstr(b1);
    int announced=0;
    for(int lap=0; lap<600; lap++){
        struct dyld_image_info *arr=(struct dyld_image_info*)(uintptr_t)aii->infoArray; uint32_t n=aii->infoArrayCount;
        if(arr && n){ int found=-1; for(uint32_t i=0;i<n;i++){ if((uint64_t)(uintptr_t)arr[i].imageLoadAddress==mybase){ found=(int)i; break; } }
            if(found>=0){
                /* ensure writable, then swap-remove + decrement */
                uintptr_t pg=(uintptr_t)&arr[found]&~0x3fffULL; vm_protect(mach_task_self(),(vm_address_t)pg,0x8000,FALSE,VM_PROT_READ|VM_PROT_WRITE|VM_PROT_COPY);
                vm_protect(mach_task_self(),(vm_address_t)((uintptr_t)aii&~0x3fffULL),0x4000,FALSE,VM_PROT_READ|VM_PROT_WRITE|VM_PROT_COPY);
                arr[found]=arr[n-1]; aii->infoArrayCount=n-1;
                if(!announced){ char b[160]; snprintf(b,sizeof b,"[hide] %.1f REMOVED libffecmods from infoArray (idx %d, count %u->%u)\n",now_ms(),found,n,n-1); wstr(b); announced=1; }
            }
        }
        usleep(300000);
    }
    return 0;
}
static void *beat(void *_){ double t0=now_ms(); for(;;){ usleep(3000000); char b[120]; snprintf(b,sizeof b,"[alive] +%.1fs c2_hits=%d\n",(now_ms()-t0)/1000.0,g_c2_hits); wstr(b);} return 0; }

static int g_nexit=0;
static void logbt(const char*w,int c){ char b[96]; snprintf(b,sizeof b,"\n>>> %s(%d) @%.1f BLOCKED (#%d)\n",w,c,now_ms(),++g_nexit); wstr(b);
    void*bt[20]; int k=backtrace(bt,20); for(int i=0;i<k&&i<10;i++){ uint64_t o=ufrel((uint64_t)(uintptr_t)bt[i]); char f[64]; if(o!=~0ULL) snprintf(f,sizeof f,"   bt[%d] UF+0x%llx\n",i,(unsigned long long)o); else snprintf(f,sizeof f,"   bt[%d] %p\n",i,bt[i]); wstr(f);} }
static void my_exit(int c){ logbt("exit",c); } static void my__exit(int c){ logbt("_exit",c); } static void my_abort(void){ logbt("abort",0); }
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
    char hdr[140]; snprintf(hdr,sizeof hdr,"\n=== ffec_hide @%.1f UF=0x%llx (HW-BP c2 + dylib hide) ===\n",now_ms(),(unsigned long long)g_uf); wstr(hdr);
    mach_port_allocate(mach_task_self(),MACH_PORT_RIGHT_RECEIVE,&g_exc_port);
    mach_port_insert_right(mach_task_self(),g_exc_port,g_exc_port,MACH_MSG_TYPE_MAKE_SEND);
    kern_return_t kr=task_set_exception_ports(mach_task_self(),EXC_MASK_BREAKPOINT,g_exc_port,EXCEPTION_DEFAULT|MACH_EXCEPTION_CODES,ARM_THREAD_STATE64);
    char b2[96]; snprintf(b2,sizeof b2,"[init] exc_ports kr=%d\n",kr); wstr(b2);
    pthread_t s,a,hh,h; if(pthread_create(&s,0,server,0)==0) pthread_detach(s); usleep(30000);
    if(pthread_create(&a,0,armer,0)==0) pthread_detach(a);
    if(pthread_create(&hh,0,hider,0)==0) pthread_detach(hh);
    if(pthread_create(&h,0,beat,0)==0) pthread_detach(h);
}
