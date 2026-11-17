/* ffec_wrapper_watchdog.c -- ffec_wrapper_resume.c + a native STALL WATCHDOG (handoff 2026-11-15 item 1).
 * New vs resume:
 *   void  ffec_hb(void)   -> the Frida script calls this once per frame from the CanvasUpdateRegistry.PerformUpdate
 *                            pump; it bumps a heartbeat and records the caller's tid (the pump thread).
 *   Native watchdog thread: if the heartbeat has started but stops moving for STALL_MS, the main thread is blocked
 *   inside one of our hooks (a freeze). The watchdog -- running natively, so it keeps going while the script is stuck --
 *   dumps EVERY thread (tid, name, pc UF-rel, lr, sp, fp + a bounded frame-pointer backtrace), flags the pump/stuck
 *   thread and the frozen monitor threads (g_susp), so we can see which lock/page the blocked thread waits on and which
 *   frozen monitor holds it. Writes to <sandbox>/Documents/ffwrap.log. No UnityFramework bytes touched.
 * ----
 * ffec_wrapper_resume.c -- the PROVEN combo4 wrapper (ffec_wrapper.c) + live resume control.
 * Identical boot/run behaviour (defend thread-suspend of the 2 monitor threads at +12s, exit block,
 * dlopen gadget). ADDS two exported functions I drive live from Frida (gadget in LISTEN mode):
 *   int                ffec_list_frozen(void)        -> logs + returns the count of frozen tids
 *   unsigned long long ffec_resume_frozen(int idx)   -> thread_resume the idx-th frozen thread, returns its tid
 * Purpose: resume ONE of the two frozen monitor threads after the gadget is up and observe (a) does the
 * game survive / does a kill fire, and (b) does the il2cpp metadata-read deadlock clear -> i.e. was that
 * thread the lock-holder. defend()'s suspend phase ends at +20s, so resuming after +20s won't be re-frozen.
 * NO pthread_create interpose (that path is dead on this target: dlsym returns our interposer -> recursion).
 * Log -> <sandbox>/Documents/ffwrap.log.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <dlfcn.h>
#include <execinfo.h>
#include <pthread.h>
#include <unistd.h>
#include <fcntl.h>
#include <time.h>
#include <mach/mach.h>
#include <mach/thread_act.h>
#include <mach/thread_info.h>
#include <mach/arm/thread_status.h>
#include <mach-o/dyld.h>

#define BAND_LO 0x0aaf0000ULL
#define BAND_HI 0x0ac80000ULL
#define SUSPEND_AFTER_MS 12000.0
#define GADGET_PATH "@executable_path/Frameworks/FridaGadget.dylib"

static char g_log[1200];
static pthread_mutex_t g_lk = PTHREAD_MUTEX_INITIALIZER;
static void set_paths(void){ const char*h=getenv("HOME"); const char*b=(h&&*h)?h:"/tmp";
    snprintf(g_log,sizeof g_log,"%s/Documents/ffwrap.log",b); }
static void wstr(const char *s){ pthread_mutex_lock(&g_lk);
    int fd=open(g_log,O_WRONLY|O_APPEND|O_CREAT,0644); if(fd>=0){ (void)!write(fd,s,strlen(s)); close(fd);} pthread_mutex_unlock(&g_lk); }
static double now_ms(void){ struct timespec t; clock_gettime(CLOCK_MONOTONIC,&t); return t.tv_sec*1000.0 + t.tv_nsec/1e6; }

static uint64_t g_uf=0, g_main_tid=0; static double g_start=0;
static void resolve_uf(void){ uint32_t c=_dyld_image_count();
    for(uint32_t i=0;i<c;i++){ const char*n=_dyld_get_image_name(i);
        if(n && strstr(n,"UnityFramework")){ g_uf=(uint64_t)(uintptr_t)_dyld_get_image_header(i); return; } } }
static uint64_t ufrel(uint64_t a){ if(!g_uf) return ~0ULL; uint64_t d=(a-g_uf)&0xFFFFFFFFULL; return d<0x0d000000ULL?d:~0ULL; }
/* symbolicate any address: "UF+0x..", or "<lib basename>+0x.. (nearest_symbol)" via dladdr, else "0x..". */
static const char *base_name(const char *p){ if(!p) return "?"; const char*s=strrchr(p,'/'); return s?s+1:p; }
static void syma(uint64_t a, char *out, int n){
    uint64_t o=ufrel(a);
    if(o!=~0ULL){ snprintf(out,n,"UF+0x%llx",(unsigned long long)o); return; }
    Dl_info di; if(a && dladdr((void*)(uintptr_t)a,&di) && di.dli_fname){
        uint64_t mb=(uint64_t)(uintptr_t)di.dli_fbase, so=(uint64_t)(uintptr_t)di.dli_saddr;
        if(di.dli_sname && so) snprintf(out,n,"%s+0x%llx (%s+0x%llx)",base_name(di.dli_fname),(unsigned long long)(a-mb),di.dli_sname,(unsigned long long)(a-so));
        else snprintf(out,n,"%s+0x%llx",base_name(di.dli_fname),(unsigned long long)(a-mb));
        return; }
    snprintf(out,n,"0x%llx",(unsigned long long)a);
}

