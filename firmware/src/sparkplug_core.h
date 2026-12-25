// Sparkplug B (MQTT) helpers with no Arduino dependency, so they are compiled and tested on a PC (test/sparkplug_host.cpp).
// Hand written protobuf encoder and decoder for the Sparkplug B Payload message (org.eclipse.tahu.protobuf, proto2), only the parts an
// edge node needs: Boolean, Int32, Int64 and Float metrics out, any numeric metric in. No library, no heap, no recursion.
//
// Wire facts used here (field number, wire type): Payload timestamp 1 varint, metrics 2 len, seq 3 varint.
// Metric name 1 len, timestamp 3 varint, datatype 4 varint, int_value 10 varint (uint32), long_value 11 varint (uint64),
// float_value 12 fixed32, double_value 13 fixed64, boolean_value 14 varint. Fields are written in ascending order, like the
// reference encoders, so the bytes are identical to what a protobuf library produces. A negative Int32 travels as the uint32
// two's complement, which is a 5 byte varint.
#pragma once
#include <stdint.h>
#include <stddef.h>
#include <string.h>
#include "mqtt_core.h"

#define SP_NS "spBv1.0"
#define SP_DEF_GROUP "espLadder"
#define SP_DEF_NTP "pool.ntp.org"
#define SP_ID_MAX 39          // longest group, node or device id (the firmware keeps them in 40 byte buffers)
#define SP_NAME_MAX 63        // longest metric name we can read in a command (tag topics are at most 63)
#define SP_MIN_GAP_MS 100     // same per tag limit as the plain topics
#define SP_REBIRTH_NAME "Node Control/Rebirth"
#define SP_BDSEQ_NAME "bdSeq"

enum { SP_DT_INT32 = 3, SP_DT_INT64 = 4, SP_DT_UINT64 = 8, SP_DT_FLOAT = 9, SP_DT_BOOLEAN = 11 };
enum { SP_V_NONE = 0, SP_V_INT, SP_V_LONG, SP_V_FLOAT, SP_V_DOUBLE, SP_V_BOOL, SP_V_OTHER };

// ---------- names and validation ----------
// Group id, node id and device id: any text except + / # (reserved by the topic namespace), no control characters, no quote or backslash
// (the settings are shown back as JSON), at most SP_ID_MAX bytes. Empty means "use the default". Spaces are allowed by the specification.
static inline bool sp_valid_id(const char* s) {
  size_t n = strlen(s);
  if (n > SP_ID_MAX) return false;
  for (size_t i = 0; i < n; i++) {
    unsigned char c = (unsigned char)s[i];
    if (c < 32 || c == 127 || c == '+' || c == '/' || c == '#' || c == '"' || c == '\\') return false;
  }
  return true;
}
// NTP server name: empty = off, else a plain host name or address (letters, digits, dot, dash), at most 47 bytes.
static inline bool sp_valid_host(const char* s) {
  size_t n = strlen(s);
  if (n > 47) return false;
  for (size_t i = 0; i < n; i++) { char c = s[i]; if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '.' || c == '-')) return false; }
  return true;
}
// "spBv1.0/<group>/<type>/<node>[/<device>]". Returns the length, or -1 when it does not fit.
static inline int sp_topic(char* out, size_t n, const char* group, const char* type, const char* node, const char* dev) {
  int k = (dev && dev[0]) ? snprintf(out, n, SP_NS "/%s/%s/%s/%s", group, type, node, dev) : snprintf(out, n, SP_NS "/%s/%s/%s", group, type, node);
  return (k < 0 || (size_t)k >= n) ? -1 : k;
}
// The metric name of a tag is its topic from the tag table. A leading '/' is dropped, then a leading "{base}/" is dropped (the base
// topic is a plain-topic idea and is not part of a Sparkplug B name). Any other braces stay as typed.
static inline const char* sp_metric_name(const char* topic) {
  if (topic[0] == '/') topic++;
  if (!strncmp(topic, "{base}/", 7) && topic[7]) topic += 7;
  return topic;
}
// The same, with {base}, {name} and {client} replaced (a null value leaves that word as typed). false when it does not fit in n.
static inline bool sp_metric_full(char* out, size_t n, const char* topic, const char* base, const char* name, const char* client) {
  return mqtt_expand(out, n, sp_metric_name(topic), base, name, client, false);
}

