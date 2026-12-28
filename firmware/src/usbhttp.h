// Web requests over USB: the parts that need no Arduino types, so a host test can compile them (test/usbhttp_host.cpp).
// The format is in docs/usb-everywhere-tickets.md ("The USB format"). A request comes in as lines on the serial port, goes
// to the board's own web server through a local socket (main.cpp), and the answer goes out as lines again. This file reads
// and writes the lines, keeps count of the body, reads the answer's header and counts the crc. Nothing here holds a whole
// body or answer: the biggest buffers are one chunk in and one part out.
#pragma once
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#define UH_PREFIX "ESPLADDER-HTTP "
#define UH_LINE_MAX 512     // the longest line from the app: a BEGIN with a long path, or a DATA with 192 bytes in base64
#define UH_PATH_MAX 240
#define UH_TYPE_MAX 96
#define UH_DATA_MAX 192     // bytes in one DATA line
#define UH_PART_MAX 384     // bytes in one PART line
#define UH_HEAD_MAX 1024    // the longest answer header the board reads
#define UH_OUT_MAX 640      // room for any line the board writes (PART is the longest, about 550)
#define UH_BODY_MAX 0x1000000u  // 16 MB, far beyond anything the board takes
#define UH_QUIET_MS 10000

// ---------- crc32 (IEEE, the same as crc32 in editor/js/package.js), kept running ----------
static inline uint32_t uh_crc(uint32_t c, const uint8_t* p, size_t n) {   // start with 0, feed the bytes, the result is the crc
  c = ~c;
  while (n--) {
    c ^= *p++;
    for (int k = 0; k < 8; k++) c = (c >> 1) ^ (0xEDB88320u & (uint32_t)-(int32_t)(c & 1));
  }
  return ~c;
}

