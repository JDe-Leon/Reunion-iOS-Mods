/*
 * ffec_diag.c  —  dump the DECRYPTED il2cpp global-metadata from memory.
 * The game decrypts global-metadata.dat fine at runtime (it boots il2cpp), so instead of
 * cracking the offline key we scan our own address space for the plaintext magic 0xFAB11BAF
 * and write the block to <sandbox>/Documents/metadata.bin. Offline, Il2CppDumper(metadata +
 * UnityFramework) maps the monitor's code addresses to managed C# methods -> the anti-cheat.
 * Runs ~6s after load (before the ~32s crash). Keeps heartbeat + exit/signal safety net.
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
#include <mach/mach.h>
#include <mach-o/dyld.h>

/* mach/mach_vm.h is "unsupported" on the iOS SDK -> declare what we use */
extern kern_return_t mach_vm_region(vm_map_t, uint64_t *address, uint64_t *size,
    vm_region_flavor_t, vm_region_info_t, mach_msg_type_number_t *, mach_port_t *);

static char g_log[1200], g_md[1200];
static pthread_mutex_t g_lock = PTHREAD_MUTEX_INITIALIZER;
static volatile int g_fired = 0;
typedef void (*fn_exit_t)(int);
static fn_exit_t g_real__exit = 0;

static void set_paths(void){ const char*h=getenv("HOME"); const char*b=(h&&*h)?h:"/tmp";
    snprintf(g_log,sizeof g_log,"%s/Documents/ffdiag.log",b);
    snprintf(g_md ,sizeof g_md ,"%s/Documents/metadata.bin",b); }
static void wstr(const char *s){ int fd=open(g_log,O_WRONLY|O_APPEND|O_CREAT,0644); if(fd>=0){ (void)!write(fd,s,strlen(s)); close(fd);} }

#define IL2CPP_MAGIC 0xFAB11BAFu
#define MD_SIZE      29151940u   /* global-metadata.dat size (build 4.0.10) */

static void dump_metadata(void){
    uint64_t addr=0; int found=0;
    while(!found){
        uint64_t size=0; vm_region_basic_info_data_64_t info;
        mach_msg_type_number_t cnt=VM_REGION_BASIC_INFO_COUNT_64; mach_port_t obj;
        if(mach_vm_region(mach_task_self(),&addr,&size,VM_REGION_BASIC_INFO_64,(vm_region_info_t)&info,&cnt,&obj)!=KERN_SUCCESS) break;
        if((info.protection & VM_PROT_READ) && size >= MD_SIZE){
            uint32_t *p=(uint32_t*)(uintptr_t)addr;
            size_t words=(size_t)size/4;
            size_t limit = words - (MD_SIZE/4);
            for(size_t i=0;i<limit;i++){
                if(p[i]==IL2CPP_MAGIC){
                    /* sanity: version word (next uint32) is a small plausible il2cpp version */
                    uint32_t ver=p[i+1];
                    if(ver>=24 && ver<=40){
                        void *start=&p[i];
                        int fd=open(g_md,O_WRONLY|O_CREAT|O_TRUNC,0644);
                        if(fd>=0){
                            size_t off=0; const char *c=(const char*)start;
                            while(off<MD_SIZE){ ssize_t w=write(fd,c+off,MD_SIZE-off); if(w<=0) break; off+=w; }
                            close(fd);
                            char b[160]; snprintf(b,sizeof b,"[md] dumped %u bytes from %p (version=%u)\n",MD_SIZE,start,ver); wstr(b);
                        }
                        found=1; break;
                    }
                }
            }
        }
        addr += size;
    }
    if(!found) wstr("[md] magic 0xFAB11BAF not found\n");
}

static void *md_thread(void *_){ sleep(6); wstr("[md] scanning memory for decrypted metadata...\n"); dump_metadata(); return 0; }

