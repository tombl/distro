import re,subprocess
def sub(path, pairs):
    s=open(path).read()
    for a,b in pairs:
        assert s.count(a)==1,(path,a[:60],s.count(a))
        s=s.replace(a,b)
    open(path,'w').write(s)
K='arch/wasm/kernel/'; I='arch/wasm/include/asm/'
sub(I+'spawn.h',[
("struct wasm_spawn_wait {","struct wasm_spawn_wait {"),
(" * layout of the first two fields is part of the spawn_worker import ABI.\n"," * layout of the first two fields is part of the spawn_worker import ABI. The\n * host reports the end of a worker the same way, see end_worker().\n"),
("#include <linux/types.h>\n\n/*","#include <linux/types.h>\n\nstruct task_struct;\n\n/*"),
("	struct list_head node;\n","	struct list_head node;\n	/* If set, nobody waits: the result drops this reference and the wait. */\n	struct task_struct *task;\n"),
("int wasm_spawn_worker_wait","void wasm_start_wait(struct wasm_spawn_wait *wait);\nvoid wasm_finish_wait(struct wasm_spawn_wait *wait);\nint wasm_spawn_worker_wait"),
])
sub(I+'thread_info.h',[
("	bool exec_preparing;\n","	bool exec_preparing;\n	/* The host's name for the worker that runs this task. */\n	u32 worker;\n	/* The kernel stack pointer in user mode, below which an interrupt runs. */\n	void *user_sp;\n"),
("#include <asm-generic/thread_info_tif.h>\n","""#include <asm-generic/thread_info_tif.h>

/*
 * TIF_USER_MODE: the task runs user code, and its worker touches no kernel
 * memory until it has cleared this bit.
 * TIF_USER_BORROWED: an interrupt has taken the task from there. The worker
 * that runs it does not have the task's user memory.
 * TIF_USER_MOVED: that left the task on another cpu. See user_mode.c.
 */
#define TIF_USER_MODE		16
#define _TIF_USER_MODE		BIT(TIF_USER_MODE)
#define TIF_USER_BORROWED	17
#define _TIF_USER_BORROWED	BIT(TIF_USER_BORROWED)
#define TIF_USER_MOVED		18
#define _TIF_USER_MOVED		BIT(TIF_USER_MOVED)
"""),
])
sub(I+'wasm_imports.h',[
("void wasm_import(kernel, run_on_main)(void (*fn)(void *), void *arg);\n","""void wasm_import(kernel, run_on_main)(void (*fn)(void *), void *arg);

/* The host's name for this worker, which no later worker gets. */
u32 wasm_import(kernel, worker_id)(void);
/*
 * Ends a worker from outside, whatever it is running, and completes the wait
 * once none of its code can run any more. That can take seconds, and WebKit
 * never ends a worker that loops in Wasm.
 */
void wasm_import(kernel, end_worker)(u32 worker, struct wasm_spawn_wait *wait);
"""),
])
sub(K+'Makefile',[("	time.o\n","	time.o \\\n	user_mode.o\n")])
sub(K+'process.c',[
("#include <asm/sysmem.h>\n","#include <asm/sysmem.h>\n#include <asm/user_mode.h>\n"),
("""	void *sp = get_stack_pointer();

	while (wasm_user_call())
		set_stack_pointer(sp);
""","""	void *sp = get_stack_pointer();
	bool restart;

	do {
		current_thread_info()->user_sp = sp;
		wasm_enter_user(current_thread_info());
		restart = wasm_user_call();
		wasm_enter_kernel(current_thread_info());
		set_stack_pointer(sp);
	} while (restart);

	/* A handler that trapped left this behind. */
	current_thread_info()->active_siginfo = NULL;
"""),
("""	set_current_task(task);
	wasm_service_remote_request(task);

	info->bootstrap = NULL;""","""	set_current_task(task);
	info->worker = wasm_kernel_worker_id();
	wasm_service_remote_request(task);

	info->bootstrap = NULL;"""),
("""	set_current_task(task);

	info->exec_handoff = false;""","""	set_current_task(task);
	info->worker = wasm_kernel_worker_id();

	info->exec_handoff = false;"""),
("""		list_del_init(&wait->node);
		complete""","""		list_del_init(&wait->node);
		if (wait->task) {
			put_task_struct(wait->task);
			kfree(wait);
			continue;
		}
		complete"""),
("""int wasm_spawn_worker_wait(void (*fn)(void *), void *arg, char *name,
			   size_t name_len, enum wasm_user_memory user_memory)
{
	struct wasm_spawn_wait wait = { .status = 0 };
	unsigned long flags;
""","""/* Before asking the host for something that it reports in @wait. */
void wasm_start_wait(struct wasm_spawn_wait *wait)
{
	unsigned long flags;

	wait->irq = spawn_irq;
	init_completion(&wait->done);

	spin_lock_irqsave(&spawn_waits_lock, flags);
	list_add_tail(&wait->node, &spawn_waits);
	spin_unlock_irqrestore(&spawn_waits_lock, flags);
}

/* The wait may leave scope once this returns. */
void wasm_finish_wait(struct wasm_spawn_wait *wait)
{
	unsigned long flags;

	spin_lock_irqsave(&spawn_waits_lock, flags);
	list_del(&wait->node);
	spin_unlock_irqrestore(&spawn_waits_lock, flags);
}

int wasm_spawn_worker_wait(void (*fn)(void *), void *arg, char *name,
			   size_t name_len, enum wasm_user_memory user_memory)
{
	struct wasm_spawn_wait wait = { .status = 0 };
"""),
("""	wait.irq = spawn_irq;
	init_completion(&wait.done);

	spin_lock_irqsave(&spawn_waits_lock, flags);
	list_add_tail(&wait.node, &spawn_waits);
	spin_unlock_irqrestore(&spawn_waits_lock, flags);
""","	wasm_start_wait(&wait);\n"),
("""
	spin_lock_irqsave(&spawn_waits_lock, flags);
	list_del(&wait.node);
	spin_unlock_irqrestore(&spawn_waits_lock, flags);

	return ret;""","	wasm_finish_wait(&wait);\n\n	return ret;"),
])
sub(K+'remote_vm.c',[
("	if (READ_ONCE(ti->context_mm) != mm)\n","	if (READ_ONCE(ti->context_mm) != mm ||\n	    test_ti_thread_flag(ti, TIF_USER_BORROWED))\n"),
("""		 * stalled for the duration of the remote access.
		 */
		wasm_timer_check();
""","""		 * stalled for the duration of the remote access. The worker that
		 * has the memory may need this cpu to get to its next syscall.
		 */
		wasm_timer_check();
		cond_resched();
"""),
])
sub(K+'signal.c',[
("#include <asm/wasm_imports.h>\n","#include <asm/globals.h>\n#include <asm/user_mode.h>\n#include <asm/wasm_imports.h>\n"),
("	sigset_t saved_mask = *sigmask_to_save();\n","	sigset_t saved_mask = *sigmask_to_save();\n	void *saved_user_sp = ti->user_sp;\n"),
("	if (sa->sa_flags & SA_SIGINFO) {\n","	ti->user_sp = get_stack_pointer();\n	if (sa->sa_flags & SA_SIGINFO) {\n"),
("		ti->active_siginfo = &ksig->info;\n","		ti->active_siginfo = &ksig->info;\n		wasm_enter_user(ti);\n"),
("			ksig->sig);\n		ti->active_siginfo = previous;\n","			ksig->sig);\n		wasm_enter_kernel(ti);\n		ti->active_siginfo = previous;\n"),
("""	} else {
		result = wasm_user_call_signal_handler(
			(uintptr_t)sa->sa_handler, ksig->sig);
	}
""","""	} else {
		wasm_enter_user(ti);
		result = wasm_user_call_signal_handler(
			(uintptr_t)sa->sa_handler, ksig->sig);
		wasm_enter_kernel(ti);
	}
	ti->user_sp = saved_user_sp;
"""),
("""	const kernel_siginfo_t *info = current_thread_info()->active_siginfo;

	/* As for syscalls, see wasm_syscall(). */
	if (unlikely(current_thread_info()->exec_preparing))
		return -ENOSYS;
	return info ? copy_siginfo_to_user(to, info) : -EINVAL;
}

__attribute__((export_name("clear_siginfo"))) void
wasm_clear_active_siginfo(void)
{
	current_thread_info()->active_siginfo = NULL;
}
""","""	struct thread_info *ti = current_thread_info();
	int ret;

	/* As for syscalls, see wasm_syscall(). */
	if (unlikely(ti->exec_preparing))
		return -ENOSYS;
	wasm_enter_kernel(ti);
	ret = ti->active_siginfo ?
		copy_siginfo_to_user(to, ti->active_siginfo) : -EINVAL;
	wasm_enter_user(ti);
	return ret;
}
"""),
])
sub(K+'smp.c',[
("#include <asm/sysmem.h>\n","#include <asm/sysmem.h>\n#include <asm/user_mode.h>\n"),
("#include <linux/sched.h>\n","#include <linux/sched.h>\n#include <linux/sched/signal.h>\n"),
("	send_ipi_message(cpumask_of(cpu), IPI_RESCHEDULE);\n","""	send_ipi_message(cpumask_of(cpu), IPI_RESCHEDULE);
	/* kick_process() sends this so that a running task sees a signal. */
	if (fatal_signal_pending(get_current_task_on(cpu)))
		wasm_interrupt_user(cpu);
"""),
])
sub(K+'syscall.c',[
("#include <asm/remote_vm.h>\n","#include <asm/remote_vm.h>\n#include <asm/user_mode.h>\n"),
("""	/*
	 * A start function, run by an exec in place before the exec commits,
	 * gets no syscalls: they would act for the old image, nested in exec.
	 * wasm_copy_active_siginfo() refuses it too.
	 */
	if (unlikely(current_thread_info()->exec_preparing))
		return -ENOSYS;

""",""),
(" * nothing on the shadow stack.\n"," * nothing on the shadow stack. It must not in any case before\n * wasm_enter_kernel(), nor after wasm_enter_user().\n"),
("""	ret = wasm_do_syscall(nr, arg0, arg1, arg2, arg3, arg4, arg5);
""","""	/*
	 * A start function, run by an exec in place before the exec commits,
	 * gets no syscalls: they would act for the old image, nested in exec.
	 * wasm_copy_active_siginfo() refuses it too.
	 */
	if (unlikely(ti->exec_preparing))
		return -ENOSYS;

	wasm_enter_kernel(ti);
	ret = wasm_do_syscall(nr, arg0, arg1, arg2, arg3, arg4, arg5);
"""),
("		wasm_user_rethrow();\n	}\n	return ret;","		wasm_enter_user(ti);\n		wasm_user_rethrow();\n	}\n	wasm_enter_user(ti);\n	return ret;"),
])
