/* SPDX-License-Identifier: MIT */

/* lines PROGRAM OBJECT: prints the line of each function in PROGRAM's debugging
 * information, and writes an object file with one section. */

#include <elfutils/libdw.h>
#include <fcntl.h>
#include <gelf.h>
#include <stdio.h>
#include <unistd.h>

static int print_function(Dwarf_Die *function, void *arg)
{
	int line;

	(void)arg;
	if (dwarf_decl_line(function, &line) == 0)
		printf("%s:%d\n", dwarf_diename(function), line);
	return DWARF_CB_OK;
}

static int read_lines(const char *path)
{
	int fd = open(path, O_RDONLY);
	Dwarf *dwarf = dwarf_begin(fd, DWARF_C_READ);
	Dwarf_CU *unit = NULL;
	Dwarf_Die die;

	if (!dwarf)
		return 1;
	while (dwarf_get_units(dwarf, unit, &unit, NULL, NULL, &die, NULL) == 0)
		dwarf_getfuncs(&die, print_function, NULL, 0);
	dwarf_end(dwarf);
	return close(fd);
}

static int write_object(const char *path)
{
	static char text[] = "made in a guest";
	static char names[] = "\0.text\0.shstrtab";
	const struct {
		char *bytes;
		size_t size;
		int name, type;
	} sections[] = {
		{ text, sizeof(text), 1, SHT_PROGBITS },
		{ names, sizeof(names), 7, SHT_STRTAB },
	};
	int fd = open(path, O_RDWR | O_CREAT | O_TRUNC, 0644);
	/* A mapping is only a preference. */
	Elf *elf = elf_version(EV_CURRENT) ? elf_begin(fd, ELF_C_WRITE_MMAP, NULL) : NULL;
	Elf64_Ehdr *header = elf64_newehdr(elf);

	if (!header)
		return 1;
	header->e_ident[EI_DATA] = ELFDATA2LSB;
	header->e_machine = EM_X86_64;
	header->e_type = ET_REL;
	header->e_version = EV_CURRENT;
	header->e_shstrndx = 2;
	for (int i = 0; i < 2; i++) {
		Elf_Scn *section = elf_newscn(elf);
		Elf_Data *data = elf_newdata(section);
		Elf64_Shdr *shdr = elf64_getshdr(section);

		data->d_buf = sections[i].bytes;
		data->d_size = sections[i].size;
		data->d_align = 1;
		shdr->sh_name = sections[i].name;
		shdr->sh_type = sections[i].type;
		if (shdr->sh_type == SHT_PROGBITS)
			shdr->sh_flags = SHF_ALLOC | SHF_EXECINSTR;
	}
	if (elf_update(elf, ELF_C_WRITE_MMAP) < 0) {
		fprintf(stderr, "%s\n", elf_errmsg(-1));
		return 1;
	}
	elf_end(elf);
	return close(fd);
}

int main(int argc, char **argv)
{
	return argc != 3 || read_lines(argv[1]) || write_object(argv[2]);
}