static uint64_t thread_pc(mach_port_t th){ arm_thread_state64_t st; mach_msg_type_number_t c=ARM_THREAD_STATE64_COUNT;
    if(thread_get_state(th,ARM_THREAD_STATE64,(thread_state_t)&st,&c)!=KERN_SUCCESS) return 0; return (uint64_t)arm_thread_state64_get_pc(st); }
static uint64_t thread_tid(mach_port_t th){ thread_identifier_info_data_t ii; mach_msg_type_number_t c=THREAD_IDENTIFIER_INFO_COUNT;
    if(thread_info(th,THREAD_IDENTIFIER_INFO,(thread_info_t)&ii,&c)!=KERN_SUCCESS) return 0; return ii.thread_id; }
static void thread_name(mach_port_t th,char*out,int n){ thread_extended_info_data_t ei; mach_msg_type_number_t c=THREAD_EXTENDED_INFO_COUNT;
    if(thread_info(th,THREAD_EXTENDED_INFO,(thread_info_t)&ei,&c)==KERN_SUCCESS && ei.pth_name[0]) snprintf(out,n,"%s",ei.pth_name); else snprintf(out,n,"-"); }

/* ---------- combo4 thread-suspend of the monitor (defend) ---------- */
static uint64_t g_susp[1024]; static int g_nsusp=0;
static uint64_t g_band[4096], g_bandpc[4096]; static double g_bandtime[4096]; static int g_nband=0;
static uint64_t g_kept[256]; static int g_nkept=0;
static uint64_t s_tid[8192]; static int s_streak[8192]; static int s_n=0;
static int in_set(const uint64_t*s,int n,uint64_t tid){ for(int i=0;i<n;i++) if(s[i]==tid) return 1; return 0; }
static int band_logged(uint64_t tid,uint64_t pc){ for(int i=0;i<g_nband;i++) if(g_band[i]==tid) return 1; if(g_nband<4096){ g_bandpc[g_nband]=pc; g_bandtime[g_nband]=now_ms()-g_start; g_band[g_nband++]=tid;} return 0; }
static double band_time(uint64_t tid){ for(int i=0;i<g_nband;i++) if(g_band[i]==tid) return g_bandtime[i]; return 1e18; }
static int band_contains(uint64_t tid){ for(int i=0;i<g_nband;i++) if(g_band[i]==tid) return 1; return 0; }
static uint64_t band_pc(uint64_t tid){ for(int i=0;i<g_nband;i++) if(g_band[i]==tid) return g_bandpc[i]; return ~0ULL; }
static int spare_region(uint64_t o){ return (o>=0x0aba0000ULL&&o<0x0aba3000ULL)||(o>=0x0ab3b000ULL&&o<0x0ab3c000ULL)||(o>=0x0ac06000ULL&&o<0x0ac07000ULL); }
static int streak_idx(uint64_t tid){ for(int i=0;i<s_n;i++) if(s_tid[i]==tid) return i; if(s_n<8192){ s_tid[s_n]=tid; s_streak[s_n]=0; return s_n++; } return -1; }
static void *defend(void *_){ double t0=now_ms(), lasthb=t0; int kills=0, armed=0;
    for(;;){ if(!armed && now_ms()-t0>=SUSPEND_AFTER_MS){ armed=1; char b[80]; snprintf(b,sizeof b,"[arm] %.1f suspension ENABLED\n",now_ms()); wstr(b);}
        int phase=(now_ms()-t0<20000.0);
        thread_act_array_t arr=0; mach_msg_type_number_t n=0;
        if(phase && task_threads(mach_task_self(),&arr,&n)==KERN_SUCCESS){
            for(mach_msg_type_number_t i=0;i<n;i++){ mach_port_t th=arr[i]; uint64_t tid=thread_tid(th);
                if(tid==0||tid==g_main_tid){ mach_port_deallocate(mach_task_self(),th); continue; }
                uint64_t o=ufrel(thread_pc(th)); int inband=(o>=BAND_LO&&o<BAND_HI); int known=band_contains(tid); int si=streak_idx(tid);
                char nm[64]; thread_name(th,nm,sizeof nm); int named=(strcmp(nm,"-")!=0);
                if(inband && !band_logged(tid,o)){ char b[180]; snprintf(b,sizeof b,"[band] %.1f tid=%llu pc=+0x%llx name=%s\n",now_ms(),(unsigned long long)tid,(unsigned long long)o,nm); wstr(b);}
                if(si>=0){ if(inband) s_streak[si]++; else s_streak[si]=0; }
                int decided=in_set(g_susp,g_nsusp,tid)||in_set(g_kept,g_nkept,tid);
                if(armed && !decided && band_time(tid)<14000.0 && (known||(inband&&si>=0&&s_streak[si]>=2))){
                    if(named){ if(g_nkept<256) g_kept[g_nkept++]=tid; char b[160]; snprintf(b,sizeof b,"[keep] %.1f tid=%llu name=%s\n",now_ms(),(unsigned long long)tid,nm); wstr(b);}
                    else if(spare_region(band_pc(tid))){ if(g_nkept<256) g_kept[g_nkept++]=tid; char b[150]; snprintf(b,sizeof b,"[keep] %.1f tid=%llu +0x%llx engine-subband\n",now_ms(),(unsigned long long)tid,(unsigned long long)band_pc(tid)); wstr(b);}
                    else { int active=0; for(int k=0;k<10;k++){ if(ufrel(thread_pc(th))!=~0ULL){ active=1; break; } usleep(20000);}
                        if(active){ if(g_nkept<256) g_kept[g_nkept++]=tid; char b[120]; snprintf(b,sizeof b,"[keep] %.1f tid=%llu anon-active\n",now_ms(),(unsigned long long)tid); wstr(b);}
                        else { kern_return_t kr=thread_suspend(th); if(g_nsusp<1024) g_susp[g_nsusp++]=tid; char b[180]; snprintf(b,sizeof b,"[susp] %.1f tid=%llu pc=+0x%llx name=%s known=%d kr=%d%s\n",now_ms(),(unsigned long long)tid,(unsigned long long)o,nm,known,kr,kr==KERN_SUCCESS?" FROZEN":" fail"); wstr(b); if(kr==KERN_SUCCESS) kills++; } }
                }
                mach_port_deallocate(mach_task_self(),th);
            }
            vm_deallocate(mach_task_self(),(vm_address_t)arr,n*sizeof(thread_act_t));
        }
        double t=now_ms(); if(t-lasthb>=3000){ char b[96]; snprintf(b,sizeof b,"[alive] +%.1fs suspended=%d%s\n",(t-t0)/1000.0,kills,phase?"":" [idle]"); wstr(b); lasthb=t; } usleep(phase?800:3000000);
    } return 0; }

