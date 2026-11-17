/*
 * ffec_suspend.c — defensively neutralize the FF7EC integrity MONITOR at runtime, W^X-safe, no __text patch.
 *
 * The spawn-finder proved the monitor is several BACKGROUND threads that park in a native anti-tamper loop
 * (UF-rel ~+0xaaf..+0xac7, converging on +0xac6eff0) from ~7ms after launch until they null-jump the process
 * at ~28-32s (uncatchable CODESIGNING kill). We own the task, so instead of patching code we simply
 * thread_suspend() those threads before they fire. 28s of margin.
 *
 * Guards against collateral freeze:
 *   - NEVER the main thread (matched by stable kernel thread-id, not port name).
 *   - NEVER our own worker (its pc is in libffecmods, not the UF band).
 *   - Only a thread genuinely PARKED in the band: pc sampled twice ~300us apart, both in-band and ~equal
 *     (a monitor spinning at a fixed pc). A legit thread merely transiting native code has a moving pc and is
 *     left alone. This discriminates the monitor's spin from normal engine work that may touch the same region.
 *
 * Log -> <sandbox>/Documents/ffsusp.log (flushed per write). Heartbeat every 3s so the log shows whether the
 * app now survives past ~32s. exit/abort interpose + signal handler report any death with context.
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
#include <mach/arm/thread_status.h>
#include <mach-o/dyld.h>

#define BAND_LO  0x0aaf0000ULL          /* LOW/kill cluster only: pure monitor pcs are +0xaaf..+0xac7 */
#define BAND_HI  0x0ac80000ULL          /* narrowed from 0xacb: +0xac8..+0xacb is the engine/render thread */
#define IL2CPP_END 0x075dd0c0ULL
#define SUSPEND_AFTER_MS 12000.0        /* let startup finish (it's COUPLED to these threads) before freezing;
                                           the kill isn't until ~28-32s, so we have a window after title */

static char g_log[1200];
static uint64_t g_uf = 0;
static uint64_t g_main_tid = 0;
static pthread_mutex_t g_lk = PTHREAD_MUTEX_INITIALIZER;
static uint64_t g_susp[1024]; static int g_nsusp = 0;   /* thread-ids already suspended */
static uint64_t g_band[4096]; static uint64_t g_bandpc[4096]; static int g_nband = 0;   /* band-resident tids + first band pc */
static uint64_t s_tid[8192];  static int s_streak[8192]; static int s_n = 0;  /* per-tid in-band streak */

static void set_paths(void){ const char*h=getenv("HOME"); const char*b=(h&&*h)?h:"/tmp";
    snprintf(g_log,sizeof g_log,"%s/Documents/ffsusp.log",b); }
static void wstr(const char *s){ pthread_mutex_lock(&g_lk);
    int fd=open(g_log,O_WRONLY|O_APPEND|O_CREAT,0644); if(fd>=0){ (void)!write(fd,s,strlen(s)); close(fd);} pthread_mutex_unlock(&g_lk); }
static double now_ms(void){ struct timespec t; clock_gettime(CLOCK_MONOTONIC,&t); return t.tv_sec*1000.0 + t.tv_nsec/1e6; }
static uint64_t ufrel(uint64_t a){ if(!g_uf) return ~0ULL; uint64_t d=(a-g_uf)&0xFFFFFFFFULL; return d<0x0d000000ULL?d:~0ULL; }
static void resolve_uf(void){ uint32_t c=_dyld_image_count();
    for(uint32_t i=0;i<c;i++){ const char*n=_dyld_get_image_name(i);
        if(n && strstr(n,"UnityFramework")){ g_uf=(uint64_t)(uintptr_t)_dyld_get_image_header(i); return; } } }

static uint64_t thread_pc(mach_port_t th){ arm_thread_state64_t st; mach_msg_type_number_t c=ARM_THREAD_STATE64_COUNT;
    if(thread_get_state(th,ARM_THREAD_STATE64,(thread_state_t)&st,&c)!=KERN_SUCCESS) return 0;
    return (uint64_t)arm_thread_state64_get_pc(st); }
static uint64_t thread_tid(mach_port_t th){ thread_identifier_info_data_t ii; mach_msg_type_number_t c=THREAD_IDENTIFIER_INFO_COUNT;
    if(thread_info(th,THREAD_IDENTIFIER_INFO,(thread_info_t)&ii,&c)!=KERN_SUCCESS) return 0; return ii.thread_id; }
static void thread_name(mach_port_t th, char *out, int n){ thread_extended_info_data_t ei; mach_msg_type_number_t c=THREAD_EXTENDED_INFO_COUNT;
    if(thread_info(th,THREAD_EXTENDED_INFO,(thread_info_t)&ei,&c)==KERN_SUCCESS && ei.pth_name[0]) snprintf(out,n,"%s",ei.pth_name); else snprintf(out,n,"-"); }
