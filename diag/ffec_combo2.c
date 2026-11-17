/*
 * ffec_combo2.c  --  ffec_combo with the suspend FIXED to a monitor WHITELIST.
 *
 * combo reached in-game + 10-11% asset download (responsive, survived 5+ min, suspend/resume) but STALLED
 * the download by freezing a Background-Job asset worker. Root cause (ffcombo.log): the old broad-band +
 * carve-out freeze caught worker threads (+0xac06 Background Job, +0xaba Gfx-adjacent, +0xab95), and the
 * +0xac06b carve-out constant had an extra digit (0x0ac06b000 = 2.886e9, never matched the ~180M band).
 *
 * FIX: freeze ONLY threads parked in the actual monitor regions and KEEP everything else:
 *   monitor_region = +0xaaf home [0x0aaf0000,0x0ab00000) U kill loop+homes [0x0ac6e000,0x0ac71000).
 * In ffcombo.log this whitelist still froze every thread that prevented the kill (293949@+0xaaf,
 * 294477@+0xac6eff0, the +0xac6f ones) while sparing the workers (295037@+0xac06, 294478@+0xaba, 293950@+0xab95).
 * Named threads (render/jobs) and actively-running threads are still kept as extra safety.
 *
 * Goal: reach the asset download and have it COMPLETE (worker no longer frozen). Log -> Documents/ffcombo2.log.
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
#include <mach/mach.h>
#include <mach/thread_act.h>
#include <mach/thread_info.h>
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
#define SUSPEND_AFTER_MS 12000.0
/* ONLY these regions are the monitor (freeze candidates); everything else is kept */
static int monitor_region(uint64_t o){ return (o>=0x0aaf0000ULL&&o<0x0ab00000ULL)||(o>=0x0ac6e000ULL&&o<0x0ac71000ULL); }

static char g_log[1200];
static pthread_mutex_t g_lk = PTHREAD_MUTEX_INITIALIZER;
static void set_paths(void){ const char*h=getenv("HOME"); const char*b=(h&&*h)?h:"/tmp";
    snprintf(g_log,sizeof g_log,"%s/Documents/ffcombo2.log",b); }
static void wstr(const char *s){ pthread_mutex_lock(&g_lk);
    int fd=open(g_log,O_WRONLY|O_APPEND|O_CREAT,0644); if(fd>=0){ (void)!write(fd,s,strlen(s)); close(fd);} pthread_mutex_unlock(&g_lk); }
static double now_ms(void){ struct timespec t; clock_gettime(CLOCK_MONOTONIC,&t); return t.tv_sec*1000.0 + t.tv_nsec/1e6; }

static uint64_t g_uf=0, g_bp=0, g_main_tid=0;
static mach_port_t g_exc_port=MACH_PORT_NULL;
static volatile int g_c2_hits=0;
static void resolve_uf(void){ uint32_t c=_dyld_image_count();
    for(uint32_t i=0;i<c;i++){ const char*n=_dyld_get_image_name(i);
        if(n && strstr(n,"UnityFramework")){ g_uf=(uint64_t)(uintptr_t)_dyld_get_image_header(i); return; } } }
static uint64_t ufrel(uint64_t a){ if(!g_uf) return ~0ULL; uint64_t d=(a-g_uf)&0xFFFFFFFFULL; return d<0x0d000000ULL?d:~0ULL; }
static uint64_t thread_pc(mach_port_t th){ arm_thread_state64_t st; mach_msg_type_number_t c=ARM_THREAD_STATE64_COUNT;
    if(thread_get_state(th,ARM_THREAD_STATE64,(thread_state_t)&st,&c)!=KERN_SUCCESS) return 0; return (uint64_t)arm_thread_state64_get_pc(st); }
static uint64_t thread_tid(mach_port_t th){ thread_identifier_info_data_t ii; mach_msg_type_number_t c=THREAD_IDENTIFIER_INFO_COUNT;
    if(thread_info(th,THREAD_IDENTIFIER_INFO,(thread_info_t)&ii,&c)!=KERN_SUCCESS) return 0; return ii.thread_id; }
