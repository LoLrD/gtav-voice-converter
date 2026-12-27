#pragma once

#include <stddef.h>

void* malloc(size_t size);
void* realloc(void* memory, size_t size);
void free(void* memory);
_Noreturn void abort(void);
_Noreturn void exit(int code);

static inline int abs(int x) { return x < 0 ? -x : x; }
