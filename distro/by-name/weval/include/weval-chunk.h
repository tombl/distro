#pragma once

/*
 * Specialization for a process that runs already, on Linux on WebAssembly.
 *
 * Link the program with the intrinsics of weval.h, and turn it into one that
 * runs with `weval prepare`. After some weval_request()s, write out its memory
 * and leave it alone while `weval chunk` works, then load the result.
 */

#include <fcntl.h>
#include <stdlib.h>
#include <sys/stat.h>
#include <sys/tmap.h>
#include <unistd.h>

#include "weval.h"

/* Writes this process's memory, for `weval chunk --memory`. */
static inline int weval_write_memory(const char* path) {
  size_t size = __builtin_wasm_memory_size(0) * 65536;
  size_t done = 0;
  int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600);
  if (fd < 0) {
    return -1;
  }
  while (done < size) {
    size_t chunk = size - done < (1 << 20) ? size - done : 1 << 20;
    ssize_t n = write(fd, (const char*)done, chunk);
    if (n < 0) {
      close(fd);
      return -1;
    }
    done += n;
  }
  return close(fd);
}

/*
 * Loads what `weval chunk -o chunk --addresses addresses` wrote: stores a
 * pointer to each function where its request asked for it, and empties the list
 * of requests. Returns the number of functions, or -1.
 */
static inline int weval_load_chunk(const char* chunk, const char* addresses) {
  struct stat chunk_stat, addresses_stat;
  int chunk_fd = open(chunk, O_RDONLY | O_CLOEXEC);
  int addresses_fd = open(addresses, O_RDONLY | O_CLOEXEC);
  weval_func_t** out = NULL;
  int count = -1;

  if (chunk_fd >= 0 && addresses_fd >= 0 && !fstat(chunk_fd, &chunk_stat) &&
      !fstat(addresses_fd, &addresses_stat) &&
      (out = (weval_func_t**)malloc(addresses_stat.st_size + 1)) != NULL &&
      read(addresses_fd, out, addresses_stat.st_size) ==
          addresses_stat.st_size) {
    int n = addresses_stat.st_size / sizeof(*out);
    tmap_slot base = n == 0 ? 0
                            : tmap(0, n, 0, chunk_fd, 0, chunk_stat.st_size, 0);
    if (base != TMAP_FAILED) {
      for (count = 0; count < n; count++) {
        *out[count] = (weval_func_t)((uintptr_t)base + count);
      }
      while (weval_req_pending_head) {
        weval_req_t* req = weval_req_pending_head;
        weval_req_pending_head = req->next;
        req->next = req->prev = NULL;
      }
    }
  }
  free(out);
  close(chunk_fd);
  close(addresses_fd);
  return count;
}