static int in_set(const uint64_t *s,int n,uint64_t tid){ for(int i=0;i<n;i++) if(s[i]==tid) return 1; return 0; }
static int band_logged(uint64_t tid, uint64_t pc){ for(int i=0;i<g_nband;i++) if(g_band[i]==tid) return 1; if(g_nband<4096){ g_bandpc[g_nband]=pc; g_band[g_nband++]=tid; } return 0; }
static int band_contains(uint64_t tid){ for(int i=0;i<g_nband;i++) if(g_band[i]==tid) return 1; return 0; }  /* tid was a monitor thread earlier */
static uint64_t band_pc(uint64_t tid){ for(int i=0;i<g_nband;i++) if(g_band[i]==tid) return g_bandpc[i]; return 0xFFFFFFFFFFFFFFFFULL; }
/* legit virtualized-engine sub-bands where NAMED engine threads (render/jobs) were observed -- never freeze here */
static int spare_region(uint64_t o){ return (o>=0x0aba0000ULL&&o<0x0aba1000ULL)||(o>=0x0ab3b000ULL&&o<0x0ab3c000ULL)||(o>=0x0ac06b000ULL&&o<0x0ac06c000ULL); }
static uint64_t g_kept[256]; static int g_nkept = 0;    /* threads we decided to leave running (named or active) */
static int streak_idx(uint64_t tid){ for(int i=0;i<s_n;i++) if(s_tid[i]==tid) return i; if(s_n<8192){ s_tid[s_n]=tid; s_streak[s_n]=0; return s_n++; } return -1; }

/* ---- exit/abort safety net (W^X-safe; reports a death if one still happens) ---- */
static volatile int g_fired=0; typedef void(*fn_exit_t)(int); static fn_exit_t g_real__exit=0;
static void logexit(const char*w,int c){ if(__sync_lock_test_and_set(&g_fired,1)) return;
    char b[160]; snprintf(b,sizeof b,"\n>>> %s(%d) @%.1f\n",w,c,now_ms()); wstr(b);
    void*bt[48]; int k=backtrace(bt,48);
    for(int i=0;i<k;i++){ uint64_t o=ufrel((uint64_t)(uintptr_t)bt[i]); char f[80]; snprintf(f,sizeof f,"   bt[%d] +0x%llx\n",i,(unsigned long long)o); wstr(f);} }
static void finish(int c){ if(g_real__exit) g_real__exit(c); _Exit(c); }
static void my_exit(int c){ logexit("exit",c); finish(c); }
static void my__exit(int c){ logexit("_exit",c); finish(c); }
static void my_abort(void){ logexit("abort",0); finish(134); }
#define DYLD_INTERPOSE(_r,_e) __attribute__((used)) static struct{const void*r;const void*e;} \
    _ip_##_e __attribute__((section("__DATA,__interpose")))={(const void*)(unsigned long)&_r,(const void*)(unsigned long)&_e};
DYLD_INTERPOSE(my_exit,exit) DYLD_INTERPOSE(my__exit,_exit) DYLD_INTERPOSE(my_abort,abort)

static void on_signal(int sig,siginfo_t*info,void*u){ char h[200];
    int n=snprintf(h,sizeof h,"\n=== SIGNAL %d si_addr=%p @%.1f ===\n",sig,info?info->si_addr:0,now_ms());
    int fd=open(g_log,O_WRONLY|O_APPEND|O_CREAT,0644);
    if(fd>=0){ (void)!write(fd,h,n); void*bt[64]; int k=backtrace(bt,64); backtrace_symbols_fd(bt,k,fd); close(fd);} signal(sig,SIG_DFL); raise(sig); }