// ---------- base64, standard alphabet, with padding ----------
static const char UH_B64[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
static inline size_t uh_b64_enc(const uint8_t* p, size_t n, char* out) {   // writes no end mark, returns the length
  size_t o = 0;
  for (size_t i = 0; i < n; i += 3) {
    uint32_t v = (uint32_t)p[i] << 16 | (i + 1 < n ? (uint32_t)p[i + 1] << 8 : 0) | (i + 2 < n ? p[i + 2] : 0);
    out[o++] = UH_B64[v >> 18 & 63];
    out[o++] = UH_B64[v >> 12 & 63];
    out[o++] = i + 1 < n ? UH_B64[v >> 6 & 63] : '=';
    out[o++] = i + 2 < n ? UH_B64[v & 63] : '=';
  }
  return o;
}
static inline int uh_b64_val(char c) {
  if (c >= 'A' && c <= 'Z') return c - 'A';
  if (c >= 'a' && c <= 'z') return c - 'a' + 26;
  if (c >= '0' && c <= '9') return c - '0' + 52;
  if (c == '+') return 62;
  if (c == '/') return 63;
  return -1;
}
// Returns the byte count, or -1 for anything that is not exactly the standard form (length, alphabet, padding), or -1 when
// it does not fit in cap.
static inline int uh_b64_dec(const char* s, size_t n, uint8_t* out, size_t cap) {
  if (n == 0 || n % 4) return -1;
  size_t o = 0;
  for (size_t i = 0; i < n; i += 4) {
    int a = uh_b64_val(s[i]), b = uh_b64_val(s[i + 1]);
    bool last = i + 4 == n;
    bool p2 = s[i + 2] == '=', p3 = s[i + 3] == '=';
    if (a < 0 || b < 0) return -1;
    if ((p2 || p3) && !last) return -1;
    if (p2 && !p3) return -1;
    int c = p2 ? 0 : uh_b64_val(s[i + 2]), d = p3 ? 0 : uh_b64_val(s[i + 3]);
    if (c < 0 || d < 0) return -1;
    if (p2 && (b & 15)) return -1;        // the unused bits must be 0
    if (p3 && !p2 && (c & 3)) return -1;
    uint32_t v = (uint32_t)a << 18 | (uint32_t)b << 12 | (uint32_t)c << 6 | (uint32_t)d;
    size_t take = p2 ? 1 : (p3 ? 2 : 3);
    if (o + take > cap) return -1;
    out[o++] = (uint8_t)(v >> 16);
    if (take > 1) out[o++] = (uint8_t)(v >> 8);
    if (take > 2) out[o++] = (uint8_t)v;
  }
  return (int)o;
}

// ---------- a line from the app ----------
enum { UH_L_OTHER = 0, UH_L_BEGIN, UH_L_DATA, UH_L_BAD };   // not ours, BEGIN, DATA, ours but wrong
struct UhMsg {
  int kind;
  uint16_t id;            // 0 when the line was too broken to name one
  bool post;
  char path[UH_PATH_MAX + 1];
  char type[UH_TYPE_MAX + 1];   // "-" when none
  uint32_t len;           // BEGIN: body bytes
  uint32_t off;           // DATA: offset
  uint8_t data[UH_DATA_MAX];
  size_t n;               // DATA: bytes in data
};
// Next space separated word. Returns false at the end of the line.
static inline bool uh_word(const char*& p, const char* end, const char*& w, size_t& wn) {
  while (p < end && *p == ' ') p++;
  if (p >= end) return false;
  w = p;
  while (p < end && *p != ' ') p++;
  wn = (size_t)(p - w);
  return true;
}
static inline bool uh_num(const char* w, size_t n, uint32_t maxv, uint32_t& v) {
  if (n == 0 || n > 10) return false;
  uint64_t x = 0;
  for (size_t i = 0; i < n; i++) { if (w[i] < '0' || w[i] > '9') return false; x = x * 10 + (uint64_t)(w[i] - '0'); }
  if (x > maxv) return false;
  v = (uint32_t)x;
  return true;
}
static inline bool uh_printable(const char* w, size_t n) {
  for (size_t i = 0; i < n; i++) if ((uint8_t)w[i] < 0x21 || (uint8_t)w[i] > 0x7e) return false;
  return true;
}
static inline int uh_parse(const char* line, size_t len, UhMsg& m) {
  while (len && (line[len - 1] == '\r' || line[len - 1] == '\n')) len--;
  const size_t pl = sizeof(UH_PREFIX) - 1;
  if (len < pl || memcmp(line, UH_PREFIX, pl) != 0) { m.kind = UH_L_OTHER; return m.kind; }
  m.kind = UH_L_BAD; m.id = 0; m.n = 0; m.len = 0; m.off = 0; m.post = false; m.path[0] = 0; strcpy(m.type, "-");
  const char* p = line + pl; const char* end = line + len;
  const char *w, *w2; size_t wn, w2n; uint32_t v;
  if (!uh_word(p, end, w, wn)) return m.kind;
  bool begin = wn == 5 && !memcmp(w, "BEGIN", 5), data = wn == 4 && !memcmp(w, "DATA", 4);
  if (!begin && !data) return m.kind;
  if (!uh_word(p, end, w, wn) || !uh_num(w, wn, 65535, v) || v < 1) return m.kind;
  m.id = (uint16_t)v;
  if (begin) {
    if (!uh_word(p, end, w, wn)) return m.kind;
    if (wn == 3 && !memcmp(w, "GET", 3)) m.post = false;
    else if (wn == 4 && !memcmp(w, "POST", 4)) m.post = true;
    else return m.kind;
    if (!uh_word(p, end, w, wn) || wn > UH_PATH_MAX || w[0] != '/' || !uh_printable(w, wn)) return m.kind;
    memcpy(m.path, w, wn); m.path[wn] = 0;
    if (!uh_word(p, end, w, wn) || !uh_num(w, wn, UH_BODY_MAX, m.len)) return m.kind;
    if (!m.post && m.len) return m.kind;   // a GET has no body
    if (!uh_word(p, end, w, wn) || wn > UH_TYPE_MAX || !uh_printable(w, wn)) return m.kind;
    memcpy(m.type, w, wn); m.type[wn] = 0;
    if (uh_word(p, end, w2, w2n)) return m.kind;   // nothing after the type
    m.kind = UH_L_BEGIN;
    return m.kind;
  }
  if (!uh_word(p, end, w, wn) || !uh_num(w, wn, 0xFFFFFFFFu, m.off)) return m.kind;
  if (!uh_word(p, end, w, wn)) return m.kind;
  if (uh_word(p, end, w2, w2n)) return m.kind;
  int n = uh_b64_dec(w, wn, m.data, UH_DATA_MAX);
  if (n < 1) return m.kind;
  m.n = (size_t)n;
  m.kind = UH_L_DATA;
  return m.kind;
}

// ---------- lines to the app, each whole with its end of line; the length comes back ----------
static inline size_t uh_l_ready(uint16_t id, char* o) { return (size_t)snprintf(o, UH_OUT_MAX, UH_PREFIX "READY %u\n", (unsigned)id); }
static inline size_t uh_l_ack(uint16_t id, uint32_t got, char* o) { return (size_t)snprintf(o, UH_OUT_MAX, UH_PREFIX "ACK %u %lu\n", (unsigned)id, (unsigned long)got); }
static inline size_t uh_l_err(uint16_t id, const char* word, char* o) { return (size_t)snprintf(o, UH_OUT_MAX, UH_PREFIX "ERR %u %s\n", (unsigned)id, word); }
static inline size_t uh_l_res(uint16_t id, int status, const char* type, char* o) { return (size_t)snprintf(o, UH_OUT_MAX, UH_PREFIX "RES %u %d %s\n", (unsigned)id, status, type[0] ? type : "-"); }
static inline size_t uh_l_done(uint16_t id, uint32_t total, uint32_t crc, char* o) { return (size_t)snprintf(o, UH_OUT_MAX, UH_PREFIX "DONE %u %lu %08lx\n", (unsigned)id, (unsigned long)total, (unsigned long)crc); }
static inline size_t uh_l_part(uint16_t id, uint32_t off, const uint8_t* p, size_t n, char* o) {
  size_t k = (size_t)snprintf(o, UH_OUT_MAX, UH_PREFIX "PART %u %lu ", (unsigned)id, (unsigned long)off);
  k += uh_b64_enc(p, n, o + k);
  o[k++] = '\n';
  o[k] = 0;
  return k;
}

// ---------- the request the board is working on ----------
enum { UH_IDLE = 0, UH_BODY, UH_RUN };   // nothing, waiting for body bytes, body in and the answer coming back
enum { UH_A_NONE = 0, UH_A_READY, UH_A_ACK, UH_A_ERR };
struct UhReq {
  int st;
  uint16_t id;
  bool post;
  char path[UH_PATH_MAX + 1];
  char type[UH_TYPE_MAX + 1];
  uint32_t len, got;
  uint32_t last;          // when this request last did anything (ms)
};
// What the caller does next: answer with a line, and maybe pass body bytes on, start the request, or drop the old one.
struct UhAct {
  int reply;              // UH_A_*
  uint16_t id;            // for the reply
  uint32_t n;             // ACK: bytes so far
  const char* err;        // ERR: the word
  bool dropOld;           // close the socket of the request before
  bool start;             // connect and send the head (a new request)
  const uint8_t* fwd;     // body bytes to write to the socket
  size_t fwdN;
  bool bodyDone;          // the last body byte just arrived
};
static inline void uh_reset(UhReq& r) { r.st = UH_IDLE; r.id = 0; r.len = r.got = 0; r.last = 0; }
static inline void uh_act0(UhAct& a) { memset(&a, 0, sizeof a); }
static inline void uh_fail(UhReq& r, uint16_t id, const char* word, UhAct& a) {   // answer ERR and forget the request
  a.reply = UH_A_ERR; a.id = id; a.err = word;
  if (r.st != UH_IDLE) a.dropOld = true;
  uh_reset(r);
}
// A line has been parsed (m is what uh_parse gave). Returns what to do.
static inline void uh_line(UhReq& r, const UhMsg& m, uint32_t now, UhAct& a) {
  uh_act0(a);
  if (m.kind == UH_L_BAD) { uh_fail(r, m.id, "format", a); return; }
  if (m.kind == UH_L_BEGIN) {
    a.dropOld = r.st != UH_IDLE;   // a new BEGIN drops the one before
    r.id = m.id; r.post = m.post; r.len = m.len; r.got = 0; r.last = now;
    strcpy(r.path, m.path); strcpy(r.type, m.type);
    r.st = m.len ? UH_BODY : UH_RUN;
    a.start = true; a.id = m.id;
    if (m.len) { a.reply = UH_A_READY; }
    return;
  }
  if (m.kind != UH_L_DATA) return;
  if (r.st != UH_BODY || m.id != r.id) {   // not the request in progress (an old chunk, or none running): leave the real one alone
    a.reply = UH_A_ERR; a.id = m.id; a.err = "order";
    return;
  }
  r.last = now;
  if (m.off + m.n <= r.got) { a.reply = UH_A_ACK; a.id = r.id; a.n = r.got; return; }   // a chunk again: said so, not added twice
  if (m.off != r.got) { uh_fail(r, m.id, "order", a); return; }
  if (r.got + m.n > r.len) { uh_fail(r, m.id, "format", a); return; }
  r.got += (uint32_t)m.n;
  a.fwd = m.data; a.fwdN = m.n;
  a.reply = UH_A_ACK; a.id = r.id; a.n = r.got;
  if (r.got == r.len) { r.st = UH_RUN; a.bodyDone = true; }
}
// A request that goes quiet for 10 s is dropped. Returns true when it is (a is the ERR to send).
static inline bool uh_tick(UhReq& r, uint32_t now, UhAct& a) {
  uh_act0(a);
  if (r.st == UH_IDLE || (uint32_t)(now - r.last) <= UH_QUIET_MS) return false;
  uh_fail(r, r.id, "timeout", a);
  return true;
}
// The head of the request for the local server. HTTP/1.0 so the answer is not chunked. Returns the length, 0 if it did not fit.
static inline size_t uh_head(const UhReq& r, char* o, size_t cap) {
  int k = snprintf(o, cap, "%s %s HTTP/1.0\r\nHost: 127.0.0.1\r\n", r.post ? "POST" : "GET", r.path);
  if (k < 0 || (size_t)k >= cap) return 0;
  size_t n = (size_t)k;
  if (r.type[0] && strcmp(r.type, "-")) { k = snprintf(o + n, cap - n, "Content-Type: %s\r\n", r.type); if (k < 0 || (size_t)k >= cap - n) return 0; n += (size_t)k; }
  if (r.post) { k = snprintf(o + n, cap - n, "Content-Length: %lu\r\n", (unsigned long)r.len); if (k < 0 || (size_t)k >= cap - n) return 0; n += (size_t)k; }
  if (cap - n < 3) return 0;
  memcpy(o + n, "\r\n", 3);   // with the end mark
  return n + 2;
}

// ---------- the answer from the local server: the header, then the body ----------
enum { UH_R_MORE = 0, UH_R_HEAD, UH_R_BODY, UH_R_BAD };   // need more, header just complete, body bytes, not a good answer
struct UhResp {
  char head[UH_HEAD_MAX];
  size_t hn;
  bool done;              // the header is complete
  int status;
  char type[UH_TYPE_MAX + 1];
  bool hasLen;            // the header gave Content-Length: the answer is over when that many body bytes are in, not when the socket closes
  uint32_t len;
};
static inline void uh_resp_reset(UhResp& s) { s.hn = 0; s.done = false; s.status = 0; strcpy(s.type, "-"); s.hasLen = false; s.len = 0; }
static inline bool uh_ieq(const char* a, const char* b, size_t n) {   // a (n chars) equals b ignoring case
  for (size_t i = 0; i < n; i++) { char x = a[i], y = b[i]; if (x >= 'A' && x <= 'Z') x += 32; if (y >= 'A' && y <= 'Z') y += 32; if (x != y || !y) return false; }
  return true;
}
// Reads the header from whatever bytes come, however they are split. UH_R_HEAD: the header is complete and the body bytes
// that came with it are *body (bn of them). UH_R_BODY: all of p is body.
static inline int uh_resp_feed(UhResp& s, const uint8_t* p, size_t n, const uint8_t** body, size_t* bn) {
  if (s.done) { *body = p; *bn = n; return UH_R_BODY; }
  size_t used = 0;
  while (used < n) {
    if (s.hn >= UH_HEAD_MAX) return UH_R_BAD;
    s.head[s.hn++] = (char)p[used++];
    if (s.hn >= 4 && !memcmp(s.head + s.hn - 4, "\r\n\r\n", 4)) break;
  }
  if (!(s.hn >= 4 && !memcmp(s.head + s.hn - 4, "\r\n\r\n", 4))) return UH_R_MORE;
  // the status line: HTTP/1.x <code>
  if (s.hn < 12 || memcmp(s.head, "HTTP/1.", 7) != 0 || s.head[8] != ' ') return UH_R_BAD;
  int st = 0;
  for (int i = 9; i < 12; i++) { if (s.head[i] < '0' || s.head[i] > '9') return UH_R_BAD; st = st * 10 + (s.head[i] - '0'); }
  s.status = st;
  size_t i = 0;
  while (i < s.hn && s.head[i] != '\n') i++;   // the status line is done
  i++;
  while (i < s.hn) {
    size_t e = i;
    while (e < s.hn && s.head[e] != '\r') e++;
    if (e - i > 13 && uh_ieq(s.head + i, "content-type:", 13)) {
      size_t o = 0;
      for (size_t k = i + 13; k < e; k++) { char c = s.head[k]; if (c == ' ' || c == '\t') continue; if (o < UH_TYPE_MAX) s.type[o++] = c; }
      s.type[o] = 0;
      if (!o) strcpy(s.type, "-");
    }
    if (e - i > 15 && uh_ieq(s.head + i, "content-length:", 15)) {
      uint64_t v = 0; bool any = false, ok = true;
      for (size_t k = i + 15; k < e; k++) { char c = s.head[k]; if (c == ' ' || c == '\t') continue; if (c < '0' || c > '9' || v > 0xFFFFFFFFull) { ok = false; break; } v = v * 10 + (uint64_t)(c - '0'); any = true; }
      if (ok && any && v <= 0xFFFFFFFFull) { s.hasLen = true; s.len = (uint32_t)v; }
    }
    i = e + 2;
  }
  s.done = true;
  *body = p + used; *bn = n - used;
  return UH_R_HEAD;
}

// ---------- the body going back: parts of up to 384 bytes, offset and crc counted ----------
typedef void (*UhEmit)(void* ctx, uint32_t off, const uint8_t* p, size_t n);
struct UhBody {
  uint32_t off;           // bytes already passed on as parts
  uint32_t total;         // all bytes seen
  uint32_t crc;
  uint8_t buf[UH_PART_MAX];
  size_t n;
};
static inline void uh_body_reset(UhBody& b) { b.off = b.total = b.crc = 0; b.n = 0; }
static inline void uh_body_add(UhBody& b, const uint8_t* p, size_t n, UhEmit emit, void* ctx) {
  b.crc = uh_crc(b.crc, p, n);
  b.total += (uint32_t)n;
  while (n) {
    size_t k = UH_PART_MAX - b.n; if (k > n) k = n;
    memcpy(b.buf + b.n, p, k); b.n += k; p += k; n -= k;
    if (b.n == UH_PART_MAX) { emit(ctx, b.off, b.buf, b.n); b.off += (uint32_t)b.n; b.n = 0; }
  }
}
static inline void uh_body_flush(UhBody& b, UhEmit emit, void* ctx) {
  if (b.n) { emit(ctx, b.off, b.buf, b.n); b.off += (uint32_t)b.n; b.n = 0; }
}