// ---------- counters ----------
// bdSeq: starts at 0, +1 on every MQTT CONNECT packet, wraps 255 to 0. ctr is the next value to use.
static inline uint8_t sp_bd_take(uint16_t* ctr) { uint8_t v = (uint8_t)(*ctr & 255); *ctr = (uint16_t)((*ctr + 1) & 255); return v; }
// seq: NBIRTH uses 0, every later message of the session one more, 255 wraps to 0. next is the value the next message will carry.
static inline uint8_t sp_seq_take(uint8_t* next) { return (*next)++; }
static inline void sp_seq_birth(uint8_t* next) { *next = 0; }
// Report by exception with the same 100 ms per tag limit as the plain topics. A tag not yet in a birth is always due.
static inline bool sp_tag_due(bool known, int32_t v, int32_t last, uint32_t now, uint32_t lastMs) { return !known || (v != last && now - lastMs >= SP_MIN_GAP_MS); }
// Milliseconds since 1970 UTC from the system clock, or 0 when the clock is not set yet (before Nov 2023 means never synced).
static inline uint64_t sp_time_ms(int64_t sec, int32_t usec) { return sec < 1700000000LL ? 0 : (uint64_t)sec * 1000ULL + (uint64_t)(usec / 1000); }

// ---------- encoder ----------
// Output sink. Three modes: dry run (b == nullptr, only counts), fixed buffer (b, no sink: overflow sets ovf and nothing is
// written past the end), chunked (b is a small chunk that is handed to sink whenever it is full and at the end).
struct SpW {
  uint8_t* b; size_t cap, fill, total;
  bool ovf, fail;
  bool (*sink)(void*, const uint8_t*, size_t);
  void* ctx;
};
static inline SpW sp_w_dry() { SpW w = { nullptr, 0, 0, 0, false, false, nullptr, nullptr }; return w; }
static inline SpW sp_w_buf(uint8_t* b, size_t cap) { SpW w = { b, cap, 0, 0, false, false, nullptr, nullptr }; return w; }
static inline SpW sp_w_chunks(uint8_t* b, size_t cap, bool (*sink)(void*, const uint8_t*, size_t), void* ctx) { SpW w = { b, cap, 0, 0, false, false, sink, ctx }; return w; }
static inline void sp_put(SpW& w, uint8_t c) {
  w.total++;
  if (!w.b) return;
  if (w.fill >= w.cap) {
    if (!w.sink) { w.ovf = true; return; }
    if (!w.sink(w.ctx, w.b, w.fill)) w.fail = true;
    w.fill = 0;
  }
  w.b[w.fill++] = c;
}
// Hands the last partial chunk to the sink. True when everything was written without overflow or sink failure.
static inline bool sp_w_end(SpW& w) {
  if (w.b && w.sink && w.fill) { if (!w.sink(w.ctx, w.b, w.fill)) w.fail = true; w.fill = 0; }
  return !w.ovf && !w.fail;
}
static inline size_t sp_vlen(uint64_t v) { size_t n = 1; while (v >= 0x80) { v >>= 7; n++; } return n; }
static inline void sp_varint(SpW& w, uint64_t v) { while (v >= 0x80) { sp_put(w, (uint8_t)(v | 0x80)); v >>= 7; } sp_put(w, (uint8_t)v); }

