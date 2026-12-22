// The least userspace that shows a kernel boots: no other process, file or
// device than the console.
#include <sys/reboot.h>
#include <unistd.h>

int main(void)
{
	static const char marker[] = "userspace is up\n";

	write(STDOUT_FILENO, marker, sizeof(marker) - 1);
	reboot(RB_POWER_OFF);
}
