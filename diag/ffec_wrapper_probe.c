/* ffec_wrapper_probe.c -- combo4 wrapper + pthread_create INTERPOSE probe.
 * Identical runtime behaviour to ffec_wrapper.c (defend thread-suspend + exit block + dlopen gadget,
 * gadget in LISTEN mode via the IPA builder) so the game still boots and runs normally, PLUS it
 * interposes pthread_create and, for every thread whose start_routine lands in the Arxan protection
 * vicinity, logs the start address and a backtrace of the creating call -- i.e. the init constructor
 * that spawns the integrity monitor. Cross-reference the [pcreate] start with the [susp]..FROZEN tids.
 * Log -> <sandbox>/Documents/ffwrap.log (same file; new tags [pcreate]/[pc-bt]).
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
#define PROT_LO 0x0aad0000ULL          /* backtrace filter: kill region + band + ctor array */
#define PROT_HI 0x0ace0000ULL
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

/* ---------- check #1 exit block (compile-time interpose; belt-and-suspenders on patch2) ---------- */
static int g_nexit=0;
static void logbt(const char*w,int c){ char b[80]; snprintf(b,sizeof b,"\n>>> %s(%d) @%.1f BLOCKED (#%d)\n",w,c,now_ms(),++g_nexit); wstr(b);
    void*bt[16]; int k=backtrace(bt,16); for(int i=0;i<k&&i<8;i++){ uint64_t o=ufrel((uint64_t)(uintptr_t)bt[i]); char f[60]; if(o!=~0ULL) snprintf(f,sizeof f,"   bt[%d] UF+0x%llx\n",i,(unsigned long long)o); else snprintf(f,sizeof f,"   bt[%d] %p\n",i,bt[i]); wstr(f);} }
static void my_exit(int c){ logbt("exit",c); } static void my__exit(int c){ logbt("_exit",c); } static void my_abort(void){ logbt("abort",0); }
#define DYLD_INTERPOSE(_r,_e) __attribute__((used)) static struct{const void*r;const void*e;} \
    _ip_##_e __attribute__((section("__DATA,__interpose")))={(const void*)(unsigned long)&_r,(const void*)(unsigned long)&_e};
DYLD_INTERPOSE(my_exit,exit) DYLD_INTERPOSE(my__exit,_exit) DYLD_INTERPOSE(my_abort,abort)

/* ---------- pthread_create interpose probe: find the constructor that spawns the monitor ---------- */
typedef void *(*pc_fn_t)(void *);
typedef int (*real_pc_t)(pthread_t *, const pthread_attr_t *, pc_fn_t, void *);
static real_pc_t g_real_pc = 0;
static int g_pcap = 0;                 /* cap probe lines so the log can't blow up */
static __thread int g_in_pc = 0;       /* reentrancy guard */
static real_pc_t resolve_real_pc(void){
    /* dlsym on the concrete libsystem image returns the REAL pthread_create (never the interpose),
     * so calling it cannot recurse into us. RTLD_NEXT is NOT used: libsystem loads before our dylib,
     * so RTLD_NEXT returns NULL and the old fallback re-entered the interpose -> stack overflow. */
    void *h = dlopen("/usr/lib/system/libsystem_pthread.dylib", RTLD_NOW|RTLD_NOLOAD|RTLD_GLOBAL);
    if(h){ real_pc_t p=(real_pc_t)dlsym(h,"pthread_create"); if(p) return p; }
    return (real_pc_t)dlsym(RTLD_DEFAULT,"pthread_create");   /* fallback */
}
static int my_pthread_create(pthread_t *t, const pthread_attr_t *a, pc_fn_t fn, void *arg){
    if(!g_real_pc) g_real_pc = resolve_real_pc();
    if(g_in_pc)                                         /* nested call: never log, never recurse */
        return g_real_pc ? g_real_pc(t,a,fn,arg) : -1;
    g_in_pc = 1;
    if(!g_log[0]) set_paths();
    if(!g_uf) resolve_uf();
    uint64_t o = ufrel((uint64_t)(uintptr_t)fn);
    if(o != ~0ULL && o >= PROT_LO && o < PROT_HI && g_pcap < 64){   /* monitor-vicinity spawns only */
        g_pcap++;
        char b[220]; snprintf(b,sizeof b,"[pcreate] %.1f start=+0x%llx arg=%p band=%d\n",
            now_ms(),(unsigned long long)o, arg, (o>=BAND_LO&&o<BAND_HI)); wstr(b);
        void*bt[24]; int k=backtrace(bt,24);
        for(int i=0;i<k && i<16;i++){ uint64_t co=ufrel((uint64_t)(uintptr_t)bt[i]); char f[80];
            if(co!=~0ULL) snprintf(f,sizeof f,"   [pc-bt] %d UF+0x%llx\n",i,(unsigned long long)co);
            else snprintf(f,sizeof f,"   [pc-bt] %d %p\n",i,bt[i]); wstr(f); }
    }
    g_in_pc = 0;
    return g_real_pc ? g_real_pc(t,a,fn,arg) : -1;
}
DYLD_INTERPOSE(my_pthread_create,pthread_create)

/* ---------- load the Frida gadget AFTER defend() has armed (monitor being suspended) ---------- */
static void *gadget_loader(void *_){ usleep(15000000);   /* 15s: defend armed at 12s, monitor being parked */
    char b[300]; snprintf(b,sizeof b,"[gadget] %.1f dlopen %s ...\n",now_ms(),GADGET_PATH); wstr(b);
    void *h=dlopen(GADGET_PATH,RTLD_NOW|RTLD_GLOBAL);
    snprintf(b,sizeof b,"[gadget] %.1f dlopen -> %p%s%s\n",now_ms(),h,h?"":" err=",h?"":dlerror()); wstr(b);
    return 0; }

__attribute__((constructor))
static void init(void){
    set_paths(); g_start=now_ms(); resolve_uf();
    g_main_tid=thread_tid(pthread_mach_thread_np(pthread_self()));
    char hdr[240]; snprintf(hdr,sizeof hdr,"\n=== ffec_wrapper_probe (combo4 + pthread_create interpose) @%.1f UF=0x%llx main_tid=%llu ===\n",now_ms(),(unsigned long long)g_uf,(unsigned long long)g_main_tid); wstr(hdr);
    if(!g_real_pc) g_real_pc = resolve_real_pc();
    pthread_t d,g;
    if(g_real_pc){ g_real_pc(&d,0,defend,0); pthread_detach(d); g_real_pc(&g,0,gadget_loader,0); pthread_detach(g); }
    else { if(pthread_create(&d,0,defend,0)==0) pthread_detach(d); if(pthread_create(&g,0,gadget_loader,0)==0) pthread_detach(g); }
}