/* ---------- STALL WATCHDOG (handoff 2026-11-15 item 1) ---------- */
#define STALL_MS 3000.0          /* heartbeat silent this long while running -> dump */
#define WD_POLL_MS 400           /* watchdog sample period */
static volatile uint64_t g_hb = 0;          /* bumped by the script each frame */
static volatile uint64_t g_pump_tid = 0;    /* the thread that calls ffec_hb (the pump/main thread) */
/* The script calls this once per frame from the per-frame pump. Trivial + lock-free so it can't itself block. */
__attribute__((visibility("default"))) void ffec_hb(void){
    g_hb++; if(!g_pump_tid) g_pump_tid = thread_tid(pthread_mach_thread_np(pthread_self())); }

/* read one 64-bit word from an arbitrary (in-task) address without faulting: validate against the thread's stack */
static int safe_rd(uint64_t addr, uint64_t *out){
    if(addr==0 || (addr&7)) return 0;
    vm_size_t sz=sizeof(uint64_t); uint64_t v=0;
    if(vm_read_overwrite(mach_task_self(),(vm_address_t)addr,sizeof(uint64_t),(vm_address_t)&v,&sz)!=KERN_SUCCESS || sz!=sizeof(uint64_t)) return 0;
    *out=v; return 1; }
static void wd_dump_thread(mach_port_t th, uint64_t only_tid){
    arm_thread_state64_t st; mach_msg_type_number_t c=ARM_THREAD_STATE64_COUNT;
    if(thread_get_state(th,ARM_THREAD_STATE64,(thread_state_t)&st,&c)!=KERN_SUCCESS) return;
    uint64_t tid=thread_tid(th); if(only_tid && tid!=only_tid) return;
    uint64_t pc=(uint64_t)arm_thread_state64_get_pc(st), lr=(uint64_t)arm_thread_state64_get_lr(st);
    uint64_t sp=(uint64_t)arm_thread_state64_get_sp(st), fp=(uint64_t)arm_thread_state64_get_fp(st);
    char nm[64]; thread_name(th,nm,sizeof nm);
    int frozen=in_set(g_susp,g_nsusp,tid); int pump=(tid==g_pump_tid);
    char spc[200], slr[200]; syma(pc,spc,sizeof spc); syma(lr,slr,sizeof slr);
    char b[520]; snprintf(b,sizeof b,"[wd] tid=%llu %s%sname=%s\n[wd]    pc=%s\n[wd]    lr=%s  sp=0x%llx fp=0x%llx\n",
        (unsigned long long)tid, pump?"PUMP/STUCK ":"", frozen?"FROZEN-MONITOR ":"", nm, spc, slr,
        (unsigned long long)sp,(unsigned long long)fp); wstr(b);
    /* bounded frame-pointer backtrace: [fp]=saved fp, [fp+8]=saved lr; stack grows down so fp must increase */
    uint64_t cur=fp, prev=0;
    for(int i=0;i<24 && cur && (cur&7)==0 && cur>prev; i++){
        uint64_t nfp=0, nlr=0; if(!safe_rd(cur,&nfp) || !safe_rd(cur+8,&nlr)) break;
        if(nlr){ char sf[200]; syma(nlr,sf,sizeof sf); char f[240]; snprintf(f,sizeof f,"[wd]    bt[%d] %s\n",i,sf); wstr(f); }
        prev=cur; cur=nfp; if(nfp && nfp<=prev) break;
    }
}
static int g_modsdumped=0;
static void wd_dump_modules(void){
    if(g_modsdumped) return; g_modsdumped=1;
    wstr("[wd] --- module map (slid bases) ---\n");
    uint32_t c=_dyld_image_count();
    for(uint32_t i=0;i<c;i++){ const char*n=_dyld_get_image_name(i); const struct mach_header*h=_dyld_get_image_header(i);
        if(!n||!h) continue; char b[300]; snprintf(b,sizeof b,"[wd]  0x%llx %s\n",(unsigned long long)(uintptr_t)h,base_name(n)); wstr(b); }
    wstr("[wd] --- end module map ---\n");
}
static void wd_dump_all(const char *why){
    char hdr[160]; snprintf(hdr,sizeof hdr,"\n===== [wd] STALL DUMP @%.1f (%s) hb=%llu pump_tid=%llu nsusp=%d =====\n",
        now_ms(),why,(unsigned long long)g_hb,(unsigned long long)g_pump_tid,g_nsusp); wstr(hdr);
    wd_dump_modules();
    thread_act_array_t arr=0; mach_msg_type_number_t n=0;
    if(task_threads(mach_task_self(),&arr,&n)!=KERN_SUCCESS){ wstr("[wd] task_threads failed\n"); return; }
    /* pump/stuck thread first, then the rest */
    if(g_pump_tid) for(mach_msg_type_number_t i=0;i<n;i++) wd_dump_thread(arr[i],g_pump_tid);
    for(mach_msg_type_number_t i=0;i<n;i++){ uint64_t tid=thread_tid(arr[i]); if(tid!=g_pump_tid) wd_dump_thread(arr[i],0);
        mach_port_deallocate(mach_task_self(),arr[i]); }
    vm_deallocate(mach_task_self(),(vm_address_t)arr,n*sizeof(thread_act_t));
    wstr("===== [wd] end dump =====\n");
}
__attribute__((visibility("default"))) void ffec_wd_dump(void){ wd_dump_all("manual"); }  /* force a dump from Frida */
static void *watchdog(void *_){
    uint64_t last_hb=0; double last_change=now_ms(); int dumped=0;
    for(;;){ usleep((useconds_t)(WD_POLL_MS*1000));
        uint64_t hb=g_hb; double t=now_ms();
        if(hb!=last_hb){ last_hb=hb; last_change=t; dumped=0; continue; }
        if(g_pump_tid && !dumped && (t-last_change)>=STALL_MS){ dumped=1; wd_dump_all("heartbeat stalled"); }
    } return 0; }

