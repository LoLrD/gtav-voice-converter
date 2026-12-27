#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include <opus.h>

#define MINIMP3_IMPLEMENTATION
#define MINIMP3_NO_SIMD
#define MINIMP3_NO_STDIO
#define MINIMP3_ONLY_MP3
#define MINIMP3_FLOAT_OUTPUT
#include "minimp3.h"

#define EXPORT(name) __attribute__((export_name(#name))) name

enum {
  kOpusRate = 24000,
  kOpusPacket = kOpusRate / 50,
  kLargestPacket = 1500,
  kAdpcmBlock = 2048,
  kAdpcmSamples = 4088,
  kPhases = 512,
  kSideTaps = 64,
};

static const double kPassed = 0.98;

static OpusEncoder* g_encoder;
static float g_filter[(kPhases + 1) * kSideTaps * 2];
static double g_filter_cut;

void* EXPORT(memory_take)(uint32_t size) { return malloc(size); }

static mp3dec_t g_mp3;

void EXPORT(mp3_start)(void) { mp3dec_init(&g_mp3); }

int EXPORT(mp3_decode)(const uint8_t* data, const uint32_t* sizes, int frames, float* out) {
  static float pcm[MINIMP3_MAX_SAMPLES_PER_FRAME];
  int made = 0;
  for (int i = 0; i < frames; data += sizes[i], ++i) {
    mp3dec_frame_info_t info;
    const int count = mp3dec_decode_frame(&g_mp3, data, (int)sizes[i], pcm, &info);
    if (info.channels > 1) return -1;
    const int length = count ? count : hdr_frame_samples(data);
    if (count)
      memcpy(out + made, pcm, (size_t)count * sizeof(float));
    else
      memset(out + made, 0, (size_t)length * sizeof(float));
    made += length;
  }
  return made;
}

static const int8_t kIndexSteps[16] = {-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8};
static const int16_t kSteps[89] = {
    7,     8,     9,     10,    11,    12,    13,    14,    16,    17,    19,    21,    23,    25,    28,
    31,    34,    37,    41,    45,    50,    55,    60,    66,    73,    80,    88,    97,    107,   118,
    130,   143,   157,   173,   190,   209,   230,   253,   279,   307,   337,   371,   408,   449,   494,
    544,   598,   658,   724,   796,   876,   963,   1060,  1166,  1282,  1411,  1552,  1707,  1878,  2066,
    2272,  2499,  2749,  3024,  3327,  3660,  4026,  4428,  4871,  5358,  5894,  6484,  7132,  7845,  8630,
    9493,  10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767};

int EXPORT(adpcm_decode)(const uint8_t* data, int size, float* out) {
  int made = 0;
  for (int block = 0; block + kAdpcmBlock <= size; block += kAdpcmBlock) {
    int index = data[block], value = (int16_t)(data[block + 2] | data[block + 3] << 8);
    if (index > 88) return -1;
    for (int i = 0; i < kAdpcmSamples; ++i) {
      const int code = data[block + 4 + (i >> 1)] >> ((i & 1) * 4) & 15, step = kSteps[index];
      const int change = (step >> 3) + (code & 1 ? step >> 2 : 0) + (code & 2 ? step >> 1 : 0) + (code & 4 ? step : 0);
      value += code & 8 ? -change : change;
      value = value < -32768 ? -32768 : value > 32767 ? 32767 : value;
      index += kIndexSteps[code];
      index = index < 0 ? 0 : index > 88 ? 88 : index;
      out[made++] = (float)value / 32768.0f;
    }
  }
  return made;
}

static double Bessel(double x) {
  double sum = 1, term = 1;
  for (int k = 1; k < 40; ++k) {
    term *= x / (2 * k) * (x / (2 * k));
    sum += term;
  }
  return sum;
}

static void MakeFilter(double cut) {
  if (g_filter_cut == cut) return;
  g_filter_cut = cut;
  const double beta = 9.0, scale = 1 / Bessel(beta);
  for (int phase = 0; phase <= kPhases; ++phase) {
    float* row = g_filter + phase * kSideTaps * 2;
    double sum = 0;
    for (int tap = 0; tap < kSideTaps * 2; ++tap) {
      const double t = tap - (kSideTaps - 1) - (double)phase / kPhases, u = t / kSideTaps;
      const double window = fabs(u) >= 1 ? 0 : Bessel(beta * sqrt(1 - u * u)) * scale;
      const double angle = M_PI * cut * t;
      const double value = (fabs(angle) < 1e-9 ? 1 : sin(angle) / angle) * window;
      row[tap] = (float)value;
      sum += value;
    }
    for (int tap = 0; tap < kSideTaps * 2; ++tap) row[tap] = (float)(row[tap] / sum);
  }
}

static float Blend(const float* in, const float* a, const float* b, float blend, int from, int to) {
#pragma clang fp reassociate(on)
  float sum = 0;
  for (int tap = from; tap < to; ++tap) sum += in[tap] * (a[tap] + (b[tap] - a[tap]) * blend);
  return sum;
}

void EXPORT(resample)(const float* in, int count, double start, double step, float* out, int wanted) {
  MakeFilter(step > 1 ? kPassed / step : kPassed);
  for (int i = 0; i < wanted; ++i) {
    const double at = start + step * i, whole = floor(at), part = (at - whole) * kPhases;
    const int phase = (int)part, base = (int)whole - (kSideTaps - 1);
    const float blend = (float)(part - phase);
    const float *a = g_filter + phase * kSideTaps * 2, *b = a + kSideTaps * 2;
    const int from = base < 0 ? -base : 0, to = base + kSideTaps * 2 > count ? count - base : kSideTaps * 2;
    out[i] = Blend(in + base, a, b, blend, from, to);
  }
}

int EXPORT(opus_start)(int bitrate) {
  int error = 0;
  if (!g_encoder) g_encoder = opus_encoder_create(kOpusRate, 1, OPUS_APPLICATION_RESTRICTED_LOWDELAY, &error);
  if (error) return error;
  opus_encoder_ctl(g_encoder, OPUS_RESET_STATE);
  opus_encoder_ctl(g_encoder, OPUS_SET_BITRATE(bitrate));
  opus_encoder_ctl(g_encoder, OPUS_SET_VBR(1));
  opus_encoder_ctl(g_encoder, OPUS_SET_COMPLEXITY(10));
  opus_int32 lookahead = 0;
  opus_encoder_ctl(g_encoder, OPUS_GET_LOOKAHEAD(&lookahead));
  return lookahead;
}

int EXPORT(opus_run)(const float* pcm, int packets, uint16_t* sizes, uint8_t* out, int room) {
  int made = 0;
  for (int i = 0; i < packets; ++i) {
    const int most = room - made < kLargestPacket ? room - made : kLargestPacket;
    const int size = opus_encode_float(g_encoder, pcm + i * kOpusPacket, kOpusPacket, out + made, most);
    if (size < 0) return size;
    sizes[i] = (uint16_t)size;
    made += size;
  }
  return made;
}