// One metric to write. name may be null. ts 0 = no timestamp. withType: write the datatype (births yes, data messages no, see README).
struct SpMetricOut {
  const char* name = nullptr;
  uint64_t ts = 0;
  uint8_t dt = 0;
  bool withType = true;
  int vk = SP_V_NONE;   // SP_V_INT (uint32 varint), SP_V_LONG (uint64 varint), SP_V_FLOAT, SP_V_BOOL
  uint64_t u = 0;       // INT, LONG, BOOL value
  float f = 0;          // FLOAT value
};
static inline size_t sp_metric_size(const SpMetricOut& m) {
  size_t s = 0;
  if (m.name) { size_t nl = strlen(m.name); s += 1 + sp_vlen(nl) + nl; }
  if (m.ts) s += 1 + sp_vlen(m.ts);
  if (m.withType) s += 1 + sp_vlen(m.dt);
  if (m.vk == SP_V_INT || m.vk == SP_V_LONG) s += 1 + sp_vlen(m.u);
  else if (m.vk == SP_V_FLOAT) s += 5;
  else if (m.vk == SP_V_BOOL) s += 2;
  return s;
}
static inline void sp_write_metric(SpW& w, const SpMetricOut& m) {
  if (m.name) { size_t nl = strlen(m.name); sp_put(w, 0x0a); sp_varint(w, nl); for (size_t i = 0; i < nl; i++) sp_put(w, (uint8_t)m.name[i]); }
  if (m.ts) { sp_put(w, 0x18); sp_varint(w, m.ts); }
  if (m.withType) { sp_put(w, 0x20); sp_varint(w, m.dt); }
  if (m.vk == SP_V_INT) { sp_put(w, 0x50); sp_varint(w, m.u); }
  else if (m.vk == SP_V_LONG) { sp_put(w, 0x58); sp_varint(w, m.u); }
  else if (m.vk == SP_V_FLOAT) { uint32_t b; memcpy(&b, &m.f, 4); sp_put(w, 0x65); for (int i = 0; i < 4; i++) sp_put(w, (uint8_t)(b >> (8 * i))); }
  else if (m.vk == SP_V_BOOL) { sp_put(w, 0x70); sp_put(w, m.u ? 1 : 0); }
}

// A payload is written from a metric source: src(ctx, i, &m) fills metric i and returns true, false after the last one.
// The encoder calls it twice for a streamed message (size first, then the bytes), so it must give the same answer both times.
typedef bool (*SpSource)(void* ctx, int i, SpMetricOut* m);
// ts 0 = no payload timestamp, seq < 0 = no seq (NDEATH).
static inline void sp_encode_payload(SpW& w, uint64_t ts, int seq, SpSource src, void* ctx) {
  if (ts) { sp_put(w, 0x08); sp_varint(w, ts); }
  SpMetricOut m;
  for (int i = 0; src(ctx, i, &m); i++) { sp_put(w, 0x12); sp_varint(w, sp_metric_size(m)); sp_write_metric(w, m); m = SpMetricOut(); }
  if (seq >= 0) { sp_put(w, 0x18); sp_varint(w, (uint64_t)seq); }
}
static inline size_t sp_payload_size(uint64_t ts, int seq, SpSource src, void* ctx) { SpW w = sp_w_dry(); sp_encode_payload(w, ts, seq, src, ctx); return w.total; }
// Whole payload into a buffer. Returns the length, or -1 when cap is too small (nothing is written past cap).
static inline int sp_encode_buf(uint8_t* out, size_t cap, uint64_t ts, int seq, SpSource src, void* ctx) {
  SpW w = sp_w_buf(out, cap);
  sp_encode_payload(w, ts, seq, src, ctx);
  return w.ovf ? -1 : (int)w.fill;
}