static void thread_name(mach_port_t th,char*out,int n){ thread_extended_info_data_t ei; mach_msg_type_number_t c=THREAD_EXTENDED_INFO_COUNT;
    if(thread_info(th,THREAD_EXTENDED_INFO,(thread_info_t)&ei,&c)==KERN_SUCCESS && ei.pth_name[0]) snprintf(out,n,"%s",ei.pth_name); else snprintf(out,n,"-"); }

typedef struct { mach_msg_header_t Head; mach_msg_body_t body; mach_msg_port_descriptor_t thread, task;
    NDR_record_t NDR; exception_type_t exception; mach_msg_type_number_t codeCnt; int64_t code[2];
    mach_msg_trailer_t trailer; char pad[64]; } ExcRequest;
typedef struct { mach_msg_header_t Head; NDR_record_t NDR; kern_return_t RetCode; } ExcReply;
static void handle(mach_port_t thread){ arm_thread_state64_t ts; mach_msg_type_number_t c=ARM_THREAD_STATE64_COUNT;
    if(thread_get_state(thread,ARM_THREAD_STATE64,(thread_state_t)&ts,&c)!=KERN_SUCCESS) return;
    uint64_t pc=arm_thread_state64_get_pc(ts);
    if(ufrel(pc)==C2_OFF){ arm_thread_state64_set_pc_fptr(ts,(void*)(uintptr_t)(pc+4)); thread_set_state(thread,ARM_THREAD_STATE64,(thread_state_t)&ts,c);
        if(++g_c2_hits<=3){ char b[96]; snprintf(b,sizeof b,"[c2] %.1f blr SKIPPED hit#%d\n",now_ms(),g_c2_hits); wstr(b);} }
    else { arm_debug_state64_t ds; memset(&ds,0,sizeof ds); thread_set_state(thread,ARM_DEBUG_STATE64,(thread_state_t)&ds,ARM_DEBUG_STATE64_COUNT); }
}
static void *server(void *_){ for(;;){ ExcRequest req; memset(&req,0,sizeof req);
    if(mach_msg(&req.Head,MACH_RCV_MSG,0,sizeof req,g_exc_port,MACH_MSG_TIMEOUT_NONE,MACH_PORT_NULL)!=KERN_SUCCESS) continue;
    handle(req.thread.name); ExcReply rep; memset(&rep,0,sizeof rep);
    rep.Head.msgh_bits=MACH_MSGH_BITS(MACH_MSGH_BITS_REMOTE(req.Head.msgh_bits),0); rep.Head.msgh_size=sizeof rep;
    rep.Head.msgh_remote_port=req.Head.msgh_remote_port; rep.Head.msgh_local_port=MACH_PORT_NULL; rep.Head.msgh_id=req.Head.msgh_id+100; rep.NDR=req.NDR; rep.RetCode=KERN_SUCCESS;
    mach_msg(&rep.Head,MACH_SEND_MSG,sizeof rep,0,MACH_PORT_NULL,MACH_MSG_TIMEOUT_NONE,MACH_PORT_NULL);} return 0; }
static void set_all(uint64_t bvr,uint32_t bcr){ thread_act_array_t a=0; mach_msg_type_number_t n=0;
    if(task_threads(mach_task_self(),&a,&n)!=KERN_SUCCESS) return; arm_debug_state64_t ds; memset(&ds,0,sizeof ds); ds.__bvr[0]=bvr; ds.__bcr[0]=bcr;
    for(mach_msg_type_number_t i=0;i<n;i++){ thread_set_state(a[i],ARM_DEBUG_STATE64,(thread_state_t)&ds,ARM_DEBUG_STATE64_COUNT); mach_port_deallocate(mach_task_self(),a[i]); }
    vm_deallocate(mach_task_self(),(vm_address_t)a,n*sizeof(thread_act_t)); }
static void *armer(void *_){ double t0=now_ms(); char b[80]; snprintf(b,sizeof b,"[armer] g_bp=0x%llx\n",(unsigned long long)g_bp); wstr(b);
    while(g_c2_hits==0 && now_ms()-t0<9000){ set_all(g_bp,0x1e5); usleep(120000); }
    set_all(0,0); usleep(100000); set_all(0,0);
    char e[96]; snprintf(e,sizeof e,"[armer] %.1f disarmed debug regs after check #2 (hits=%d)\n",now_ms(),g_c2_hits); wstr(e); return 0; }