/* ---------- LIVE RESUME CONTROL (exported; called from Frida) ---------- */
__attribute__((visibility("default"))) int ffec_list_frozen(void){
    char b[96]; snprintf(b,sizeof b,"[list] %.1f nsusp=%d\n",now_ms(),g_nsusp); wstr(b);
    for(int i=0;i<g_nsusp;i++){ char c[96]; snprintf(c,sizeof c,"[list]   #%d tid=%llu\n",i,(unsigned long long)g_susp[i]); wstr(c);}
    return g_nsusp;
}
__attribute__((visibility("default"))) unsigned long long ffec_resume_frozen(int idx){
    if(idx<0 || idx>=g_nsusp){ char b[80]; snprintf(b,sizeof b,"[resume] %.1f bad idx=%d (nsusp=%d)\n",now_ms(),idx,g_nsusp); wstr(b); return 0; }
    uint64_t tid=g_susp[idx]; kern_return_t kr=KERN_FAILURE; uint64_t pc=~0ULL;
    thread_act_array_t arr=0; mach_msg_type_number_t n=0;
    if(task_threads(mach_task_self(),&arr,&n)==KERN_SUCCESS){
        for(mach_msg_type_number_t i=0;i<n;i++){ if(thread_tid(arr[i])==tid){ pc=ufrel(thread_pc(arr[i])); kr=thread_resume(arr[i]); }
            mach_port_deallocate(mach_task_self(),arr[i]); }
        vm_deallocate(mach_task_self(),(vm_address_t)arr,n*sizeof(thread_act_t));
    }
    char b[180]; snprintf(b,sizeof b,"[resume] %.1f #%d tid=%llu pc=+0x%llx kr=%d%s\n",now_ms(),idx,(unsigned long long)tid,(unsigned long long)pc,kr,kr==KERN_SUCCESS?" RESUMED":" fail"); wstr(b);
    return tid;
}
__attribute__((visibility("default"))) unsigned long long ffec_refreeze(int idx){
    if(idx<0 || idx>=g_nsusp){ char b[80]; snprintf(b,sizeof b,"[refreeze] %.1f bad idx=%d (nsusp=%d)\n",now_ms(),idx,g_nsusp); wstr(b); return 0; }
    uint64_t tid=g_susp[idx]; kern_return_t kr=KERN_FAILURE; uint64_t pc=~0ULL;
    thread_act_array_t arr=0; mach_msg_type_number_t n=0;
    if(task_threads(mach_task_self(),&arr,&n)==KERN_SUCCESS){
        for(mach_msg_type_number_t i=0;i<n;i++){ if(thread_tid(arr[i])==tid){ pc=ufrel(thread_pc(arr[i])); kr=thread_suspend(arr[i]); }
            mach_port_deallocate(mach_task_self(),arr[i]); }
        vm_deallocate(mach_task_self(),(vm_address_t)arr,n*sizeof(thread_act_t));
    }
    char b[180]; snprintf(b,sizeof b,"[refreeze] %.1f #%d tid=%llu pc=+0x%llx kr=%d%s\n",now_ms(),idx,(unsigned long long)tid,(unsigned long long)pc,kr,kr==KERN_SUCCESS?" FROZEN":" fail"); wstr(b);
    return tid;
}

