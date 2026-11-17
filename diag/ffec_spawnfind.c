/*
 * ffec_spawnfind.c — pinpoint the integrity MONITOR's birth so it can be surgically neutralized
 * (the Android-parallel: find exactly what spawns the protection, kill only that, rebuild any legit part).
 *
 * Three signals, all logged to <sandbox>/Documents/ffspawn.log (flushed per-write so an uncatchable
 * CODESIGNING kill still leaves the log), correlated OFFLINE:
 *   (1) [>>>] exit/abort interpose — logs the death cause + backtrace if the app exits (NO pthread_create
 *             interpose: it starves startup, the documented prior failure; the Mach sampler finds the
 *             monitor thread without touching the hot path).
 *   (2) [new]/[mon]  new-thread Mach sampler — detects every new thread, logs its first UF-region pc and
 *             mach port; separately flags any thread whose pc sits in the monitor band (0xaaf..0xacb).
 *   (3) [idx]  main-thread thunk tracer — samples the main thread's pc; when it lands inside the 512-entry
 *             init-thunk table it logs index = (pc - 0xacd414c)/12, giving an init-progress timeline so the
 *             monitor's spawn timestamp can be bracketed to a specific init index.
 *
 * Build on the patch#1+#2 (boots-to-title) UnityFramework. W^X-safe: interpose + read-only thread_get_state
 * only; NO inline __text hooks (those are blocked on this non-JB re-sign and would be self-detected anyway).
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <dlfcn.h>
#include <errno.h>
#include <execinfo.h>
#include <pthread.h>
#include <unistd.h>
#include <signal.h>
#include <fcntl.h>
#include <time.h>
#include <mach/mach.h>
#include <mach/thread_act.h>
#include <mach/arm/thread_status.h>
#include <mach-o/dyld.h>

/* ---- UnityFramework file offsets (thin arm64 slice: file offset == vmaddr) ---- */
#define THUNK_BASE   0x0acd414cULL     /* init thunk #0; stride 12, count 512            */
#define THUNK_STRIDE 12ULL
#define THUNK_COUNT  512ULL
#define THUNK_END    (THUNK_BASE + THUNK_STRIDE*THUNK_COUNT)   /* 0x0acd594c */
#define DISPATCHER   0x0acd4130ULL     /* common target of all 512 thunks                */
#define VM_INTERP    0x0ac23560ULL     /* VM interpreter                                 */
#define IL2CPP_END   0x075dd0c0ULL     /* il2cpp managed code ends here; game threads <  */
#define VM_LO        0x0aa00000ULL     /* anti-tamper / VM region (broad)                */
#define VM_HI        0x0ad00000ULL
#define MON_LO       0x0aaf0000ULL     /* observed monitor pc band (threads 0x3e03/0x3f0b/0xda03) */
#define MON_HI       0x0acb0000ULL

static char  g_log[1200];
static uint64_t g_uf = 0;                 /* UnityFramework load base (slide)            */
static mach_port_t g_main = 0;            /* main thread (constructor runs on it)        */
static pthread_mutex_t g_lk = PTHREAD_MUTEX_INITIALIZER;

static void set_paths(void){ const char*h=getenv("HOME"); const char*b=(h&&*h)?h:"/tmp";
    snprintf(g_log,sizeof g_log,"%s/Documents/ffspawn.log",b); }
static void wstr(const char *s){ pthread_mutex_lock(&g_lk);
    int fd=open(g_log,O_WRONLY|O_APPEND|O_CREAT,0644); if(fd>=0){ (void)!write(fd,s,strlen(s)); close(fd);} pthread_mutex_unlock(&g_lk); }

static double now_ms(void){ struct timespec t; clock_gettime(CLOCK_MONOTONIC,&t); return t.tv_sec*1000.0 + t.tv_nsec/1e6; }

/* UnityFramework-relative offset of a runtime address (PAC-stripped by caller); 0xFFFF.. if not in UF */
static uint64_t ufrel(uint64_t a){ if(!g_uf) return 0xFFFFFFFFFFFFFFFFULL; uint64_t d=(a - g_uf) & 0xFFFFFFFFULL;
    return (d < 0x0d000000ULL) ? d : 0xFFFFFFFFFFFFFFFFULL; }           /* UF __TEXT < ~210MB */