// Standard metric source for an espLadder node: optional bdSeq, optional Node Control/Rebirth, then the mapped tags that have the
// publish flag. vals holds one snapshot value per map entry (taken once, because the scan task keeps writing the data table and
// a changed value could change the encoded size between the two passes). sel (optional) limits the tags to those with sel[i] != 0.
struct SpCtx {
  const MqttEntry* map; int n;
  const int32_t* vals;
  const uint8_t* sel;
  uint64_t ts;
  bool withType;   // datatype on the tag metrics
  int bd;          // >= 0: include the bdSeq metric with this value
  bool rebirth;    // include Node Control/Rebirth = false
  // optional (leave out or null): the values of {base}, {name} and {client} inside metric names; null leaves that word as typed
  const char* base; const char* name; const char* client;
  bool allTags; // when true, include all tags in births (not just publish-flagged ones)
};
static inline bool sp_src(void* c, int i, SpMetricOut* m) {
  const SpCtx& x = *(const SpCtx*)c;
  static char nbuf[96];   // the expanded name of the metric being encoded (only the MQTT task encodes, one metric at a time)
  *m = SpMetricOut();
  if (x.bd >= 0) {
    if (i == 0) { m->name = SP_BDSEQ_NAME; m->ts = x.ts; m->dt = SP_DT_UINT64; m->withType = true; m->vk = SP_V_LONG; m->u = (uint64_t)x.bd; return true; }
    i--;
  }
  if (x.rebirth) {
    if (i == 0) { m->name = SP_REBIRTH_NAME; m->ts = x.ts; m->dt = SP_DT_BOOLEAN; m->withType = true; m->vk = SP_V_BOOL; m->u = 0; return true; }
    i--;
  }
  for (int j = 0, k = 0; j < x.n; j++) {
    const MqttEntry& e = x.map[j];
    if (!x.allTags && !(e.flags & 1)) continue;
    if (x.sel && !x.sel[j]) continue;
    if (k++ != i) continue;
    m->name = sp_metric_full(nbuf, sizeof nbuf, e.topic, x.base, x.name, x.client) ? nbuf : sp_metric_name(e.topic); m->ts = x.ts; m->withType = x.withType;
    int32_t v = x.vals[j];
    if (e.type == 'b') { m->dt = SP_DT_BOOLEAN; m->vk = SP_V_BOOL; m->u = v ? 1 : 0; }
    else if (e.type == 'f') { m->dt = SP_DT_FLOAT; m->vk = SP_V_FLOAT; m->f = mqtt_asF(v); }
    else { m->dt = SP_DT_INT32; m->vk = SP_V_INT; m->u = (uint32_t)v; }
    return true;
  }
  return false;
}

// ---------- the NDEATH will ----------
// The will payload is the NDEATH payload: one metric, bdSeq, Int64, no timestamp, no seq. 13 bytes (14 from bdSeq 128).
// PubSubClient writes the will message with strlen, so a zero byte would cut it short. The only zero byte possible is the bdSeq
// value itself when bdSeq is 0 (every varint byte of a nonzero value is nonzero, the length bytes are nonzero). So the client is
// given a copy with that byte replaced by 0x01 (same length), and the outgoing CONNECT packet is patched back with sp_find_will.
static inline int sp_build_will(uint8_t* out, size_t cap, uint8_t bd) {
  SpCtx x = { nullptr, 0, nullptr, nullptr, 0, true, bd, false, nullptr, nullptr, nullptr, false };
  return sp_encode_buf(out, cap, 0, -1, sp_src, &x);
}
// Copies w to wc with every zero byte replaced by 0x01. Returns how many bytes were replaced.
static inline int sp_will_placeholder(const uint8_t* w, size_t n, uint8_t* wc) {
  int r = 0;
  for (size_t i = 0; i < n; i++) {
    if (w[i]) wc[i] = w[i];
    else { wc[i] = 1; r++; }
  }
  return r;
}
static inline bool sp_no_zero(const uint8_t* p, size_t n) { for (size_t i = 0; i < n; i++) if (!p[i]) return false; return true; }
// Finds the will payload (as the client wrote it, i.e. the placeholder) inside an MQTT CONNECT packet: it follows the will topic,
// both are length prefixed. Returns the offset of the payload bytes, or -1.
static inline int sp_find_will(const uint8_t* pkt, size_t len, const char* topic, const uint8_t* wc, size_t n) {
  size_t tl = strlen(topic);
  for (size_t p = 0; p + 4 + tl + n <= len; p++) {
    if (pkt[p] != (tl >> 8) || pkt[p + 1] != (tl & 255) || memcmp(pkt + p + 2, topic, tl)) continue;
    size_t q = p + 2 + tl;
    if (pkt[q] != (n >> 8) || pkt[q + 1] != (n & 255) || memcmp(pkt + q + 2, wc, n)) continue;
    return (int)(q + 2);
  }
  return -1;
}

