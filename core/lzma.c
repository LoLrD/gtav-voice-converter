#include <stdint.h>
#include <string.h>

#define EXPORT(name) __attribute__((export_name(#name))) name

enum {
  kStates = 12,
  kPosStates = 16,
  kLenStates = 4,
  kEndSlot = 14,
  kHalf = 1024,
  kModelBits = 11,
  kMoveBits = 5,
  kLiteralProbs = 0x300 << 4,
};

typedef struct {
  uint16_t choice, second, low[kPosStates][8], mid[kPosStates][8], high[256];
} Lengths;

typedef struct {
  uint16_t match[kStates][kPosStates], rep[kStates], rep0[kStates], rep1[kStates], rep2[kStates], rep0_long[kStates][kPosStates];
  uint16_t slots[kLenStates][64], special[128], align[16];
  Lengths lengths, rep_lengths;
  uint16_t literals[kLiteralProbs];
} Probs;

typedef struct {
  const uint8_t *in, *in_end;
  uint8_t* out;
  uint32_t at, size, window, range, code, reps[4], state;
  uint32_t lc, lp, pb;
  int bad;
  Probs probs;
} Decoder;

static Decoder g_decoder;

static void Fresh(Decoder* d) {
  uint16_t* p = (uint16_t*)&d->probs;
  for (size_t i = 0; i < sizeof(d->probs) / sizeof(*p); ++i) p[i] = kHalf;
  d->state = 0;
  memset(d->reps, 0, sizeof(d->reps));
}

static int Properties(Decoder* d, uint32_t value) {
  if (value >= 225) return 0;
  d->lc = value % 9;
  d->lp = value / 9 % 5;
  d->pb = value / 45;
  return d->lc + d->lp <= 4;
}

static uint32_t NextByte(Decoder* d) {
  if (d->in < d->in_end) return *d->in++;
  d->bad = 1;
  return 0;
}

static void StartRange(Decoder* d) {
  if (NextByte(d)) d->bad = 1;
  d->range = 0xFFFFFFFFu;
  d->code = 0;
  for (int i = 0; i < 4; ++i) d->code = d->code << 8 | NextByte(d);
}

static inline void Normalize(Decoder* d) {
  if (d->range < 1u << 24) {
    d->range <<= 8;
    d->code = d->code << 8 | NextByte(d);
  }
}

static inline uint32_t Bit(Decoder* d, uint16_t* prob) {
  Normalize(d);
  const uint32_t bound = (d->range >> kModelBits) * *prob;
  if (d->code < bound) {
    d->range = bound;
    *prob += (uint16_t)(((1 << kModelBits) - *prob) >> kMoveBits);
    return 0;
  }
  d->range -= bound;
  d->code -= bound;
  *prob -= *prob >> kMoveBits;
  return 1;
}

static uint32_t Direct(Decoder* d, uint32_t count) {
  uint32_t value = 0;
  for (; count; --count) {
    Normalize(d);
    d->range >>= 1;
    const uint32_t bit = d->code >= d->range;
    if (bit) d->code -= d->range;
    value = value << 1 | bit;
  }
  return value;
}

static uint32_t Tree(Decoder* d, uint16_t* probs, uint32_t bits) {
  uint32_t m = 1;
  for (uint32_t i = 0; i < bits; ++i) m = m << 1 | Bit(d, probs + m);
  return m - (1u << bits);
}

static uint32_t ReverseTree(Decoder* d, uint16_t* probs, uint32_t bits) {
  uint32_t m = 1, value = 0;
  for (uint32_t i = 0; i < bits; ++i) {
    const uint32_t bit = Bit(d, probs + m);
    m = m << 1 | bit;
    value |= bit << i;
  }
  return value;
}

static uint32_t Length(Decoder* d, Lengths* l, uint32_t pos_state) {
  if (!Bit(d, &l->choice)) return Tree(d, l->low[pos_state], 3);
  if (!Bit(d, &l->second)) return 8 + Tree(d, l->mid[pos_state], 3);
  return 16 + Tree(d, l->high, 8);
}

static uint32_t Distance(Decoder* d, uint32_t length) {
  const uint32_t slot = Tree(d, d->probs.slots[length < kLenStates ? length : kLenStates - 1], 6);
  if (slot < 4) return slot;
  const uint32_t bits = (slot >> 1) - 1, base = (2 | (slot & 1)) << bits;
  if (slot < kEndSlot) return base + ReverseTree(d, d->probs.special + base - slot, bits);
  const uint32_t high = Direct(d, bits - 4) << 4;
  return base + high + ReverseTree(d, d->probs.align, 4);
}