/* ---------- check #1 exit block (compile-time interpose) ---------- */
static int g_nexit=0;
static void logbt(const char*w,int c){ char b[80]; snprintf(b,sizeof b,"\n>>> %s(%d) @%.1f BLOCKED (#%d)\n",w,c,now_ms(),++g_nexit); wstr(b);
    void*bt[16]; int k=backtrace(bt,16); for(int i=0;i<k&&i<8;i++){ uint64_t o=ufrel((uint64_t)(uintptr_t)bt[i]); char f[60]; if(o!=~0ULL) snprintf(f,sizeof f,"   bt[%d] UF+0x%llx\n",i,(unsigned long long)o); else snprintf(f,sizeof f,"   bt[%d] %p\n",i,bt[i]); wstr(f);} }
static void my_exit(int c){ logbt("exit",c); } static void my__exit(int c){ logbt("_exit",c); } static void my_abort(void){ logbt("abort",0); }
#define DYLD_INTERPOSE(_r,_e) __attribute__((used)) static struct{const void*r;const void*e;} \
    _ip_##_e __attribute__((section("__DATA,__interpose")))={(const void*)(unsigned long)&_r,(const void*)(unsigned long)&_e};
DYLD_INTERPOSE(my_exit,exit) DYLD_INTERPOSE(my__exit,_exit) DYLD_INTERPOSE(my_abort,abort)