// State for the Client wrapper in mqtt.cpp: arm it before client.connect(), then every outgoing write goes through sp_will_check.
// The CONNECT packet is PubSubClient's first write after connect() starts; the check disarms itself on the first write it sees.
struct SpWillPatch {
  char topic[160];
  uint8_t w[16], wc[16];
  size_t n;
  bool armed;
};
static inline void sp_will_arm(SpWillPatch& p, const char* topic, const uint8_t* w, size_t n) {
  strncpy(p.topic, topic, sizeof p.topic - 1); p.topic[sizeof p.topic - 1] = 0;
  p.n = n > sizeof p.w - 1 ? sizeof p.w - 1 : n;   // wc keeps a terminating zero, the client reads it as a C string
  memset(p.w, 0, sizeof p.w); memset(p.wc, 0, sizeof p.wc);
  memcpy(p.w, w, p.n);
  sp_will_placeholder(w, p.n, p.wc);
  p.armed = true;
}
// For one outgoing write of len bytes: returns the offset inside buf where p.n bytes of the real will must replace the placeholder,
// or -1 when the write goes through unchanged (not armed, not a CONNECT packet, nothing to restore, or the will was not found,
// for example when the client split the packet over several writes: then the placeholder is sent, bdSeq 0 becomes 1).
static inline int sp_will_check(SpWillPatch& p, const uint8_t* buf, size_t len) {
  if (!p.armed) return -1;
  p.armed = false;
  if (!len || buf[0] != 0x10 || !memcmp(p.w, p.wc, p.n)) return -1;
  return sp_find_will(buf, len, p.topic, p.wc, p.n);
}

// ---------- decoder (NCMD and DCMD) ----------
struct SpIn {
  char name[SP_NAME_MAX + 1];  // empty when the metric has no name (alias only) or the name is too long to match any tag
  bool hasName, hasAlias, hasDt, isNull;
  uint64_t alias;
  uint32_t dt;
  int vk;                      // SP_V_*; SP_V_OTHER for string, bytes, dataset, template, extension (not usable as a number)
  uint64_t u;                  // varint value, or the raw bits of a float (32) or double (64)
};
typedef void (*SpInCb)(void* ctx, const SpIn& m);