static void Literal(Decoder* d) {
  const uint32_t before = d->at > d->window ? d->out[d->at - 1] : 0;
  const uint32_t place = ((d->at - d->window) & ((1u << d->lp) - 1)) << d->lc | before >> (8 - d->lc);
  uint16_t* probs = d->probs.literals + 0x300 * place;
  uint32_t symbol = 1;
  if (d->state >= 7) {
    uint32_t match = d->out[d->at - d->reps[0] - 1];
    while (symbol < 0x100) {
      const uint32_t match_bit = match >> 7 & 1;
      match <<= 1;
      const uint32_t bit = Bit(d, probs + ((1 + match_bit) << 8) + symbol);
      symbol = symbol << 1 | bit;
      if (match_bit != bit) break;
    }
  }
  while (symbol < 0x100) symbol = symbol << 1 | Bit(d, probs + symbol);
  d->out[d->at++] = (uint8_t)symbol;
  d->state = d->state < 4 ? 0 : d->state < 10 ? d->state - 3 : d->state - 6;
}

static int Run(Decoder* d, uint32_t end) {
  Probs* p = &d->probs;
  while (d->at < end) {
    if (d->bad) return 0;
    const uint32_t pos_state = (d->at - d->window) & ((1u << d->pb) - 1);
    if (!Bit(d, &p->match[d->state][pos_state])) {
      Literal(d);
      continue;
    }
    uint32_t length;
    if (!Bit(d, &p->rep[d->state])) {
      d->reps[3] = d->reps[2];
      d->reps[2] = d->reps[1];
      d->reps[1] = d->reps[0];
      length = Length(d, &p->lengths, pos_state);
      d->state = d->state < 7 ? 7 : 10;
      d->reps[0] = Distance(d, length);
      if (d->reps[0] == 0xFFFFFFFFu) return 0;
    } else {
      if (d->at == d->window) return 0;
      if (!Bit(d, &p->rep0[d->state])) {
        if (!Bit(d, &p->rep0_long[d->state][pos_state])) {
          if (d->reps[0] >= d->at - d->window) return 0;
          d->state = d->state < 7 ? 9 : 11;
          d->out[d->at] = d->out[d->at - d->reps[0] - 1];
          ++d->at;
          continue;
        }
      } else {
        uint32_t distance;
        if (!Bit(d, &p->rep1[d->state])) {
          distance = d->reps[1];
        } else {
          if (!Bit(d, &p->rep2[d->state])) {
            distance = d->reps[2];
          } else {
            distance = d->reps[3];
            d->reps[3] = d->reps[2];
          }
          d->reps[2] = d->reps[1];
        }
        d->reps[1] = d->reps[0];
        d->reps[0] = distance;
      }
      length = Length(d, &p->rep_lengths, pos_state);
      d->state = d->state < 7 ? 8 : 11;
    }
    length += 2;
    if (d->reps[0] >= d->at - d->window || length > end - d->at) return 0;
    const uint8_t* from = d->out + d->at - d->reps[0] - 1;
    uint8_t* to = d->out + d->at;
    for (uint32_t i = 0; i < length; ++i) to[i] = from[i];
    d->at += length;
  }
  return !d->bad;
}

int EXPORT(lzma_unpack)(const uint8_t* in, uint32_t in_size, const uint8_t* properties, uint8_t* out, uint32_t out_size) {
  Decoder* d = &g_decoder;
  *d = (Decoder){.in = in, .in_end = in + in_size, .out = out, .size = out_size};
  if (!Properties(d, properties[0])) return 0;
  Fresh(d);
  StartRange(d);
  return Run(d, out_size);
}

int EXPORT(lzma2_unpack)(const uint8_t* in, uint32_t in_size, uint8_t* out, uint32_t out_size, uint32_t enough) {
  Decoder* d = &g_decoder;
  *d = (Decoder){.out = out, .size = out_size};
  const uint8_t* end = in + in_size;
  int ready = 0;
  while (in < end) {
    if (d->at >= enough) return 1;
    const uint32_t control = *in++;
    if (!control) return d->at == out_size;
    if (control < 0x80) {
      if (control > 2 || end - in < 2) return 0;
      const uint32_t size = ((uint32_t)in[0] << 8 | in[1]) + 1;
      in += 2;
      if (control == 1) d->window = d->at;
      if ((uint32_t)(end - in) < size || out_size - d->at < size) return 0;
      memcpy(out + d->at, in, size);
      in += size;
      d->at += size;
      continue;
    }
    if (end - in < 5) return 0;
    const uint32_t unpacked = ((control & 31) << 16 | (uint32_t)in[0] << 8 | in[1]) + 1, packed = ((uint32_t)in[2] << 8 | in[3]) + 1;
    const uint32_t reset = control >> 5 & 3;
    in += 4;
    if (reset == 3) d->window = d->at;
    if (reset >= 2) {
      if (!Properties(d, *in++)) return 0;
      ready = 1;
    }
    if (reset) Fresh(d);
    if (!ready || (uint32_t)(end - in) < packed || out_size - d->at < unpacked) return 0;
    d->in = in;
    d->in_end = in + packed;
    StartRange(d);
    if (!Run(d, d->at + unpacked)) return 0;
    in += packed;
  }
  return d->at >= enough;
}
