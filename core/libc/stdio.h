#pragma once

#include <stddef.h>

typedef struct Stream Stream;
typedef Stream FILE;
#define stderr ((FILE*)0)
#define stdout ((FILE*)0)

static inline int fprintf(FILE* file, const char* format, ...) { (void)file, (void)format; return 0; }
static inline int printf(const char* format, ...) { (void)format; return 0; }