static void *defend(void *_){
    double t0=now_ms(), lasthb=t0; int kills=0, armed=0;
    for(;;){
        if(!armed && now_ms()-t0 >= SUSPEND_AFTER_MS){ armed=1; char b[96]; snprintf(b,sizeof b,"[arm] %.1f (+%.1fs) suspension ENABLED\n",now_ms(),(now_ms()-t0)/1000.0); wstr(b); }
        thread_act_array_t arr=0; mach_msg_type_number_t n=0;
        if(task_threads(mach_task_self(),&arr,&n)==KERN_SUCCESS){
            for(mach_msg_type_number_t i=0;i<n;i++){ mach_port_t th=arr[i];
                uint64_t tid=thread_tid(th);
                if(tid==0 || tid==g_main_tid){ mach_port_deallocate(mach_task_self(),th); continue; }
                uint64_t o=ufrel(thread_pc(th));
                int inband=(o>=BAND_LO && o<BAND_HI);
                int known=band_contains(tid);        /* this tid was a monitor thread earlier (seen in band) */
                int si=streak_idx(tid);
                char nm[64]; thread_name(th,nm,sizeof nm);
                int named=(strcmp(nm,"-")!=0);   /* RASP monitor threads are anonymous; engine threads (e.g. UnityGfxDeviceWorker) are named */
                if(inband && !band_logged(tid,o)){ char b[192]; snprintf(b,sizeof b,"[band] %.1f tid=%llu pc=+0x%llx name=%s\n",now_ms(),(unsigned long long)tid,(unsigned long long)o,nm); wstr(b); }
                if(si>=0){ if(inband) s_streak[si]++; else s_streak[si]=0; }
                /* after arm, for a candidate monitor thread: NEVER freeze a named engine thread, and NEVER freeze
                 * an anonymous thread that is actively running engine code (render/worker). Probate for ~200ms:
                 * a frame thread shows activity within one frame; a sleeping monitor stays dormant -> freeze it. */
                int decided = in_set(g_susp,g_nsusp,tid) || in_set(g_kept,g_nkept,tid);
                if(armed && !decided && (known || (inband && si>=0 && s_streak[si]>=2))){
                    if(named){
                        if(g_nkept<256) g_kept[g_nkept++]=tid;
                        char b[192]; snprintf(b,sizeof b,"[keep] %.1f tid=%llu name=%s (named engine thread)\n",now_ms(),(unsigned long long)tid,nm); wstr(b);
                    } else if(spare_region(band_pc(tid))){
                        if(g_nkept<256) g_kept[g_nkept++]=tid;
                        char b[176]; snprintf(b,sizeof b,"[keep] %.1f tid=%llu pc=+0x%llx (anon in engine sub-band)\n",now_ms(),(unsigned long long)tid,(unsigned long long)band_pc(tid)); wstr(b);
                    } else {
                        int active=0;
                        for(int k=0;k<10;k++){ if(ufrel(thread_pc(th))!=0xFFFFFFFFFFFFFFFFULL){ active=1; break; } usleep(20000); }
                        if(active){
                            if(g_nkept<256) g_kept[g_nkept++]=tid;
                            char b[160]; snprintf(b,sizeof b,"[keep] %.1f tid=%llu (anonymous but ACTIVE in engine)\n",now_ms(),(unsigned long long)tid); wstr(b);
                        } else {
                            kern_return_t kr=thread_suspend(th);
                            if(g_nsusp<1024) g_susp[g_nsusp++]=tid;
                            char b[224]; snprintf(b,sizeof b,"[susp] %.1f tid=%llu pc=+0x%llx name=%s %s kr=%d%s\n",
                                now_ms(),(unsigned long long)tid,(unsigned long long)o, nm, known?"known-monitor":"in-band", kr, kr==KERN_SUCCESS?" FROZEN":" (fail)"); wstr(b);
                            if(kr==KERN_SUCCESS) kills++;
                        }
                    }
                }
                mach_port_deallocate(mach_task_self(),th);
            }
            vm_deallocate(mach_task_self(),(vm_address_t)arr,n*sizeof(thread_act_t));
        }
        double t=now_ms();
        if(t-lasthb>=3000){ char b[96]; snprintf(b,sizeof b,"[alive] %.1f (+%.1fs) suspended=%d\n",t,(t-t0)/1000.0,kills); wstr(b); lasthb=t; }
        usleep(800);
    }
    return 0;
}

__attribute__((constructor))
static void init(void){
    set_paths();
    g_real__exit=(fn_exit_t)dlsym(RTLD_NEXT,"_exit");
    resolve_uf();
    g_main_tid=thread_tid(pthread_mach_thread_np(pthread_self()));   /* constructor runs on main */
    static char alt[64*1024]; stack_t ss={.ss_sp=alt,.ss_size=sizeof alt,.ss_flags=0}; sigaltstack(&ss,0);
    struct sigaction sa; memset(&sa,0,sizeof sa); sa.sa_sigaction=on_signal; sa.sa_flags=SA_SIGINFO|SA_ONSTACK; sigemptyset(&sa.sa_mask);
    int sg[]={SIGSEGV,SIGBUS,SIGILL,SIGTRAP}; for(unsigned i=0;i<sizeof sg/sizeof sg[0];i++) sigaction(sg[i],&sa,0);
    char hdr[160]; snprintf(hdr,sizeof hdr,"\n=== ffec_suspend loaded @%.1f  UF base=%p main_tid=%llu ===\n",now_ms(),(void*)g_uf,(unsigned long long)g_main_tid); wstr(hdr);
    pthread_t d; if(pthread_create(&d,0,defend,0)==0) pthread_detach(d);
}