static uint64_t g_susp[1024]; static int g_nsusp=0;
static uint64_t g_mon[4096], g_monpc[4096]; static int g_nmon=0;
static uint64_t g_kept[256]; static int g_nkept=0;
static uint64_t s_tid[8192]; static int s_streak[8192]; static int s_n=0;
static int in_set(const uint64_t*s,int n,uint64_t tid){ for(int i=0;i<n;i++) if(s[i]==tid) return 1; return 0; }
static int mon_logged(uint64_t tid,uint64_t pc){ for(int i=0;i<g_nmon;i++) if(g_mon[i]==tid) return 1; if(g_nmon<4096){ g_monpc[g_nmon]=pc; g_mon[g_nmon++]=tid;} return 0; }
static int mon_contains(uint64_t tid){ for(int i=0;i<g_nmon;i++) if(g_mon[i]==tid) return 1; return 0; }
static int streak_idx(uint64_t tid){ for(int i=0;i<s_n;i++) if(s_tid[i]==tid) return i; if(s_n<8192){ s_tid[s_n]=tid; s_streak[s_n]=0; return s_n++; } return -1; }
static void *defend(void *_){ double t0=now_ms(), lasthb=t0; int kills=0, armed=0;
    for(;;){ if(!armed && now_ms()-t0>=SUSPEND_AFTER_MS){ armed=1; char b[64]; snprintf(b,sizeof b,"[arm] %.1f ENABLED\n",now_ms()); wstr(b);}
        thread_act_array_t arr=0; mach_msg_type_number_t n=0;
        if(task_threads(mach_task_self(),&arr,&n)==KERN_SUCCESS){
            for(mach_msg_type_number_t i=0;i<n;i++){ mach_port_t th=arr[i]; uint64_t tid=thread_tid(th);
                if(tid==0||tid==g_main_tid){ mach_port_deallocate(mach_task_self(),th); continue; }
                uint64_t o=ufrel(thread_pc(th)); int inmon=monitor_region(o); int known=mon_contains(tid); int si=streak_idx(tid);
                char nm[64]; thread_name(th,nm,sizeof nm); int named=(strcmp(nm,"-")!=0);
                if(inmon && !mon_logged(tid,o)){ char b[160]; snprintf(b,sizeof b,"[mon] %.1f tid=%llu pc=+0x%llx name=%s\n",now_ms(),(unsigned long long)tid,(unsigned long long)o,nm); wstr(b);}
                if(si>=0){ if(inmon) s_streak[si]++; else s_streak[si]=0; }
                int decided=in_set(g_susp,g_nsusp,tid)||in_set(g_kept,g_nkept,tid);
                if(armed && !decided && (known||(inmon&&si>=0&&s_streak[si]>=2))){
                    if(named){ if(g_nkept<256) g_kept[g_nkept++]=tid; char b[150]; snprintf(b,sizeof b,"[keep] %.1f tid=%llu name=%s (monitor-region but named)\n",now_ms(),(unsigned long long)tid,nm); wstr(b);}
                    else { int active=0; for(int k=0;k<10;k++){ uint64_t p=ufrel(thread_pc(th)); if(p!=~0ULL && !monitor_region(p)){ active=1; break; } usleep(20000);}
                        if(active){ if(g_nkept<256) g_kept[g_nkept++]=tid; char b[120]; snprintf(b,sizeof b,"[keep] %.1f tid=%llu anon-active-outside-monitor\n",now_ms(),(unsigned long long)tid); wstr(b);}
                        else { kern_return_t kr=thread_suspend(th); if(g_nsusp<1024) g_susp[g_nsusp++]=tid; char b[170]; snprintf(b,sizeof b,"[susp] %.1f tid=%llu pc=+0x%llx name=%s kr=%d%s\n",now_ms(),(unsigned long long)tid,(unsigned long long)o,nm,kr,kr==KERN_SUCCESS?" FROZEN":" fail"); wstr(b); if(kr==KERN_SUCCESS) kills++; } }
                }
                mach_port_deallocate(mach_task_self(),th);
            }
            vm_deallocate(mach_task_self(),(vm_address_t)arr,n*sizeof(thread_act_t));
        }
        double t=now_ms(); if(t-lasthb>=3000){ char b[96]; snprintf(b,sizeof b,"[alive] +%.1fs suspended=%d c2=%d\n",(t-t0)/1000.0,kills,g_c2_hits); wstr(b); lasthb=t; } usleep(800);
    } return 0; }