/* ---- signal handler ---- */
static void on_signal(int sig, siginfo_t *info, void *uctx){
    char hdr[160]; int n=snprintf(hdr,sizeof hdr,"\n=== SIGNAL %d si_addr=%p pid=%d ===\n",sig, info?info->si_addr:(void*)0, getpid());
    int fd=open(g_log,O_WRONLY|O_APPEND|O_CREAT,0644);
    if(fd>=0){ (void)!write(fd,hdr,n); void *bt[128]; int k=backtrace(bt,128); backtrace_symbols_fd(bt,k,fd); close(fd);} signal(sig,SIG_DFL); raise(sig);
}
/* ---- exit safety net ---- */
static void write_modules(FILE *f){ uint32_t c=_dyld_image_count();
    for(uint32_t i=0;i<c;i++){ const char*n=_dyld_get_image_name(i);
        if(n&&(strstr(n,"FF7EC")||strstr(n,"UnityFramework")||strstr(n,"libffec"))) fprintf(f,"[img] %p  %s\n",(void*)_dyld_get_image_header(i),n);} }
static void dump(const char *why,long a0){ pthread_mutex_lock(&g_lock); FILE*f=fopen(g_log,"a");
    if(f){ fprintf(f,"\n>>> %s arg0=%ld (pid=%d)\n",why,a0,getpid()); write_modules(f);
        void*bt[96]; int k=backtrace(bt,96); char**s=backtrace_symbols(bt,k); for(int i=0;i<k;i++) fprintf(f,"  %s\n",s?s[i]:"?"); if(s)free(s); fflush(f); fclose(f);} pthread_mutex_unlock(&g_lock); }
static void finish(int c){ if(g_real__exit) g_real__exit(c); _Exit(c); }
static void once(const char*w,long a){ if(__sync_lock_test_and_set(&g_fired,1)==0) dump(w,a); }
static void my_exit (int c){ once("exit", c); finish(c);   }
static void my__exit(int c){ once("_exit",c); finish(c);   }
static void my_abort(void) { once("abort",0); finish(134); }
#define DYLD_INTERPOSE(_r,_e) __attribute__((used)) static struct{const void*r;const void*e;} \
    _interpose_##_e __attribute__((section("__DATA,__interpose")))={(const void*)(unsigned long)&_r,(const void*)(unsigned long)&_e};
DYLD_INTERPOSE(my_exit, exit)
DYLD_INTERPOSE(my__exit,_exit)
DYLD_INTERPOSE(my_abort,abort)

static void *heartbeat(void *_){ int n=0; char b[48]; for(;;){ snprintf(b,sizeof b,"[hb %d]\n",n++); wstr(b); usleep(500000);} return 0; }

__attribute__((constructor))
static void init(void){
    set_paths();
    g_real__exit=(fn_exit_t)dlsym(RTLD_NEXT,"_exit");
    static char altstk[64*1024]; stack_t ss; ss.ss_sp=altstk; ss.ss_size=sizeof altstk; ss.ss_flags=0; sigaltstack(&ss,0);
    struct sigaction sa; memset(&sa,0,sizeof sa); sa.sa_sigaction=on_signal; sa.sa_flags=SA_SIGINFO|SA_ONSTACK; sigemptyset(&sa.sa_mask);
    int sigs[]={SIGSEGV,SIGBUS,SIGILL,SIGTRAP,SIGABRT,SIGFPE,SIGSYS}; for(unsigned i=0;i<sizeof sigs/sizeof sigs[0];i++) sigaction(sigs[i],&sa,0);
    FILE*f=fopen(g_log,"a"); if(f){ fprintf(f,"\n=== ffec_diag (metadata-dumper) loaded (pid=%d) ===\n",getpid()); write_modules(f); fflush(f); fclose(f);}
    pthread_t t1,t2; if(pthread_create(&t1,0,heartbeat,0)==0) pthread_detach(t1); if(pthread_create(&t2,0,md_thread,0)==0) pthread_detach(t2);
}