/* ---------- load the Frida gadget AFTER defend() has armed ---------- */
static void *gadget_loader(void *_){ usleep(15000000);
    char b[300]; snprintf(b,sizeof b,"[gadget] %.1f dlopen %s ...\n",now_ms(),GADGET_PATH); wstr(b);
    void *h=dlopen(GADGET_PATH,RTLD_NOW|RTLD_GLOBAL);
    snprintf(b,sizeof b,"[gadget] %.1f dlopen -> %p%s%s\n",now_ms(),h,h?"":" err=",h?"":dlerror()); wstr(b);
    return 0; }

__attribute__((constructor))
static void init(void){
    set_paths(); g_start=now_ms(); resolve_uf();
    g_main_tid=thread_tid(pthread_mach_thread_np(pthread_self()));
    char hdr[240]; snprintf(hdr,sizeof hdr,"\n=== ffec_wrapper_resume (combo4 + live resume control) @%.1f UF=0x%llx main_tid=%llu ===\n",now_ms(),(unsigned long long)g_uf,(unsigned long long)g_main_tid); wstr(hdr);
    pthread_t d,g,w;
    if(pthread_create(&d,0,defend,0)==0) pthread_detach(d);
    if(pthread_create(&g,0,gadget_loader,0)==0) pthread_detach(g);
    if(pthread_create(&w,0,watchdog,0)==0) pthread_detach(w);
}