static const char* tag(uint64_t off){ if(off==0xFFFFFFFFFFFFFFFFULL) return "";
    if(off>=THUNK_BASE && off<THUNK_END) return " THUNK";
    if(off>=MON_LO && off<MON_HI)        return " <== MONITOR-BAND";
    if(off>=VM_LO  && off<VM_HI)         return " vm/anti-tamper";
    if(off< IL2CPP_END)                  return " il2cpp(game)";
    return " native"; }

static void resolve_uf(void){ uint32_t c=_dyld_image_count();
    for(uint32_t i=0;i<c;i++){ const char*n=_dyld_get_image_name(i);
        if(n && strstr(n,"UnityFramework")){ g_uf=(uint64_t)(uintptr_t)_dyld_get_image_header(i); return; } } }

/* ---- (1) exit/abort safety net: log what (if anything) kills the app, and when ----
 * NO pthread_create interpose: it fires on every spawn from the earliest moment and the real fn
 * isn't resolvable yet -> EAGAIN starves startup (the documented prior failure). The read-only Mach
 * sampler below finds the monitor thread without touching the hot path. exit/abort are rarely called
 * early, proven safe in the earlier diag dylib, and tell us the death cause if it still dies. */
static volatile int g_fired = 0;
typedef void (*fn_exit_t)(int);
static fn_exit_t g_real__exit = 0;
static void logexit(const char *w,int c){ if(__sync_lock_test_and_set(&g_fired,1)) return;
    char b[160]; snprintf(b,sizeof b,"\n>>> %s(%d) @%.1f (pid=%d)\n",w,c,now_ms(),getpid()); wstr(b);
    void *bt[48]; int k=backtrace(bt,48);
    for(int i=0;i<k;i++){ uint64_t o=ufrel((uint64_t)(uintptr_t)bt[i]); char f[96];
        snprintf(f,sizeof f,"   bt[%d] +0x%llx%s\n",i,(unsigned long long)o,tag(o)); wstr(f);} }
static void finish(int c){ if(g_real__exit) g_real__exit(c); _Exit(c); }
static void my_exit (int c){ logexit("exit", c); finish(c);   }
static void my__exit(int c){ logexit("_exit",c); finish(c);   }
static void my_abort(void) { logexit("abort",0); finish(134); }
#define DYLD_INTERPOSE(_r,_e) __attribute__((used)) static struct{const void*r;const void*e;} \
    _ip_##_e __attribute__((section("__DATA,__interpose")))={(const void*)(unsigned long)&_r,(const void*)(unsigned long)&_e};
DYLD_INTERPOSE(my_exit, exit)
DYLD_INTERPOSE(my__exit,_exit)
DYLD_INTERPOSE(my_abort,abort)

/* read another thread's pc (PAC-stripped), 0 on failure */
static uint64_t thread_pc(mach_port_t th){ arm_thread_state64_t st; mach_msg_type_number_t c=ARM_THREAD_STATE64_COUNT;
    if(thread_get_state(th,ARM_THREAD_STATE64,(thread_state_t)&st,&c)!=KERN_SUCCESS) return 0;
    return (uint64_t)arm_thread_state64_get_pc(st); }

