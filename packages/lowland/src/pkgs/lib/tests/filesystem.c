// The whole of userspace: lists what the kernel unpacked from the initramfs,
// then what it mounted from the EROFS and ext4 disks, and powers off.
#include <dirent.h>
#include <stdio.h>
#include <string.h>
#include <sys/mount.h>
#include <sys/reboot.h>
#include <sys/stat.h>
#include <unistd.h>

static void list(const char *root, const char *path)
{
	struct dirent **entries;
	struct stat stat;
	char full[256];
	char target[64] = "";
	int count;

	snprintf(full, sizeof(full), "%s%s", root, path);
	if (lstat(full, &stat) == -1) {
		perror(full);
		return;
	}
	if (S_ISLNK(stat.st_mode) && readlink(full, target, sizeof(target) - 1) == -1)
		perror(full);
	printf("%s: %s %o %u:%u %lld %s\n", root, path, stat.st_mode, stat.st_uid,
	       stat.st_gid, S_ISREG(stat.st_mode) ? (long long)stat.st_size : 0, target);
	if (!S_ISDIR(stat.st_mode))
		return;
	count = scandir(full, &entries, NULL, alphasort);
	for (int i = 0; i < count; i++) {
		if (strcmp(entries[i]->d_name, ".") == 0 || strcmp(entries[i]->d_name, "..") == 0)
			continue;
		snprintf(full, sizeof(full), "%s/%s", path, entries[i]->d_name);
		list(root, full);
	}
}

int main(void)
{
	setvbuf(stdout, NULL, _IOLBF, 0);
	list("", "/tree");
	if (mount("devtmpfs", "/dev", "devtmpfs", 0, NULL) == -1 ||
	    mount("/dev/vda", "/mnt", "erofs", MS_RDONLY, NULL) == -1)
		perror("mount");
	list("/mnt", "/tree");
	if (umount("/mnt") == -1 || mount("/dev/vdb", "/mnt", "ext4", 0, NULL) == -1)
		perror("mount");
	list("/mnt", "/tree");
	reboot(RB_POWER_OFF);
}