static inline bool sp_rd_varint(const uint8_t*& p, const uint8_t* e, uint64_t* v) {
  uint64_t r = 0;
  for (int s = 0; s < 70 && p < e; s += 7) {
    uint8_t b = *p++;
    if (s < 64) r |= (uint64_t)(b & 0x7f) << s;
    if (!(b & 0x80)) { *v = r; return true; }
  }
  return false;
}
// Skips the value of an unknown field. False on a malformed or unsupported (group) wire type.
static inline bool sp_skip(const uint8_t*& p, const uint8_t* e, unsigned wt) {
  uint64_t v;
  switch (wt) {
    case 0: return sp_rd_varint(p, e, &v);
    case 1: if (e - p < 8) return false; p += 8; return true;
    case 2: if (!sp_rd_varint(p, e, &v) || v > (uint64_t)(e - p)) return false; p += v; return true;
    case 5: if (e - p < 4) return false; p += 4; return true;
    default: return false;
  }
}
static inline bool sp_decode_metric(const uint8_t* p, const uint8_t* e, SpInCb cb, void* ctx) {
  SpIn m;
  memset(&m, 0, sizeof m);
  while (p < e) {
    uint64_t tag;
    if (!sp_rd_varint(p, e, &tag)) return false;
    unsigned f = (unsigned)(tag >> 3), wt = (unsigned)(tag & 7);
    uint64_t v;
    if (f == 1 && wt == 2) {
      if (!sp_rd_varint(p, e, &v) || v > (uint64_t)(e - p)) return false;
      m.hasName = true;
      if (v <= SP_NAME_MAX) { memcpy(m.name, p, (size_t)v); m.name[v] = 0; } else m.name[0] = 0;
      p += v;
    } else if (f == 2 && wt == 0) { if (!sp_rd_varint(p, e, &m.alias)) return false; m.hasAlias = true; }
    else if (f == 4 && wt == 0) { if (!sp_rd_varint(p, e, &v)) return false; m.dt = (uint32_t)v; m.hasDt = true; }
    else if (f == 7 && wt == 0) { if (!sp_rd_varint(p, e, &v)) return false; m.isNull = v != 0; }
    else if (f == 10 && wt == 0) { if (!sp_rd_varint(p, e, &m.u)) return false; m.vk = SP_V_INT; }
    else if (f == 11 && wt == 0) { if (!sp_rd_varint(p, e, &m.u)) return false; m.vk = SP_V_LONG; }
    else if (f == 12 && wt == 5) { if (e - p < 4) return false; uint32_t b = 0; for (int i = 0; i < 4; i++) b |= (uint32_t)p[i] << (8 * i); p += 4; m.u = b; m.vk = SP_V_FLOAT; }
    else if (f == 13 && wt == 1) { if (e - p < 8) return false; uint64_t b = 0; for (int i = 0; i < 8; i++) b |= (uint64_t)p[i] << (8 * i); p += 8; m.u = b; m.vk = SP_V_DOUBLE; }
    else if (f == 14 && wt == 0) { if (!sp_rd_varint(p, e, &m.u)) return false; m.vk = SP_V_BOOL; }
    else if (f >= 15 && f <= 19 && wt == 2) { if (!sp_skip(p, e, 2)) return false; m.vk = SP_V_OTHER; }
    else if (!sp_skip(p, e, wt)) return false;
  }
  cb(ctx, m);
  return true;
}
// Reads a payload and calls cb for every metric. Unknown fields are skipped. Returns false on malformed input (metrics before the
// damage were already delivered). Never reads past p + n.
static inline bool sp_decode(const uint8_t* p, size_t n, SpInCb cb, void* ctx) {
  const uint8_t* e = p + n;
  while (p < e) {
    uint64_t tag;
    if (!sp_rd_varint(p, e, &tag)) return false;
    unsigned f = (unsigned)(tag >> 3), wt = (unsigned)(tag & 7);
    if (f == 2 && wt == 2) {
      uint64_t l;
      if (!sp_rd_varint(p, e, &l) || l > (uint64_t)(e - p)) return false;
      if (!sp_decode_metric(p, p + l, cb, ctx)) return false;
      p += l;
    } else if (!sp_skip(p, e, wt)) return false;
  }
  return true;
}
// The numeric value of a decoded metric. Int8..Int32 arrive in int_value as the uint32 two's complement, UInt8..UInt32 as is;
// the datatype (when the sender gave one) decides, otherwise int_value is read as Int32 and long_value as Int64.
static inline bool sp_in_number(const SpIn& m, double* out) {
  if (m.isNull) return false;
  switch (m.vk) {
    case SP_V_INT: *out = (m.hasDt && m.dt >= 5 && m.dt <= 7) ? (double)(uint32_t)m.u : (double)(int32_t)(uint32_t)m.u; return true;
    case SP_V_LONG: *out = (m.hasDt && m.dt == 8) ? (double)m.u : (double)(int64_t)m.u; return true;
    case SP_V_FLOAT: { uint32_t b = (uint32_t)m.u; float f; memcpy(&f, &b, 4); *out = (double)f; return true; }
    case SP_V_DOUBLE: { double d; memcpy(&d, &m.u, 8); *out = d; return true; }
    case SP_V_BOOL: *out = m.u ? 1 : 0; return true;
    default: return false;
  }
}
// Same conversion rules as mqtt_parse_payload (plain topics) once the number is known: BOOL is nonzero, INT truncates and clamps,
// REAL is a float32. False for NaN.
static inline bool sp_num_to_raw(double v, char type, int32_t* raw) {
  if (v != v) return false;
  if (type == 'f') { *raw = mqtt_asI((float)v); return true; }
  if (type == 'b') { *raw = v != 0 ? 1 : 0; return true; }
  if (v >= 2147483647.0) *raw = INT32_MAX; else if (v <= -2147483648.0) *raw = INT32_MIN; else *raw = (int32_t)v;
  return true;
}