/* ---- (2) new-thread Mach sampler + monitor-band flagger ---- */
static mach_port_t g_seen[4096]; static int g_nseen=0;
static mach_port_t g_monflag[256]; static int g_nmon=0;
static int seen(mach_port_t p){ for(int i=0;i<g_nseen;i++) if(g_seen[i]==p) return 1; if(g_nseen<4096) g_seen[g_nseen++]=p; return 0; }
static int monflagged(mach_port_t p){ for(int i=0;i<g_nmon;i++) if(g_monflag[i]==p) return 1; if(g_nmon<256) g_monflag[g_nmon++]=p; return 0; }
static void *watch_threads(void *_){
    double t0=now_ms();
    while(now_ms()-t0 < 40000){
        thread_act_array_t arr=0; mach_msg_type_number_t n=0;
        if(task_threads(mach_task_self(),&arr,&n)==KERN_SUCCESS){
            for(mach_msg_type_number_t i=0;i<n;i++){ mach_port_t th=arr[i];
                uint64_t pc=thread_pc(th); uint64_t o=ufrel(pc);
                if(!seen(th)){ char b[160]; snprintf(b,sizeof b,"[new] %.1f port=0x%x firstpc=+0x%llx%s\n",
                        now_ms(),th,(unsigned long long)o,tag(o)); wstr(b); }
                if(o>=MON_LO && o<MON_HI && !monflagged(th)){ char b[160];
                    snprintf(b,sizeof b,"[mon] %.1f port=0x%x pc=+0x%llx (integrity monitor thread)\n",
                        now_ms(),th,(unsigned long long)o); wstr(b); }
                mach_port_deallocate(mach_task_self(),th);
            }
            vm_deallocate(mach_task_self(),(vm_address_t)arr,n*sizeof(thread_act_t));
        }
        usleep(1500);
    }
    wstr("[watch] done (40s)\n"); return 0;
}

/* ---- (3) main-thread thunk tracer: init-index timeline ---- */
static void *trace_inits(void *_){
    double t0=now_ms(); long last=-1;
    while(now_ms()-t0 < 8000){                 /* inits are early; watch the first 8s */
        uint64_t pc=thread_pc(g_main); uint64_t o=ufrel(pc);
        if(o>=THUNK_BASE && o<THUNK_END){ long idx=(long)((o-THUNK_BASE)/THUNK_STRIDE);
            if(idx!=last){ char b[96]; snprintf(b,sizeof b,"[idx] %.1f i=%ld (+0x%llx)\n",now_ms(),idx,(unsigned long long)o); wstr(b); last=idx; } }
        usleep(100);                            /* ~10k samples/s: dense, but no hard core-spin */
    }
    wstr("[trace] done (8s)\n"); return 0;
}

/* ---- crash context: confirm the monitor fired (null-jump) and when ---- */
static void on_signal(int sig, siginfo_t *info, void *u){ char h[200];
    int n=snprintf(h,sizeof h,"\n=== SIGNAL %d si_addr=%p @%.1f (pid=%d) ===\n",sig,info?info->si_addr:0,now_ms(),getpid());
    int fd=open(g_log,O_WRONLY|O_APPEND|O_CREAT,0644);
    if(fd>=0){ (void)!write(fd,h,n); void*bt[64]; int k=backtrace(bt,64); backtrace_symbols_fd(bt,k,fd); close(fd);} signal(sig,SIG_DFL); raise(sig); }

__attribute__((constructor))
static void init(void){
    set_paths();
    g_real__exit=(fn_exit_t)dlsym(RTLD_NEXT,"_exit");
    resolve_uf();
    g_main=mach_thread_self();                              /* constructors run on the main thread */
    static char alt[64*1024]; stack_t ss={.ss_sp=alt,.ss_size=sizeof alt,.ss_flags=0}; sigaltstack(&ss,0);
    struct sigaction sa; memset(&sa,0,sizeof sa); sa.sa_sigaction=on_signal; sa.sa_flags=SA_SIGINFO|SA_ONSTACK; sigemptyset(&sa.sa_mask);
    int sg[]={SIGSEGV,SIGBUS,SIGILL,SIGTRAP}; for(unsigned i=0;i<sizeof sg/sizeof sg[0];i++) sigaction(sg[i],&sa,0);
    char hdr[160]; snprintf(hdr,sizeof hdr,"\n=== ffec_spawnfind loaded @%.1f  UnityFramework base=%p ===\n",now_ms(),(void*)g_uf); wstr(hdr);
    pthread_t a,b;                                          /* no interpose now -> direct = real pthread_create */
    if(pthread_create(&a,0,trace_inits,0)==0)  pthread_detach(a);
    if(pthread_create(&b,0,watch_threads,0)==0) pthread_detach(b);
}
