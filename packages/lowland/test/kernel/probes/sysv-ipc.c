#define _GNU_SOURCE
#include "test.h"

#include <pthread.h>
#include <sys/ipc.h>
#include <sys/msg.h>
#include <sys/sem.h>
#include <sys/shm.h>

struct message {
	long type;
	char text[16];
};

static int semaphores, queue;

static void change(int index, int by)
{
	struct sembuf operation = { .sem_num = index, .sem_op = by };

	if (semop(semaphores, &operation, 1) == -1)
		test_perror("semop");
}

/* Waits for the main thread, and answers it. */
static void *answer(void *argument)
{
	struct message message;

	change(0, -1);
	if (msgrcv(queue, &message, sizeof(message.text), 1, 0) != 6 ||
	    strcmp(message.text, "hello") != 0)
		test_fail("msgrcv received the wrong message");
	message.type = 2;
	strcpy(message.text, "world");
	if (msgsnd(queue, &message, 6, 0) == -1)
		test_perror("msgsnd the answer");
	return argument;
}

int main(void)
{
	struct message message = { 1, "hello" };
	pthread_t thread;

	semaphores = semget(IPC_PRIVATE, 2, IPC_CREAT | 0600);
	if (semaphores == -1)
		test_perror("semget");
	queue = msgget(IPC_PRIVATE, IPC_CREAT | 0600);
	if (queue == -1)
		test_perror("msgget");
	if (pthread_create(&thread, NULL, answer, NULL) != 0)
		test_fail("pthread_create");
	if (msgsnd(queue, &message, 6, 0) == -1)
		test_perror("msgsnd");
	change(0, 1);
	if (msgrcv(queue, &message, sizeof(message.text), 2, 0) != 6 ||
	    strcmp(message.text, "world") != 0)
		test_fail("the answer is wrong");
	pthread_join(thread, NULL);
	if (semctl(semaphores, 0, GETVAL) != 0)
		test_fail("the semaphore has the wrong value");
	if (semctl(semaphores, 0, IPC_RMID) == -1 || msgctl(queue, IPC_RMID, NULL) == -1)
		test_perror("IPC_RMID");

	/* A program can't address another's memory, so this must say so. */
	errno = 0;
	if (shmget(IPC_PRIVATE, 4096, IPC_CREAT | 0600) != -1 || errno != ENOSYS)
		test_fail("shmget did not fail with ENOSYS");
	test_pass();
}
