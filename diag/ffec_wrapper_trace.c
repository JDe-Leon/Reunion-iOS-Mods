/* ffec_wrapper_trace.c -- TRACE/scoping variant of the injected libffecmods.dylib. UNLIKE the real wrapper
 * it does NOT suspend the monitor (defend()) -- it lets the monitor RUN -- it only keeps the boot exit
 * interpose and dlopens the Frida gadget (script mode -> ffec-trace.js, which installs a catch-park to
 * survive the kill and NOPs the kill call to test whether the monitor can simply be neutered in place).
 * Log -> <sandbox>/Documents/ffwraptrace.log. */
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
#include <mach-o/dyld.h>

#define GADGET_PATH "@executable_path/Frameworks/FridaGadget.dylib"

static char g_log[1200];
static pthread_mutex_t g_lk = PTHREAD_MUTEX_INITIALIZER;
static void set_paths(void){ const char*h=getenv("HOME"); const char*b=(h&&*h)?h:"/tmp";
    snprintf(g_log,sizeof g_log,"%s/Documents/ffwraptrace.log",b); }
static void wstr(const char *s){ pthread_mutex_lock(&g_lk);
    int fd=open(g_log,O_WRONLY|O_APPEND|O_CREAT,0644); if(fd>=0){ (void)!write(fd,s,strlen(s)); close(fd);} pthread_mutex_unlock(&g_lk); }
static double now_ms(void){ struct timespec t; clock_gettime(CLOCK_MONOTONIC,&t); return t.tv_sec*1000.0 + t.tv_nsec/1e6; }

static uint64_t g_uf=0;
static void resolve_uf(void){ uint32_t c=_dyld_image_count();
    for(uint32_t i=0;i<c;i++){ const char*n=_dyld_get_image_name(i);
        if(n && strstr(n,"UnityFramework")){ g_uf=(uint64_t)(uintptr_t)_dyld_get_image_header(i); return; } } }
static uint64_t ufrel(uint64_t a){ if(!g_uf) return ~0ULL; uint64_t d=(a-g_uf)&0xFFFFFFFFULL; return d<0x0d000000ULL?d:~0ULL; }

/* ---------- boot exit block (also catches an exit-based monitor kill) ---------- */
static int g_nexit=0;
static void logbt(const char*w,int c){ char b[80]; snprintf(b,sizeof b,"\n>>> %s(%d) @%.1f BLOCKED (#%d)\n",w,c,now_ms(),++g_nexit); wstr(b);
    void*bt[16]; int k=backtrace(bt,16); for(int i=0;i<k&&i<8;i++){ uint64_t o=ufrel((uint64_t)(uintptr_t)bt[i]); char f[60]; if(o!=~0ULL) snprintf(f,sizeof f,"   bt[%d] UF+0x%llx\n",i,(unsigned long long)o); else snprintf(f,sizeof f,"   bt[%d] %p\n",i,bt[i]); wstr(f);} }
static void my_exit(int c){ logbt("exit",c); } static void my__exit(int c){ logbt("_exit",c); } static void my_abort(void){ logbt("abort",0); }
#define DYLD_INTERPOSE(_r,_e) __attribute__((used)) static struct{const void*r;const void*e;} \
    _ip_##_e __attribute__((section("__DATA,__interpose")))={(const void*)(unsigned long)&_r,(const void*)(unsigned long)&_e};
DYLD_INTERPOSE(my_exit,exit) DYLD_INTERPOSE(my__exit,_exit) DYLD_INTERPOSE(my_abort,abort)

/* ---------- load the Frida gadget (script mode) at 15s, before the ~32s kill ---------- */
static void *gadget_loader(void *_){ usleep(15000000);
    char b[300]; snprintf(b,sizeof b,"[gadget] %.1f dlopen %s ...\n",now_ms(),GADGET_PATH); wstr(b);
    void *h=dlopen(GADGET_PATH,RTLD_NOW|RTLD_GLOBAL);
    snprintf(b,sizeof b,"[gadget] %.1f dlopen -> %p%s%s\n",now_ms(),h,h?"":" err=",h?"":dlerror()); wstr(b);
    return 0; }

__attribute__((constructor))
static void init(void){
    set_paths(); resolve_uf();
    char hdr[200]; snprintf(hdr,sizeof hdr,"\n=== ffec_wrapper_TRACE (NO suspend; exit-block + dlopen gadget) @%.1f UF=0x%llx ===\n",now_ms(),(unsigned long long)g_uf); wstr(hdr);
    pthread_t g; if(pthread_create(&g,0,gadget_loader,0)==0) pthread_detach(g);
}
