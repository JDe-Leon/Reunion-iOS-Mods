/* ffec_wrapper_logonly.c -- REMOVAL EXPERIMENT wrapper. Pairs with a UnityFramework that has the monitor
 * spawn call NOP'd (blr at UF+0xacd8664). Does NOT thread-suspend anything: it only LOGS every thread whose
 * pc enters the Arxan kill band, and blocks boot exit + dlopens the listen gadget. Clean pass/fail:
 *   - NO [band] monitor lines + game survives past ~40s  => spawn removed, monitor gone (no suspend needed).
 *   - [band] lines appear and/or game dies ~32s          => monitor still spawns (other site) OR a 2nd
 *                                                            checker caught the __text NOP.
 * Log -> <sandbox>/Documents/ffwrap.log, tags [band]/[alive]/[gadget].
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

/* ---------- LOG-ONLY band watcher (NO suspend) ---------- */
static uint64_t g_band[8192]; static int g_nband=0;
static int band_logged(uint64_t tid){ for(int i=0;i<g_nband;i++) if(g_band[i]==tid) return 1; if(g_nband<8192){ g_band[g_nband++]=tid;} return 0; }
static void *watch(void *_){ double t0=now_ms(), lasthb=t0;
    for(;;){ int phase=(now_ms()-t0<45000.0);
        thread_act_array_t arr=0; mach_msg_type_number_t n=0;
        if(task_threads(mach_task_self(),&arr,&n)==KERN_SUCCESS){
            for(mach_msg_type_number_t i=0;i<n;i++){ mach_port_t th=arr[i]; uint64_t tid=thread_tid(th);
                if(tid==0||tid==g_main_tid){ mach_port_deallocate(mach_task_self(),th); continue; }
                uint64_t o=ufrel(thread_pc(th)); int inband=(o>=BAND_LO&&o<BAND_HI);
                if(inband && !band_logged(tid)){ char nm[64]; thread_name(th,nm,sizeof nm);
                    char b[180]; snprintf(b,sizeof b,"[band] %.1f tid=%llu pc=+0x%llx name=%s (LOG-ONLY, not frozen)\n",now_ms(),(unsigned long long)tid,(unsigned long long)o,nm); wstr(b);}
                mach_port_deallocate(mach_task_self(),th);
            }
            vm_deallocate(mach_task_self(),(vm_address_t)arr,n*sizeof(thread_act_t));
        }
        double t=now_ms(); if(t-lasthb>=3000){ char b[96]; snprintf(b,sizeof b,"[alive] +%.1fs band_seen=%d%s\n",(t-t0)/1000.0,g_nband,phase?"":" [idle]"); wstr(b); lasthb=t; } usleep(phase?5000:3000000);
    } return 0; }

/* ---------- check #1 exit block (compile-time interpose) ---------- */
static int g_nexit=0;
static void logbt(const char*w,int c){ char b[80]; snprintf(b,sizeof b,"\n>>> %s(%d) @%.1f BLOCKED (#%d)\n",w,c,now_ms(),++g_nexit); wstr(b);
    void*bt[16]; int k=backtrace(bt,16); for(int i=0;i<k&&i<8;i++){ uint64_t o=ufrel((uint64_t)(uintptr_t)bt[i]); char f[60]; if(o!=~0ULL) snprintf(f,sizeof f,"   bt[%d] UF+0x%llx\n",i,(unsigned long long)o); else snprintf(f,sizeof f,"   bt[%d] %p\n",i,bt[i]); wstr(f);} }
static void my_exit(int c){ logbt("exit",c); } static void my__exit(int c){ logbt("_exit",c); } static void my_abort(void){ logbt("abort",0); }
#define DYLD_INTERPOSE(_r,_e) __attribute__((used)) static struct{const void*r;const void*e;} \
    _ip_##_e __attribute__((section("__DATA,__interpose")))={(const void*)(unsigned long)&_r,(const void*)(unsigned long)&_e};
DYLD_INTERPOSE(my_exit,exit) DYLD_INTERPOSE(my__exit,_exit) DYLD_INTERPOSE(my_abort,abort)

/* ---------- load the Frida gadget ---------- */
static void *gadget_loader(void *_){ usleep(15000000);
    char b[300]; snprintf(b,sizeof b,"[gadget] %.1f dlopen %s ...\n",now_ms(),GADGET_PATH); wstr(b);
    void *h=dlopen(GADGET_PATH,RTLD_NOW|RTLD_GLOBAL);
    snprintf(b,sizeof b,"[gadget] %.1f dlopen -> %p%s%s\n",now_ms(),h,h?"":" err=",h?"":dlerror()); wstr(b);
    return 0; }

__attribute__((constructor))
static void init(void){
    set_paths(); g_start=now_ms(); resolve_uf();
    g_main_tid=thread_tid(pthread_mach_thread_np(pthread_self()));
    char hdr[240]; snprintf(hdr,sizeof hdr,"\n=== ffec_wrapper_logonly (REMOVAL test: spawn NOP'd, no suspend) @%.1f UF=0x%llx main_tid=%llu ===\n",now_ms(),(unsigned long long)g_uf,(unsigned long long)g_main_tid); wstr(hdr);
    pthread_t d,g;
    if(pthread_create(&d,0,watch,0)==0) pthread_detach(d);
    if(pthread_create(&g,0,gadget_loader,0)==0) pthread_detach(g);
}