static int g_nexit=0;
static void logbt(const char*w,int c){ char b[80]; snprintf(b,sizeof b,"\n>>> %s(%d) @%.1f BLOCKED (#%d)\n",w,c,now_ms(),++g_nexit); wstr(b);
    void*bt[16]; int k=backtrace(bt,16); for(int i=0;i<k&&i<8;i++){ uint64_t o=ufrel((uint64_t)(uintptr_t)bt[i]); char f[60]; if(o!=~0ULL) snprintf(f,sizeof f,"   bt[%d] UF+0x%llx\n",i,(unsigned long long)o); else snprintf(f,sizeof f,"   bt[%d] %p\n",i,bt[i]); wstr(f);} }
static void my_exit(int c){ logbt("exit",c); } static void my__exit(int c){ logbt("_exit",c); } static void my_abort(void){ logbt("abort",0); }
#define DYLD_INTERPOSE(_r,_e) __attribute__((used)) static struct{const void*r;const void*e;} \
    _ip_##_e __attribute__((section("__DATA,__interpose")))={(const void*)(unsigned long)&_r,(const void*)(unsigned long)&_e};
DYLD_INTERPOSE(my_exit,exit) DYLD_INTERPOSE(my__exit,_exit) DYLD_INTERPOSE(my_abort,abort)

static void on_signal(int sig,siginfo_t*info,void*u){ char h[140]; int n=snprintf(h,sizeof h,"\n=== SIGNAL %d si_addr=%p @%.1f ===\n",sig,info?info->si_addr:0,now_ms());
    int fd=open(g_log,O_WRONLY|O_APPEND|O_CREAT,0644); if(fd>=0){ (void)!write(fd,h,n); close(fd);} signal(sig,SIG_DFL); raise(sig); }

__attribute__((constructor))
static void init(void){
    set_paths(); resolve_uf(); g_bp=g_uf+C2_OFF; g_main_tid=thread_tid(pthread_mach_thread_np(pthread_self()));
    static char alt[128*1024]; stack_t ss={.ss_sp=alt,.ss_size=sizeof alt,.ss_flags=0}; sigaltstack(&ss,0);
    struct sigaction sa; memset(&sa,0,sizeof sa); sa.sa_sigaction=on_signal; sa.sa_flags=SA_SIGINFO|SA_ONSTACK; sigemptyset(&sa.sa_mask);
    int sg[]={SIGSEGV,SIGBUS,SIGILL,SIGTRAP}; for(unsigned i=0;i<sizeof sg/sizeof sg[0];i++) sigaction(sg[i],&sa,0);
    char hdr[150]; snprintf(hdr,sizeof hdr,"\n=== ffec_combo2 @%.1f UF=0x%llx main_tid=%llu (HW-BP c2 + monitor-WHITELIST suspend) ===\n",now_ms(),(unsigned long long)g_uf,(unsigned long long)g_main_tid); wstr(hdr);
    mach_port_allocate(mach_task_self(),MACH_PORT_RIGHT_RECEIVE,&g_exc_port);
    mach_port_insert_right(mach_task_self(),g_exc_port,g_exc_port,MACH_MSG_TYPE_MAKE_SEND);
    task_set_exception_ports(mach_task_self(),EXC_MASK_BREAKPOINT,g_exc_port,EXCEPTION_DEFAULT|MACH_EXCEPTION_CODES,ARM_THREAD_STATE64);
    pthread_t s,a,d; if(pthread_create(&s,0,server,0)==0) pthread_detach(s); usleep(30000);
    if(pthread_create(&a,0,armer,0)==0) pthread_detach(a);
    if(pthread_create(&d,0,defend,0)==0) pthread_detach(d);
}
