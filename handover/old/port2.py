exec(open('/tmp/port.py').read().split("K='arch")[0])
K='arch/wasm/kernel/'; I='arch/wasm/include/asm/'
sub(K+'user_mode.c',[
(""" * else waits for its end, unless it could still write to memory that others
 * use.
 */
""",""" * else waits for its end, unless it could still write to memory that others
 * use.
 *
 * SIGKILL interrupts a cpu at once. Otherwise the watchdog does it, for a cpu
 * that has ignored its tick for TIMER_OVERDUE_NS. It is a worker of its own
 * that belongs to no cpu, as every cpu may be in such a loop.
 */
"""),
("#include <asm/spawn.h>\n#include <asm/timer.h>\n","#include <asm/spawn.h>\n"),
(""" * Whether someone will use this memory once the task is gone: a process that
 * shares it, or the thread that kills the others to exec in the same memory,
 * see exec_in_place(). No process that shares it can appear any more.
 */""",""" * Whether another process will use this memory once the task is gone. None that
 * shares it can appear any more.
 */"""),
("	struct task_struct *execing = READ_ONCE(current->signal->group_exec_task);\n",""),
("""	/* It waits for this task to exit. */
	if (execing && task_thread_info(execing)->copied_user_memory)
		return true;

""",""),
("""	/* The messages to the workers it spawned must arrive first. */
	wasm_wait_for_spawns();

""",""),
("	wasm_timer_poll();\n","	wasm_timer_check();\n"),
])
s=open(K+'user_mode.c').read()
i=s.index("static DEFINE_PER_CPU(int, interrupt_requested);")
s=s[:i]+'''/*
 * An interrupt worker is busy for as long as the task it holds has no cpu, so
 * there can be many. Those that are done wait here for the next interrupt: a
 * program that computes takes one every TIMER_OVERDUE_NS, and starting a worker
 * takes the host far longer than the interrupt itself.
 */
static DEFINE_PER_CPU(int, interrupt_requested);
/* Workers that wait and have not been given a request. */
static atomic_t idle_workers;
/* Requests given to waiting workers that have yet to wake up. */
static atomic_t wakeups;

static __always_inline void interrupt_cpu(int cpu)
{
	struct task_struct *task = borrow_task(cpu);
	struct thread_info *ti;

	if (!task)
		return;
	ti = task_thread_info(task);
	/* The task may have moved here from the cpu it borrowed. */
	cpu = atomic_read(&ti->running_cpu);
	set_stack_pointer(ti->user_sp);
	set_current_cpu(cpu);
	set_current_task(task);
	do {
		take_interrupts();
	} while (!hand_back(ti, cpu));
	/* The task may be gone by now, but a stray wakeup does no harm. */
	__builtin_wasm_memory_atomic_notify((int *)&ti->flags, 1);
}

/*
 * This has a stack only while it holds a task: a new worker's own stack
 * pointer is shared by every worker that is starting. So it calls nothing that
 * needs one, except from interrupt_cpu().
 */
static void interrupt_worker(void *unused)
{
	for (;;) {
		int count;

		/* There are as many requests as workers looking for one. */
		for (int cpu = 0; cpu < nr_cpu_ids; cpu++) {
			/* A later request may come too late for this worker. */
			if (__atomic_exchange_n(
				    per_cpu_ptr(&interrupt_requested, cpu), 0,
				    __ATOMIC_SEQ_CST)) {
				interrupt_cpu(cpu);
				break;
			}
		}

		/* Keep no more than all cpus need at once. */
		count = __atomic_load_n(&idle_workers.counter, __ATOMIC_SEQ_CST);
		do {
			if (count >= (int)nr_cpu_ids)
				wasm_kernel_halt_worker();
		} while (!__atomic_compare_exchange_n(&idle_workers.counter,
						      &count, count + 1, false,
						      __ATOMIC_SEQ_CST,
						      __ATOMIC_SEQ_CST));

		count = __atomic_load_n(&wakeups.counter, __ATOMIC_SEQ_CST);
		for (;;) {
			if (!count) {
				__builtin_wasm_memory_atomic_wait32(
					&wakeups.counter, 0, -1);
				count = __atomic_load_n(&wakeups.counter,
							__ATOMIC_SEQ_CST);
			} else if (__atomic_compare_exchange_n(
					   &wakeups.counter, &count, count - 1,
					   false, __ATOMIC_SEQ_CST,
					   __ATOMIC_SEQ_CST)) {
				break;
			}
		}
	}
}

/*
 * Runs in the page: whoever interrupts may end its own worker before a message
 * from there reaches the new one.
 */
static void spawn_interrupt_worker(void *cpu)
{
	if (wasm_kernel_spawn_worker(interrupt_worker, NULL, "interrupt",
				     sizeof("interrupt") - 1,
				     WASM_USER_MEMORY_NONE, NULL))
		WRITE_ONCE(*per_cpu_ptr(&interrupt_requested, (long)cpu), 0);
}

/*
 * If @cpu runs user code, makes it take its interrupts soon. Needs no cpu: the
 * watchdog calls this too.
 */
void wasm_interrupt_user(int cpu)
{
	bool user_mode;

	atomic_inc(&looking);
	smp_mb();
	user_mode = READ_ONCE(task_thread_info(get_current_task_on(cpu))->flags) &
		    _TIF_USER_MODE;
	atomic_dec(&looking);

	if (!user_mode || xchg(per_cpu_ptr(&interrupt_requested, cpu), 1))
		return;
	if (atomic_dec_if_positive(&idle_workers) >= 0) {
		atomic_inc(&wakeups);
		__builtin_wasm_memory_atomic_notify(&wakeups.counter, 1);
	} else {
		wasm_kernel_run_on_main(spawn_interrupt_worker,
					(void *)(long)cpu);
	}
}

/*
 * A cpu that has ignored its tick for this long is in user code that makes no
 * system calls. An interrupt costs such a program some time, so these come at
 * a fraction of the tick's rate.
 */
#define TIMER_OVERDUE_NS	(100 * NSEC_PER_MSEC)

static void noinline_for_stack watch_cpus(void)
{
	for (;;) {
		static int never;
		u64 now, wake;
		int cpu;

		/* Costs nothing while all cpus are idle. */
		while (!atomic_read(&wasm_busy_cpus))
			__builtin_wasm_memory_atomic_wait32(
				&wasm_busy_cpus.counter, 0, -1);

		now = wasm_kernel_get_now_nsec();
		wake = now + TIMER_OVERDUE_NS;
		for_each_online_cpu(cpu) {
			u64 deadline = wasm_get_timer_deadline(cpu);

			if (!deadline)
				continue;
			deadline += TIMER_OVERDUE_NS;
			if ((s64)(deadline - now) <= 0)
				wasm_interrupt_user(cpu);
			else
				wake = min(wake, deadline);
		}
		__builtin_wasm_memory_atomic_wait32(&never, 0, wake - now);
	}
}

static u8 watchdog_stack[1024] __aligned(16);

static void watchdog(void *unused)
{
	set_stack_pointer(watchdog_stack + sizeof(watchdog_stack));
	watch_cpus();
}

static int __init watchdog_init(void)
{
	return wasm_kernel_spawn_worker(watchdog, NULL, "watchdog",
					sizeof("watchdog") - 1,
					WASM_USER_MEMORY_NONE, NULL);
}
core_initcall(watchdog_init);
'''
open(K+'user_mode.c','w').write(s)
sub(I+'irq.h',[("#include <linux/types.h>\n","#include <linux/atomic.h>\n#include <linux/types.h>\n"),
("u64 wasm_get_timer_deadline(void);\n","u64 wasm_get_timer_deadline(int cpu);\n"),
("void wasm_timer_check(void);\n","void wasm_timer_check(void);\n\n/* How many cpus are not asleep in arch_cpu_idle(). */\nextern atomic_t wasm_busy_cpus;\n")])
sub(K+'remote_vm.c',[("wasm_get_timer_deadline()","wasm_get_timer_deadline(smp_processor_id())")])
sub(K+'smp.c',[("	atomic_set(&current_thread_info()->running_cpu, cpu);\n","	atomic_set(&current_thread_info()->running_cpu, cpu);\n	atomic_inc(&wasm_busy_cpus);\n")])
sub(K+'irq.c',[
("""u64 wasm_get_timer_deadline(void)
{
	return __this_cpu_read(timer_deadline_ns);
}
""","""u64 wasm_get_timer_deadline(int cpu)
{
	return READ_ONCE(*per_cpu_ptr(&timer_deadline_ns, cpu));
}

/* The boot cpu */
atomic_t wasm_busy_cpus = ATOMIC_INIT(1);
"""),
("""	ret = __builtin_wasm_memory_atomic_wait64(&pending->summary.counter, 0,
						  timeout_ns);

""","""	atomic_dec(&wasm_busy_cpus);
	ret = __builtin_wasm_memory_atomic_wait64(&pending->summary.counter, 0,
						  timeout_ns);
	/* The watchdog sleeps while there are none, see user_mode.c. */
	if (atomic_inc_return(&wasm_busy_cpus) == 1)
		__builtin_wasm_memory_atomic_notify(&wasm_busy_cpus.counter, 1);

"""),
(""" * is delivered on the way back to user space. Cooperative-only: a task that
 * never re-enters the kernel still cannot be preempted.
""",""" * is delivered on the way back to user space. If the task does not enter the
 * kernel for longer, another worker polls, see user_mode.c.
"""),
("""	u64 summary = atomic64_xchg(&p->summary, 0);
""","""	u64 summary;

	/* Every irq enable comes here, and a read costs far less than an xchg. */
	if (!atomic64_read(&p->summary))
		return;
	summary = atomic64_xchg(&p->summary, 0);
"""),
])
