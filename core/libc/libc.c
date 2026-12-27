#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

extern unsigned char __heap_base;

static uintptr_t g_top;

void* malloc(size_t size) {
  if (!g_top) g_top = ((uintptr_t)&__heap_base + 15) & ~(uintptr_t)15;
  const uintptr_t at = g_top, end = (at + size + 15) & ~(uintptr_t)15;
  const uintptr_t have = __builtin_wasm_memory_size(0) * 65536u;
  if (end > have && __builtin_wasm_memory_grow(0, (end - have + 65535) / 65536) == (size_t)-1) return 0;
  g_top = end;
  return (void*)at;
}

void free(void* memory) { (void)memory; }

void* realloc(void* memory, size_t size) {
  (void)memory, (void)size;
  __builtin_trap();
}

_Noreturn void abort(void) { __builtin_trap(); }
_Noreturn void exit(int code) { (void)code; __builtin_trap(); }

__attribute__((naked)) void* memcpy(void* to, const void* from, size_t size) {
  __asm__("local.get 0\n local.get 1\n local.get 2\n memory.copy 0, 0\n local.get 0\n return");
}

__attribute__((naked)) void* memmove(void* to, const void* from, size_t size) {
  __asm__("local.get 0\n local.get 1\n local.get 2\n memory.copy 0, 0\n local.get 0\n return");
}

__attribute__((naked)) void* memset(void* to, int value, size_t size) {
  __asm__("local.get 0\n local.get 1\n local.get 2\n memory.fill 0\n local.get 0\n return");
}

int memcmp(const void* a, const void* b, size_t size) {
  const unsigned char *x = a, *y = b;
  for (size_t i = 0; i < size; ++i)
    if (x[i] != y[i]) return x[i] - y[i];
  return 0;
}

size_t strlen(const char* text) {
  size_t length = 0;
  while (text[length]) ++length;
  return length;
}

int strcmp(const char* a, const char* b) {
  while (*a && *a == *b) ++a, ++b;
  return (unsigned char)*a - (unsigned char)*b;
}

static double Bits(uint64_t bits) {
  union {
    uint64_t bits;
    double value;
  } u = {bits};
  return u.value;
}

static uint64_t FromDouble(double value) {
  union {
    double value;
    uint64_t bits;
  } u = {value};
  return u.bits;
}

static const double kLn2High = 6.93147180369123816490e-01;
static const double kLn2Low = 1.90821492927058770002e-10;

double exp(double x) {
  if (x != x) return x;
  if (x > 709.78) return HUGE_VAL;
  if (x < -708.39) return 0;
  const double k = rint(x * 1.44269504088896338700);
  const double r = (x - k * kLn2High) - k * kLn2Low;
  double sum = 1;
  for (int n = 14; n > 0; --n) sum = 1 + sum * r / n;
  return sum * Bits((uint64_t)((int64_t)k + 1023) << 52);
}

double exp2(double x) { return exp(x * 6.93147180559945309417e-01); }

double log(double x) {
  if (x != x || x < 0) return __builtin_nan("");
  if (x == 0) return -HUGE_VAL;
  int64_t scale = 0;
  if (x < 2.2250738585072014e-308) x *= 18014398509481984.0, scale = -54;
  uint64_t bits = FromDouble(x);
  if (bits >> 52 == 0x7FF) return x;
  scale += (int64_t)(bits >> 52) - 1023;
  double m = Bits((bits & 0xFFFFFFFFFFFFFull) | 0x3FF0000000000000ull);
  if (m > 1.41421356237309504880) m *= 0.5, ++scale;
  const double s = (m - 1) / (m + 1), z = s * s;
  double sum = 0;
  for (int n = 23; n > 0; n -= 2) sum = sum * z + 1.0 / n;
  return scale * kLn2High + (2 * s * sum + scale * kLn2Low);
}

double log10(double x) { return log(x) * 4.34294481903251827651e-01; }

double pow(double x, double y) {
  if (y == 0 || x == 1) return 1;
  if (x == 0) return y > 0 ? 0 : HUGE_VAL;
  if (x > 0) return exp(y * log(x));
  if (y != rint(y)) return __builtin_nan("");
  const double value = exp(y * log(-x));
  return y * 0.5 == rint(y * 0.5) ? value : -value;
}

static double SinPart(double r) {
  const double z = r * r;
  double sum = 1;
  for (int n = 19; n > 1; n -= 2) sum = 1 - sum * z / (n * (n - 1));
  return r * sum;
}

static double CosPart(double r) {
  const double z = r * r;
  double sum = 1;
  for (int n = 18; n > 0; n -= 2) sum = 1 - sum * z / (n * (n - 1));
  return sum;
}

static double Turn(double x, int quarter) {
  const double k = rint(x * 6.36619772367581382433e-01);
  const double r = ((x - k * 1.57079632673412561417e+00) - k * 6.07710050630396597660e-11) - k * 2.02226624879595063154e-21;
  const int q = (int)((int64_t)k + quarter) & 3;
  const double value = q & 1 ? CosPart(r) : SinPart(r);
  return q & 2 ? -value : value;
}

double sin(double x) { return Turn(x, 0); }
double cos(double x) { return Turn(x, 1); }
double tan(double x) { return sin(x) / cos(x); }

double atan(double x) {
  if (x < 0) return -atan(-x);
  if (x > 1) return 1.57079632679489661923 - atan(1 / x);
  for (int i = 0; i < 3; ++i) x = x / (1 + sqrt(1 + x * x));
  const double z = x * x;
  double sum = 0;
  for (int n = 19; n > 0; n -= 2) sum = 1.0 / n - sum * z;
  return 8 * x * sum;
}

double atan2(double y, double x) {
  if (x > 0) return atan(y / x);
  if (x < 0) return y >= 0 ? atan(y / x) + M_PI : atan(y / x) - M_PI;
  return y > 0 ? M_PI / 2 : y < 0 ? -M_PI / 2 : 0;
}

double acos(double x) { return atan2(sqrt((1 - x) * (1 + x)), x); }
